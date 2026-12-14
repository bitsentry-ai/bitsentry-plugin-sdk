import {
  DEFAULT_MAX_JSON_DEPTH,
  isPlainObject,
  RESERVED_OBJECT_KEYS,
} from "./json.js";

const ISO_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Type guard that narrows unknown values to plain records (null-prototype or
 * root Object-prototype objects, excluding arrays and class instances).
 */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return isPlainObject(value);
}

/**
 * Returns the input when it is a plain record, or an empty object otherwise.
 */
export function readRecord(value: unknown): Record<string, unknown> {
  if (isPlainRecord(value)) {
    return value;
  }
  return {};
}

/**
 * Returns the input when it is a plain record, or undefined otherwise.
 */
export function readOptionalRecord(
  value: unknown,
): Record<string, unknown> | undefined {
  if (isPlainRecord(value)) {
    return value;
  }
  return undefined;
}

/**
 * Returns a trimmed non-empty string when given a string, or the fallback.
 */
export function readString(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return fallback;
}

/**
 * Returns a trimmed non-empty string, or undefined if missing or blank.
 */
export function readOptionalString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const normalized = value.trim();
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return undefined;
}

/**
 * Returns a trimmed non-empty string or throws a clear error naming the field.
 */
export function requireString(value: unknown, fieldName: string): string {
  const normalized = readOptionalString(value);
  if (normalized === undefined) {
    throw new Error(`${fieldName} is required.`);
  }
  return normalized;
}

/**
 * Extracts trimmed non-empty strings from an array, returning an empty array
 * for non-array inputs.
 */
export function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const normalized = item.trim();
      if (normalized.length > 0) {
        result.push(normalized);
      }
    }
  }
  return result;
}

/**
 * Coerces a finite number into an integer clamped between min (default 1) and max,
 * returning fallback when the input is not a finite number.
 */
export function boundedInteger(
  value: unknown,
  fallback: number,
  max: number,
  min = 1,
): number {
  const lower = Math.min(min, max);
  const upper = Math.max(min, max);
  if (typeof value === "number" && Number.isFinite(value)) {
    const clamped = Math.max(lower, Math.min(upper, Math.trunc(value)));
    return clamped === 0 ? 0 : clamped;
  }
  return fallback;
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(0, 0, 0, 0);
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function isValidTimeParts(
  hourText: string | undefined,
  minuteText: string | undefined,
  secondText: string | undefined,
): boolean {
  if (hourText === undefined || minuteText === undefined) {
    return true;
  }
  const hour = Number.parseInt(hourText, 10);
  const minute = Number.parseInt(minuteText, 10);
  const second = secondText === undefined ? 0 : Number.parseInt(secondText, 10);
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 60
  );
}

/**
 * Parses a valid ISO-8601 date or timestamp string (or valid Date instance),
 * returning undefined for malformed strings or rolled-over calendar dates.
 * Date-only strings parse as UTC midnight; timestamps without an explicit
 * offset follow ECMAScript local-time semantics.
 */
export function parseIsoDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    if (Number.isFinite(value.getTime())) {
      return new Date(value.getTime());
    }
    return undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (match === null) {
    return undefined;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (!isValidCalendarDate(year, month, day)) {
    return undefined;
  }
  if (!isValidTimeParts(match[4], match[5], match[6])) {
    return undefined;
  }
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) {
    return undefined;
  }
  return parsed;
}

function createSafeRecord(owned: WeakSet<object>): Record<string, unknown> {
  const created: unknown = Object.create(null);
  if (isPlainRecord(created)) {
    owned.add(created);
    return created;
  }
  const fallback: Record<string, unknown> = {};
  owned.add(fallback);
  return fallback;
}

function assertSafeKey(key: string): void {
  if (RESERVED_OBJECT_KEYS.has(key)) {
    throw new Error(
      `Disallowed reserved object key "${key}" in dotted key expansion.`,
    );
  }
}

function sanitizeNestedValue(
  value: unknown,
  owned: WeakSet<object>,
  seen: Set<object>,
  depth: number,
): unknown {
  if (depth > DEFAULT_MAX_JSON_DEPTH) {
    throw new Error(
      `Nested value exceeds maximum depth of ${String(DEFAULT_MAX_JSON_DEPTH)} in dotted key expansion.`,
    );
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new Error("Circular reference in dotted key expansion.");
    }
    seen.add(value);
    try {
      return value.map((item) =>
        sanitizeNestedValue(item, owned, seen, depth + 1),
      );
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  if (seen.has(value)) {
    throw new Error("Circular reference in dotted key expansion.");
  }
  seen.add(value);
  try {
    const copy = createSafeRecord(owned);
    for (const [key, entry] of Object.entries(value)) {
      assertSafeKey(key);
      copy[key] = sanitizeNestedValue(entry, owned, seen, depth + 1);
    }
    return copy;
  } finally {
    seen.delete(value);
  }
}

function assignDottedPath(
  root: Record<string, unknown>,
  parts: readonly string[],
  entry: unknown,
  owned: WeakSet<object>,
  seen: Set<object>,
): void {
  if (parts.length > DEFAULT_MAX_JSON_DEPTH) {
    throw new Error(
      `Dotted key depth exceeds maximum of ${String(DEFAULT_MAX_JSON_DEPTH)}.`,
    );
  }
  let target = root;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    assertSafeKey(part);
    if (index === parts.length - 1) {
      target[part] = sanitizeNestedValue(entry, owned, seen, index + 1);
      return;
    }
    const existing = Object.hasOwn(target, part) ? target[part] : undefined;
    let child: Record<string, unknown>;
    if (isPlainRecord(existing) && owned.has(existing)) {
      child = existing;
    } else if (isPlainRecord(existing)) {
      const sanitized = sanitizeNestedValue(existing, owned, seen, index + 1);
      child = isPlainRecord(sanitized) ? sanitized : createSafeRecord(owned);
    } else {
      child = createSafeRecord(owned);
    }
    target[part] = child;
    target = child;
  }
}

/**
 * Expands dotted keys (for example "agent.name") into nested null-prototype
 * records while recursively sanitizing nested objects/arrays, rejecting reserved
 * prototype-pollution keys (__proto__, constructor, prototype), enforcing a
 * depth limit, and never mutating the caller's input object.
 */
export function expandDottedKeysSafe(value: unknown): Record<string, unknown> {
  const owned = new WeakSet();
  const seen = new Set<object>();
  const expanded = createSafeRecord(owned);
  if (!isPlainRecord(value)) {
    return expanded;
  }

  const entries = Object.entries(value);
  for (const [key, entry] of entries) {
    if (!key.includes(".")) {
      assertSafeKey(key);
      expanded[key] = sanitizeNestedValue(entry, owned, seen, 1);
    }
  }

  for (const [key, entry] of entries) {
    if (!key.includes(".")) {
      continue;
    }
    const parts = key.split(".");
    if (parts.some((part) => part.length === 0)) {
      continue;
    }
    assignDottedPath(expanded, parts, entry, owned, seen);
  }

  return expanded;
}
