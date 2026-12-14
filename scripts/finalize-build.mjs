import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const esmDir = path.join(rootDir, "dist", "esm");

mkdirSync(esmDir, { recursive: true });
writeFileSync(
  path.join(esmDir, "package.json"),
  `${JSON.stringify({ type: "module" }, null, 2)}\n`,
  "utf8",
);

const binPath = path.join(rootDir, "dist", "bin", "check-lint-escapes.js");
chmodSync(binPath, 0o755);
