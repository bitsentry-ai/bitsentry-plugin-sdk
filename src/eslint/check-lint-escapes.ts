import { execFileSync, type StdioOptions } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ESLINT_DIRECTIVE_PATTERN =
  /^(?:eslint(?:-disable|-enable|-env)?\b|eslint\s|globals?\s|exported\s)/;
const DIRECTIVE_CANDIDATE_PATTERN = /\b(?:eslint|globals?|exported)\b/;
const SUPPRESSION_FLAG_PATTERN =
  /--suppress-all|--suppress-rule|--prune-suppressions|--suppressions-location|--pass-on-unpruned-suppressions|\beslint\b[^\n]*(?:--rule\b|--no-config-lookup\b|--no-inline-config\b|--ignore-pattern\b|--config\b|\s-c\s)/;
const SOURCE_EXTENSION_PATTERN = /^\.(?:[cm]?[jt]s|[jt]sx)$/;
const ESLINT_CONFIG_NAME_PATTERN = /^eslint\.config\.[cm]?[jt]s$/;
const GIT_OPTIONS: { encoding: "utf8"; stdio: StdioOptions } = {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
};
const SKIPPED_DIRECTORIES = new Set(
  ".git node_modules dist coverage .turbo .cache".split(" "),
);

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
      .filter(
        (entry) => entry.length > 0 && existsSync(path.join(rootDir, entry)),
      );
  } catch {
    return undefined;
  }
}

function walkFiles(rootDir: string, currentDir: string, acc: string[]): void {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name)) {
      walkFiles(rootDir, fullPath, acc);
    } else if (entry.isFile()) {
      acc.push(path.relative(rootDir, fullPath));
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

function findInlineDirectives(
  sourceFile: ts.SourceFile,
  relativeFile: string,
): string[] {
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
  const found: string[] = [];
  for (const range of ranges.values()) {
    const raw = text.slice(range.pos, range.end);
    if (!ESLINT_DIRECTIVE_PATTERN.test(commentText(raw))) {
      continue;
    }
    const line = sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1;
    found.push(`${relativeFile}:${String(line)}  ${raw.split("\n")[0] ?? raw}`);
  }
  return found;
}

function parseSourceFile(relativeFile: string, content: string): ts.SourceFile {
  let kind = ts.ScriptKind.TS;
  if (relativeFile.endsWith(".tsx")) {
    kind = ts.ScriptKind.TSX;
  } else if (relativeFile.endsWith(".jsx")) {
    kind = ts.ScriptKind.JSX;
  } else if (/\.[cm]?js$/.test(relativeFile)) {
    kind = ts.ScriptKind.JS;
  }
  return ts.createSourceFile(
    relativeFile,
    content,
    ts.ScriptTarget.Latest,
    false,
    kind,
  );
}

function isStaticString(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function resolveExpression(
  expr: ts.Expression,
  constBindings: ReadonlyMap<string, ts.Expression>,
): ts.Expression {
  return ts.isIdentifier(expr) ? (constBindings.get(expr.text) ?? expr) : expr;
}

function isRelaxedSeverityExpression(
  expr: ts.Expression,
  constBindings: ReadonlyMap<string, ts.Expression>,
): boolean {
  const resolved = resolveExpression(expr, constBindings);
  if (isStaticString(resolved)) {
    return resolved.text === "off" || resolved.text === "warn";
  }
  if (ts.isNumericLiteral(resolved)) {
    return resolved.text === "0" || resolved.text === "1";
  }
  if (ts.isArrayLiteralExpression(resolved)) {
    const first = resolved.elements.at(0);
    return (
      first !== undefined &&
      !ts.isSpreadElement(first) &&
      isRelaxedSeverityExpression(first, constBindings)
    );
  }
  return false;
}

function propertyKeyText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || isStaticString(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name) && isStaticString(name.expression)) {
    return name.expression.text;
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
    } else if (
      key === "noInlineConfig" &&
      value.kind === ts.SyntaxKind.FalseKeyword
    ) {
      reportProperty(
        scan,
        property,
        "Disabling linterOptions.noInlineConfig is not allowed.",
      );
    }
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
  const check = (key: string | undefined, value: ts.Expression): void => {
    const resolved = resolveExpression(value, constBindings);
    if (!ts.isObjectLiteralExpression(resolved)) {
      return;
    }
    if (key === "rules" || key === "extraRules") {
      inspectRulesObject(resolved, scan);
    } else if (key === "linterOptions") {
      inspectLinterOptionsObject(resolved, scan);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      check(propertyKeyText(node.name), node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const bound = constBindings.get(node.name.text);
      if (bound !== undefined) {
        check(node.name.text, bound);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return scan.found;
}

function isFlagCheckFile(normalizedPath: string): boolean {
  const base = path.basename(normalizedPath);
  return (
    base === "package.json" ||
    base === "lefthook.yml" ||
    (normalizedPath.startsWith(".github/workflows/") &&
      /\.ya?ml$/.test(normalizedPath))
  );
}

function checkSourceOrConfigFile(
  rootDir: string,
  relativeFile: string,
  isConfig: boolean,
  isSource: boolean,
): string[] {
  const content = readFileSync(path.join(rootDir, relativeFile), "utf8");
  const mayHaveDirectives =
    isSource && DIRECTIVE_CANDIDATE_PATTERN.test(content);
  if (!isConfig && !mayHaveDirectives) {
    return [];
  }
  const sourceFile = parseSourceFile(relativeFile, content);
  const found: string[] = [];
  if (isConfig) {
    found.push(...findRelaxedRuleOverrides(sourceFile, relativeFile));
  }
  if (mayHaveDirectives) {
    found.push(...findInlineDirectives(sourceFile, relativeFile));
  }
  return found;
}

/**
 * Scans a repository for ESLint escape hatches: suppression files, CLI
 * suppression flags, inline eslint directives, and relaxed rule overrides in
 * eslint.config.* files.
 */
export function checkLintEscapes(rootDir: string): LintEscapeCheckResult {
  const problems: string[] = [];
  for (const relativeFile of listProjectFiles(rootDir)) {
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
    if (isConfig || isSource) {
      problems.push(
        ...checkSourceOrConfigFile(rootDir, relativeFile, isConfig, isSource),
      );
    }
  }
  return { ok: problems.length === 0, problems };
}
