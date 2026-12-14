import js from "@eslint/js";
import vitest from "@vitest/eslint-plugin";
import type { ESLint, Linter } from "eslint";
import { defineConfig } from "eslint/config";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import globals from "globals";
import tseslint from "typescript-eslint";
import { noCommentsRule } from "./rules/no-comments.js";
import { noExportedFunctionExpressionsRule } from "./rules/no-exported-function-expressions.js";
import { noExportedStringUnionsRule } from "./rules/no-exported-string-unions.js";
import { noModuleMockingRule } from "./rules/no-module-mocking.js";
import { noMultilineTernaryRule } from "./rules/no-multiline-ternary.js";
import { noUncheckedCastRule } from "./rules/no-unchecked-cast.js";
import { staticLogMessageRule } from "./rules/static-log-message.js";

/** Custom BitSentry ESLint plugin containing local correctness and readability rules. */
export const pluginEslintRules: ESLint.Plugin = {
  meta: { name: "local" },
  rules: {
    "no-comments": noCommentsRule,
    "no-unchecked-cast": noUncheckedCastRule,
    "no-multiline-ternary": noMultilineTernaryRule,
    "no-exported-function-expressions": noExportedFunctionExpressionsRule,
    "no-exported-string-unions": noExportedStringUnionsRule,
    "no-module-mocking": noModuleMockingRule,
    "static-log-message": staticLogMessageRule,
  },
};

const DEFAULT_IGNORES = [
  "**/dist/**",
  "**/node_modules/**",
  "**/coverage/**",
  "**/.turbo/**",
  "**/.cache/**",
  "**/*.d.ts",
];

const DEFAULT_FILES = ["src/**/*.{ts,mts,cts}"];

const DEFAULT_TEST_FILES = [
  "**/*.{spec,test}.{ts,mts,cts}",
  "**/{test,tests,__tests__}/**/*.{ts,mts,cts}",
];

const FORBIDDEN_BROAD_IGNORES = new Set([
  "*",
  "**",
  "**/*",
  "**/*.ts",
  "src",
  "src/**",
  "src/**/*",
  "src/**/*.ts",
]);

const CORRECTNESS_RULES: Linter.RulesRecord = {
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-var": "error",
  "array-callback-return": "error",
  "default-case-last": "error",
  "no-constructor-return": "error",
  "no-empty": "error",
  "no-self-compare": "error",
  "no-sequences": "error",
  "no-throw-literal": "error",
  "no-unmodified-loop-condition": "error",
  "no-unreachable-loop": "error",
  "no-useless-assignment": "error",
  "no-useless-catch": "error",
  "preserve-caught-error": "error",
  "prefer-promise-reject-errors": "error",
  radix: "error",
  "require-yield": "error",
  "no-unused-vars": "off",
  "@typescript-eslint/ban-ts-comment": [
    "error",
    {
      "ts-expect-error": true,
      "ts-ignore": true,
      "ts-nocheck": true,
    },
  ],
  "@typescript-eslint/no-explicit-any": [
    "error",
    {
      fixToUnknown: true,
      ignoreRestArgs: false,
    },
  ],
  "@typescript-eslint/no-loop-func": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
  "@typescript-eslint/no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      caughtErrors: "none",
      destructuredArrayIgnorePattern: "^_",
      ignoreRestSiblings: true,
      varsIgnorePattern: "^_",
    },
  ],
  "unicorn/error-message": "error",
  "unicorn/no-instanceof-array": "error",
  "unicorn/prefer-number-properties": "error",
  "unicorn/throw-new-error": "error",
  "local/no-comments": "error",
  "local/no-unchecked-cast": "error",
  "local/no-module-mocking": "error",
  "local/static-log-message": "error",
};

const READABILITY_RULES: Linter.RulesRecord = {
  "local/no-multiline-ternary": "error",
  "local/no-exported-function-expressions": "error",
  "local/no-exported-string-unions": "error",
  "no-case-declarations": "error",
  "no-else-return": "error",
  "no-implicit-coercion": "error",
  "no-lonely-if": "error",
  "no-return-assign": "error",
  "no-unneeded-ternary": "error",
  "no-useless-computed-key": "error",
  "no-useless-concat": "error",
  "no-useless-escape": "error",
  "no-useless-rename": "error",
  "no-useless-return": "error",
  "object-shorthand": "error",
  "prefer-arrow-callback": ["error", { allowNamedFunctions: true }],
  "prefer-const": "error",
  "prefer-exponentiation-operator": "error",
  "prefer-object-spread": "error",
  "@typescript-eslint/consistent-generic-constructors": "error",
  "@typescript-eslint/default-param-last": "error",
  "@typescript-eslint/no-confusing-non-null-assertion": "error",
  "@typescript-eslint/no-empty-object-type": "error",
  "@typescript-eslint/no-inferrable-types": "error",
  "@typescript-eslint/no-useless-empty-export": "error",
  "@typescript-eslint/prefer-for-of": "error",
  "@typescript-eslint/prefer-function-type": "error",
  "sonarjs/cognitive-complexity": ["error", 15],
  "sonarjs/no-nested-conditional": "error",
  "unicorn/no-unnecessary-boolean-comparison": "error",
  "unicorn/no-unreadable-iife": "error",
  "unicorn/no-useless-boolean-cast": "error",
  "unicorn/no-useless-fallback-in-spread": "error",
  "unicorn/no-useless-promise-resolve-reject": "error",
  "unicorn/no-useless-switch-case": "error",
  "unicorn/no-zero-fractions": "error",
  "unicorn/prefer-array-find": "error",
  "unicorn/prefer-array-flat": "error",
  "unicorn/prefer-array-flat-map": "error",
  "unicorn/prefer-array-index-of": "error",
  "unicorn/prefer-array-some": "error",
  "unicorn/prefer-date-now": "error",
  "unicorn/prefer-default-parameters": "error",
  "unicorn/prefer-else-if": "error",
  "unicorn/prefer-includes": "error",
  "unicorn/prefer-logical-operator-over-ternary": "error",
  "unicorn/prefer-optional-catch-binding": "error",
  "unicorn/prefer-regexp-test": "error",
  "unicorn/prefer-single-call": "error",
  "unicorn/prefer-string-slice": "error",
  "unicorn/prefer-string-starts-ends-with": "error",
};

const VITEST_RULES: Linter.RulesRecord = {
  "vitest/expect-expect": [
    "error",
    {
      assertFunctionNames: [
        "expect",
        "expectTypeOf",
        "assert",
        "assertEqual",
        "assertDeepEqual",
      ],
    },
  ],
  "vitest/no-conditional-expect": "error",
  "vitest/no-disabled-tests": "error",
  "vitest/no-focused-tests": "error",
  "vitest/valid-describe-callback": "error",
  "vitest/valid-expect": ["error", { maxArgs: 2 }],
  "vitest/warn-todo": "error",
};

/** Options for createPluginEslintConfig. */
export type CreatePluginEslintConfigOptions = {
  /** Directory containing the plugin's tsconfig.json (typically import.meta.dirname). */
  tsconfigRootDir: string;
  /** Glob patterns for TypeScript files to lint (defaults to ["src/**\/*.{ts,mts,cts}"]). */
  files?: string[];
  /** Glob patterns for Vitest test files. */
  testFiles?: string[];
  /** Additional ignore globs appended to the standard ignore list. */
  ignores?: string[];
  /** Extra ESLint rules merged onto the TypeScript config block (must all be "error" / 2). */
  extraRules?: Linter.RulesRecord;
};

function isRelaxedRuleEntry(entry: Linter.RuleEntry | undefined): boolean {
  if (entry === undefined) {
    return false;
  }
  let severity: unknown = entry;
  if (Array.isArray(entry)) {
    severity = entry.at(0);
  }
  return (
    severity === "off" ||
    severity === "warn" ||
    severity === 0 ||
    severity === 1
  );
}

function assertStrictOptions(options: CreatePluginEslintConfigOptions): void {
  if (options.ignores !== undefined) {
    for (const pattern of options.ignores) {
      const normalized = pattern.trim().replace(/^\.\//, "");
      if (FORBIDDEN_BROAD_IGNORES.has(normalized)) {
        throw new Error(
          `Broad ignore pattern "${pattern}" is not allowed in createPluginEslintConfig.`,
        );
      }
    }
  }
  if (options.extraRules !== undefined) {
    for (const [ruleName, entry] of Object.entries(options.extraRules)) {
      if (isRelaxedRuleEntry(entry)) {
        throw new Error(
          `Relaxing ESLint rule "${ruleName}" in extraRules is not allowed; all rules must remain errors.`,
        );
      }
    }
  }
}

/**
 * Builds the shared BitSentry plugin flat ESLint configuration: strict
 * type-checked TypeScript rules, sonarjs complexity guardrails, unicorn rules,
 * Vitest rules, and BitSentry custom rules with noInlineConfig and
 * reportUnusedDisableDirectives enabled.
 */
export function createPluginEslintConfig(
  options: CreatePluginEslintConfigOptions,
): Linter.Config[] {
  assertStrictOptions(options);
  const files = options.files ?? DEFAULT_FILES;
  const testFiles = options.testFiles ?? DEFAULT_TEST_FILES;
  const typedFiles = [...new Set([...files, ...testFiles])];
  const ignores = [...DEFAULT_IGNORES, ...(options.ignores ?? [])];

  return defineConfig(
    { ignores },
    {
      linterOptions: {
        noInlineConfig: true,
        reportUnusedDisableDirectives: "error",
      },
    },
    {
      extends: [js.configs.recommended, ...tseslint.configs.strictTypeChecked],
      files: typedFiles,
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        globals: {
          ...globals.node,
        },
        parserOptions: {
          projectService: true,
          tsconfigRootDir: options.tsconfigRootDir,
        },
      },
      plugins: {
        local: pluginEslintRules,
        sonarjs,
        unicorn,
      },
      rules: {
        ...CORRECTNESS_RULES,
        ...READABILITY_RULES,
        ...options.extraRules,
      },
    },
    {
      files: testFiles,
      plugins: { vitest },
      rules: {
        ...VITEST_RULES,
        "@typescript-eslint/no-non-null-assertion": "off",
      },
    },
  );
}

export {
  checkLintEscapes,
  type LintEscapeCheckResult,
} from "./check-lint-escapes.js";
export { noCommentsRule } from "./rules/no-comments.js";
export { noExportedFunctionExpressionsRule } from "./rules/no-exported-function-expressions.js";
export { noExportedStringUnionsRule } from "./rules/no-exported-string-unions.js";
export { noModuleMockingRule } from "./rules/no-module-mocking.js";
export { noMultilineTernaryRule } from "./rules/no-multiline-ternary.js";
export { noUncheckedCastRule } from "./rules/no-unchecked-cast.js";
export { staticLogMessageRule } from "./rules/static-log-message.js";
