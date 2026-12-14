import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ESLINT_DIRECTIVE_PATTERN =
  /^(?:eslint(?:-disable|-enable|-env)?\b|eslint\s|globals?\s|exported\s)/;
const SUPPRESSION_FLAG_PATTERN =
  /--suppress-all|--suppress-rule|--prune-suppressions|--suppressions-location|--pass-on-unpruned-suppressions/;
const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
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

function isRelaxedSeverityExpression(expr: ts.Expression): boolean {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text === "off" || expr.text === "warn";
  }
  if (ts.isNumericLiteral(expr)) {
    return expr.text === "0" || expr.text === "1";
  }
  if (ts.isArrayLiteralExpression(expr) && expr.elements.length > 0) {
    const first = expr.elements.at(0);
    if (first !== undefined && !ts.isSpreadElement(first)) {
      return isRelaxedSeverityExpression(first);
    }
  }
  return false;
}

function propertyKeyText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return undefined;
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
  const found: string[] = [];

  const inspectRulesObject = (obj: ts.ObjectLiteralExpression): void => {
    for (const property of obj.properties) {
      if (!ts.isPropertyAssignment(property)) {
        continue;
      }
      const ruleName = propertyKeyText(property.name);
      if (
        ruleName !== undefined &&
        isRelaxedSeverityExpression(property.initializer)
      ) {
        const line =
          sourceFile.getLineAndCharacterOfPosition(
            property.getStart(sourceFile),
          ).line + 1;
        found.push(
          `${relativeFile}:${String(line)}  Relaxed ESLint rule override "${ruleName}" is not allowed.`,
        );
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const key = propertyKeyText(node.name);
      if (
        (key === "rules" || key === "extraRules") &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        inspectRulesObject(node.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

function isFlagCheckFile(normalizedPath: string): boolean {
  const base = path.basename(normalizedPath);
  if (base === "package.json" || normalizedPath === "lefthook.yml") {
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

    if (ESLINT_CONFIG_NAMES.has(normalized)) {
      problems.push(...findRelaxedRuleOverrides(rootDir, relativeFile));
    }

    const extension = path.extname(normalized);
    if (SOURCE_EXTENSIONS.has(extension)) {
      problems.push(...findInlineDirectives(rootDir, relativeFile));
    }
  }

  return { ok: problems.length === 0, problems };
}
