import { createPluginEslintConfig } from "./dist/esm/eslint/index.js";

export default createPluginEslintConfig({
  tsconfigRootDir: import.meta.dirname,
});
