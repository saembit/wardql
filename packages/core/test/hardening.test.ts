import { describe, expect, it } from "vitest";
import { createWard, shapeResult, toJSONValue, type CountPlan, type FindPlan } from "../src";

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

  it("refuses a query that throws while being read, without echoing the thrown message", () => {
    const hostile = { op: "find", entity: "docs", get fields(): string[] { throw new Error("SECRET internal detail"); } };
    const [error, plan] = ward.plan(principal, hostile);
    expect(plan).toBeNull();
    expect(error).toEqual({ code: "INVALID_REQUEST", message: "The query could not be processed", path: [] });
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

describe("relations over a policy denied key", () => {
  const relationCatalog = {
    entities: {
      people: { fields: { id: { type: "string" }, name: { type: "string" } } },
      notes: {
        fields: {
          id: { type: "string" },
          authorId: { type: "string" },
          ownerId: { type: "string", exposed: false },
          body: { type: "string" },
        },
        relations: {
          author: { kind: "one", entity: "people", from: "authorId", to: "id" },
          owner: { kind: "one", entity: "people", from: "ownerId", to: "id" },
        },
      },
    },
  } as const;
  const peopleRule = { id: "people", entity: "people", actions: ["find"] };

  function relationWard(notesRule: Record<string, unknown>) {
    return createWard({ catalog: relationCatalog, policy: { rules: [{ id: "notes", entity: "notes", actions: ["find"], ...notesRule }, peopleRule] } as never });
  }

  it.each([
    ["a deny list", { fields: { deny: ["authorId"] } }],
    ["an allow list that leaves the key out", { fields: { allow: ["id", "body"] } }],
  ])("refuses a relation whose key is denied by %s", (_label, notesRule) => {
    const [error] = relationWard(notesRule).plan(principal, { op: "find", entity: "notes", fields: ["id", "author.id"] });
    expect(error?.code).toBe("FIELD_FORBIDDEN");
    expect(error?.path).toEqual(["fields", 1]);
  });

  it("keeps a relation over a hidden key usable when policy does not deny it", () => {
    const [error, plan] = relationWard({ fields: { deny: ["body"] } }).plan(principal, { op: "find", entity: "notes", fields: ["owner.name"] });
    expect(error).toBeNull();
    expect(plan).toMatchObject({ joins: [{ relation: "owner", from: "ownerId" }] });
  });

  it("needs a hidden key named in an allow list to keep its relation", () => {
    const query = { op: "find", entity: "notes", fields: ["owner.name"] };
    expect(relationWard({ fields: { allow: ["id"] } }).plan(principal, query)[0]?.code).toBe("FIELD_FORBIDDEN");
    expect(relationWard({ fields: { allow: ["id", "ownerId"] } }).plan(principal, query)[0]).toBeNull();
  });

  it("leaves relations over a denied key out of the tool description", () => {
    const description = relationWard({ fields: { deny: ["authorId"] } }).tool(principal).description;
    expect(description).not.toContain("author -> people");
    expect(description).toContain("owner -> people");
  });
});

describe("count suppression", () => {
  const countPlan: CountPlan = { op: "count", entity: "docs", where: null, minGroupSize: 5, notices: [], audit: { sub: "u1", act: null, rule: "r" } };

  it.each([0, 1, 4])("suppresses a count of %i below the group size, zero included", (count) => {
    const [, result] = shapeResult(countPlan, { count });
    expect(result).toMatchObject({ count: null, suppressed: true, notices: [{ code: "SMALL_GROUP_SUPPRESSED" }] });
  });

  it("reports zero when no group size is set", () => {
    expect(shapeResult({ ...countPlan, minGroupSize: null }, { count: 0 })[1]).toMatchObject({ count: 0, suppressed: false });
  });
});

describe("shaping refuses nested values in scalar fields", () => {
  const findPlan: FindPlan = {
    op: "find",
    entity: "docs",
    select: ["id"],
    joins: [{ relation: "author", entity: "people", from: "authorId", to: "id", select: ["name"], where: null, rule: "r" }],
    where: null,
    orderBy: [],
    limit: 5,
    offset: 0,
    notices: [],
    audit: { sub: "u1", act: null, rule: "r" },
  };

  it.each([
    ["an object in a root field", { id: { secret: "ssn-123" } }],
    ["an array in a root field", { id: ["a", "b"] }],
    ["an object in a joined field", { id: "d1", author: { name: { tenantId: "t2" } } }],
  ])("refuses %s", (_label, row) => {
    const [error] = shapeResult(findPlan, { rows: [row] });
    expect(error?.code).toBe("INVALID_RESULT");
  });

  it("never reads a selected root field from the row's prototype", () => {
    const row = Object.assign(Object.create({ id: "from-prototype" }), { author: { name: "n" } });
    const [error, result] = shapeResult(findPlan, { rows: [row] });
    expect(error).toBeNull();
    expect(result).toMatchObject({ rows: [{ id: null, author: { name: "n" } }] });
  });

  it("never reads a join object or a joined field from a prototype", () => {
    const inheritedJoin = Object.assign(Object.create({ author: { name: "from-prototype" } }), { id: "d1" });
    const inheritedName = { id: "d2", author: Object.create({ name: "from-prototype" }) };
    const [error, result] = shapeResult(findPlan, { rows: [inheritedJoin, inheritedName] });
    expect(error).toBeNull();
    expect(result).toMatchObject({ rows: [{ id: "d1", author: null }, { id: "d2", author: { name: null } }] });
  });

  it("keeps dates, bigints, and binary as JSON scalars", () => {
    const rows = [
      { id: new Date("2026-01-02T03:04:05.000Z"), author: { name: 7n } },
      { id: new Uint8Array([104, 105]), author: { name: new Uint8Array([104, 105]).buffer } },
    ];
    const [error, result] = shapeResult(findPlan, { rows });
    expect(error).toBeNull();
    expect(result).toMatchObject({
      rows: [
        { id: "2026-01-02T03:04:05.000Z", author: { name: 7 } },
        { id: "aGk=", author: { name: "aGk=" } },
      ],
    });
  });
});

describe("invalid datetime inputs fail closed", () => {
  const dateCatalog = { entities: { events: { fields: { happenedAt: { type: "datetime" } } } } } as const;
  const rule = { id: "events", entity: "events", actions: ["count"] } as const;

  it.each(["2026-02-30", "2026-01-01T24:00", "2026-01-01T23:59:60Z", "2026-01-01T00:00:00.0005Z"])("refuses query and policy datetime %s", (value) => {
    const ward = createWard({ catalog: dateCatalog, policy: { rules: [{ ...rule, actions: [...rule.actions] }] } });
    const [error] = ward.plan(principal, { op: "count", entity: "events", where: { field: "happenedAt", op: "eq", value } });
    expect(error).toMatchObject({ code: "TYPE_MISMATCH", path: ["where", "value"] });
    for (const literal of [value, { $principal: "claims.date" }]) {
      const scoped = createWard({ catalog: dateCatalog, policy: { rules: [{ ...rule, actions: [...rule.actions], rowFilter: { field: "happenedAt", op: "eq", value: literal } }] } });
      expect(scoped.plan({ sub: "u1", claims: { date: value } }, { op: "count", entity: "events" })[0]?.code).toBe("FORBIDDEN");
    }
  });
});
