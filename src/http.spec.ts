import { describe, expect, it } from "vitest";
import {
  checkOperationDeadline,
  collectSecrets,
  deadlineSignal,
  extractJsonErrorField,
  fetchJson,
  formatNormalizedBaseUrl,
  formatRedactedHttpError,
  parseAllowedBaseUrls,
  parseJsonSafely,
  parseLinkHeader,
  parseRetryAfterMs,
  PluginHttpBodyLimitError,
  PluginHttpError,
  readBoundedText,
  redactText,
  resolveAllowedBaseUrl,
  resolveSameOriginUrl,
  toAbortError,
  validateBaseUrl,
} from "./http.js";
import { createStubFetch, createTestOperationContext } from "./testing.js";

describe("@bitsentry/plugin-sdk/http", () => {
  it("composes operation signal and deadline into a bounded deadlineSignal", () => {
    const controller = new AbortController();
    const result = deadlineSignal(
      { signal: controller.signal, deadlineAt: Date.now() + 5_000 },
      10_000,
    );
    expect(result.signal.aborted).toBe(false);
    expect(result.remainingMs).toBeGreaterThan(0);
    expect(result.remainingMs).toBeLessThanOrEqual(5_000);

    controller.abort(new Error("cancelled by user"));
    expect(result.signal.aborted).toBe(true);
    result.cleanup();

    const expired = deadlineSignal({ deadlineAt: Date.now() - 10 });
    expect(expired.remainingMs).toBe(0);
    expect(expired.signal.aborted).toBe(true);

    const fractional = deadlineSignal(undefined, 1500.5);
    expect(fractional.remainingMs).toBe(1501);
    const farFuture = deadlineSignal({ deadlineAt: Date.now() + 1e12 });
    expect(farFuture.remainingMs).toBe(2_147_483_647);
  });

  it("parses allowed base URLs with path-prefix preservation and credential rejection", () => {
    expect(
      parseAllowedBaseUrls(
        "https://api.example.com/v1, https://api.example.com/v1/, https://eu.example.com",
      ),
    ).toEqual(["https://api.example.com/v1", "https://eu.example.com"]);

    expect(
      parseAllowedBaseUrls(undefined, ["https://default.example.com/"]),
    ).toEqual(["https://default.example.com"]);

    expect(() =>
      parseAllowedBaseUrls("https://user:hunter2@example.com"),
    ).toThrow("embedded credentials");
    expect(() =>
      parseAllowedBaseUrls("https://user:hunter2@example.com"),
    ).not.toThrow("hunter2");
    expect(() => parseAllowedBaseUrls("ftp://example.com")).toThrow(
      "must use http: or https:",
    );
  });

  it("validates base URLs against HTTPS, credentials, query, fragment, and allowlists", () => {
    const normalized = validateBaseUrl("https://api.example.com/ignored/path");
    expect(normalized.toString()).toBe("https://api.example.com/");

    const preserved = validateBaseUrl("https://corp.example.com/itop/rest/", {
      preservePath: true,
    });
    expect(preserved.toString()).toBe("https://corp.example.com/itop/rest");

    expect(() => validateBaseUrl("http://insecure.example.com")).toThrow(
      "use https:",
    );
    expect(
      validateBaseUrl("http://localhost:8080", { allowHttp: true }).origin,
    ).toBe("http://localhost:8080");

    expect(() => validateBaseUrl("https://user:pass@api.example.com")).toThrow(
      "embedded credentials",
    );
    expect(() => validateBaseUrl("https://api.example.com?a=1")).toThrow(
      "query string or fragment",
    );
    expect(() => validateBaseUrl("https://api.example.com#frag")).toThrow(
      "query string or fragment",
    );

    expect(
      validateBaseUrl("https://api.example.com", {
        allowedOrigins: ["https://api.example.com"],
      }).origin,
    ).toBe("https://api.example.com");
    expect(() =>
      validateBaseUrl("https://evil.example.com", {
        allowedOrigins: ["https://api.example.com"],
      }),
    ).toThrow("not in the allowed origins list");
    expect(() =>
      validateBaseUrl("https://api.example.com", { allowedOrigins: [] }),
    ).toThrow("not in the allowed origins list");

    expect(
      validateBaseUrl("https://corp.example.com/itop/webservices/rest.php", {
        allowedOrigins: ["https://corp.example.com/itop/webservices"],
        preservePath: true,
      }).pathname,
    ).toBe("/itop/webservices/rest.php");
    expect(() =>
      validateBaseUrl("https://corp.example.com/admin", {
        allowedOrigins: ["https://corp.example.com/itop/webservices"],
        preservePath: true,
      }),
    ).toThrow("not in the allowed origins list");
    expect(() =>
      validateBaseUrl("https://a.example.com", {
        allowedOrigins: ["https://a.example.com", "not a url"],
      }),
    ).toThrow("Invalid allowed base URL");
    expect(() =>
      validateBaseUrl("https://a.example.com", {
        allowedOrigins: ["https://a.example.com", "https://u:p@evil.example"],
      }),
    ).toThrow("embedded credentials");
  });

  it("reads bounded text and rejects both Content-Length and streaming overflows", async () => {
    const headerOverflow = new Response("small", {
      headers: { "content-length": "9999" },
    });
    await expect(readBoundedText(headerOverflow, 100)).rejects.toThrow(
      PluginHttpBodyLimitError,
    );

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode("12345"));
        controller.enqueue(encoder.encode("67890"));
        controller.close();
      },
    });
    await expect(readBoundedText(new Response(stream), 8)).rejects.toThrow(
      PluginHttpBodyLimitError,
    );

    const valid = await readBoundedText(new Response("hello utf-8 ✓"), 64);
    expect(valid).toBe("hello utf-8 ✓");
  });

  it("aborts stalled response body reads within the shared deadline", async () => {
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"partial":'));
      },
    });
    const stub = createStubFetch([
      new Response(stalledStream, { status: 200 }),
    ]);

    const result = await fetchJson("https://api.example.com/slow-body", {
      fetchFn: stub,
      timeoutMs: 40,
      maxRetries: 0,
    });

    expect(result).toMatchObject({
      ok: false,
      timedOut: true,
    });
    expect(result.ok ? "" : result.error).toContain("timed out");
  });

  it("parses JSON safely and diagnoses HTML or empty bodies cleanly", () => {
    expect(parseJsonSafely('{"ok":true}')).toEqual({
      ok: true,
      value: { ok: true },
    });

    const html = parseJsonSafely(
      "<!doctype html><html><body>502</body></html>",
      "Sentry",
    );
    expect(html).toEqual({
      ok: false,
      error: "Sentry returned HTML instead of JSON.",
    });

    const empty = parseJsonSafely("   ", "Outline");
    expect(empty).toEqual({
      ok: false,
      error: "Outline body was empty; expected JSON.",
    });
  });

  it("parses Retry-After delta-seconds and HTTP-date headers with maxMs cap", () => {
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("3")).toBe(3_000);
    expect(parseRetryAfterMs("120", 10_000)).toBe(10_000);

    const futureDate = new Date(Date.now() + 5_000).toUTCString();
    const parsedDateMs = parseRetryAfterMs(futureDate, 60_000);
    expect(parsedDateMs).toBeDefined();
    expect(parsedDateMs!).toBeGreaterThan(2_000);
    expect(parsedDateMs!).toBeLessThanOrEqual(6_000);

    expect(parseRetryAfterMs("-5")).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
  });

  it("redacts JSON secrets, overlapping secrets, multiline secrets, and header tokens", () => {
    const shortSecret = "abc";
    const longSecret = "abcdef123";
    const multilineSecret = "line1\nline2 secret";
    const body = JSON.stringify({
      access_token: "opaque_json_secret",
      password: "hunter2password",
      detail: `vals ${longSecret} ${multilineSecret} https://admin:pw123@host.test/api X-Api-Key: header-secret auth_token=prefixed_secret sntrys_abc1234567890=`,
    });

    const formatted = formatRedactedHttpError(401, body, {
      secrets: [shortSecret, longSecret, multilineSecret],
      maxBodyChars: 500,
    });
    expect(formatted).toContain("HTTP 401:");
    expect(formatted).not.toContain("opaque_json_secret");
    expect(formatted).not.toContain("hunter2password");
    expect(formatted).not.toContain("def123");
    expect(formatted).not.toContain("line2 secret");
    expect(formatted).not.toContain("pw123");
    expect(formatted).not.toContain("header-secret");
    expect(formatted).not.toContain("prefixed_secret");
    expect(formatted).not.toContain("sntrys_abc1234567890=");
    expect(formatted).toContain("[REDACTED]");
  });

  it("handles HEAD 200, Retry-After beyond budget, invalid options, and DNS errors for redirect hosts", async () => {
    const headStub = createStubFetch([{ status: 200, text: "" }]);
    const headResult = await fetchJson("https://api.example.com/health", {
      method: "HEAD",
      fetchFn: headStub,
    });
    expect(headResult).toMatchObject({
      ok: true,
      status: 200,
      data: undefined,
    });

    const longRetryStub = createStubFetch([
      { status: 429, headers: { "retry-after": "60" }, text: "slow down" },
    ]);
    const longRetryResult = await fetchJson("https://api.example.com/rate", {
      fetchFn: longRetryStub,
      maxBackoffMs: 50,
      maxRetries: 2,
    });
    expect(longRetryResult).toMatchObject({
      ok: false,
      status: 429,
      attempts: 1,
    });

    const dnsStub = createStubFetch([
      {
        error: new TypeError("fetch failed", {
          cause: new Error("getaddrinfo ENOTFOUND redirect.example.com"),
        }),
      },
      { status: 200, json: { recovered: true } },
    ]);
    const dnsResult = await fetchJson("https://redirect.example.com/data", {
      fetchFn: dnsStub,
      maxRetries: 1,
      baseBackoffMs: 1,
    });
    expect(dnsResult).toMatchObject({ ok: true, attempts: 2 });

    const invalidResult = await fetchJson("https://api.example.com/bad", {
      maxRetries: Number.NaN,
      fetchFn: createStubFetch([]),
    });
    expect(invalidResult).toMatchObject({ ok: false, status: 0, attempts: 0 });
  });

  it("retries GET on 429/503 honoring Retry-After, but never retries non-idempotent POST", async () => {
    const getStub = createStubFetch([
      { status: 429, headers: { "retry-after": "0" }, text: "rate limited" },
      { status: 503, text: "unavailable" },
      { status: 200, json: { items: [1, 2] } },
    ]);

    const getResult = await fetchJson("https://api.example.com/items", {
      fetchFn: getStub,
      baseBackoffMs: 1,
      maxBackoffMs: 5,
      maxRetries: 2,
    });
    expect(getResult.ok).toBe(true);
    expect(getResult.attempts).toBe(3);
    expect(getStub.calls).toHaveLength(3);
    expect(getStub.calls[0]?.redirect).toBe("error");

    const postStub = createStubFetch([
      { status: 503, text: "temporary failure" },
      { status: 200, json: { token: "should-not-run" } },
    ]);
    const postResult = await fetchJson("https://api.example.com/oauth/token", {
      method: "POST",
      jsonBody: { grant_type: "refresh_token" },
      fetchFn: postStub,
      baseBackoffMs: 1,
      maxRetries: 2,
    });
    expect(postResult.ok).toBe(false);
    expect(postResult.attempts).toBe(1);
    expect(postStub.calls).toHaveLength(1);

    const idempotentPostStub = createStubFetch([
      { status: 502, text: "bad gateway" },
      { status: 200, json: { ok: true } },
    ]);
    const idempotentResult = await fetchJson("https://api.example.com/search", {
      method: "POST",
      idempotent: true,
      jsonBody: { query: "status:open" },
      fetchFn: idempotentPostStub,
      baseBackoffMs: 1,
      maxRetries: 1,
    });
    expect(idempotentResult.ok).toBe(true);
    expect(idempotentResult.attempts).toBe(2);
  });

  it("refuses HTTP redirects without retrying and reports HTML 200/502 cleanly", async () => {
    const redirectStub = createStubFetch([
      { status: 302, headers: { location: "https://evil.example.com" } },
      { status: 200, json: { unreachable: true } },
    ]);
    const redirectResult = await fetchJson("https://api.example.com/data", {
      fetchFn: redirectStub,
      maxRetries: 2,
      baseBackoffMs: 1,
    });
    expect(redirectResult.ok).toBe(false);
    expect(redirectResult.attempts).toBe(1);
    expect(redirectResult.ok ? "" : redirectResult.error).toContain(
      "redirects are not allowed",
    );

    const html200Stub = createStubFetch([
      { status: 200, text: "<html><body>Sign in</body></html>" },
    ]);
    const htmlResult = await fetchJson("https://api.example.com/data", {
      fetchFn: html200Stub,
      operation: createTestOperationContext(),
      label: "GitHub API",
    });
    expect(htmlResult).toMatchObject({
      ok: false,
      status: 200,
      error: "GitHub API returned HTML instead of JSON.",
    });
  });

  it("redacts secrets, resolves allowlisted base URLs, and extracts JSON error fields", () => {
    expect(collectSecrets(" tok ", "tok", "", undefined)).toEqual([
      " tok ",
      "tok",
    ]);
    expect(
      redactText("auth_pwd=secret123  my-secret", {
        secrets: ["my-secret"],
        collapseWhitespace: true,
        maxChars: 40,
      }),
    ).toBe("auth_pwd=[REDACTED] [REDACTED]");

    expect(formatNormalizedBaseUrl(new URL("https://example.com/"))).toBe(
      "https://example.com",
    );
    expect(formatNormalizedBaseUrl(new URL("https://example.com/api"))).toBe(
      "https://example.com/api",
    );

    const prev = process.env.TEST_PLUGIN_ALLOWED;
    process.env.TEST_PLUGIN_ALLOWED = "corp.example.com/api";
    try {
      expect(
        resolveAllowedBaseUrl("https://corp.example.com/api/", {
          builtinOrigins: ["https://api.example.com"],
          envVars: ["TEST_PLUGIN_ALLOWED"],
          allowBareEnvHosts: true,
          serviceName: "Demo",
        }),
      ).toBe("https://corp.example.com/api");
      expect(() =>
        resolveAllowedBaseUrl("https://evil.example.com", {
          builtinOrigins: ["https://api.example.com"],
          envVars: ["TEST_PLUGIN_ALLOWED"],
          allowBareEnvHosts: true,
          serviceName: "Demo",
        }),
      ).toThrow("is not in the allowlist");
      expect(
        resolveAllowedBaseUrl("https://corp.example.com/api", {
          builtinOrigins: ["https://api.example.com"],
          envVars: ["TEST_PLUGIN_ALLOWED"],
          allowBareEnvHosts: true,
          preservePath: false,
          allowedPaths: ["/", "/api"],
          serviceName: "Demo",
        }),
      ).toBe("https://corp.example.com");
      expect(() =>
        resolveAllowedBaseUrl("https://evil.example.com", {
          builtinOrigins: ["https://api.example.com"],
          envVars: ["TEST_PLUGIN_ALLOWED"],
          allowBareEnvHosts: true,
          preservePath: false,
          serviceName: "Demo",
        }),
      ).toThrow("is not in the allowed origins list");
    } finally {
      if (prev === undefined) {
        delete process.env.TEST_PLUGIN_ALLOWED;
      } else {
        process.env.TEST_PLUGIN_ALLOWED = prev;
      }
    }

    expect(
      extractJsonErrorField(
        JSON.stringify({
          error: "bad_request",
          error_description: "invalid secret-val",
        }),
        { combineOAuthError: true, secrets: ["secret-val"] },
      ),
    ).toBe("bad_request: invalid [REDACTED]");
  });

  it("parses Link headers, enforces same-origin follow-up URLs, and maps fetch failures", () => {
    const links = parseLinkHeader(
      '<https://sentry.io/api/0/issues/?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0", <https://sentry.io/api/0/issues/>; rel=prev',
    );
    expect(links).toHaveLength(2);
    expect(links[0]).toEqual({
      url: "https://sentry.io/api/0/issues/?cursor=0:100:0",
      rels: ["next"],
      params: { rel: "next", results: "true", cursor: "0:100:0" },
    });

    expect(
      resolveSameOriginUrl(
        "/api/v1/items?page=2",
        "https://app.example.com/api/v1",
      ),
    ).toBe("https://app.example.com/api/v1/items?page=2");
    expect(() =>
      resolveSameOriginUrl(
        "https://evil.example.com/api/v1",
        "https://app.example.com/api/v1",
      ),
    ).toThrow("cross-origin");
    expect(() =>
      resolveSameOriginUrl(
        "https://app.example.com/api/v1/%2e%2e/admin",
        "https://app.example.com/api/v1",
      ),
    ).toThrow("encoded path traversal");

    const controller = new AbortController();
    controller.abort("user stop");
    expect(toAbortError(controller.signal).message).toBe("user stop");
    expect(checkOperationDeadline({ signal: controller.signal })).toEqual({
      kind: "cancelled",
      message: "HTTP request was cancelled.",
    });
    expect(checkOperationDeadline({ deadlineAt: Date.now() - 5 })).toEqual({
      kind: "timeout",
      message: "Operation deadline exceeded.",
    });

    const err = new PluginHttpError(403, "denied", { attempts: 1 });
    expect(err.status).toBe(403);
  });

  it("enforces allowlist credential redaction, fail-closed env parsing, and strict URL guards", () => {
    expect(
      redactText(
        "bad request (auth_pwd=p%40ss%21word) field[auth_pwd=p%40ss%21word] error:auth_token=abc123def",
        { secrets: ["p@ss!word"] },
      ),
    ).toBe(
      "bad request (auth_pwd=[REDACTED]) field[auth_pwd=[REDACTED]] error:auth_token=[REDACTED]",
    );
    expect(redactText("abcdef", { maxChars: -2 })).toBe("abcdef");
    expect(redactText("abcdef", { maxChars: 0 })).toBe("");
    expect(redactText("tok sntrys_ab/phc_0123456789abc end")).toBe(
      "tok [REDACTED] end",
    );

    expect(() =>
      validateBaseUrl("https://api.example.com/api/..%2fadmin", {
        preservePath: true,
        allowedOrigins: ["https://api.example.com/api"],
      }),
    ).toThrow("encoded path traversal");

    expect(() =>
      resolveSameOriginUrl("foo://evil/x", "foo://good", { allowHttp: true }),
    ).toThrow("must use https:");
    expect(resolveSameOriginUrl("next", "https://example.com/api/")).toBe(
      "https://example.com/api/next",
    );
    expect(() => resolveSameOriginUrl("/next", "not-a-url")).toThrow(
      "base URL is invalid",
    );

    const prev = process.env.TEST_FAIL_CLOSED_ALLOWED;
    try {
      process.env.TEST_FAIL_CLOSED_ALLOWED = "admin:hunter2@internal.example";
      expect(() =>
        resolveAllowedBaseUrl("https://other.example", {
          envVars: ["TEST_FAIL_CLOSED_ALLOWED"],
          allowBareEnvHosts: true,
          serviceName: "Demo",
        }),
      ).toThrow(/\[REDACTED\]@internal\.example/);

      process.env.TEST_FAIL_CLOSED_ALLOWED =
        "ftp://admin:hunter2@internal.example/?token=secret123";
      expect(() =>
        resolveAllowedBaseUrl("https://other.example", {
          envVars: ["TEST_FAIL_CLOSED_ALLOWED"],
          serviceName: "Demo",
        }),
      ).toThrow(
        'TEST_FAIL_CLOSED_ALLOWED entry "ftp://[REDACTED]@internal.example/" must use https:.',
      );

      process.env.TEST_FAIL_CLOSED_ALLOWED = "http://corp.internal";
      expect(() =>
        resolveAllowedBaseUrl("https://evil.example.com", {
          envVars: ["TEST_FAIL_CLOSED_ALLOWED"],
          ignoreInvalidEnvEntries: true,
          serviceName: "Demo",
        }),
      ).toThrow("is not in the allowlist");

      process.env.TEST_FAIL_CLOSED_ALLOWED = " , ";
      expect(() =>
        resolveAllowedBaseUrl("https://evil.example.com", {
          envVars: ["TEST_FAIL_CLOSED_ALLOWED"],
          ignoreInvalidEnvEntries: true,
          serviceName: "Demo",
        }),
      ).toThrow("is not in the allowlist");
    } finally {
      if (prev === undefined) {
        delete process.env.TEST_FAIL_CLOSED_ALLOWED;
      } else {
        process.env.TEST_FAIL_CLOSED_ALLOWED = prev;
      }
    }

    expect(() =>
      resolveAllowedBaseUrl("https://evil.example.com", {
        builtinOrigins: ["https://api.example.com"],
        serviceName: "Demo",
      }),
    ).toThrow(/^Demo base URL "evil\.example\.com" is not in the allowlist\.$/);

    expect(checkOperationDeadline({ deadlineAt: Number.NaN })).toEqual({
      kind: "timeout",
      message: "Operation deadline is invalid.",
    });
    expect(
      parseLinkHeader(
        '<https://example.com/a>; rel="next"; __proto__="pollute"',
      )[0].params,
    ).toEqual({ rel: "next" });
  });
});
