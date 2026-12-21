import type { Rule } from "eslint";
import {
  hasNodeType,
  identifierName,
  importedSpecifierName,
  isAstRecord,
  isSourceLocation,
  stringLiteralValue,
} from "./ast-guards.js";

const LOG_METHODS = new Set(
  "log error warn debug verbose fatal info silly".split(" "),
);

function addLoggingImports(
  statement: Record<string, unknown>,
  importedNames: Set<string>,
): boolean {
  const source = stringLiteralValue(statement.source);
  if (source === undefined || !Array.isArray(statement.specifiers)) {
    return false;
  }
  const isElectronLog =
    source === "electron-log" || source.startsWith("electron-log/");
  if (!isElectronLog && source !== "@nestjs/common") {
    return false;
  }
  let found = isElectronLog;
  for (const specifier of statement.specifiers) {
    if (!isAstRecord(specifier)) {
      continue;
    }
    const local = identifierName(specifier.local);
    if (
      local === undefined ||
      (!isElectronLog && importedSpecifierName(specifier) !== "Logger")
    ) {
      continue;
    }
    importedNames.add(local);
    found = true;
  }
  return found;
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
    if (
      hasNodeType(statement, "ImportDeclaration") &&
      addLoggingImports(statement, importedNames)
    ) {
      found = true;
    }
  }
  return found;
}

function memberName(member: Record<string, unknown>): string | undefined {
  return member.computed === true ? undefined : identifierName(member.property);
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
    const calleeName = identifierName(node.callee);
    return calleeName !== undefined && importedNames.has(calleeName);
  }
  const ident = identifierName(node);
  if (ident !== undefined) {
    return isLoggerName(ident, importedNames);
  }
  if (node.type === "MemberExpression") {
    const name = memberName(node);
    return name !== undefined && isLoggerName(name, importedNames);
  }
  return (
    node.type === "CallExpression" &&
    hasNodeType(node.callee, "MemberExpression") &&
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
  if (stringLiteralValue(node) !== undefined) {
    return true;
  }
  if (hasNodeType(node, "TemplateLiteral") && Array.isArray(node.expressions)) {
    return node.expressions.length === 0;
  }
  return (
    hasNodeType(node, "BinaryExpression") &&
    node.operator === "+" &&
    isStaticStringConcatenation(node.left) &&
    isStaticStringConcatenation(node.right)
  );
}

function messageProperty(argument: Record<string, unknown>): unknown {
  if (!Array.isArray(argument.properties)) {
    return undefined;
  }
  const prop: unknown = argument.properties.find(
    (property) =>
      hasNodeType(property, "Property") &&
      identifierName(property.key) === "message",
  );
  return isAstRecord(prop) ? prop.value : undefined;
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
  return (
    argument.type === "BinaryExpression" &&
    argument.operator === "+" &&
    !isStaticStringConcatenation(argument)
  );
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
