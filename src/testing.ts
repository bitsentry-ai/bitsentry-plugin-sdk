import type {
  DesktopPluginCodeActionContext,
  DesktopPluginCodeHostContext,
  DesktopPluginOperationContext,
} from "./index.js";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Overrides for createTestOperationContext. */
export type TestOperationContextOverrides =
  Partial<DesktopPluginOperationContext> & {
    /** Convenience relative deadline offset in milliseconds from now. */
    timeoutMs?: number;
  };

/** Creates a DesktopPluginOperationContext suitable for deterministic plugin unit tests. */
export function createTestOperationContext(
  overrides?: TestOperationContextOverrides,
): DesktopPluginOperationContext {
  const deadlineAt =
    overrides?.deadlineAt ?? Date.now() + (overrides?.timeoutMs ?? 30_000);
  return {
    executionId: overrides?.executionId ?? "test-execution-1",
    deadlineAt,
    signal: overrides?.signal,
  };
}

/** Creates a DesktopPluginCodeHostContext suitable for plugin unit tests. */
export function createTestHostContext(
  overrides?: Partial<DesktopPluginCodeHostContext>,
): DesktopPluginCodeHostContext {
  return {
    pluginRoot: overrides?.pluginRoot ?? "/tmp/test-plugin",
    entryPath: overrides?.entryPath ?? "/tmp/test-plugin/dist/index.js",
    localPluginDirectories: overrides?.localPluginDirectories ?? [],
    reloadPlugins: overrides?.reloadPlugins ?? (() => Promise.resolve()),
  };
}

/** Creates a complete DesktopPluginCodeActionContext with sensible test defaults. */
export function createTestActionContext(
  overrides?: Partial<DesktopPluginCodeActionContext>,
): DesktopPluginCodeActionContext {
  return {
    pluginId: overrides?.pluginId ?? "test-plugin",
    actionId: overrides?.actionId ?? "test_action",
    auth: overrides?.auth ?? {},
    config: overrides?.config,
    input: overrides?.input ?? {},
    host: overrides?.host ?? createTestHostContext(),
    operation: overrides?.operation ?? createTestOperationContext(),
  };
}

/** Builds a Response containing JSON content. */
export function createJsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  const merged = new Headers(headers);
  if (!merged.has("content-type")) {
    merged.set("content-type", "application/json; charset=utf-8");
  }
  return new Response(JSON.stringify(body), { status, headers: merged });
}

/** Builds a Response containing plain text or HTML content. */
export function createTextResponse(
  body: string,
  status = 200,
  headers?: Record<string, string>,
): Response {
  const merged = new Headers(headers);
  if (!merged.has("content-type")) {
    merged.set("content-type", "text/plain; charset=utf-8");
  }
  return new Response(body, { status, headers: merged });
}

/** Recorded HTTP request captured by createStubFetch. */
export type StubFetchCall = {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
  signal: AbortSignal | null | undefined;
  redirect: RequestRedirect | undefined;
};

/** Declarative stub response entry accepted by createStubFetch. */
export type StubFetchDescriptor = {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  error?: Error;
  delayMs?: number;
};

/** Dynamic handler accepted by createStubFetch. */
export type StubFetchHandler = (
  call: StubFetchCall,
  callIndex: number,
) => Response | Promise<Response>;

/** Single step in a stub fetch sequence. */
export type StubFetchStep = Response | StubFetchDescriptor | StubFetchHandler;

/** Callable fetch stub exposing recorded calls. */
export type StubFetch = typeof fetch & {
  readonly calls: readonly StubFetchCall[];
};

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function resolveRequestMethod(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): string {
  if (init?.method !== undefined) {
    return init.method.toUpperCase();
  }
  if (typeof input !== "string" && !(input instanceof URL)) {
    return input.method.toUpperCase();
  }
  return "GET";
}

function resolveRequestHeaders(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Headers {
  if (init?.headers !== undefined) {
    return new Headers(init.headers);
  }
  if (input instanceof Request) {
    return new Headers(input.headers);
  }
  return new Headers();
}

function resolveRequestSignal(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): AbortSignal | null | undefined {
  if (init?.signal !== undefined) {
    return init.signal;
  }
  if (input instanceof Request) {
    return input.signal;
  }
  return undefined;
}

function resolveRequestRedirect(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): RequestRedirect | undefined {
  if (init?.redirect !== undefined) {
    return init.redirect;
  }
  if (input instanceof Request) {
    return input.redirect;
  }
  return undefined;
}

function resolveRequestBody(init: RequestInit | undefined): string | null {
  if (init?.body === undefined || init.body === null) {
    return null;
  }
  if (typeof init.body === "string") {
    return init.body;
  }
  if (init.body instanceof URLSearchParams) {
    return init.body.toString();
  }
  return "[binary body]";
}

function toAbortError(signal: AbortSignal | null | undefined): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

function waitWithSignal(
  delayMs: number,
  signal: AbortSignal | null | undefined,
): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(toAbortError(signal));
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(toAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function resolveStep(
  step: StubFetchStep,
  call: StubFetchCall,
  callIndex: number,
): Promise<Response> {
  if (step instanceof Response) {
    return step;
  }
  if (typeof step === "function") {
    return step(call, callIndex);
  }
  if (step.delayMs !== undefined) {
    await waitWithSignal(step.delayMs, call.signal);
  }
  if (step.error !== undefined) {
    throw step.error;
  }
  const status = step.status ?? 200;
  if (step.json !== undefined) {
    return createJsonResponse(step.json, status, step.headers);
  }
  return createTextResponse(step.text ?? "", status, step.headers);
}

/**
 * Creates a fetch stub for behavioral tests that records requests, honors
 * Request object properties and AbortSignal cancellation during delays, and
 * enforces redirect: "error" on 3xx responses just like Node's native fetch.
 */
export function createStubFetch(
  stepsOrHandler: readonly StubFetchStep[] | StubFetchHandler,
): StubFetch {
  const calls: StubFetchCall[] = [];
  let cursor = 0;

  const stubFetch: typeof fetch = async (input, init) => {
    const callIndex = cursor;
    cursor += 1;

    const call: StubFetchCall = {
      url: resolveRequestUrl(input),
      method: resolveRequestMethod(input, init),
      headers: resolveRequestHeaders(input, init),
      body: resolveRequestBody(init),
      signal: resolveRequestSignal(input, init),
      redirect: resolveRequestRedirect(input, init),
    };
    calls.push(call);

    if (call.signal?.aborted === true) {
      throw toAbortError(call.signal);
    }

    let response: Response;
    if (typeof stepsOrHandler === "function") {
      response = await stepsOrHandler(call, callIndex);
    } else {
      const step = stepsOrHandler.at(callIndex);
      if (step === undefined) {
        throw new Error(
          `Unexpected fetch call #${String(callIndex + 1)} to ${call.method} ${call.url}.`,
        );
      }
      response = await resolveStep(step, call, callIndex);
    }

    if (call.redirect === "error" && REDIRECT_STATUSES.has(response.status)) {
      throw new TypeError("fetch failed", {
        cause: new Error("unexpected redirect"),
      });
    }
    return response;
  };

  return Object.assign(stubFetch, { calls });
}
