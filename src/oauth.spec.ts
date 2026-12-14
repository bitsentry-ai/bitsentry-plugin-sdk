import { afterEach, describe, expect, it } from "vitest";
import type { DesktopPluginCodeActionContext } from "./index.js";
import { createPkceOAuthActions } from "./oauth.js";
import { readRecord, requireString } from "./parsers.js";
import { createStubFetch } from "./testing.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeContext(
  actionId: string,
  input: Record<string, unknown>,
  auth: Record<string, unknown> = {},
): DesktopPluginCodeActionContext {
  return {
    pluginId: "demo",
    actionId,
    auth,
    input,
    host: {
      pluginRoot: "/tmp",
      entryPath: "/tmp/index.js",
      localPluginDirectories: [],
      reloadPlugins: () => Promise.resolve(),
    },
  };
}

describe("@bitsentry/plugin-sdk/oauth", () => {
  const actions = createPkceOAuthActions({
    providerName: "Demo",
    resolveAuthorizeUrl: () => "https://demo.example.com/oauth/authorize/",
    resolveTokenUrl: () => "https://demo.example.com/oauth/token/",
  });

  const actionById = (id: string) => {
    const found = actions.find((item) => item.id === id);
    if (found === undefined) {
      throw new Error(`Missing action ${id}`);
    }
    return found;
  };

  it("builds PKCE S256 authorize URL", async () => {
    const result = await actionById("build_authorize_url").execute(
      makeContext("build_authorize_url", {
        clientId: "cid",
        redirectUri: "http://127.0.0.1:48174/cb",
        scopes: ["read", "write"],
        state: "st-1",
        codeChallenge: "ch-1",
      }),
    );
    expect(result.ok).toBe(true);
    const data = readRecord(result.data);
    const parsed = new URL(requireString(data.authUrl, "authUrl"));
    expect(parsed.origin + parsed.pathname).toBe(
      "https://demo.example.com/oauth/authorize/",
    );
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("scope")).toBe("read write");
  });

  it("exchanges code and refreshes tokens without leaking secrets", async () => {
    const stub = createStubFetch([
      {
        status: 200,
        json: {
          access_token: "at-1",
          refresh_token: "rt-1",
          expires_in: 3600,
          scope: "read",
        },
      },
      {
        status: 400,
        json: {
          error: "invalid_grant",
          error_description: "expired super-secret-rt",
        },
      },
    ]);
    globalThis.fetch = stub;

    const exchanged = await actionById("exchange_code_for_token").execute(
      makeContext("exchange_code_for_token", {
        clientId: "cid",
        clientSecret: "csec",
        code: "auth-code",
        redirectUri: "http://127.0.0.1:48174/cb",
        codeVerifier: "verifier-1",
      }),
    );
    expect(exchanged.ok).toBe(true);
    expect(exchanged.data).toEqual({
      accessToken: "at-1",
      refreshToken: "rt-1",
      expiresIn: 3600,
      scope: "read",
    });

    await expect(
      actionById("refresh_token").execute(
        makeContext("refresh_token", {
          clientId: "cid",
          clientSecret: "csec",
          refreshToken: "super-secret-rt",
        }),
      ),
    ).rejects.toThrow("Demo API 400: invalid_grant: expired [REDACTED]");
  });

  it("omits empty scope parameter and rejects non-HTTPS OAuth endpoints", async () => {
    const emptyScopeResult = await actionById("build_authorize_url").execute(
      makeContext("build_authorize_url", {
        clientId: "cid",
        redirectUri: "http://127.0.0.1:48174/cb",
        scopes: [],
        state: "st-2",
        codeChallenge: "ch-2",
      }),
    );
    const parsed = new URL(
      requireString(readRecord(emptyScopeResult.data).authUrl, "authUrl"),
    );
    expect(parsed.searchParams.has("scope")).toBe(false);

    const insecureActions = createPkceOAuthActions({
      providerName: "Demo",
      resolveAuthorizeUrl: () => "http://demo.example.com/oauth/authorize",
      resolveTokenUrl: () => "http://demo.example.com/oauth/token",
    });
    const authorize = insecureActions.find(
      (item) => item.id === "build_authorize_url",
    );
    const exchange = insecureActions.find(
      (item) => item.id === "exchange_code_for_token",
    );
    if (authorize === undefined || exchange === undefined) {
      throw new Error("Missing insecure actions");
    }
    expect(() =>
      authorize.execute(
        makeContext("build_authorize_url", {
          clientId: "cid",
          redirectUri: "http://127.0.0.1:48174/cb",
          state: "st-3",
          codeChallenge: "ch-3",
        }),
      ),
    ).toThrow("Demo OAuth authorize URL must use https:.");
    await expect(
      exchange.execute(
        makeContext("exchange_code_for_token", {
          clientId: "cid",
          clientSecret: "csec",
          code: "code-1",
          redirectUri: "http://127.0.0.1:48174/cb",
          codeVerifier: "ver-1",
        }),
      ),
    ).rejects.toThrow("Demo OAuth token URL must use https:.");
  });
});
