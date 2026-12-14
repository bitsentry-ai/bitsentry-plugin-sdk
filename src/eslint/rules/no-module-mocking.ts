/* License: Adapted from dmmulroy/anti-slop no-module-mocking (MIT, Copyright (c) 2026 Dillon Mulroy). */
import type { Rule, Scope, SourceCode } from "eslint";
import { hasNodeType, isAstRecord, isSourceLocation } from "./ast-guards.js";

const TYPE_DEFINITION_KINDS = new Set<string>(["Type"]);
const MODULE_MOCK_METHODS = new Set([
  "doMock",
  "mock",
  "setMock",
  "unstable_mockModule",
]);

function resolveVariable(
  sourceCode: SourceCode,
  identifier: Rule.Node,
  name: string,
): Scope.Variable | undefined {
  let scope: Scope.Scope | null = sourceCode.getScope(identifier);
  while (scope !== null) {
    const variable = scope.set.get(name);
    if (variable !== undefined) {
      return variable;
    }
    scope = scope.upper;
  }
  return undefined;
}

function importedName(node: Scope.Definition["node"]): string | undefined {
  if (!hasNodeType(node, "ImportSpecifier") || !isAstRecord(node.imported)) {
    return undefined;
  }
  if (
    node.imported.type === "Identifier" &&
    typeof node.imported.name === "string"
  ) {
    return node.imported.name;
  }
  if (typeof node.imported.value === "string") {
    return node.imported.value;
  }
  return undefined;
}

function isTypeOnly(definition: Scope.Definition): boolean {
  if (TYPE_DEFINITION_KINDS.has(definition.type)) {
    return true;
  }
  if (definition.type !== "ImportBinding") {
    return false;
  }
  let parentRecord: Record<string, unknown> | undefined;
  if (isAstRecord(definition.parent)) {
    parentRecord = definition.parent;
  }
  let nodeRecord: Record<string, unknown> | undefined;
  if (isAstRecord(definition.node)) {
    nodeRecord = definition.node;
  }
  return (
    parentRecord?.importKind === "type" || nodeRecord?.importKind === "type"
  );
}

function isTestFrameworkImport(definition: Scope.Definition): boolean {
  if (
    definition.type !== "ImportBinding" ||
    !hasNodeType(definition.parent, "ImportDeclaration") ||
    !isAstRecord(definition.parent.source)
  ) {
    return false;
  }
  const source = definition.parent.source.value;
  const name = importedName(definition.node);
  return (
    (source === "vitest" && name === "vi") ||
    (source === "@jest/globals" && name === "jest")
  );
}

function isTestFrameworkObject(
  sourceCode: SourceCode,
  expression: unknown,
  fallbackNode: Rule.Node,
): boolean {
  if (
    !hasNodeType(expression, "Identifier") ||
    typeof expression.name !== "string"
  ) {
    return false;
  }
  const variable = resolveVariable(sourceCode, fallbackNode, expression.name);
  const valueDefinitions =
    variable?.defs.filter((definition) => !isTypeOnly(definition)) ?? [];
  if (valueDefinitions.length === 0) {
    return expression.name === "vi" || expression.name === "jest";
  }
  return valueDefinitions.some((definition) =>
    isTestFrameworkImport(definition),
  );
}

function extractMemberMethod(
  callee: Record<string, unknown>,
): string | undefined {
  if (callee.computed === true) {
    if (
      hasNodeType(callee.property, "Literal") &&
      typeof callee.property.value === "string"
    ) {
      return callee.property.value;
    }
    return undefined;
  }
  if (
    hasNodeType(callee.property, "Identifier") &&
    typeof callee.property.name === "string"
  ) {
    return callee.property.name;
  }
  return undefined;
}

function isModuleMockCall(
  sourceCode: SourceCode,
  callee: unknown,
  callNode: Rule.Node,
): boolean {
  if (!hasNodeType(callee, "MemberExpression")) {
    return false;
  }
  if (!isTestFrameworkObject(sourceCode, callee.object, callNode)) {
    return false;
  }
  const method = extractMemberMethod(callee);
  return method !== undefined && MODULE_MOCK_METHODS.has(method);
}

/** Disallows Vitest and Jest module mocking in favor of injected dependencies and small fakes. */
export const noModuleMockingRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow Vitest and Jest module mocking" },
    schema: [],
    messages: {
      moduleMock:
        "Module mocking (`vi.mock`, `jest.mock`, `doMock`, `unstable_mockModule`) swaps out a whole module, so the test checks wiring instead of behavior. Pass the dependency in and give the test a small fake, or test through the real entry point. `vi.fn`, `vi.spyOn`, `jest.fn` and `jest.spyOn` are still fine.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          !isModuleMockCall(context.sourceCode, node.callee, node) ||
          !isSourceLocation(node.loc)
        ) {
          return;
        }
        context.report({ loc: node.loc, messageId: "moduleMock" });
      },
    };
  },
};
