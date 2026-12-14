import { describe, expect, it } from "vitest";
import {
  boundedInteger,
  expandDottedKeysSafe,
  isPlainRecord,
  parseIsoDate,
  readOptionalRecord,
  readOptionalString,
  readRecord,
  readString,
  readStringArray,
  requireString,
} from "./parsers.js";

describe("@bitsentry/plugin-sdk/parsers", () => {
  it("distinguishes plain records from arrays, primitives, and class instances", () => {
    expect(isPlainRecord({ a: 1 })).toBe(true);
    expect(isPlainRecord(Object.create(null))).toBe(true);
    expect(isPlainRecord([])).toBe(false);
    expect(isPlainRecord(null)).toBe(false);
    expect(isPlainRecord(new Date())).toBe(false);
    expect(isPlainRecord("text")).toBe(false);

    expect(readRecord({ ok: true })).toEqual({ ok: true });
    expect(readRecord("nope")).toEqual({});
    expect(readOptionalRecord({ ok: true })).toEqual({ ok: true });
    expect(readOptionalRecord("nope")).toBeUndefined();
  });

  it("reads strings, optional strings, required strings, and string arrays safely", () => {
    expect(readString("  hello  ")).toBe("hello");
    expect(readString("   ", "fallback")).toBe("fallback");
    expect(readString(42, "fallback")).toBe("fallback");
    expect(readString(false)).toBe("");

    expect(readOptionalString("  hi ")).toBe("hi");
    expect(readOptionalString("  ")).toBeUndefined();
    expect(readOptionalString(null)).toBeUndefined();

    expect(requireString("  owner ", "owner")).toBe("owner");
    expect(() => requireString("  ", "owner")).toThrow("owner is required.");
    expect(() => requireString(123, "owner")).toThrow("owner is required.");

    expect(readStringArray([" a ", "", "b", 123, "  "])).toEqual(["a", "b"]);
    expect(readStringArray("not-an-array")).toEqual([]);
  });

  it("clamps bounded integers and ignores non-finite values", () => {
    expect(boundedInteger(50, 20, 100)).toBe(50);
    expect(boundedInteger(500, 20, 100)).toBe(100);
    expect(boundedInteger(-5, 20, 100)).toBe(1);
    expect(boundedInteger(0, 20, 100, 0)).toBe(0);
    expect(Object.is(boundedInteger(-0.5, 5, 10, -5), 0)).toBe(true);
    expect(boundedInteger(12.9, 20, 100)).toBe(12);
    expect(boundedInteger(Number.NaN, 20, 100)).toBe(20);
    expect(boundedInteger("50", 20, 100)).toBe(20);
  });

  it("parses valid ISO-8601 dates and rejects malformed or rolled-over dates", () => {
    const valid = parseIsoDate("2026-12-14T09:30:00.000Z");
    expect(valid?.toISOString()).toBe("2026-12-14T09:30:00.000Z");

    const dateOnly = parseIsoDate("2026-02-28");
    expect(dateOnly?.getUTCFullYear()).toBe(2026);

    const earlyYear = parseIsoDate("0050-01-01");
    expect(earlyYear?.getUTCFullYear()).toBe(50);

    const fromDate = parseIsoDate(new Date("2026-05-01T00:00:00Z"));
    expect(fromDate?.toISOString()).toBe("2026-05-01T00:00:00.000Z");

    expect(parseIsoDate("2026-02-31")).toBeUndefined();
    expect(parseIsoDate("2026-13-01T00:00:00Z")).toBeUndefined();
    expect(parseIsoDate("2026-12-14T25:00:00Z")).toBeUndefined();
    expect(parseIsoDate("not a date")).toBeUndefined();
    expect(parseIsoDate(new Date("invalid"))).toBeUndefined();
    expect(parseIsoDate(123456)).toBeUndefined();
  });

  it("expands dotted keys into null-prototype objects without mutating input", () => {
    const input = {
      id: "1",
      agent: { id: "001" },
      "agent.name": "web-01",
      "vulnerability.package.name": "openssl",
      "ignored..empty": "skip",
    };

    const expanded = expandDottedKeysSafe(input);
    expect(Object.getPrototypeOf(expanded)).toBeNull();
    expect(expanded.id).toBe("1");
    expect(expanded.agent).toEqual({ id: "001", name: "web-01" });
    expect(Object.getPrototypeOf(expanded.agent)).toBeNull();
    expect(expanded.vulnerability).toEqual({ package: { name: "openssl" } });
    expect(input.agent).toEqual({ id: "001" });
  });

  it("rejects __proto__, constructor, and prototype pollution vectors", () => {
    const protoPayload: Record<string, unknown> = {};
    Object.defineProperty(protoPayload, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });

    expect(() => expandDottedKeysSafe(protoPayload)).toThrow(
      'Disallowed reserved object key "__proto__"',
    );
    expect(() => expandDottedKeysSafe({ "__proto__.polluted": true })).toThrow(
      'Disallowed reserved object key "__proto__"',
    );
    expect(() =>
      expandDottedKeysSafe({ "a.constructor.prototype.polluted": true }),
    ).toThrow('Disallowed reserved object key "constructor"');
    expect(() =>
      expandDottedKeysSafe({ "a.prototype.polluted": true }),
    ).toThrow('Disallowed reserved object key "prototype"');
    const nestedProto: unknown = JSON.parse('{"__proto__":{"polluted":true}}');
    expect(() =>
      expandDottedKeysSafe({
        agent: { meta: nestedProto },
      }),
    ).toThrow('Disallowed reserved object key "__proto__"');
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });
});
