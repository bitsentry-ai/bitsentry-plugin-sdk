import type { Rule, SourceCode } from "eslint";
import { isAstRecord, isRange } from "./ast-guards.js";

type SourceComment = ReturnType<SourceCode["getAllComments"]>[number];

const DIRECTIVE_PATTERNS = [
  /^eslint(?:-disable|-enable|-disable-line|-disable-next-line)?\b/,
  /^(?:global|globals|exported)\s/,
  /^[#@] sourceMappingURL=/,
  /^@ts-/,
  /^(?:prettier-ignore|istanbul ignore|c8 ignore|v8 ignore)\b/,
  /^[@#]__(?:PURE|NO_SIDE_EFFECTS)__/,
  /^(?:@vite-ignore\b|webpack[A-Z]|@jsx)/,
  /^@(?:vitest|jest)-environment\b/,
  /^i18n-ignore-(?:file|line|next-line)\b/,
];

const LICENSE_PATTERN = /copyright|license|spdx-license-identifier/i;

const EXPORT_DECLARATION_TYPES = new Set([
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
]);

const PUBLIC_MEMBER_TYPES = new Set([
  "MethodDefinition",
  "PropertyDefinition",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
  "TSEnumMember",
  "TSMethodSignature",
  "TSPropertySignature",
]);

function isDirective(comment: SourceComment): boolean {
  const commentType: string = comment.type;
  if (commentType === "Shebang") {
    return true;
  }
  if (
    comment.type === "Line" &&
    /^\/\s*<(?:reference|amd-module|amd-dependency)\b/.test(comment.value)
  ) {
    return true;
  }
  const text = comment.value.replace(/^[\s*]*/, "");
  return DIRECTIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function isLicenseHeader(
  comment: SourceComment,
  sourceCode: SourceCode,
): boolean {
  const firstToken = sourceCode.ast.tokens.at(0);
  const beforeCode =
    firstToken === undefined ||
    (comment.range?.[1] ?? 0) <= firstToken.range[0];
  return beforeCode && LICENSE_PATTERN.test(comment.value);
}

function outermostNodeStartingAt(
  sourceCode: SourceCode,
  index: number,
): Record<string, unknown> | undefined {
  const initial: unknown = sourceCode.getNodeByRangeIndex(index);
  if (!isAstRecord(initial)) {
    return undefined;
  }
  let current: Record<string, unknown> = initial;
  while (
    isAstRecord(current.parent) &&
    isRange(current.parent.range) &&
    current.parent.range[0] === index &&
    current.parent.type !== "Program"
  ) {
    current = current.parent;
  }
  return current;
}

function hasExportedAncestor(node: Record<string, unknown>): boolean {
  let current: unknown = node;
  while (isAstRecord(current)) {
    if (
      typeof current.type === "string" &&
      EXPORT_DECLARATION_TYPES.has(current.type)
    ) {
      return true;
    }
    if (
      isAstRecord(current.parent) &&
      typeof current.parent.type === "string" &&
      current.parent.type.includes("Function") &&
      current.parent.body === current
    ) {
      return false;
    }
    current = current.parent;
  }
  return false;
}

function isPublicMember(node: Record<string, unknown>): boolean {
  if (typeof node.type !== "string" || !PUBLIC_MEMBER_TYPES.has(node.type)) {
    return false;
  }
  if (node.accessibility === "private" || node.accessibility === "protected") {
    return false;
  }
  if (isAstRecord(node.key) && node.key.type === "PrivateIdentifier") {
    return false;
  }
  return true;
}

function startsExportedDecoratorAt(
  sourceCode: SourceCode,
  tokenStart: number,
): boolean {
  for (const statement of sourceCode.ast.body) {
    if (!isAstRecord(statement) || !isAstRecord(statement.declaration)) {
      continue;
    }
    const { decorators } = statement.declaration;
    if (!Array.isArray(decorators) || decorators.length === 0) {
      continue;
    }
    const first: unknown = decorators[0];
    if (
      isAstRecord(first) &&
      isRange(first.range) &&
      first.range[0] === tokenStart
    ) {
      return true;
    }
  }
  return false;
}

function isPublicApiDoc(
  comment: SourceComment,
  sourceCode: SourceCode,
): boolean {
  if (comment.type !== "Block" || !comment.value.startsWith("*")) {
    return false;
  }
  const nextToken = sourceCode.getTokenAfter(comment, {
    includeComments: false,
  });
  if (nextToken === null) {
    return false;
  }
  if (startsExportedDecoratorAt(sourceCode, nextToken.range[0])) {
    return true;
  }
  const node = outermostNodeStartingAt(sourceCode, nextToken.range[0]);
  if (node === undefined) {
    return false;
  }
  if (
    typeof node.type === "string" &&
    EXPORT_DECLARATION_TYPES.has(node.type)
  ) {
    return true;
  }
  return isPublicMember(node) && hasExportedAncestor(node);
}

/** Disallows comments except tool directives, license headers, and JSDoc on exported APIs. */
export const noCommentsRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow comments except directives, license headers, and JSDoc on exported APIs",
    },
    schema: [],
    messages: {
      noComment:
        "Comments are not allowed: they drift from the code and agents trust them. Encode the intent instead: rename the identifier, extract a well-named function or constant, tighten the types, add a test, or add a lint rule. Allowed: tool directives, license headers, and /** JSDoc */ on exported APIs.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          if (
            comment.loc === undefined ||
            comment.loc === null ||
            isDirective(comment) ||
            isLicenseHeader(comment, sourceCode) ||
            isPublicApiDoc(comment, sourceCode)
          ) {
            continue;
          }
          context.report({ loc: comment.loc, messageId: "noComment" });
        }
      },
    };
  },
};
