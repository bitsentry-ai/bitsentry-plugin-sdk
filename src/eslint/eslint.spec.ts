import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import {
  checkLintEscapes,
  createPluginEslintConfig,
  pluginEslintRules,
} from "./index.js";

function lintRule(
  ruleName: string,
  code: string,
  filename = "example.ts",
): Linter.LintMessage[] {
  const linter = new Linter();
  return linter.verify(
    code,
    [
      {
        files: ["**/*.ts"],
        languageOptions: {
          ecmaVersion: 2022,
          sourceType: "module",
          parser: tseslint.parser,
        },
        plugins: { local: pluginEslintRules },
        rules: { [`local/${ruleName}`]: "error" },
      },
    ],
    filename,
  );
}

describe("@bitsentry/plugin-sdk/eslint custom rules", () => {
  it("enforces local/no-comments while permitting JSDoc on exported APIs and license headers", () => {
    const bad = lintRule(
      "no-comments",
      "const x = 1; // inline note\nexport { x };",
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/no-comments");

    const ok = lintRule(
      "no-comments",
      [
        "/* SPDX-License-Identifier: Apache-2.0 */",
        "/** Public API summary. */",
        "export function greet(): string { return 'hi'; }",
      ].join("\n"),
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces local/no-multiline-ternary", () => {
    const bad = lintRule(
      "no-multiline-ternary",
      "export const v = true\n  ? 1\n  : 2;\n",
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/no-multiline-ternary");

    const ok = lintRule(
      "no-multiline-ternary",
      "export const v = true ? 1 : 2;\n",
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces local/no-exported-function-expressions", () => {
    const bad = lintRule(
      "no-exported-function-expressions",
      "export const run = () => 1;\n",
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/no-exported-function-expressions");

    const ok = lintRule(
      "no-exported-function-expressions",
      "export function run(): number { return 1; }\n",
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces local/no-exported-string-unions", () => {
    const bad = lintRule(
      "no-exported-string-unions",
      'export type Mode = "fast" | "safe";\n',
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/no-exported-string-unions");

    const ok = lintRule(
      "no-exported-string-unions",
      'type InternalMode = "fast" | "safe";\nexport const x: InternalMode = "fast";\n',
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces local/no-module-mocking", () => {
    const bad = lintRule(
      "no-module-mocking",
      'import { vi } from "vitest";\nvi.mock("./dep");\n',
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/no-module-mocking");

    const ok = lintRule(
      "no-module-mocking",
      'import { vi } from "vitest";\nexport const fn = vi.fn();\n',
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces local/static-log-message for electron-log and NestJS Logger", () => {
    const bad = lintRule(
      "static-log-message",
      'import log from "electron-log";\nexport function run(id: string): void { log.warn(`failed ${id}`); }\n',
    );
    expect(bad).toHaveLength(1);
    expect(bad[0]?.ruleId).toBe("local/static-log-message");

    const ok = lintRule(
      "static-log-message",
      'import log from "electron-log";\nexport function run(id: string): void { log.warn("Action failed", { id }); }\n',
    );
    expect(ok).toHaveLength(0);
  });

  it("enforces type-aware local/no-unchecked-cast through createPluginEslintConfig", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "plugin-sdk-eslint-"));
    try {
      mkdirSync(path.join(tempDir, "src"), { recursive: true });
      writeFileSync(
        path.join(tempDir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "Node16",
            moduleResolution: "Node16",
            strict: true,
            noEmit: true,
          },
          include: ["src/**/*"],
        }),
        "utf8",
      );
      const badFile = path.join(tempDir, "src", "bad.ts");
      writeFileSync(
        badFile,
        "export function parse(raw: unknown): { id: string } {\n  return raw as { id: string };\n}\n",
        "utf8",
      );

      const eslint = new ESLint({
        cwd: tempDir,
        overrideConfigFile: true,
        overrideConfig: createPluginEslintConfig({ tsconfigRootDir: tempDir }),
      });
      const results = await eslint.lintFiles([badFile]);
      const ruleIds = (results.at(0)?.messages ?? []).map((msg) => msg.ruleId);
      expect(ruleIds).toContain("local/no-unchecked-cast");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects relaxed extraRules and broad ignores in createPluginEslintConfig", () => {
    expect(() =>
      createPluginEslintConfig({
        tsconfigRootDir: process.cwd(),
        extraRules: { "local/no-comments": "off" },
      }),
    ).toThrow("Relaxing ESLint rule");

    expect(() =>
      createPluginEslintConfig({
        tsconfigRootDir: process.cwd(),
        ignores: ["src/**"],
      }),
    ).toThrow("Broad ignore pattern");
  });
});

describe("@bitsentry/plugin-sdk checkLintEscapes", () => {
  it("detects inline directives, suppression files, suppression flags, and relaxed config rules including nested configs and indirection", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "plugin-sdk-escapes-"));
    try {
      mkdirSync(path.join(tempDir, "src"), { recursive: true });
      mkdirSync(path.join(tempDir, "packages", "sub"), { recursive: true });
      writeFileSync(path.join(tempDir, "eslint-suppressions.json"), "{}\n");
      writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({
          scripts: { lint: 'eslint . --rule \'{"local/no-comments":"off"}\'' },
        }),
      );
      const disableDirective = ["eslint", "disable-next-line"].join("-");
      writeFileSync(
        path.join(tempDir, "src", "bad.ts"),
        `// ${disableDirective} local/no-comments\nexport const x = 1;\n`,
      );
      writeFileSync(
        path.join(tempDir, "packages", "sub", "eslint.config.mjs"),
        [
          'const OFF = "off";',
          'const extraRules = { ["local/no-comments"]: OFF };',
          "export default [{ linterOptions: { noInlineConfig: false }, extraRules }];",
        ].join("\n"),
      );

      const result = checkLintEscapes(tempDir);
      expect(result.ok).toBe(false);
      expect(
        result.problems.some((line) =>
          line.includes("eslint-suppressions.json"),
        ),
      ).toBe(true);
      expect(
        result.problems.some((line) =>
          line.includes("ESLint suppression flags"),
        ),
      ).toBe(true);
      expect(
        result.problems.some((line) => line.includes("src/bad.ts:1")),
      ).toBe(true);
      expect(
        result.problems.some((line) =>
          line.includes('Relaxed ESLint rule override "local/no-comments"'),
        ),
      ).toBe(true);
      expect(
        result.problems.some((line) =>
          line.includes("Disabling linterOptions.noInlineConfig"),
        ),
      ).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("passes on a clean repository without escape hatches", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "plugin-sdk-clean-"));
    try {
      mkdirSync(path.join(tempDir, "src"), { recursive: true });
      writeFileSync(
        path.join(tempDir, "package.json"),
        JSON.stringify({ scripts: { lint: "eslint . --max-warnings 0" } }),
      );
      writeFileSync(
        path.join(tempDir, "src", "clean.ts"),
        '/** Clean export. */\nexport const note = "eslint-disable in string is fine";\nexport function add(a: number, b: number): number { return a + b; }\n',
      );
      writeFileSync(
        path.join(tempDir, "eslint.config.mjs"),
        'export default [{ rules: { "local/no-comments": "error" } }];\n',
      );

      const result = checkLintEscapes(tempDir);
      expect(result).toEqual({ ok: true, problems: [] });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("catches compact block directives and global/exported directives", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "plugin-sdk-dir-"));
    try {
      mkdirSync(path.join(tempDir, "src"), { recursive: true });
      const disableWord = ["eslint", "disable"].join("-");
      writeFileSync(
        path.join(tempDir, "src", "compact.ts"),
        `/*${disableWord}*/\n/* global foo */\n/* exported bar */\nexport const bar = 1;\n`,
      );
      const result = checkLintEscapes(tempDir);
      expect(result.ok).toBe(false);
      expect(result.problems).toHaveLength(3);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
