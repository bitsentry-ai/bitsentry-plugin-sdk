/** Object keys disallowed in serialized JSON payloads to prevent prototype pollution. */
export const RESERVED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** Maximum nesting depth allowed when validating JSON-serializable values. */
export const DEFAULT_MAX_JSON_DEPTH = 32;

/** Options controlling JSON-serializability validation. */
export type JsonValidationOptions = {
  /** Additional object keys rejected at any nesting level (for example credential keys). */
  forbiddenKeys?: ReadonlySet<string>;
  /** Maximum object/array nesting depth (defaults to 32). */
  maxDepth?: number;
};

/** Result of validating whether a value is safely JSON-serializable. */
export type JsonValidationResult = { ok: true } | { ok: false; reason: string };

type NodeCheckResult =
  { ok: true; height: number } | { ok: false; reason: string };

/**
 * Checks whether a value is a plain object whose prototype is either null or
 * the root Object.prototype of its realm (safe across worker/VM realms while
 * rejecting Object.create(Object.create(null)) with inherited properties).
 */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === null || prototype === Object.prototype) {
    return true;
  }
  return (
    typeof prototype === "object" &&
    Object.getPrototypeOf(prototype) === null &&
    Object.hasOwn(prototype, "hasOwnProperty") &&
    Object.hasOwn(prototype, "toString")
  );
}

type ValidationState = {
  seen: Set<object>;
  validatedHeights: Map<object, number>;
  forbiddenKeys: ReadonlySet<string> | undefined;
  maxDepth: number;
};

function checkMemoizedNode(
  node: object,
  state: ValidationState,
  depth: number,
): NodeCheckResult | undefined {
  if (state.seen.has(node)) {
    return {
      ok: false,
      reason: "Circular reference is not JSON-serializable.",
    };
  }
  const knownHeight = state.validatedHeights.get(node);
  if (knownHeight === undefined) {
    return undefined;
  }
  if (depth + knownHeight > state.maxDepth) {
    return {
      ok: false,
      reason: `Value exceeds maximum JSON nesting depth of ${String(state.maxDepth)}.`,
    };
  }
  return { ok: true, height: knownHeight };
}

function validateArray(
  items: readonly unknown[],
  state: ValidationState,
  depth: number,
): NodeCheckResult {
  const cached = checkMemoizedNode(items, state, depth);
  if (cached !== undefined) {
    return cached;
  }
  state.seen.add(items);
  let maxChildHeight = 0;
  try {
    for (const item of items) {
      const result = validateJsonNode(item, state, depth + 1);
      if (!result.ok) {
        return result;
      }
      if (result.height + 1 > maxChildHeight) {
        maxChildHeight = result.height + 1;
      }
    }
    state.validatedHeights.set(items, maxChildHeight);
    return { ok: true, height: maxChildHeight };
  } finally {
    state.seen.delete(items);
  }
}

function validateRecord(
  record: Record<string, unknown>,
  state: ValidationState,
  depth: number,
): NodeCheckResult {
  const cached = checkMemoizedNode(record, state, depth);
  if (cached !== undefined) {
    return cached;
  }
  state.seen.add(record);
  let maxChildHeight = 0;
  try {
    for (const [key, item] of Object.entries(record)) {
      if (RESERVED_OBJECT_KEYS.has(key)) {
        return {
          ok: false,
          reason: `Reserved object key "${key}" is not allowed.`,
        };
      }
      if (state.forbiddenKeys?.has(key) === true) {
        return {
          ok: false,
          reason: `Forbidden object key "${key}" is not allowed.`,
        };
      }
      const result = validateJsonNode(item, state, depth + 1);
      if (!result.ok) {
        return result;
      }
      if (result.height + 1 > maxChildHeight) {
        maxChildHeight = result.height + 1;
      }
    }
    state.validatedHeights.set(record, maxChildHeight);
    return { ok: true, height: maxChildHeight };
  } finally {
    state.seen.delete(record);
  }
}

function validateJsonNode(
  value: unknown,
  state: ValidationState,
  depth: number,
): NodeCheckResult {
  if (depth > state.maxDepth) {
    return {
      ok: false,
      reason: `Value exceeds maximum JSON nesting depth of ${String(state.maxDepth)}.`,
    };
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return { ok: true, height: 0 };
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return { ok: true, height: 0 };
    }
    return {
      ok: false,
      reason: "Non-finite numbers are not JSON-serializable.",
    };
  }
  if (Array.isArray(value)) {
    return validateArray(value, state, depth);
  }
  if (!isPlainObject(value)) {
    return {
      ok: false,
      reason: "Only plain objects, arrays, and JSON primitives are allowed.",
    };
  }
  return validateRecord(value, state, depth);
}

/**
 * Validates that a value is safely JSON-serializable: finite primitives, arrays,
 * and plain objects with no cycles, bounded depth, O(N) DAG memoization, and no
 * reserved prototype keys.
 */
export function validateJsonValue(
  value: unknown,
  options?: JsonValidationOptions,
): JsonValidationResult {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_JSON_DEPTH;
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    return {
      ok: false,
      reason: "maxDepth must be a non-negative integer.",
    };
  }
  const state: ValidationState = {
    seen: new Set<object>(),
    validatedHeights: new Map<object, number>(),
    forbiddenKeys: options?.forbiddenKeys,
    maxDepth,
  };
  const result = validateJsonNode(value, state, 0);
  if (!result.ok) {
    return result;
  }
  return { ok: true };
}

/**
 * Returns true when a value is safely JSON-serializable with no cycles,
 * non-plain objects, or reserved prototype keys.
 */
export function isJsonSerializableValue(
  value: unknown,
  options?: JsonValidationOptions,
): boolean {
  return validateJsonValue(value, options).ok;
}
