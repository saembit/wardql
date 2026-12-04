import { afterEach, describe, expect, it } from "vitest";
import { evaluateCondition, isDatetime, parseDatetime, readPrincipalPath, type Principal } from "../src";
import { compareAttribute } from "../src/policy/condition";

const principal: Principal = {
  sub: "u1",
  act: "bot",
  claims: { roles: ["staff", "hr"], level: 3, org: { id: "o1" }, email: "a@corp.com" },
};

describe("readPrincipalPath", () => {
  it.each([
    ["sub", "u1"],
    ["act", "bot"],
    ["claims.level", 3],
    ["claims.org.id", "o1"],
    ["claims.missing", undefined],
    ["claims.level.deeper", undefined],
    ["claims.roles.0", undefined],
    ["claims.constructor", undefined],
  ])("%s", (path, expected) => {
    expect(readPrincipalPath(principal, path)).toEqual(expected);
  });
});

describe("compareAttribute", () => {
  it.each([
    ["eq", "a", "a", true],
    ["eq", ["a"], "a", null],
    ["ne", "a", "b", true],
    ["ne", "a", ["a"], null],
    ["in", "a", ["a", "b"], true],
    ["in", "c", ["a", "b"], false],
    ["nin", "c", ["a", "b"], true],
    ["nin", "a", ["a", "b"], false],
    ["nin", "a", "a", null],
    ["contains", ["x", "y"], "y", true],
    ["contains", "hello", "ell", null],
    ["contains", ["superadmin"], "admin", false],
    ["contains", 5, "5", null],
    ["contains", ["13"], 13, null],
    ["contains", ["13", "14"], 13, null],
    ["contains", [12, "13"], 13, false],
    ["contains", [12, 13], 13, true],
    ["contains", [], 13, false],
    ["contains", [12, { id: 13 }], 13, null],
    ["contains", [13, ["x"]], 13, null],
    ["contains", ["staff", null], "staff", null],
    ["contains", [true], "true", null],
    ["startsWith", "hello", "he", true],
    ["startsWith", 5, "5", null],
    ["lt", 1, 2, true],
    ["lte", 2, 2, true],
    ["gt", 3, 2, true],
    ["gte", 2, 3, false],
    ["gt", "b", "a", null],
    ["gt", "2024-06-01T02:00:00+05:00", "2024-06-01T00:00:00Z", false],
    ["gt", "2024-06-01T06:00:00+05:00", "2024-06-01T00:00:00Z", true],
    ["gt", Number.NaN, 1, null],
    ["lt", 1, Number.POSITIVE_INFINITY, null],
    ["gt", "2", 1, null],
    ["isNull", undefined, true, true],
    ["isNull", "x", false, true],
    ["eq", undefined, "x", null],
    ["ne", undefined, "x", null],
    ["lt", null, 3, null],
    ["eq", "true", true, null],
    ["in", 5, ["a", "b"], null],
    ["nin", 5, ["a", "b"], null],
  ] as const)("%s(%j, %j) is %s", (op, actual, value, expected) => {
    expect(compareAttribute(actual, op, value)).toBe(expected);
  });
});

describe("evaluateCondition", () => {
  it("combines and, or, not", () => {
    const condition = {
      and: [
        { field: "claims.roles", op: "contains", value: "staff" },
        { or: [{ field: "claims.level", op: "gte", value: 5 }, { field: "act", op: "eq", value: "bot" }] },
        { not: { field: "claims.email", op: "startsWith", value: "root" } },
      ],
    } as const;
    expect(evaluateCondition(condition, principal)).toBe(true);
    expect(evaluateCondition({ not: condition }, principal)).toBe(false);
  });

  it("never lets not turn a missing claim into a match", () => {
    expect(evaluateCondition({ not: { field: "claims.clearance", op: "lt", value: 3 } }, principal)).toBe(false);
    expect(evaluateCondition({ not: { not: { field: "claims.clearance", op: "lt", value: 3 } } }, principal)).toBe(false);
  });

  it("never lets not(contains) match an array with no member of the literal's type", () => {
    const condition = { not: { field: "claims.blockedGroups", op: "contains", value: 13 } } as const;
    expect(evaluateCondition(condition, { sub: "u", claims: { blockedGroups: ["13"] } })).toBe(false);
    expect(evaluateCondition(condition, { sub: "u", claims: { blockedGroups: [{ id: 13 }, 12] } })).toBe(false);
    expect(evaluateCondition(condition, { sub: "u", claims: { blockedGroups: [12] } })).toBe(true);
    expect(evaluateCondition(condition, { sub: "u", claims: { blockedGroups: [] } })).toBe(true);
  });

  it("never lets not turn a wrongly shaped claim into a match", () => {
    const shaped: Principal = { sub: "u1", claims: { contractor: "yes", roles: "admin" } };
    expect(evaluateCondition({ not: { field: "claims.contractor", op: "eq", value: true } }, shaped)).toBe(false);
    expect(evaluateCondition({ not: { field: "claims.roles", op: "contains", value: "guest" } }, shaped)).toBe(false);
  });

  it("uses Kleene logic for and/or", () => {
    const missing = { field: "claims.clearance", op: "eq", value: 1 } as const;
    const isStaff = { field: "claims.roles", op: "contains", value: "staff" } as const;
    const isRoot = { field: "claims.roles", op: "contains", value: "root" } as const;
    expect(evaluateCondition({ or: [missing, isStaff] }, principal)).toBe(true);
    expect(evaluateCondition({ not: { and: [missing, isRoot] } }, principal)).toBe(true);
    expect(evaluateCondition({ not: { and: [missing, isStaff] } }, principal)).toBe(false);
    expect(evaluateCondition({ not: { or: [missing, isRoot] } }, principal)).toBe(false);
  });
});

describe("offset-less datetimes in conditions", () => {
  const originalTZ = process.env.TZ;
  const hired = { sub: "u1", claims: { hiredAt: "2026-01-01T03:00:00" } };

  afterEach(() => {
    if (originalTZ === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTZ;
    }
  });

  it.each(["Asia/Tokyo", "America/New_York", "UTC"])("reads them as UTC under TZ=%s", (zone) => {
    process.env.TZ = zone;
    // Make sure the zone really applied, otherwise the test proves nothing
    const expectedOffset = zone === "UTC" ? 0 : zone === "Asia/Tokyo" ? -540 : 300;
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(expectedOffset);

    expect(evaluateCondition({ field: "claims.hiredAt", op: "gt", value: "2026-01-01T02:59:59Z" }, hired)).toBe(true);
    expect(evaluateCondition({ field: "claims.hiredAt", op: "lt", value: "2026-01-01T03:00:01Z" }, hired)).toBe(true);
    expect(compareAttribute("2026-01-01T00:00:00Z", "gte", "2026-01-01T00:00")).toBe(true);
    expect(compareAttribute("2026-01-01T00:00:00Z", "lte", "2026-01-01T00:00")).toBe(true);
    expect(parseDatetime("2026-01-01T03:00:00").toISOString()).toBe("2026-01-01T03:00:00.000Z");
    expect(parseDatetime("2026-01-01").toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(parseDatetime("2026-01-01T03:00:00+01:00").toISOString()).toBe("2026-01-01T02:00:00.000Z");
  });
});

describe("calendar-valid datetimes", () => {
  it.each([
    "2026-02-30", "2026-02-29", "1900-02-29", "2026-04-31T12:00:00Z",
    "2026-01-01T24:00", "2026-01-01T24:00:00+01:00", "2026-01-01T23:60:00Z",
    "2026-01-01T23:59:60Z", "2026-00-01", "2026-13-01", "2026-01-00",
  ])("rejects %s and keeps invalid claims and literals unknown under not", (value) => {
    expect(isDatetime(value)).toBe(false);
    expect(Number.isNaN(parseDatetime(value).getTime())).toBe(true);
    expect(compareAttribute(value, "lt", "2027-01-01")).toBeNull();
    expect(compareAttribute("2027-01-01", "lt", value)).toBeNull();
    const condition = { field: "claims.date", op: "gt", value: "2027-01-01" } as const;
    const dated = { sub: "u1", claims: { date: value } };
    expect(evaluateCondition(condition, dated)).toBe(false);
    expect(evaluateCondition({ not: condition }, dated)).toBe(false);
  });

  it.each([
    ["2000-02-29", "2000-02-29T00:00:00.000Z"],
    ["0000-02-29", "0000-02-29T00:00:00.000Z"],
    ["0099-01-01T00:00", "0099-01-01T00:00:00.000Z"],
    ["2024-02-29T23:59:59.123-02:30", "2024-03-01T02:29:59.123Z"],
    ["2024-02-29T23:59:59.5Z", "2024-02-29T23:59:59.500Z"],
    ["2026-01-01T00:00:00+14:00", "2025-12-31T10:00:00.000Z"],
  ])("preserves the instant of %s", (value, expected) => {
    expect(isDatetime(value)).toBe(true);
    expect(parseDatetime(value).toISOString()).toBe(expected);
  });

  it.each(["2026-01-01T00:00:00.0005Z", "2026-01-01T00:00:00.1234", "2024-02-29T23:59:59.123456-02:30", "2026-01-01T00:00:00.9999999Z"])(
    "rejects sub-millisecond precision in %s instead of truncating it",
    (value) => {
      expect(isDatetime(value)).toBe(false);
      expect(compareAttribute(value, "gt", "2025-01-01")).toBeNull();
      expect(compareAttribute("2027-01-01", "gt", value)).toBeNull();
    },
  );

  it.each([42, true, "staff"])("contains accepts scalar array member %s", (value) => {
    expect(compareAttribute([value], "contains", value)).toBe(true);
    expect(compareAttribute([], "contains", value)).toBe(false);
  });
});
