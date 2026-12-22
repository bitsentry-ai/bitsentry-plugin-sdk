import type { Rule } from "eslint";
import { hasNodeType, isAstRecord, isSourceLocation } from "./ast-guards.js";

/** Requires directly exported function values to use function declarations. */
export const noExportedFunctionExpressionsRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Require exported functions to use function declarations",
    },
    schema: [],
    messages: {
      declaration:
        "Write exported functions as declarations: `export function {{name}}(...) { ... }` instead of `export const {{name}} = ...`. Keep the same parameters, return type and async.",
    },
  },
  create(context) {
    return {
      ExportNamedDeclaration(node: unknown) {
        if (!hasNodeType(node, "ExportNamedDeclaration")) {
          return;
        }
        const { declaration } = node;
        if (
          !hasNodeType(declaration, "VariableDeclaration") ||
          declaration.kind !== "const" ||
          !Array.isArray(declaration.declarations)
        ) {
          return;
        }
        for (const declarator of declaration.declarations) {
          if (!isAstRecord(declarator)) {
            continue;
          }
          const { id, init } = declarator;
          const isFn =
            hasNodeType(init, "ArrowFunctionExpression") ||
            hasNodeType(init, "FunctionExpression");
          if (
            !hasNodeType(id, "Identifier") ||
            typeof id.name !== "string" ||
            id.typeAnnotation !== undefined ||
            !isFn ||
            !isSourceLocation(id.loc)
          ) {
            continue;
          }
          context.report({
            loc: id.loc,
            messageId: "declaration",
            data: { name: id.name },
          });
        }
      },
    };
  },
};
