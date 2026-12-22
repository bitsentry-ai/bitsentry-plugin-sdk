import type { Rule } from "eslint";
import {
  hasNodeType,
  isSourceLocation,
  stringLiteralValue,
} from "./ast-guards.js";

function isStringLiteralType(node: unknown): boolean {
  if (hasNodeType(node, "TSUnionType") && Array.isArray(node.types)) {
    return node.types.every(isStringLiteralType);
  }
  return (
    hasNodeType(node, "TSLiteralType") &&
    stringLiteralValue(node.literal) !== undefined
  );
}

/** Requires exported string union aliases to derive their values from a Zod enum schema. */
export const noExportedStringUnionsRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow exported aliases made only from string literals",
    },
    schema: [],
    messages: {
      stringUnion:
        '`{{name}}` spells its values as a string union, so every caller retypes the strings. Define the values once with Zod (`export const fooSchema = z.enum(["a", "b"])`), derive the type (`export type Foo = z.infer<typeof fooSchema>`) and refer to values as `fooSchema.enum.a`. Do not use a TypeScript `enum`.',
    },
  },
  create(context) {
    return {
      ExportNamedDeclaration(node: unknown) {
        if (!hasNodeType(node, "ExportNamedDeclaration")) {
          return;
        }
        const alias = node.declaration;
        if (!hasNodeType(alias, "TSTypeAliasDeclaration")) {
          return;
        }
        const annotation = alias.typeAnnotation;
        if (
          !hasNodeType(alias.id, "Identifier") ||
          typeof alias.id.name !== "string" ||
          !isSourceLocation(alias.id.loc) ||
          !hasNodeType(annotation, "TSUnionType") ||
          !Array.isArray(annotation.types) ||
          annotation.types.length < 2 ||
          !annotation.types.every(isStringLiteralType)
        ) {
          return;
        }
        context.report({
          loc: alias.id.loc,
          messageId: "stringUnion",
          data: { name: alias.id.name },
        });
      },
    };
  },
};
