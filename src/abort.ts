/** Converts an AbortSignal's reason into an Error instance. */
export function toAbortError(signal: AbortSignal | null | undefined): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  if (typeof reason === "string" && reason.length > 0) {
    return new DOMException(reason, "AbortError");
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

/** Resolves after ms, or rejects with the signal's abort error once it aborts. */
export function sleepWithSignal(
  ms: number,
  signal: AbortSignal | null | undefined,
): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(toAbortError(signal));
  }
  if (ms <= 0) {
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
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
