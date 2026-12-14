import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ESLINT_DIRECTIVE_PATTERN =
  /^(?:eslint(?:-disable|-enable|-env)?\b|eslint\s|globals?\s|exported\s)/;
const SUPPRESSION_FLAG_PATTERN =
  /--suppress-all|--suppress-rule|--prune-suppressions|--suppressions-location|--pass-on-unpruned-suppressions|\beslint\b[^\n]*(?:--rule\b|--no-config-lookup\b|--no-inline-config\b|--ignore-pattern\b|--config\b|\s-c\s)/;
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);
const ESLINT_CONFIG_NAMES = new Set([
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
]);
const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".turbo",
  ".cache",
]);

/** Structured result returned by checkLintEscapes. */
export type LintEscapeCheckResult = {
  ok: boolean;
  problems: string[];
};

function tryGitTrackedFiles(rootDir: string): string[] | undefined {
  try {
    const topLevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (path.resolve(topLevel) !== path.resolve(rootDir)) {
      return undefined;
    }
    const raw = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return raw
      .split("\0")
      .filter((entry) => entry.length > 0)
      .filter((entry) => existsSync(path.join(rootDir, entry)));
  } catch {
    return undefined;
  }
}

function walkFiles(rootDir: string, currentDir: string, acc: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        walkFiles(rootDir, path.join(currentDir, entry.name), acc);
      }
      continue;
    }
    if (entry.isFile()) {
      acc.push(path.relative(rootDir, path.join(currentDir, entry.name)));
    }
  }
}

function listProjectFiles(rootDir: string): string[] {
  const gitFiles = tryGitTrackedFiles(rootDir);
  if (gitFiles !== undefined) {
    return gitFiles;
  }
  const files: string[] = [];
  walkFiles(rootDir, rootDir, files);
  return files;
}

function commentText(raw: string): string {
  if (raw.startsWith("//")) {
    return raw.slice(2).trim();
  }
  return raw
    .slice(2, -2)
    .replace(/^[\s*]*/, "")
    .trim();
}

function collectCommentRanges(sourceFile: ts.SourceFile): ts.CommentRange[] {
  const text = sourceFile.getFullText();
  const ranges = new Map<number, ts.CommentRange>();
  const visit = (node: ts.Node): void => {
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ??
      []) {
      ranges.set(range.pos, range);
    }
    for (const range of ts.getTrailingCommentRanges(text, node.getEnd()) ??
      []) {
      ranges.set(range.pos, range);
    }
    for (const child of node.getChildren(sourceFile)) {
      visit(child);
    }
  };
  visit(sourceFile);
  for (const range of ts.getLeadingCommentRanges(
    text,
    sourceFile.endOfFileToken.getFullStart(),
  ) ?? []) {
    ranges.set(range.pos, range);
  }
  return [...ranges.values()];
}

function scriptKindForFile(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (filePath.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }
  if (
    filePath.endsWith(".js") ||
    filePath.endsWith(".mjs") ||
    filePath.endsWith(".cjs")
  ) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function findInlineDirectives(rootDir: string, relativeFile: string): string[] {
  const source = readFileSync(path.join(rootDir, relativeFile), "utf8");
  const sourceFile = ts.createSourceFile(
    relativeFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(relativeFile),
  );
  const found: string[] = [];
  for (const range of collectCommentRanges(sourceFile)) {
    const raw = source.slice(range.pos, range.end);
    if (!ESLINT_DIRECTIVE_PATTERN.test(commentText(raw))) {
      continue;
    }
    const line = sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1;
    const firstLine = raw.split("\n")[0] ?? raw;
    found.push(`${relativeFile}:${String(line)}  ${firstLine}`);
  }
  return found;
}

function resolveExpression(
  expr: ts.Expression,
  constBindings: ReadonlyMap<string, ts.Expression>,
): ts.Expression {
  if (ts.isIdentifier(expr)) {
    return constBindings.get(expr.text) ?? expr;
  }
  return expr;
}

function isRelaxedSeverityExpression(
  expr: ts.Expression,
  constBindings: ReadonlyMap<string, ts.Expression>,
): boolean {
  const resolved = resolveExpression(expr, constBindings);
  if (
    ts.isStringLiteral(resolved) ||
    ts.isNoSubstitutionTemplateLiteral(resolved)
  ) {
    return resolved.text === "off" || resolved.text === "warn";
  }
  if (ts.isNumericLiteral(resolved)) {
    return resolved.text === "0" || resolved.text === "1";
  }
  if (ts.isArrayLiteralExpression(resolved) && resolved.elements.length > 0) {
    const first = resolved.elements.at(0);
    if (first !== undefined && !ts.isSpreadElement(first)) {
      return isRelaxedSeverityExpression(first, constBindings);
    }
  }
  return false;
}

function propertyKeyText(name: ts.PropertyName): string | undefined {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const { expression } = name;
    if (
      ts.isStringLiteral(expression) ||
      ts.isNoSubstitutionTemplateLiteral(expression)
    ) {
      return expression.text;
    }
  }
  return undefined;
}

function collectConstBindings(
  sourceFile: ts.SourceFile,
): Map<string, ts.Expression> {
  const bindings = new Map<string, ts.Expression>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      bindings.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return bindings;
}

function inspectRulesObject(
  obj: ts.ObjectLiteralExpression,
  sourceFile: ts.SourceFile,
  relativeFile: string,
  constBindings: ReadonlyMap<string, ts.Expression>,
  found: string[],
): void {
  for (const property of obj.properties) {
    if (ts.isSpreadAssignment(property)) {
      const target = resolveExpression(property.expression, constBindings);
      if (ts.isObjectLiteralExpression(target)) {
        inspectRulesObject(
          target,
          sourceFile,
          relativeFile,
          constBindings,
          found,
        );
      }
      continue;
    }
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const ruleName = propertyKeyText(property.name);
    if (
      ruleName !== undefined &&
      isRelaxedSeverityExpression(property.initializer, constBindings)
    ) {
      const line =
        sourceFile.getLineAndCharacterOfPosition(property.getStart(sourceFile))
          .line + 1;
      found.push(
        `${relativeFile}:${String(line)}  Relaxed ESLint rule override "${ruleName}" is not allowed.`,
      );
    }
  }
}

function inspectLinterOptionsObject(
  obj: ts.ObjectLiteralExpression,
  sourceFile: ts.SourceFile,
  relativeFile: string,
  constBindings: ReadonlyMap<string, ts.Expression>,
  found: string[],
): void {
  for (const property of obj.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const key = propertyKeyText(property.name);
    const value = resolveExpression(property.initializer, constBindings);
    if (
      key === "reportUnusedDisableDirectives" &&
      isRelaxedSeverityExpression(value, constBindings)
    ) {
      const line =
        sourceFile.getLineAndCharacterOfPosition(property.getStart(sourceFile))
          .line + 1;
      found.push(
        `${relativeFile}:${String(line)}  Relaxing reportUnusedDisableDirectives is not allowed.`,
      );
    }
    if (key === "noInlineConfig" && value.kind === ts.SyntaxKind.FalseKeyword) {
      const line =
        sourceFile.getLineAndCharacterOfPosition(property.getStart(sourceFile))
          .line + 1;
      found.push(
        `${relativeFile}:${String(line)}  Disabling linterOptions.noInlineConfig is not allowed.`,
      );
    }
  }
}

function findRelaxedRuleOverrides(
  rootDir: string,
  relativeFile: string,
): string[] {
  const source = readFileSync(path.join(rootDir, relativeFile), "utf8");
  const sourceFile = ts.createSourceFile(
    relativeFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(relativeFile),
  );
  const constBindings = collectConstBindings(sourceFile);
  const found: string[] = [];

  const checkConfigProperty = (
    key: string | undefined,
    value: ts.Expression,
  ): void => {
    const resolved = resolveExpression(value, constBindings);
    if (!ts.isObjectLiteralExpression(resolved)) {
      return;
    }
    if (key === "rules" || key === "extraRules") {
      inspectRulesObject(
        resolved,
        sourceFile,
        relativeFile,
        constBindings,
        found,
      );
    } else if (key === "linterOptions") {
      inspectLinterOptionsObject(
        resolved,
        sourceFile,
        relativeFile,
        constBindings,
        found,
      );
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      checkConfigProperty(propertyKeyText(node.name), node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const bound = constBindings.get(node.name.text);
      if (bound !== undefined) {
        checkConfigProperty(node.name.text, bound);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

function isFlagCheckFile(normalizedPath: string): boolean {
  const base = path.basename(normalizedPath);
  if (base === "package.json" || base === "lefthook.yml") {
    return true;
  }
  return (
    normalizedPath.startsWith(".github/workflows/") &&
    (normalizedPath.endsWith(".yml") || normalizedPath.endsWith(".yaml"))
  );
}

/**
 * Scans a repository for ESLint escape hatches: suppression files, CLI
 * suppression flags, inline eslint directives, and relaxed rule overrides in
 * eslint.config.* files.
 */
export function checkLintEscapes(rootDir: string): LintEscapeCheckResult {
  const problems: string[] = [];
  const files = listProjectFiles(rootDir);

  for (const relativeFile of files) {
    const normalized = relativeFile.split(path.sep).join("/");
    const base = path.basename(normalized);

    if (base === "eslint-suppressions.json") {
      problems.push(
        `${normalized}: lint suppression files are not allowed. Fix the violations instead.`,
      );
      continue;
    }

    if (isFlagCheckFile(normalized)) {
      const content = readFileSync(path.join(rootDir, relativeFile), "utf8");
      if (SUPPRESSION_FLAG_PATTERN.test(content)) {
        problems.push(
          `${normalized}: ESLint suppression flags are not allowed. Fix the violations instead.`,
        );
      }
    }

    if (ESLINT_CONFIG_NAMES.has(base)) {
      problems.push(...findRelaxedRuleOverrides(rootDir, relativeFile));
    }

    const extension = path.extname(normalized);
    if (SOURCE_EXTENSIONS.has(extension)) {
      problems.push(...findInlineDirectives(rootDir, relativeFile));
    }
  }

  return { ok: problems.length === 0, problems };
}
