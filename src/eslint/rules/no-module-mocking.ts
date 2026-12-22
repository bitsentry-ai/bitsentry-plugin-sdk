/* License: Adapted from dmmulroy/anti-slop no-module-mocking (MIT, Copyright (c) 2026 Dillon Mulroy). */
import type { Rule, Scope, SourceCode } from "eslint";
import {
  hasNodeType,
  identifierName,
  importedSpecifierName,
  isAstRecord,
  isSourceLocation,
  stringLiteralValue,
} from "./ast-guards.js";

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
  for (
    let scope: Scope.Scope | null = sourceCode.getScope(identifier);
    scope !== null;
    scope = scope.upper
  ) {
    const variable = scope.set.get(name);
    if (variable !== undefined) {
      return variable;
    }
  }
  return undefined;
}

function isTypeOnly(definition: Scope.Definition): boolean {
  const defType: string = definition.type;
  if (defType === "Type") {
    return true;
  }
  return (
    definition.type === "ImportBinding" &&
    ((isAstRecord(definition.parent) &&
      definition.parent.importKind === "type") ||
      (isAstRecord(definition.node) && definition.node.importKind === "type"))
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
  const name = importedSpecifierName(definition.node);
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
  const name = identifierName(expression);
  if (name === undefined) {
    return false;
  }
  const variable = resolveVariable(sourceCode, fallbackNode, name);
  const valueDefs =
    variable?.defs.filter((definition) => !isTypeOnly(definition)) ?? [];
  if (valueDefs.length === 0) {
    return name === "vi" || name === "jest";
  }
  return valueDefs.some(isTestFrameworkImport);
}

function isModuleMockCall(
  sourceCode: SourceCode,
  callee: unknown,
  callNode: Rule.Node,
): boolean {
  if (
    !hasNodeType(callee, "MemberExpression") ||
    !isTestFrameworkObject(sourceCode, callee.object, callNode)
  ) {
    return false;
  }
  const getter = callee.computed === true ? stringLiteralValue : identifierName;
  const method = getter(callee.property);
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
