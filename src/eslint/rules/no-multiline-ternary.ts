import type { Rule } from "eslint";
import { hasNodeType, isSourceLocation } from "./ast-guards.js";

/** Requires conditional (ternary) expressions to stay on a single line. */
export const noMultilineTernaryRule: Rule.RuleModule = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow ternaries that span multiple lines" },
    schema: [],
    messages: {
      multiline:
        "This ternary spans several lines, which is too long to read at a glance. Use an `if` with an early return, or name the two values first and keep the ternary on one line.",
    },
  },
  create(context) {
    return {
      ConditionalExpression(node: unknown) {
        if (!hasNodeType(node, "ConditionalExpression")) {
          return;
        }
        if (!isSourceLocation(node.loc)) {
          return;
        }
        if (node.loc.start.line === node.loc.end.line) {
          return;
        }
        context.report({ loc: node.loc, messageId: "multiline" });
      },
    };
  },
};
