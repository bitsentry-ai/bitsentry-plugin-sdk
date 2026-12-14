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

/**
 * Checks whether a value is a plain object whose prototype is either null or
 * the root Object prototype of its realm (safe across worker/VM realms).
 */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    prototype === null ||
    (typeof prototype === "object" && Object.getPrototypeOf(prototype) === null)
  );
}

function validateArray(
  items: readonly unknown[],
  seen: Set<object>,
  forbiddenKeys: ReadonlySet<string> | undefined,
  maxDepth: number,
  depth: number,
): JsonValidationResult {
  if (seen.has(items)) {
    return {
      ok: false,
      reason: "Circular reference is not JSON-serializable.",
    };
  }
  seen.add(items);
  try {
    for (const item of items) {
      const result = validateJsonNode(
        item,
        seen,
        forbiddenKeys,
        maxDepth,
        depth + 1,
      );
      if (!result.ok) {
        return result;
      }
    }
    return { ok: true };
  } finally {
    seen.delete(items);
  }
}

function validateRecord(
  record: Record<string, unknown>,
  seen: Set<object>,
  forbiddenKeys: ReadonlySet<string> | undefined,
  maxDepth: number,
  depth: number,
): JsonValidationResult {
  if (seen.has(record)) {
    return {
      ok: false,
      reason: "Circular reference is not JSON-serializable.",
    };
  }
  seen.add(record);
  try {
    for (const [key, item] of Object.entries(record)) {
      if (RESERVED_OBJECT_KEYS.has(key)) {
        return {
          ok: false,
          reason: `Reserved object key "${key}" is not allowed.`,
        };
      }
      if (forbiddenKeys?.has(key) === true) {
        return {
          ok: false,
          reason: `Forbidden object key "${key}" is not allowed.`,
        };
      }
      const result = validateJsonNode(
        item,
        seen,
        forbiddenKeys,
        maxDepth,
        depth + 1,
      );
      if (!result.ok) {
        return result;
      }
    }
    return { ok: true };
  } finally {
    seen.delete(record);
  }
}

function validateJsonNode(
  value: unknown,
  seen: Set<object>,
  forbiddenKeys: ReadonlySet<string> | undefined,
  maxDepth: number,
  depth: number,
): JsonValidationResult {
  if (depth > maxDepth) {
    return {
      ok: false,
      reason: `Value exceeds maximum JSON nesting depth of ${String(maxDepth)}.`,
    };
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return { ok: true };
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: "Non-finite numbers are not JSON-serializable.",
    };
  }
  if (Array.isArray(value)) {
    return validateArray(value, seen, forbiddenKeys, maxDepth, depth);
  }
  if (!isPlainObject(value)) {
    return {
      ok: false,
      reason: "Only plain objects, arrays, and JSON primitives are allowed.",
    };
  }
  return validateRecord(value, seen, forbiddenKeys, maxDepth, depth);
}

/**
 * Validates that a value is safely JSON-serializable: finite primitives, arrays,
 * and plain objects with no cycles, bounded depth, and no reserved prototype keys.
 */
export function validateJsonValue(
  value: unknown,
  options?: JsonValidationOptions,
): JsonValidationResult {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_JSON_DEPTH;
  return validateJsonNode(
    value,
    new Set<object>(),
    options?.forbiddenKeys,
    maxDepth,
    0,
  );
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
