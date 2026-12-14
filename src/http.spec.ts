import { describe, expect, it } from "vitest";
import {
  deadlineSignal,
  fetchJson,
  formatRedactedHttpError,
  parseAllowedBaseUrls,
  parseJsonSafely,
  parseRetryAfterMs,
  PluginHttpBodyLimitError,
  readBoundedText,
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
  });

  it("parses allowed base URLs with deduplication and credential rejection", () => {
    expect(
      parseAllowedBaseUrls(
        "https://api.example.com/v1, https://api.example.com/v2, https://eu.example.com",
      ),
    ).toEqual(["https://api.example.com", "https://eu.example.com"]);

    expect(
      parseAllowedBaseUrls(undefined, ["https://default.example.com/api"]),
    ).toEqual(["https://default.example.com"]);

    expect(() => parseAllowedBaseUrls("https://user:pass@example.com")).toThrow(
      "embedded credentials",
    );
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

  it("redacts explicit secrets, URL-encoded secrets, and token patterns before truncation", () => {
    const secret = "super/secret+token=42";
    const encoded = encodeURIComponent(secret);
    const body = `Unauthorized for Bearer abc.def.ghi token=${secret} encoded=${encoded} pat=ghp_1234567890abcdef`;

    const formatted = formatRedactedHttpError(401, body, {
      secrets: [secret],
      maxBodyChars: 120,
    });
    expect(formatted).toContain("HTTP 401:");
    expect(formatted).not.toContain(secret);
    expect(formatted).not.toContain(encoded);
    expect(formatted).not.toContain("abc.def.ghi");
    expect(formatted).not.toContain("ghp_1234567890abcdef");
    expect(formatted).toContain("[REDACTED]");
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
});
