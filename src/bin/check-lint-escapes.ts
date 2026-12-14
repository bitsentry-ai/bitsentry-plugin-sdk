#!/usr/bin/env node
import path from "node:path";
import { checkLintEscapes } from "../eslint/check-lint-escapes.js";

const targetArg = process.argv.at(2);
let rootDir = process.cwd();
if (targetArg !== undefined) {
  rootDir = path.resolve(rootDir, targetArg);
}

const result = checkLintEscapes(rootDir);
if (!result.ok) {
  console.error(
    `Lint has no escape hatches: no suppression files, no suppression flags, no inline eslint directives, and no relaxed eslint rule overrides. Fix the code instead.\n${result.problems.join("\n")}`,
  );
  process.exit(1);
}
