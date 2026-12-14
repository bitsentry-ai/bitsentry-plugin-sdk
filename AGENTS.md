# BitSentry plugin SDK

`@bitsentry/plugin-sdk` holds the Zod schemas, TypeScript types, persistence validators, zero-bloat runtime helpers (`./http`, `./parsers`, `./testing`), and shared lint/TypeScript guardrails (`./eslint`, `./tsconfig.base.json`, `bitsentry-check-lint-escapes`) that BitSentry plugins compile against. The host owns discovery, install, credentials, execution and UI.

## Hard stops

- Every export is a public contract. Removing or renaming an export, tightening a schema or changing a result shape breaks old plugins or hosts. New fields are optional or defaulted; after `1.0.0` a breaking change needs a major version.
- Never weaken the secret, reserved-key and nested-value checks in `desktopPluginPersistenceSchema` (`src/index.ts`), `src/json.ts` and `src/persistence.ts`, and never put config values or plugin error text into `PluginPersistenceError`.
- Runtime dependency is `zod` only: no host imports, and all ESLint/TypeScript tooling dependencies remain optional peer dependencies.
- Never weaken lint rules or add inline `eslint-disable` comments.

## Verify

CI (`ci.yml`, `knip.yml`):

```sh
pnpm install --frozen-lockfile && pnpm run format && pnpm run lint && pnpm run knip && pnpm test && pnpm run build && pnpm run smoke && pnpm pack --dry-run
```

A contract change adds tests in `src/*.spec.ts`: the new shape parses and old payloads still parse. Bump `version` in the same PR; plugins depend on released versions.

## Commits and PRs

- `change-guardrails.yml` checks the PR title and every commit subject: lowercase `type(scope): description`, the description starting with `a-z` and using only `a-z`, `0-9`, spaces and `. ( ) / _ -`. Example: `fix(sdk): accept plain configuration objects`.
- Never push to `main`. Branch from the latest `origin/main` and open a draft PR only when asked. Body: `## Problem`, `## Change`, `## Verification`, and say whether the change breaks plugins or hosts.
- Push a `v*` tag or run `release.yml` only when asked. The release attaches the packed tarball to a GitHub release; nothing publishes to npm.
- No `Co-Authored-By` lines or AI attribution. Do not request reviewers or assign anyone.
