# @bitsentry/plugin-sdk

SDK contracts, validation schemas, zero-bloat runtime helpers, and shared lint/TypeScript guardrails for BitSentry desktop plugins.

This package keeps runtime dependencies minimal (`zod` only) while defining the stable plugin boundary that first-party and third-party plugins compile against.

## Installation

Requires Node.js 22.12 or newer.

```sh
npm install @bitsentry/plugin-sdk
```

## Subpath Exports

- `@bitsentry/plugin-sdk`: strict Zod schemas, TypeScript types, `CURRENT_PLUGIN_CONTRACT_VERSION`, `assertSupportedPluginContractVersion`, `pluginSuccess`, `pluginError`, `toPluginDescriptor`, `buildPluginInputSchema`, `validatePluginManifestSafety`, `assertPluginManifestSafety`, unified JSON validators, and persistence contract helpers.
- `@bitsentry/plugin-sdk/runtime`: zero-`zod` plugin runtime helpers (`CURRENT_PLUGIN_CONTRACT_VERSION`, `pluginSuccess`, `pluginError`, `pluginField`, `createDataSourceAuthBuilders`, `RESERVED_OBJECT_KEYS`). Prefer `import type` from the root package and runtime imports from subpath exports so standalone plugin bundles stay lean.
- `@bitsentry/plugin-sdk/http`: pure Node 22 Web API HTTP helpers (`deadlineSignal`, `checkOperationDeadline`, `parseAllowedBaseUrls`, `validateBaseUrl`, `formatNormalizedBaseUrl`, `resolveAllowedBaseUrl`, `parseLinkHeader`, `resolveSameOriginUrl`, `readBoundedText`, `parseJsonSafely`, `parseRetryAfterMs`, `collectSecrets`, `redactText`, `formatRedactedHttpError`, `extractJsonErrorField`, `PluginHttpError`, `toAbortError`, `fetchJson`).
- `@bitsentry/plugin-sdk/oauth`: zero-`zod` PKCE S256 OAuth 2.0 action builder (`createPkceOAuthActions`).
- `@bitsentry/plugin-sdk/parsers`: safe unknown-input parsers (`isPlainRecord`, `readRecord`, `readOptionalRecord`, `readString`, `readOptionalString`, `requireString`, `readStringArray`, `readScalarString`, `pickFirstString`, `readOptionalNumber`, `readOptionalBoolean`, `readDelimitedStringArray`, `requireSafeInt`, `requireRecord`, `requireRecordArray`, `readRecordArray`, `readNestedValue`, `boundedInteger`, `parseIsoDate`, `expandDottedKeysSafe`).
- `@bitsentry/plugin-sdk/testing`: behavioral test helpers (`createTestOperationContext`, `createTestHostContext`, `createTestActionContext`, `createJsonResponse`, `createTextResponse`, `createStubFetch`).
- `@bitsentry/plugin-sdk/eslint`: shared flat ESLint config factory (`createPluginEslintConfig`), custom BitSentry rules, and `checkLintEscapes` (all ESLint plugins are optional peer dependencies so runtime plugin bundles stay lean).
- `@bitsentry/plugin-sdk/tsconfig.base.json`: shared strict Node16/ES2022 TypeScript base configuration.
- CLI binary `bitsentry-check-lint-escapes`: rejects inline ESLint directives, suppression files, suppression flags, and relaxed rule overrides in `eslint.config.*`.

## Usage

```ts
import type { DesktopCodePlugin } from "@bitsentry/plugin-sdk";
import {
  CURRENT_PLUGIN_CONTRACT_VERSION,
  pluginSuccess,
} from "@bitsentry/plugin-sdk/runtime";

export const plugin: DesktopCodePlugin = {
  id: "example",
  name: "Example",
  version: "0.3.0",
  description: "Example BitSentry desktop plugin.",
  type: "data_source",
  metadata: {
    contractVersion: CURRENT_PLUGIN_CONTRACT_VERSION,
  },
  auth: {
    fields: [],
  },
  actions: [
    {
      id: "ping",
      title: "Ping",
      description: "Return a test response.",
      riskLevel: "read",
      fields: [],
      execute() {
        return pluginSuccess("Plugin executed successfully.", { pong: true });
      },
    },
  ],
};

export default plugin;
```

## Versioning

`0.x` releases may evolve while the plugin system stabilizes. After `1.0.0`, breaking contract changes will require a major version bump.

## License

Apache-2.0
