import { execFileSync, type StdioOptions } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ESLINT_DIRECTIVE_PATTERN =
  /^(?:eslint(?:-disable|-enable|-env)?\b|eslint\s|globals?\s|exported\s)/;
const SUPPRESSION_FLAG_PATTERN =
  /--suppress-all|--suppress-rule|--prune-suppressions|--suppressions-location|--pass-on-unpruned-suppressions|\beslint\b[^\n]*(?:--rule\b|--no-config-lookup\b|--no-inline-config\b|--ignore-pattern\b|--config\b|\s-c\s)/;
const SOURCE_EXTENSION_PATTERN = /^\.(?:[cm]?[jt]s|[jt]sx)$/;
const ESLINT_CONFIG_NAME_PATTERN = /^eslint\.config\.[cm]?[jt]s$/;
const GIT_OPTIONS: { encoding: "utf8"; stdio: StdioOptions } = {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
};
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
      ...GIT_OPTIONS,
    }).trim();
    if (path.resolve(topLevel) !== path.resolve(rootDir)) {
      return undefined;
    }
    const raw = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: rootDir, ...GIT_OPTIONS },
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
  const add = (found: ts.CommentRange[] | undefined): void => {
    for (const range of found ?? []) {
      ranges.set(range.pos, range);
    }
  };
  const visit = (node: ts.Node): void => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(sourceFile)) {
      visit(child);
    }
  };
  visit(sourceFile);
  add(
    ts.getLeadingCommentRanges(text, sourceFile.endOfFileToken.getFullStart()),
  );
  return [...ranges.values()];
}

function scriptKindForFile(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (filePath.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }
  return /\.[cm]?js$/.test(filePath) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

function parseSourceFile(rootDir: string, relativeFile: string): ts.SourceFile {
  return ts.createSourceFile(
    relativeFile,
    readFileSync(path.join(rootDir, relativeFile), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(relativeFile),
  );
}

function findInlineDirectives(
  sourceFile: ts.SourceFile,
  relativeFile: string,
): string[] {
  const source = sourceFile.getFullText();
  const found: string[] = [];
  for (const range of collectCommentRanges(sourceFile)) {
    const raw = source.slice(range.pos, range.end);
    if (!ESLINT_DIRECTIVE_PATTERN.test(commentText(raw))) {
      continue;
    }
    const line = sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1;
    found.push(`${relativeFile}:${String(line)}  ${raw.split("\n")[0] ?? raw}`);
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

type ConfigScan = {
  sourceFile: ts.SourceFile;
  relativeFile: string;
  constBindings: ReadonlyMap<string, ts.Expression>;
  found: string[];
};

function reportProperty(
  scan: ConfigScan,
  property: ts.Node,
  message: string,
): void {
  const { line } = scan.sourceFile.getLineAndCharacterOfPosition(
    property.getStart(scan.sourceFile),
  );
  scan.found.push(`${scan.relativeFile}:${String(line + 1)}  ${message}`);
}

function inspectRulesObject(
  obj: ts.ObjectLiteralExpression,
  scan: ConfigScan,
): void {
  for (const property of obj.properties) {
    if (ts.isSpreadAssignment(property)) {
      const target = resolveExpression(property.expression, scan.constBindings);
      if (ts.isObjectLiteralExpression(target)) {
        inspectRulesObject(target, scan);
      }
      continue;
    }
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const ruleName = propertyKeyText(property.name);
    if (
      ruleName !== undefined &&
      isRelaxedSeverityExpression(property.initializer, scan.constBindings)
    ) {
      reportProperty(
        scan,
        property,
        `Relaxed ESLint rule override "${ruleName}" is not allowed.`,
      );
    }
  }
}

function inspectLinterOptionsObject(
  obj: ts.ObjectLiteralExpression,
  scan: ConfigScan,
): void {
  for (const property of obj.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    const key = propertyKeyText(property.name);
    const value = resolveExpression(property.initializer, scan.constBindings);
    if (
      key === "reportUnusedDisableDirectives" &&
      isRelaxedSeverityExpression(value, scan.constBindings)
    ) {
      reportProperty(
        scan,
        property,
        "Relaxing reportUnusedDisableDirectives is not allowed.",
      );
    }
    if (key === "noInlineConfig" && value.kind === ts.SyntaxKind.FalseKeyword) {
      reportProperty(
        scan,
        property,
        "Disabling linterOptions.noInlineConfig is not allowed.",
      );
    }
  }
}

function checkConfigProperty(
  scan: ConfigScan,
  key: string | undefined,
  value: ts.Expression,
): void {
  const resolved = resolveExpression(value, scan.constBindings);
  if (!ts.isObjectLiteralExpression(resolved)) {
    return;
  }
  if (key === "rules" || key === "extraRules") {
    inspectRulesObject(resolved, scan);
  } else if (key === "linterOptions") {
    inspectLinterOptionsObject(resolved, scan);
  }
}

function findRelaxedRuleOverrides(
  sourceFile: ts.SourceFile,
  relativeFile: string,
): string[] {
  const constBindings = collectConstBindings(sourceFile);
  const scan: ConfigScan = {
    sourceFile,
    relativeFile,
    constBindings,
    found: [],
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      checkConfigProperty(scan, propertyKeyText(node.name), node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const bound = constBindings.get(node.name.text);
      if (bound !== undefined) {
        checkConfigProperty(scan, node.name.text, bound);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return scan.found;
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

    const isConfig = ESLINT_CONFIG_NAME_PATTERN.test(base);
    const isSource = SOURCE_EXTENSION_PATTERN.test(path.extname(normalized));
    if (!isConfig && !isSource) {
      continue;
    }
    const sourceFile = parseSourceFile(rootDir, relativeFile);
    if (isConfig) {
      problems.push(...findRelaxedRuleOverrides(sourceFile, relativeFile));
    }
    if (isSource) {
      problems.push(...findInlineDirectives(sourceFile, relativeFile));
    }
  }

  return { ok: problems.length === 0, problems };
}
