import { afterEach, describe, expect, it } from "vitest";
import { evaluateCondition, parseDatetime, readPrincipalPath, type Principal } from "../src";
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
