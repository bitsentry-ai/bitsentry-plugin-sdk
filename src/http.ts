import type { DesktopPluginOperationContext } from "./index.js";
import { isPlainObject } from "./json.js";

/** Default HTTP request timeout in milliseconds when no operation deadline is provided. */
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/** Default maximum HTTP response body size in bytes (2 MiB). */
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

const MAX_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_MAX_ERROR_BODY_CHARS = 300;
const MAX_RETURNED_BODY_TEXT_CHARS = 4_096;
const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 5_000;
const DEFAULT_MAX_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const EMPTY_BODY_STATUSES = new Set([204, 205, 304]);

const REDACTION_PATTERNS: readonly [RegExp, string][] = [
  [/(https?:\/\/)([^:@\s/]+):([^@\s/]+)@/gi, "$1$2:[REDACTED]@"],
  [/\b(Bearer|Basic|Token|Api-?Key)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}(?![A-Za-z0-9_])/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{10,}(?![A-Za-z0-9_])/g, "[REDACTED]"],
  [/\bsntrys?_[A-Za-z0-9._+/=-]{10,}(?![A-Za-z0-9._+/=-])/g, "[REDACTED]"],
  [/\bph[cx]_[A-Za-z0-9_]{10,}(?![A-Za-z0-9_])/g, "[REDACTED]"],
  [/\bol_api_[A-Za-z0-9_]{10,}(?![A-Za-z0-9_])/g, "[REDACTED]"],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9._+/=-])/g,
    "[REDACTED]",
  ],
  [
    /("[A-Za-z0-9_-]*(?:token|secret|password|passwd|api_?key|authorization|credential)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi,
    "$1[REDACTED]$3",
  ],
  [
    /((?:^|[\s,{])(?:x-)?[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[-_]?key|authorization)\s*:\s*)(?:(?:Bearer|Basic|Token|Api-?Key)\s+)?([^\s"',;}\]]+)/gi,
    "$1[REDACTED]",
  ],
  [
    /((?:^|[?&;\s,"'])(?:[A-Za-z0-9_-]*[_-])?(?:access_?token|refresh_?token|id_?token|session_?token|auth_?token|private_?token|api_?key|client_?secret|secret|password|passwd|token|authorization)=)([^&\s"',;]+)/gi,
    "$1[REDACTED]",
  ],
];

/** Error thrown when an HTTP response body exceeds the configured byte limit. */
export class PluginHttpBodyLimitError extends Error {
  readonly code = "PLUGIN_HTTP_BODY_LIMIT";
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

function sanitizeUrlForError(rawUrl: string): string {
  return rawUrl.replace(/(https?:\/\/)([^/@\s]+)@/gi, "$1[REDACTED]@");
}

function clampTimeoutMs(ms: number): number {
  if (ms <= 0) {
    return 0;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.ceil(ms));
}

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
    const fromDeadline = clampTimeoutMs(deadlineAt - Date.now());
    if (defaultTimeoutMs !== undefined) {
      return Math.min(clampTimeoutMs(defaultTimeoutMs), fromDeadline);
    }
    return fromDeadline;
  }
  return clampTimeoutMs(defaultTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS);
}

/**
 * Builds an AbortSignal bounded by operation.signal, operation.deadlineAt, and
 * defaultTimeoutMs using native AbortSignal.timeout and AbortSignal.any.
 * Remaining durations are rounded to integers and clamped to Node's 32-bit timer ceiling.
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

type ParsedAllowedEntry = {
  origin: string;
  pathname: string;
  normalized: string;
};

function parseAllowedEntry(rawEntry: string): ParsedAllowedEntry {
  const safeDisplay = sanitizeUrlForError(rawEntry);
  let parsed: URL;
  try {
    parsed = new URL(rawEntry);
  } catch (cause) {
    throw new Error(`Invalid allowed base URL "${safeDisplay}".`, { cause });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `Allowed base URL "${safeDisplay}" must use http: or https:.`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Allowed base URL cannot contain embedded credentials.");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const normalized =
    pathname === "/" ? parsed.origin : `${parsed.origin}${pathname}`;
  return { origin: parsed.origin, pathname, normalized };
}

/**
 * Parses a comma-separated environment allowlist of base URLs into unique
 * normalized base URLs (origin, or origin plus path prefix when non-root),
 * falling back to defaults when unset or empty.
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
  const allowed: string[] = [];
  for (const item of source) {
    const entry = parseAllowedEntry(item);
    if (!seen.has(entry.normalized)) {
      seen.add(entry.normalized);
      allowed.push(entry.normalized);
    }
  }
  return allowed;
}

/** Options controlling validateBaseUrl enforcement. */
export type ValidateBaseUrlOptions = {
  /** Optional list of allowed origins or path-scoped base URLs. An empty array rejects all URLs. */
  allowedOrigins?: readonly string[];
  /** Allows http: URLs in addition to https: when true (defaults to false). */
  allowHttp?: boolean;
  /** Preserves the URL pathname (without trailing slashes) instead of normalizing to "/". */
  preservePath?: boolean;
};

function matchesAllowedEntry(
  candidateOrigin: string,
  candidatePath: string,
  entry: ParsedAllowedEntry,
): boolean {
  if (candidateOrigin !== entry.origin) {
    return false;
  }
  if (entry.pathname === "/") {
    return true;
  }
  return (
    candidatePath === entry.pathname ||
    candidatePath.startsWith(`${entry.pathname}/`)
  );
}

function assertValidProtocol(protocol: string, allowHttp: boolean): void {
  if (protocol === "https:" || (allowHttp && protocol === "http:")) {
    return;
  }
  if (allowHttp) {
    throw new Error(
      `Base URL protocol "${protocol}" is not allowed; use https: or http:.`,
    );
  }
  throw new Error(
    `Base URL protocol "${protocol}" is not allowed; use https:.`,
  );
}

function assertAllowedBaseUrl(
  parsed: URL,
  allowedOrigins: readonly string[] | undefined,
): void {
  if (allowedOrigins === undefined) {
    return;
  }
  const entries = allowedOrigins.map((item) => parseAllowedEntry(item));
  const matched = entries.some((entry) =>
    matchesAllowedEntry(parsed.origin, parsed.pathname, entry),
  );
  if (!matched) {
    const suffix = parsed.pathname === "/" ? "" : parsed.pathname;
    throw new Error(
      `Base URL "${parsed.origin}${suffix}" is not in the allowed origins list.`,
    );
  }
}

/**
 * Validates and normalizes a plugin base URL. Rejects embedded credentials,
 * query strings, fragments, non-HTTPS protocols (unless allowHttp is true),
 * and destinations outside allowedOrigins when provided (including path-prefix
 * enforcement when an allowlist entry includes a non-root path).
 *
 * Without allowedOrigins, this validates URL syntax, protocol, and credentials
 * without blocking private or loopback addresses so local-first Desktop users
 * can target self-hosted on-prem services.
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
    throw new Error(`Invalid base URL "${sanitizeUrlForError(trimmed)}".`, {
      cause,
    });
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Base URL must not contain embedded credentials.");
  }

  assertValidProtocol(parsed.protocol, options?.allowHttp === true);

  if (options?.preservePath === true) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  } else {
    parsed.pathname = "/";
  }

  assertAllowedBaseUrl(parsed, options?.allowedOrigins);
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replacePercentEncodedCaseInsensitive(
  text: string,
  encoded: string,
): string {
  const pattern = escapeRegExp(encoded).replace(
    /%([0-9A-Fa-f]{2})/g,
    (_match, hex: string) => `%(?:${hex.toLowerCase()}|${hex.toUpperCase()})`,
  );
  return text.replace(new RegExp(pattern, "g"), "[REDACTED]");
}

function redactSingleSecret(text: string, secret: string): string {
  let redacted = text.split(secret).join("[REDACTED]");

  const jsonEscaped = JSON.stringify(secret).slice(1, -1);
  if (jsonEscaped !== secret && jsonEscaped.length > 0) {
    redacted = redacted.split(jsonEscaped).join("[REDACTED]");
  }
  const slashEscaped = jsonEscaped.replace(/\//g, "\\/");
  if (slashEscaped !== jsonEscaped && slashEscaped.length > 0) {
    redacted = redacted.split(slashEscaped).join("[REDACTED]");
  }

  const encoded = encodeURIComponent(secret);
  if (encoded !== secret && encoded.length > 0) {
    redacted = replacePercentEncodedCaseInsensitive(redacted, encoded);
  }
  const formEncoded = encoded.replace(/%20/g, "+");
  if (formEncoded !== encoded && formEncoded.length > 0) {
    redacted = replacePercentEncodedCaseInsensitive(redacted, formEncoded);
  }

  return redacted;
}

function redactText(
  text: string,
  secrets: readonly string[] | undefined,
): string {
  let redacted = text;
  if (secrets !== undefined && secrets.length > 0) {
    const uniqueSorted = [...new Set(secrets)]
      .filter((secret) => secret.length > 0)
      .sort((a, b) => b.length - a.length);
    for (const secret of uniqueSorted) {
      redacted = redactSingleSecret(redacted, secret);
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
 * Formats an HTTP error summary with explicit secrets and common credential
 * patterns redacted before collapsing whitespace and truncating.
 */
export function formatRedactedHttpError(
  status: number,
  bodyText: string,
  options?: FormatRedactedHttpErrorOptions,
): string {
  const maxBodyChars = options?.maxBodyChars ?? DEFAULT_MAX_ERROR_BODY_CHARS;
  const redacted = redactText(bodyText, options?.secrets);
  const collapsed = redacted.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return `HTTP ${String(status)}`;
  }
  if (collapsed.length <= maxBodyChars) {
    return `HTTP ${String(status)}: ${collapsed}`;
  }
  return `HTTP ${String(status)}: ${collapsed.slice(0, maxBodyChars)}...`;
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

function isRedirectMessage(text: string): boolean {
  return /(?:unexpected|manual)\s+redirect|redirect\s+(?:mode|error|not\s+allowed)/i.test(
    text,
  );
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  if (isRedirectMessage(error.message)) {
    return true;
  }
  const cause: unknown = error.cause;
  if (cause instanceof Error && isRedirectMessage(cause.message)) {
    return true;
  }
  if (
    isPlainObject(cause) &&
    typeof cause.message === "string" &&
    isRedirectMessage(cause.message)
  ) {
    return true;
  }
  return false;
}

function isBodyLimitError(error: unknown): boolean {
  if (error instanceof PluginHttpBodyLimitError) {
    return true;
  }
  return error instanceof Error && error.name === "PluginHttpBodyLimitError";
}

function computeExponentialBackoffMs(
  attempt: number,
  baseBackoffMs: number,
  maxBackoffMs: number,
): number {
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

type PreparedFetchRequest = {
  method: string;
  headers: Headers;
  body: BodyInit | null | undefined;
  maxAttempts: number;
  maxBytes: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
};

function validateFiniteNonNegative(
  value: number,
  name: string,
): string | undefined {
  if (!Number.isFinite(value) || value < 0) {
    return `${name} must be a finite non-negative number.`;
  }
  return undefined;
}

function validateNumericFetchOptions(
  options: FetchJsonOptions | undefined,
):
  | { ok: true; maxBytes: number; baseBackoffMs: number; maxBackoffMs: number }
  | { ok: false; error: string } {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    return { ok: false, error: "maxBytes must be a non-negative integer." };
  }
  const baseBackoffMs = options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const maxBackoffMs = options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const baseError = validateFiniteNonNegative(baseBackoffMs, "baseBackoffMs");
  if (baseError !== undefined) {
    return { ok: false, error: baseError };
  }
  const maxError = validateFiniteNonNegative(maxBackoffMs, "maxBackoffMs");
  if (maxError !== undefined) {
    return { ok: false, error: maxError };
  }
  if (
    options?.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    return { ok: false, error: "timeoutMs must be a positive finite number." };
  }
  return { ok: true, maxBytes, baseBackoffMs, maxBackoffMs };
}

function prepareHeadersAndBody(
  options: FetchJsonOptions | undefined,
):
  | { ok: true; headers: Headers; body: BodyInit | null | undefined }
  | { ok: false; error: string } {
  if (
    options?.body !== undefined &&
    options.body !== null &&
    options.jsonBody !== undefined
  ) {
    return { ok: false, error: "Provide either body or jsonBody, not both." };
  }

  let headers: Headers;
  try {
    headers = new Headers(options?.headers);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid headers.";
    return { ok: false, error: message };
  }
  if (!headers.has("accept")) {
    headers.set("accept", "application/json");
  }

  let body: BodyInit | null | undefined = options?.body;
  if (options?.jsonBody !== undefined) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    try {
      body = JSON.stringify(options.jsonBody);
    } catch (error) {
      let message = "Failed to serialize jsonBody.";
      if (error instanceof Error) {
        message = error.message;
      }
      return { ok: false, error: message };
    }
  }
  return { ok: true, headers, body };
}

function prepareFetchRequest(
  options: FetchJsonOptions | undefined,
): { ok: true; value: PreparedFetchRequest } | { ok: false; error: string } {
  const numeric = validateNumericFetchOptions(options);
  if (!numeric.ok) {
    return numeric;
  }
  const payload = prepareHeadersAndBody(options);
  if (!payload.ok) {
    return payload;
  }

  const method = (options?.method ?? "GET").toUpperCase();
  const isReplayableBody = !(payload.body instanceof ReadableStream);
  const canRetry =
    isReplayableBody &&
    (options?.idempotent === true || method === "GET" || method === "HEAD");
  let maxRetries = 0;
  if (canRetry) {
    maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      return {
        ok: false,
        error: "maxRetries must be a non-negative integer.",
      };
    }
  }

  return {
    ok: true,
    value: {
      method,
      headers: payload.headers,
      body: payload.body,
      maxAttempts: 1 + maxRetries,
      maxBytes: numeric.maxBytes,
      baseBackoffMs: numeric.baseBackoffMs,
      maxBackoffMs: numeric.maxBackoffMs,
    },
  };
}

function extractCauseDetail(error: Error): string | undefined {
  const cause: unknown = error.cause;
  if (cause instanceof Error && cause.message.length > 0) {
    return cause.message;
  }
  if (isPlainObject(cause)) {
    if (typeof cause.message === "string" && cause.message.length > 0) {
      return cause.message;
    }
    if (typeof cause.code === "string" && cause.code.length > 0) {
      return cause.code;
    }
  }
  return undefined;
}

function formatThrownFetchError(
  error: unknown,
  signal: AbortSignal,
  secrets: readonly string[] | undefined,
  attempts: number,
): FetchJsonResult {
  if (isBodyLimitError(error)) {
    const message =
      error instanceof Error ? error.message : "Response body exceeded limit.";
    return { ok: false, status: 0, error: message, attempts };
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
  let rawMessage = "Network request failed.";
  if (error instanceof Error) {
    const causeDetail = extractCauseDetail(error);
    if (causeDetail !== undefined && !error.message.includes(causeDetail)) {
      rawMessage = `${error.message} (${causeDetail})`;
    } else {
      rawMessage = error.message;
    }
  }
  return {
    ok: false,
    status: 0,
    error: redactText(rawMessage, secrets),
    attempts,
  };
}

function capRedactedBodyText(
  bodyText: string,
  secrets: readonly string[] | undefined,
): string {
  const redacted = redactText(bodyText, secrets);
  if (redacted.length <= MAX_RETURNED_BODY_TEXT_CHARS) {
    return redacted;
  }
  return `${redacted.slice(0, MAX_RETURNED_BODY_TEXT_CHARS)}...`;
}

async function handleResponse(
  response: Response,
  method: string,
  maxBytes: number,
  signal: AbortSignal,
  options: FetchJsonOptions | undefined,
  attempts: number,
): Promise<FetchJsonResult> {
  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      status: 0,
      error: "HTTP redirects are not allowed.",
      attempts,
    };
  }
  const bodyText = await readBoundedText(response, maxBytes, signal);
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      headers: response.headers,
      error: formatRedactedHttpError(response.status, bodyText, {
        secrets: options?.secrets,
      }),
      bodyText: capRedactedBodyText(bodyText, options?.secrets),
      attempts,
    };
  }
  const emptyAllowed =
    method === "HEAD" ||
    EMPTY_BODY_STATUSES.has(response.status) ||
    options?.allowEmptyBody === true;
  if (emptyAllowed && bodyText.trim().length === 0) {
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
      bodyText: capRedactedBodyText(bodyText, options?.secrets),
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

function resolveRetryDelayMs(
  response: Response,
  attempt: number,
  prepared: PreparedFetchRequest,
  deadlineAtMs: number,
): number | undefined {
  const retryAfter = parseRetryAfterMs(
    response.headers.get("retry-after"),
    DEFAULT_MAX_RETRY_AFTER_MS,
  );
  const delayMs =
    retryAfter ??
    computeExponentialBackoffMs(
      attempt,
      prepared.baseBackoffMs,
      prepared.maxBackoffMs,
    );
  const remainingBudgetMs = deadlineAtMs - Date.now();
  if (delayMs > prepared.maxBackoffMs || delayMs >= remainingBudgetMs) {
    return undefined;
  }
  return delayMs;
}

type FetchAttemptOutcome =
  { retry: true; delayMs: number } | { retry: false; result: FetchJsonResult };

async function runSingleFetchAttempt(
  url: string | URL,
  fetchFn: typeof fetch,
  prepared: PreparedFetchRequest,
  options: FetchJsonOptions | undefined,
  signal: AbortSignal,
  attempt: number,
  deadlineAtMs: number,
): Promise<FetchAttemptOutcome> {
  const hasMoreAttempts = attempt < prepared.maxAttempts;
  try {
    const response = await fetchFn(url, {
      method: prepared.method,
      headers: new Headers(prepared.headers),
      body: prepared.body,
      redirect: "error",
      signal,
    });
    if (hasMoreAttempts && RETRYABLE_HTTP_STATUSES.has(response.status)) {
      const delayMs = resolveRetryDelayMs(
        response,
        attempt,
        prepared,
        deadlineAtMs,
      );
      if (delayMs !== undefined) {
        await response.body?.cancel().catch(() => undefined);
        return { retry: true, delayMs };
      }
    }
    const result = await handleResponse(
      response,
      prepared.method,
      prepared.maxBytes,
      signal,
      options,
      attempt,
    );
    return { retry: false, result };
  } catch (error) {
    const nonRetryable =
      !hasMoreAttempts ||
      isBodyLimitError(error) ||
      isRedirectError(error) ||
      isAbortOrTimeoutError(error, signal);
    if (nonRetryable) {
      return {
        retry: false,
        result: formatThrownFetchError(
          error,
          signal,
          options?.secrets,
          attempt,
        ),
      };
    }
    const delayMs = computeExponentialBackoffMs(
      attempt,
      prepared.baseBackoffMs,
      prepared.maxBackoffMs,
    );
    if (delayMs >= deadlineAtMs - Date.now()) {
      return {
        retry: false,
        result: formatThrownFetchError(
          error,
          signal,
          options?.secrets,
          attempt,
        ),
      };
    }
    return { retry: true, delayMs };
  }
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
  const preparedResult = prepareFetchRequest(options);
  if (!preparedResult.ok) {
    return {
      ok: false,
      status: 0,
      error: preparedResult.error,
      attempts: 0,
    };
  }
  const prepared = preparedResult.value;
  const fetchFn = options?.fetchFn ?? globalThis.fetch;

  const deadline = deadlineSignal(options?.operation, options?.timeoutMs);
  const { signal } = deadline;
  const deadlineAtMs = Date.now() + deadline.remainingMs;

  try {
    for (let attempt = 1; attempt <= prepared.maxAttempts; attempt += 1) {
      const outcome = await runSingleFetchAttempt(
        url,
        fetchFn,
        prepared,
        options,
        signal,
        attempt,
        deadlineAtMs,
      );
      if (!outcome.retry) {
        return outcome.result;
      }
      try {
        await sleepWithSignal(outcome.delayMs, signal);
      } catch (sleepError) {
        return formatThrownFetchError(
          sleepError,
          signal,
          options?.secrets,
          attempt,
        );
      }
    }
    return {
      ok: false,
      status: 0,
      error: "HTTP request failed after all retry attempts.",
      attempts: prepared.maxAttempts,
    };
  } finally {
    deadline.cleanup();
  }
}
