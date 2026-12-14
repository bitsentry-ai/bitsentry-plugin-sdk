import type { DesktopPluginOperationContext } from "./index.js";
import { isPlainObject } from "./json.js";

/** Default HTTP request timeout in milliseconds when no operation deadline is provided. */
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/** Default maximum HTTP response body size in bytes (2 MiB). */
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

const DEFAULT_MAX_ERROR_BODY_CHARS = 300;
const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 5_000;
const DEFAULT_MAX_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

const REDACTION_PATTERNS: readonly [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{10,}\b/g, "[REDACTED]"],
  [/\bsntrys?_[A-Za-z0-9._+/=-]{10,}\b/g, "[REDACTED]"],
  [/\bph[cx]_[A-Za-z0-9_]{10,}\b/g, "[REDACTED]"],
  [/\bol_api_[A-Za-z0-9_]{10,}\b/g, "[REDACTED]"],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    "[REDACTED]",
  ],
  [
    /\b(access_?token|refresh_?token|id_?token|api_?key|client_?secret|secret|password|passwd|token|authorization)=([^&\s"',;]+)/gi,
    "$1=[REDACTED]",
  ],
];

/** Error thrown when an HTTP response body exceeds the configured byte limit. */
export class PluginHttpBodyLimitError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(
      `Response body exceeded maximum allowed size of ${String(maxBytes)} bytes.`,
    );
    this.name = "PluginHttpBodyLimitError";
    this.maxBytes = maxBytes;
  }
}

/** Return value of deadlineSignal combining operation cancellation and timeout. */
export type DeadlineSignalResult = {
  signal: AbortSignal;
  remainingMs: number;
  cleanup: () => void;
};

function computeRemainingMs(
  operation: DesktopPluginOperationContext | undefined,
  defaultTimeoutMs: number | undefined,
): number {
  if (
    defaultTimeoutMs !== undefined &&
    (!Number.isFinite(defaultTimeoutMs) || defaultTimeoutMs <= 0)
  ) {
    throw new RangeError("defaultTimeoutMs must be a positive finite number.");
  }
  const deadlineAt = operation?.deadlineAt;
  if (deadlineAt !== undefined && Number.isFinite(deadlineAt)) {
    const fromDeadline = Math.max(0, Math.floor(deadlineAt - Date.now()));
    if (defaultTimeoutMs !== undefined) {
      return Math.min(defaultTimeoutMs, fromDeadline);
    }
    return fromDeadline;
  }
  return defaultTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
}

/**
 * Builds an AbortSignal bounded by operation.signal, operation.deadlineAt, and
 * defaultTimeoutMs using native AbortSignal.timeout and AbortSignal.any.
 */
export function deadlineSignal(
  operation?: DesktopPluginOperationContext,
  defaultTimeoutMs?: number,
): DeadlineSignalResult {
  const noop = (): void => undefined;
  const parentSignal = operation?.signal;
  if (parentSignal?.aborted === true) {
    return { signal: parentSignal, remainingMs: 0, cleanup: noop };
  }

  const remainingMs = computeRemainingMs(operation, defaultTimeoutMs);
  if (remainingMs <= 0) {
    return {
      signal: AbortSignal.abort(
        new DOMException("Operation deadline exceeded.", "TimeoutError"),
      ),
      remainingMs: 0,
      cleanup: noop,
    };
  }

  const timeoutSignal = AbortSignal.timeout(remainingMs);
  if (parentSignal === undefined) {
    return { signal: timeoutSignal, remainingMs, cleanup: noop };
  }
  return {
    signal: AbortSignal.any([parentSignal, timeoutSignal]),
    remainingMs,
    cleanup: noop,
  };
}

function normalizeOriginEntry(rawEntry: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawEntry);
  } catch (cause) {
    throw new Error(`Invalid allowed base URL "${rawEntry}".`, { cause });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Allowed base URL "${rawEntry}" must use http: or https:.`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(
      `Allowed base URL "${rawEntry}" cannot contain embedded credentials.`,
    );
  }
  return parsed.origin;
}

/**
 * Parses a comma-separated environment allowlist of base URLs into unique
 * normalized origins, falling back to defaults when unset or empty.
 */
export function parseAllowedBaseUrls(
  envValue: string | undefined,
  defaults: readonly string[] = [],
): string[] {
  let rawItems: string[] = [];
  if (envValue !== undefined) {
    rawItems = envValue
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  const source = rawItems.length > 0 ? rawItems : defaults;
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const item of source) {
    const origin = normalizeOriginEntry(item);
    if (!seen.has(origin)) {
      seen.add(origin);
      origins.push(origin);
    }
  }
  return origins;
}

/** Options controlling validateBaseUrl enforcement. */
export type ValidateBaseUrlOptions = {
  /** Optional list of allowed origins or base URLs. An empty array rejects all URLs. */
  allowedOrigins?: readonly string[];
  /** Allows http: URLs in addition to https: when true (defaults to false). */
  allowHttp?: boolean;
  /** Preserves the URL pathname (without trailing slashes) instead of normalizing to "/". */
  preservePath?: boolean;
};

/**
 * Validates and normalizes a plugin base URL. Rejects embedded credentials,
 * query strings, fragments, non-HTTPS protocols (unless allowHttp is true),
 * and origins outside allowedOrigins when provided.
 */
export function validateBaseUrl(
  rawUrl: string,
  options?: ValidateBaseUrlOptions,
): URL {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error("Base URL is required.");
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error("Base URL must not include a query string or fragment.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause) {
    throw new Error(`Invalid base URL "${trimmed}".`, { cause });
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Base URL must not contain embedded credentials.");
  }

  const allowHttp = options?.allowHttp === true;
  if (
    parsed.protocol !== "https:" &&
    !(allowHttp && parsed.protocol === "http:")
  ) {
    if (allowHttp) {
      throw new Error(
        `Base URL protocol "${parsed.protocol}" is not allowed; use https: or http:.`,
      );
    }
    throw new Error(
      `Base URL protocol "${parsed.protocol}" is not allowed; use https:.`,
    );
  }

  if (options?.allowedOrigins !== undefined) {
    const allowed = new Set(
      options.allowedOrigins.map((entry) => normalizeOriginEntry(entry)),
    );
    if (!allowed.has(parsed.origin)) {
      throw new Error(
        `Base URL origin "${parsed.origin}" is not in the allowed origins list.`,
      );
    }
  }

  if (options?.preservePath === true) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  } else {
    parsed.pathname = "/";
  }
  return parsed;
}

function abortReasonToError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  if (typeof reason === "string" && reason.length > 0) {
    return new DOMException(reason, "AbortError");
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

function checkContentLengthHeader(response: Response, maxBytes: number): void {
  const header = response.headers.get("content-length");
  if (header === null || !/^\d+$/.test(header.trim())) {
    return;
  }
  const declared = Number.parseInt(header.trim(), 10);
  if (declared > maxBytes) {
    throw new PluginHttpBodyLimitError(maxBytes);
  }
}

async function readChunkWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal === undefined) {
    return reader.read();
  }
  if (signal.aborted) {
    throw abortReasonToError(signal);
  }
  return new Promise<ReadableStreamReadResult<Uint8Array>>(
    (resolve, reject) => {
      const onAbort = (): void => {
        const error = abortReasonToError(signal);
        void reader.cancel(error).catch(() => undefined);
        reject(error);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      reader.read().then(
        (result) => {
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(
            error instanceof Error ? error : new Error("Stream read failed."),
          );
        },
      );
    },
  );
}

/**
 * Reads a Response body as UTF-8 text while enforcing both maxBytes and an
 * optional AbortSignal (cancelling stalled streams promptly when aborted).
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("maxBytes must be a non-negative integer.");
  }
  if (signal?.aborted === true) {
    await response.body?.cancel().catch(() => undefined);
    throw abortReasonToError(signal);
  }

  try {
    checkContentLengthHeader(response, maxBytes);
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }

  if (response.body === null) {
    return "";
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const chunks: string[] = [];
  let totalBytes = 0;

  try {
    for (
      let next = await readChunkWithSignal(reader, signal);
      !next.done;
      next = await readChunkWithSignal(reader, signal)
    ) {
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PluginHttpBodyLimitError(maxBytes);
      }
      chunks.push(decoder.decode(next.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    reader.releaseLock();
  }
}

/** Result of parsing a JSON text body safely without throwing SyntaxError. */
export type SafeJsonParseResult =
  { ok: true; value: unknown } | { ok: false; error: string };

/**
 * Parses a JSON string and returns a structured error instead of an opaque
 * SyntaxError (with clear diagnostics for empty or HTML responses).
 */
export function parseJsonSafely(
  text: string,
  label = "Response",
): SafeJsonParseResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: `${label} body was empty; expected JSON.`,
    };
  }
  try {
    const value: unknown = JSON.parse(trimmed);
    return { ok: true, value };
  } catch {
    if (/^<!doctype\s+html\b|^<html\b|^<[a-z!/]/i.test(trimmed)) {
      return {
        ok: false,
        error: `${label} returned HTML instead of JSON.`,
      };
    }
    return {
      ok: false,
      error: `${label} returned invalid JSON.`,
    };
  }
}

/**
 * Parses an HTTP Retry-After header (either integer delta-seconds or HTTP-date)
 * into a delay in milliseconds clamped to [0, maxMs].
 */
export function parseRetryAfterMs(
  header: string | null,
  maxMs = DEFAULT_MAX_RETRY_AFTER_MS,
): number | undefined {
  if (header === null) {
    return undefined;
  }
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Math.min(maxMs, seconds * 1000);
  }
  if (!Number.isNaN(Number(trimmed))) {
    return undefined;
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isFinite(parsedDate)) {
    return undefined;
  }
  const deltaMs = Math.max(0, parsedDate - Date.now());
  return Math.min(maxMs, deltaMs);
}

function redactText(
  text: string,
  secrets: readonly string[] | undefined,
): string {
  let redacted = text;
  if (secrets !== undefined) {
    for (const secret of secrets) {
      if (secret.length === 0) {
        continue;
      }
      redacted = redacted.split(secret).join("[REDACTED]");
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret && encoded.length > 0) {
        redacted = redacted.split(encoded).join("[REDACTED]");
      }
    }
  }
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/** Options controlling formatRedactedHttpError. */
export type FormatRedactedHttpErrorOptions = {
  /** Maximum characters of response body included after redaction (defaults to 300). */
  maxBodyChars?: number;
  /** Additional secret strings to redact before truncation. */
  secrets?: readonly string[];
};

/**
 * Formats an HTTP error summary with secrets and common credential tokens
 * redacted before truncating the body excerpt.
 */
export function formatRedactedHttpError(
  status: number,
  bodyText: string,
  options?: FormatRedactedHttpErrorOptions,
): string {
  const maxBodyChars = options?.maxBodyChars ?? DEFAULT_MAX_ERROR_BODY_CHARS;
  const collapsed = bodyText.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return `HTTP ${String(status)}`;
  }
  const redacted = redactText(collapsed, options?.secrets);
  if (redacted.length <= maxBodyChars) {
    return `HTTP ${String(status)}: ${redacted}`;
  }
  return `HTTP ${String(status)}: ${redacted.slice(0, maxBodyChars)}...`;
}

/** Options for fetchJson. */
export type FetchJsonOptions = {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  /** Optional JSON payload; serialized with JSON.stringify and sets Content-Type if absent. */
  jsonBody?: unknown;
  operation?: DesktopPluginOperationContext;
  timeoutMs?: number;
  maxBytes?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** Allows retrying non-GET/HEAD requests only when the caller declares them idempotent. */
  idempotent?: boolean;
  /** Additional secret strings to redact from error messages. */
  secrets?: readonly string[];
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetchFn?: typeof fetch;
  /** Label used in JSON parse error messages. */
  label?: string;
  /** When true, allows an empty 2xx response body to succeed with data: undefined. */
  allowEmptyBody?: boolean;
};

/** Structured result returned by fetchJson. */
export type FetchJsonResult =
  | {
      ok: true;
      status: number;
      headers: Headers;
      data: unknown;
      attempts: number;
    }
  | {
      ok: false;
      status: number;
      headers?: Headers;
      error: string;
      bodyText?: string;
      attempts: number;
      timedOut?: boolean;
    };

function isAbortOrTimeoutError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) {
    return true;
  }
  if (error instanceof DOMException) {
    return error.name === "AbortError" || error.name === "TimeoutError";
  }
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function isTimeoutReason(error: unknown, signal: AbortSignal): boolean {
  const reason: unknown = signal.aborted ? signal.reason : error;
  return (
    (reason instanceof DOMException || reason instanceof Error) &&
    reason.name === "TimeoutError"
  );
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (/redirect/i.test(error.message)) {
    return true;
  }
  const cause: unknown = error.cause;
  if (cause instanceof Error && /redirect/i.test(cause.message)) {
    return true;
  }
  if (
    isPlainObject(cause) &&
    typeof cause.message === "string" &&
    /redirect/i.test(cause.message)
  ) {
    return true;
  }
  return false;
}

function computeBackoffMs(
  attempt: number,
  retryAfterHeader: string | null,
  baseBackoffMs: number,
  maxBackoffMs: number,
): number {
  const fromHeader = parseRetryAfterMs(retryAfterHeader, maxBackoffMs);
  if (fromHeader !== undefined) {
    return fromHeader;
  }
  const exponential = Math.min(
    maxBackoffMs,
    baseBackoffMs * 2 ** (attempt - 1),
  );
  return Math.floor(exponential * (0.5 + Math.random() * 0.5));
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortReasonToError(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReasonToError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function buildRequestInit(
  method: string,
  options: FetchJsonOptions | undefined,
  signal: AbortSignal,
): RequestInit {
  const headers = new Headers(options?.headers);
  if (!headers.has("accept")) {
    headers.set("accept", "application/json");
  }
  let body: BodyInit | null | undefined = options?.body;
  if (options?.jsonBody !== undefined) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    body = JSON.stringify(options.jsonBody);
  }
  return {
    method,
    headers,
    body,
    redirect: "error",
    signal,
  };
}

function formatThrownFetchError(
  error: unknown,
  signal: AbortSignal,
  secrets: readonly string[] | undefined,
  attempts: number,
): FetchJsonResult {
  if (error instanceof PluginHttpBodyLimitError) {
    return { ok: false, status: 0, error: error.message, attempts };
  }
  if (isRedirectError(error)) {
    return {
      ok: false,
      status: 0,
      error: "HTTP redirects are not allowed.",
      attempts,
    };
  }
  if (isAbortOrTimeoutError(error, signal)) {
    const timedOut = isTimeoutReason(error, signal);
    let message = "HTTP request was cancelled.";
    if (timedOut) {
      message = "HTTP request timed out.";
    }
    return { ok: false, status: 0, error: message, attempts, timedOut };
  }
  const rawMessage =
    error instanceof Error ? error.message : "Network request failed.";
  return {
    ok: false,
    status: 0,
    error: redactText(rawMessage, secrets),
    attempts,
  };
}

async function handleResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  options: FetchJsonOptions | undefined,
  attempts: number,
): Promise<FetchJsonResult> {
  const bodyText = await readBoundedText(response, maxBytes, signal);
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      headers: response.headers,
      error: formatRedactedHttpError(response.status, bodyText, {
        secrets: options?.secrets,
      }),
      bodyText: redactText(bodyText, options?.secrets),
      attempts,
    };
  }
  if (
    (response.status === 204 || options?.allowEmptyBody === true) &&
    bodyText.trim().length === 0
  ) {
    return {
      ok: true,
      status: response.status,
      headers: response.headers,
      data: undefined,
      attempts,
    };
  }
  const parsed = parseJsonSafely(bodyText, options?.label);
  if (!parsed.ok) {
    return {
      ok: false,
      status: response.status,
      headers: response.headers,
      error: parsed.error,
      bodyText: redactText(bodyText, options?.secrets),
      attempts,
    };
  }
  return {
    ok: true,
    status: response.status,
    headers: response.headers,
    data: parsed.value,
    attempts,
  };
}

/**
 * Fetches JSON with strict safety defaults: redirect: "error", a single shared
 * deadline across headers, retries, and body read, bounded response size,
 * redacted error reporting, and retries restricted to GET/HEAD or explicit
 * idempotent requests.
 */
export async function fetchJson(
  url: string | URL,
  options?: FetchJsonOptions,
): Promise<FetchJsonResult> {
  const method = (options?.method ?? "GET").toUpperCase();
  const canRetry =
    options?.idempotent === true || method === "GET" || method === "HEAD";
  let maxRetries = 0;
  if (canRetry) {
    maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
  }
  const maxAttempts = Math.max(1, 1 + maxRetries);
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BODY_BYTES;
  const baseBackoffMs = options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const maxBackoffMs = options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;

  const deadline = deadlineSignal(
    options?.operation,
    options?.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
  );
  const { signal } = deadline;

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const hasMoreAttempts = attempt < maxAttempts;
      try {
        const init = buildRequestInit(method, options, signal);
        const response = await fetchFn(url, init);
        if (hasMoreAttempts && RETRYABLE_HTTP_STATUSES.has(response.status)) {
          const delayMs = computeBackoffMs(
            attempt,
            response.headers.get("retry-after"),
            baseBackoffMs,
            maxBackoffMs,
          );
          await response.body?.cancel().catch(() => undefined);
          await sleepWithSignal(delayMs, signal);
          continue;
        }
        return await handleResponse(
          response,
          maxBytes,
          signal,
          options,
          attempt,
        );
      } catch (error) {
        const nonRetryable =
          !hasMoreAttempts ||
          error instanceof PluginHttpBodyLimitError ||
          isRedirectError(error) ||
          isAbortOrTimeoutError(error, signal);
        if (nonRetryable) {
          return formatThrownFetchError(
            error,
            signal,
            options?.secrets,
            attempt,
          );
        }
        const delayMs = computeBackoffMs(
          attempt,
          null,
          baseBackoffMs,
          maxBackoffMs,
        );
        try {
          await sleepWithSignal(delayMs, signal);
        } catch (sleepError) {
          return formatThrownFetchError(
            sleepError,
            signal,
            options?.secrets,
            attempt,
          );
        }
      }
    }
    return {
      ok: false,
      status: 0,
      error: "HTTP request failed after all retry attempts.",
      attempts: maxAttempts,
    };
  } finally {
    deadline.cleanup();
  }
}
