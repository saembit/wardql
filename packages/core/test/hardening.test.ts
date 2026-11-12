import { describe, expect, it } from "vitest";
import { createWard, toJSONValue } from "../src";

const catalog = {
  entities: {
    docs: {
      fields: { id: { type: "string" }, tenantId: { type: "string", exposed: false }, tags: { type: "string" } },
    },
  },
} as const;

function whereValue(where: unknown): string[] {
  return (where as { value: string[] }).value;
}
const principal = { sub: "u1", claims: { tenantId: "t1", prefix: "", tags: ["a", "b"] } };

function wardWith(rules: unknown[]) {
  return createWard({ catalog, policy: { rules } as never });
}

describe("fail closed claim resolution", () => {
  it("refuses an empty string claim", () => {
    const ward = wardWith([
      { id: "r", entity: "docs", actions: ["find"], rowFilter: { field: "tenantId", op: "startsWith", value: { $principal: "claims.prefix" } } },
    ]);
    const [error] = ward.plan(principal, { op: "find", entity: "docs", fields: ["id"] });
    expect(error?.code).toBe("FORBIDDEN");
  });

  it("copies claim arrays instead of aliasing them", () => {
    const ward = wardWith([
      { id: "r", entity: "docs", actions: ["find"], rowFilter: { field: "tags", op: "in", value: { $principal: "claims.tags" } } },
    ]);
    const [, plan] = ward.plan(principal, { op: "find", entity: "docs", fields: ["id"] });
    const value = whereValue(plan?.where);
    expect(value).toEqual(["a", "b"]);
    expect(value).not.toBe(principal.claims.tags);
  });

  it("freezes parsed policy so plans cannot mutate it", () => {
    const ward = wardWith([{ id: "r", entity: "docs", actions: ["find"], rowFilter: { field: "tags", op: "in", value: ["x"] } }]);
    const [, plan] = ward.plan(principal, { op: "find", entity: "docs", fields: ["id"] });
    const value = whereValue(plan?.where);
    value.push("leak");
    expect(Object.isFrozen(ward.policy)).toBe(true);
    const [, again] = ward.plan(principal, { op: "find", entity: "docs", fields: ["id"] });
    expect(whereValue(again?.where)).toEqual(["x"]);
  });
});

describe("untrusted input never throws", () => {
  const ward = wardWith([{ id: "all", entity: "*", actions: ["find", "count"] }]);

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])("entity %s is unknown", (entity) => {
    const [error] = ward.plan(principal, { op: "find", entity, fields: ["id"] });
    expect(error?.code).toBe("UNKNOWN_ENTITY");
  });

  it.each(["constructor", "__proto__", "toString"])("field %s is unknown", (field) => {
    const [error] = ward.plan(principal, { op: "find", entity: "docs", fields: [field] });
    expect(error?.code).toBe("UNKNOWN_FIELD");
  });

  it("refuses very deep filters", () => {
    let where: unknown = { field: "id", op: "eq", value: "x" };
    for (let i = 0; i < 5000; i += 1) {
      where = { not: where };
    }
    const [error] = ward.plan(principal, { op: "count", entity: "docs", where });
    expect(error?.code).toBe("QUERY_TOO_COMPLEX");
  });

  it("refuses very wide filters", () => {
    const or = Array.from({ length: 300_000 }, () => ({ field: "id", op: "eq", value: "x" }));
    const [error] = ward.plan(principal, { op: "count", entity: "docs", where: { or } });
    expect(error?.code).toBe("QUERY_TOO_COMPLEX");
  });

  it("refuses a malformed principal", () => {
    const [error] = ward.plan(null as never, { op: "count", entity: "docs" });
    expect(error?.code).toBe("INVALID_REQUEST");
    const [nanError] = ward.plan({ sub: "u", claims: { level: Number.NaN } } as never, { op: "count", entity: "docs" });
    expect(nanError?.code).toBe("INVALID_REQUEST");
  });
});

describe("policy shadowing", () => {
  it("rejects rules an earlier unconditional rule makes unreachable", () => {
    expect(() =>
      wardWith([
        { id: "all", entity: "*", actions: ["find"] },
        { id: "scoped", entity: "docs", actions: ["find"], rowFilter: { field: "tenantId", op: "eq", value: { $principal: "claims.tenantId" } } },
      ]),
    ).toThrow(/unreachable/);
  });

  it("allows conditional rules before scoped ones", () => {
    expect(() =>
      wardWith([
        { id: "admin", entity: "*", actions: ["find"], when: { field: "claims.roles", op: "contains", value: "admin" } },
        { id: "scoped", entity: "docs", actions: ["find"] },
      ]),
    ).not.toThrow();
  });
});

describe("toJSONValue hardening", () => {
  it("breaks cycles", () => {
    const row: Record<string, unknown> = { id: "a" };
    row.self = row;
    expect(toJSONValue(row)).toEqual({ id: "a", self: null });
  });

  it("encodes binary as base64", () => {
    expect(toJSONValue(new Uint8Array([104, 105]))).toBe("aGk=");
  });
});
