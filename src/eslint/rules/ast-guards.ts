/** Narrowing guard for arbitrary AST records from ESLint visitors. */
export function isAstRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrowing guard for an AST node with a specific ESTree type string. */
export function hasNodeType(
  value: unknown,
  type: string,
): value is Record<string, unknown> {
  return isAstRecord(value) && value.type === type;
}

/** Narrowing guard for an ESTree source range tuple. */
export function isRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  );
}

/** Narrowing guard for an ESTree source location object. */
export function isSourceLocation(value: unknown): value is {
  start: { line: number; column: number };
  end: { line: number; column: number };
} {
  if (!isAstRecord(value)) {
    return false;
  }
  const { start, end } = value;
  return (
    isAstRecord(start) &&
    isAstRecord(end) &&
    typeof start.line === "number" &&
    typeof start.column === "number" &&
    typeof end.line === "number" &&
    typeof end.column === "number"
  );
}
