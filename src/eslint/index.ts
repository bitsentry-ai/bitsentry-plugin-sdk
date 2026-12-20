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

function errorRules(names: string): Linter.RulesRecord {
  return Object.fromEntries(
    names
      .trim()
      .split(/\s+/)
      .map((name): [string, Linter.RuleEntry] => [name, "error"]),
  );
}

const CORRECTNESS_RULES: Linter.RulesRecord = {
  ...errorRules(`
    no-var array-callback-return default-case-last no-constructor-return
    no-empty no-self-compare no-sequences no-throw-literal
    no-unmodified-loop-condition no-unreachable-loop no-useless-assignment
    no-useless-catch preserve-caught-error prefer-promise-reject-errors
    radix require-yield @typescript-eslint/no-loop-func
    @typescript-eslint/no-non-null-assertion unicorn/error-message
    unicorn/no-instanceof-array unicorn/prefer-number-properties
    unicorn/throw-new-error local/no-comments local/no-unchecked-cast
    local/no-module-mocking local/static-log-message
  `),
  eqeqeq: ["error", "always", { null: "ignore" }],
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
};

const READABILITY_RULES: Linter.RulesRecord = {
  ...errorRules(`
    local/no-multiline-ternary local/no-exported-function-expressions
    local/no-exported-string-unions no-case-declarations no-else-return
    no-implicit-coercion no-lonely-if no-return-assign no-unneeded-ternary
    no-useless-computed-key no-useless-concat no-useless-escape
    no-useless-rename no-useless-return object-shorthand prefer-const
    prefer-exponentiation-operator prefer-object-spread
    @typescript-eslint/consistent-generic-constructors
    @typescript-eslint/default-param-last
    @typescript-eslint/no-confusing-non-null-assertion
    @typescript-eslint/no-empty-object-type
    @typescript-eslint/no-inferrable-types
    @typescript-eslint/no-useless-empty-export
    @typescript-eslint/prefer-for-of @typescript-eslint/prefer-function-type
    sonarjs/no-nested-conditional unicorn/no-unnecessary-boolean-comparison
    unicorn/no-unreadable-iife unicorn/no-useless-boolean-cast
    unicorn/no-useless-fallback-in-spread
    unicorn/no-useless-promise-resolve-reject unicorn/no-useless-switch-case
    unicorn/no-zero-fractions unicorn/prefer-array-find
    unicorn/prefer-array-flat unicorn/prefer-array-flat-map
    unicorn/prefer-array-index-of unicorn/prefer-array-some
    unicorn/prefer-date-now unicorn/prefer-default-parameters
    unicorn/prefer-else-if unicorn/prefer-includes
    unicorn/prefer-logical-operator-over-ternary
    unicorn/prefer-optional-catch-binding unicorn/prefer-regexp-test
    unicorn/prefer-single-call unicorn/prefer-string-slice
    unicorn/prefer-string-starts-ends-with
  `),
  "prefer-arrow-callback": ["error", { allowNamedFunctions: true }],
  "sonarjs/cognitive-complexity": ["error", 15],
};

const VITEST_RULES: Linter.RulesRecord = {
  ...errorRules(`
    vitest/no-conditional-expect vitest/no-disabled-tests
    vitest/no-focused-tests vitest/valid-describe-callback vitest/warn-todo
  `),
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
  "vitest/valid-expect": ["error", { maxArgs: 2 }],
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
