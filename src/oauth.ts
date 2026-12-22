import type {
  DesktopCodePluginAction,
  DesktopPluginCodeActionContext,
  DesktopPluginCodeActionHandlerResult,
} from "./index.js";
import {
  collectSecrets,
  extractJsonErrorField,
  fetchJson,
  type FetchJsonResult,
} from "./http.js";
import {
  isPlainRecord,
  readOptionalNumber,
  readOptionalString,
  readStringArray,
  requireString,
} from "./parsers.js";
import { pluginField, pluginSuccess } from "./runtime.js";

/** Normalized OAuth token response returned by PKCE exchange and refresh actions. */
export type NormalizedOAuthTokenResponse = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
};

/** Options configuring createPkceOAuthActions for an OAuth 2.0 PKCE provider plugin. */
export type CreatePkceOAuthActionsOptions = {
  /** Human-readable provider display name (for example "Sentry" or "PostHog"). */
  providerName: string;
  /** Resolves the OAuth authorize endpoint URL from plugin auth. */
  resolveAuthorizeUrl: (auth: Record<string, unknown>) => string;
  /** Resolves the OAuth token endpoint URL from plugin auth. */
  resolveTokenUrl: (auth: Record<string, unknown>) => string;
  /** Optional custom error formatter for failed token HTTP responses. */
  formatError?: (
    result: Extract<FetchJsonResult, { ok: false }>,
    secrets: readonly string[],
  ) => string;
};

function defaultFormatOAuthError(
  providerName: string,
  result: Extract<FetchJsonResult, { ok: false }>,
  secrets: readonly string[],
): string {
  if (result.status < 400) {
    return result.error;
  }
  const detail = extractJsonErrorField(result.bodyText, {
    combineOAuthError: true,
    secrets,
  });
  if (detail !== undefined) {
    return `${providerName} API ${String(result.status)}: ${detail}`;
  }
  return `${providerName} API ${result.error.replace(/^HTTP\s+/i, "")}`;
}

function normalizeTokenResponse(
  providerName: string,
  payload: unknown,
): NormalizedOAuthTokenResponse {
  if (!isPlainRecord(payload)) {
    throw new Error(`${providerName} OAuth response must be a JSON object.`);
  }
  const accessToken = readOptionalString(payload.access_token);
  if (accessToken === undefined) {
    throw new Error(
      `${providerName} OAuth response did not include an access token.`,
    );
  }
  const response: NormalizedOAuthTokenResponse = { accessToken };
  const refreshToken = readOptionalString(payload.refresh_token);
  if (refreshToken !== undefined) {
    response.refreshToken = refreshToken;
  }
  const expiresIn = readOptionalNumber(payload.expires_in);
  if (expiresIn !== undefined && expiresIn >= 0) {
    response.expiresIn = expiresIn;
  }
  const scope = readOptionalString(payload.scope);
  if (scope !== undefined) {
    response.scope = scope;
  }
  return response;
}

function assertHttpsOAuthUrl(
  rawUrl: string,
  providerName: string,
  kind: "authorize" | "token",
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    throw new Error(`${providerName} OAuth ${kind} URL is invalid.`, { cause });
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${providerName} OAuth ${kind} URL must use https:.`);
  }
  return parsed;
}

async function runTokenGrant(
  options: CreatePkceOAuthActionsOptions,
  context: DesktopPluginCodeActionContext,
  buildGrant: (
    input: Record<string, unknown>,
  ) => readonly [Record<string, string>, readonly string[]],
  label: string,
  summary: string,
): Promise<DesktopPluginCodeActionHandlerResult> {
  const clientId = requireString(context.input.clientId, "clientId");
  const clientSecret = readOptionalString(context.input.clientSecret);
  const [grantParams, extraSecrets] = buildGrant(context.input);
  const payload = new URLSearchParams({ client_id: clientId, ...grantParams });
  if (clientSecret !== undefined) {
    payload.set("client_secret", clientSecret);
  }
  const secrets = collectSecrets(clientSecret, ...extraSecrets);
  const url = assertHttpsOAuthUrl(
    options.resolveTokenUrl(context.auth),
    options.providerName,
    "token",
  ).toString();
  const result = await fetchJson(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: payload.toString(),
    operation: context.operation,
    maxRetries: 0,
    secrets,
    label,
  });
  if (!result.ok) {
    if (options.formatError !== undefined) {
      throw new Error(options.formatError(result, secrets));
    }
    throw new Error(
      defaultFormatOAuthError(options.providerName, result, secrets),
    );
  }
  return pluginSuccess(
    summary,
    normalizeTokenResponse(options.providerName, result.data),
  );
}

/**
 * Creates the standard PKCE OAuth 2.0 plugin actions (build_authorize_url,
 * exchange_code_for_token, and refresh_token) with secret redaction,
 * non-retried token POSTs, and normalized token responses.
 */
export function createPkceOAuthActions(
  options: CreatePkceOAuthActionsOptions,
): DesktopCodePluginAction[] {
  const { providerName } = options;
  const clientIdField = pluginField("clientId", "Client ID", {
    required: true,
  });
  const clientSecretField = pluginField("clientSecret", "Client secret", {
    defaultValue: "",
    secret: true,
  });
  const redirectUriField = pluginField("redirectUri", "Redirect URI", {
    required: true,
  });

  return [
    {
      id: "build_authorize_url",
      title: `Build ${providerName} OAuth authorize URL`,
      description: `Build the ${providerName} OAuth PKCE authorize URL.`,
      riskLevel: "read",
      fields: [
        clientIdField,
        redirectUriField,
        pluginField("scopes", "Scopes", {
          type: "string_array",
          defaultValue: [],
        }),
        pluginField("state", "State", { required: true }),
        pluginField("codeChallenge", "Code challenge", { required: true }),
      ],
      execute({ auth, input }) {
        const url = assertHttpsOAuthUrl(
          options.resolveAuthorizeUrl(auth),
          providerName,
          "authorize",
        );
        const set = (key: string, value: string): void => {
          url.searchParams.set(key, value);
        };
        set("client_id", requireString(input.clientId, "clientId"));
        set("response_type", "code");
        set("redirect_uri", requireString(input.redirectUri, "redirectUri"));
        const scopes = readStringArray(input.scopes);
        if (scopes.length > 0) {
          set("scope", scopes.join(" "));
        }
        set("state", requireString(input.state, "state"));
        set(
          "code_challenge",
          requireString(input.codeChallenge, "codeChallenge"),
        );
        set("code_challenge_method", "S256");
        return pluginSuccess(`Built ${providerName} OAuth authorize URL.`, {
          authUrl: url.toString(),
        });
      },
    },
    {
      id: "exchange_code_for_token",
      title: `Exchange ${providerName} OAuth code`,
      description: `Exchange a ${providerName} OAuth authorization code for tokens.`,
      riskLevel: "write",
      fields: [
        clientIdField,
        clientSecretField,
        pluginField("code", "Code", { required: true, secret: true }),
        redirectUriField,
        pluginField("codeVerifier", "Code verifier", {
          required: true,
          secret: true,
        }),
      ],
      execute: (context) =>
        runTokenGrant(
          options,
          context,
          (input) => {
            const code = requireString(input.code, "code");
            const redirectUri = requireString(input.redirectUri, "redirectUri");
            const codeVerifier = requireString(
              input.codeVerifier,
              "codeVerifier",
            );
            return [
              {
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                code_verifier: codeVerifier,
              },
              [code, codeVerifier],
            ];
          },
          `${providerName} OAuth token exchange`,
          `Exchanged ${providerName} OAuth code.`,
        ),
    },
    {
      id: "refresh_token",
      title: `Refresh ${providerName} OAuth token`,
      description: `Refresh a ${providerName} OAuth access token.`,
      riskLevel: "write",
      fields: [
        clientIdField,
        clientSecretField,
        pluginField("refreshToken", "Refresh token", {
          required: true,
          secret: true,
        }),
      ],
      execute: (context) =>
        runTokenGrant(
          options,
          context,
          (input) => {
            const value = requireString(input.refreshToken, "refreshToken");
            return [
              { grant_type: "refresh_token", refresh_token: value },
              [value],
            ];
          },
          `${providerName} OAuth token refresh`,
          `Refreshed ${providerName} OAuth token.`,
        ),
    },
  ];
}
