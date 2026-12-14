import type { Rule } from "eslint";
import { hasNodeType, isAstRecord, isSourceLocation } from "./ast-guards.js";

const LOG_METHODS = new Set([
  "log",
  "error",
  "warn",
  "debug",
  "verbose",
  "fatal",
  "info",
  "silly",
]);

function importedSpecifierName(
  specifier: Record<string, unknown>,
): string | undefined {
  if (!isAstRecord(specifier.imported)) {
    return undefined;
  }
  if (
    specifier.imported.type === "Identifier" &&
    typeof specifier.imported.name === "string"
  ) {
    return specifier.imported.name;
  }
  if (typeof specifier.imported.value === "string") {
    return specifier.imported.value;
  }
  return undefined;
}

function localSpecifierName(
  specifier: Record<string, unknown>,
): string | undefined {
  if (
    isAstRecord(specifier.local) &&
    typeof specifier.local.name === "string"
  ) {
    return specifier.local.name;
  }
  return undefined;
}

function addNestLoggerImports(
  statement: Record<string, unknown>,
  importedNames: Set<string>,
): boolean {
  if (
    !isAstRecord(statement.source) ||
    statement.source.value !== "@nestjs/common" ||
    !Array.isArray(statement.specifiers)
  ) {
    return false;
  }
  let found = false;
  for (const specifier of statement.specifiers) {
    if (
      !hasNodeType(specifier, "ImportSpecifier") ||
      importedSpecifierName(specifier) !== "Logger"
    ) {
      continue;
    }
    const local = localSpecifierName(specifier);
    if (local !== undefined) {
      importedNames.add(local);
      found = true;
    }
  }
  return found;
}

function addElectronLogImports(
  statement: Record<string, unknown>,
  importedNames: Set<string>,
): boolean {
  if (
    !isAstRecord(statement.source) ||
    typeof statement.source.value !== "string" ||
    !Array.isArray(statement.specifiers)
  ) {
    return false;
  }
  const source = statement.source.value;
  if (source !== "electron-log" && !source.startsWith("electron-log/")) {
    return false;
  }
  for (const specifier of statement.specifiers) {
    if (!isAstRecord(specifier)) {
      continue;
    }
    const local = localSpecifierName(specifier);
    if (local !== undefined) {
      importedNames.add(local);
    }
  }
  return true;
}

function hasLoggingImports(
  program: Record<string, unknown>,
  importedNames: Set<string>,
): boolean {
  if (!Array.isArray(program.body)) {
    return false;
  }
  let found = false;
  for (const statement of program.body) {
    if (!hasNodeType(statement, "ImportDeclaration")) {
      continue;
    }
    if (addNestLoggerImports(statement, importedNames)) {
      found = true;
    }
    if (addElectronLogImports(statement, importedNames)) {
      found = true;
    }
  }
  return found;
}

function memberName(member: Record<string, unknown>): string | undefined {
  if (
    member.computed === true ||
    !hasNodeType(member.property, "Identifier") ||
    typeof member.property.name !== "string"
  ) {
    return undefined;
  }
  return member.property.name;
}

function isLoggerName(
  name: string,
  importedNames: ReadonlySet<string>,
): boolean {
  return (
    importedNames.has(name) ||
    name === "logger" ||
    name === "log" ||
    name.endsWith("Logger")
  );
}

function isLoggerObject(
  node: unknown,
  importedNames: ReadonlySet<string>,
): boolean {
  if (!isAstRecord(node)) {
    return false;
  }
  if (node.type === "TSNonNullExpression") {
    return isLoggerObject(node.expression, importedNames);
  }
  if (node.type === "NewExpression") {
    return (
      hasNodeType(node.callee, "Identifier") &&
      typeof node.callee.name === "string" &&
      importedNames.has(node.callee.name)
    );
  }
  if (node.type === "Identifier" && typeof node.name === "string") {
    return isLoggerName(node.name, importedNames);
  }
  if (node.type === "MemberExpression") {
    const name = memberName(node);
    return name !== undefined && isLoggerName(name, importedNames);
  }
  if (
    node.type !== "CallExpression" ||
    !hasNodeType(node.callee, "MemberExpression")
  ) {
    return false;
  }
  return (
    memberName(node.callee) === "scope" &&
    isLoggerObject(node.callee.object, importedNames)
  );
}

function isLoggingCall(
  node: Record<string, unknown>,
  importedNames: ReadonlySet<string>,
): boolean {
  if (!hasNodeType(node.callee, "MemberExpression")) {
    return false;
  }
  const method = memberName(node.callee);
  return (
    method !== undefined &&
    LOG_METHODS.has(method) &&
    isLoggerObject(node.callee.object, importedNames)
  );
}

function isStaticStringConcatenation(node: unknown): boolean {
  if (hasNodeType(node, "Literal")) {
    return typeof node.value === "string";
  }
  if (hasNodeType(node, "TemplateLiteral") && Array.isArray(node.expressions)) {
    return node.expressions.length === 0;
  }
  if (!hasNodeType(node, "BinaryExpression") || node.operator !== "+") {
    return false;
  }
  return (
    isStaticStringConcatenation(node.left) &&
    isStaticStringConcatenation(node.right)
  );
}

function messageProperty(argument: Record<string, unknown>): unknown {
  if (!Array.isArray(argument.properties)) {
    return undefined;
  }
  for (const property of argument.properties) {
    if (
      hasNodeType(property, "Property") &&
      hasNodeType(property.key, "Identifier") &&
      property.key.name === "message"
    ) {
      return property.value;
    }
  }
  return undefined;
}

function hasDynamicMessage(argument: unknown): boolean {
  if (!isAstRecord(argument)) {
    return false;
  }
  if (argument.type === "ObjectExpression") {
    return hasDynamicMessage(messageProperty(argument));
  }
  if (
    argument.type === "TemplateLiteral" &&
    Array.isArray(argument.expressions)
  ) {
    return argument.expressions.length > 0;
  }
  if (argument.type !== "BinaryExpression" || argument.operator !== "+") {
    return false;
  }
  return !isStaticStringConcatenation(argument);
}

/** Requires fixed log messages and separate data arguments for NestJS and electron-log calls. */
export const staticLogMessageRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require fixed log messages with data passed separately",
    },
    schema: [],
    messages: {
      dynamicMessage:
        'Log messages must be a fixed string so logs can be searched and grouped. Pass structured context separately, for example `log.warn("Action failed", { pluginId, status })`.',
    },
  },
  create(context) {
    const importedNames = new Set<string>();
    let enabled = false;
    return {
      Program(node: unknown) {
        if (!hasNodeType(node, "Program")) {
          return;
        }
        enabled = hasLoggingImports(node, importedNames);
      },
      CallExpression(node: unknown) {
        if (
          !enabled ||
          !hasNodeType(node, "CallExpression") ||
          !Array.isArray(node.arguments) ||
          !isLoggingCall(node, importedNames)
        ) {
          return;
        }
        const firstArg: unknown = node.arguments[0];
        if (!hasDynamicMessage(firstArg)) {
          return;
        }
        if (isAstRecord(firstArg) && isSourceLocation(firstArg.loc)) {
          context.report({ loc: firstArg.loc, messageId: "dynamicMessage" });
        }
      },
    };
  },
};
