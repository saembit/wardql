import { describe, expect, it } from "vitest";
import { createWard, parseCatalog, parsePolicy, WardConfigError, type Catalog } from "../src";

const baseCatalog = {
  entities: {
    users: {
      fields: { id: { type: "string" }, orgId: { type: "string", exposed: false } },
    },
    posts: {
      fields: { id: { type: "string" }, authorId: { type: "string" } },
      relations: { author: { kind: "one", entity: "users", from: "authorId", to: "id" } },
    },
  },
} as const;

function catalogOrThrow(input: unknown): Catalog {
  const [error, catalog] = parseCatalog(input);
  if (error) {
    throw new Error(error.message);
  }
  return catalog;
}

describe("parseCatalog", () => {
  it("applies defaults", () => {
    const catalog = catalogOrThrow(baseCatalog);
    expect(catalog.limits.defaultLimit).toBe(20);
    expect(catalog.entities.users?.fields.id).toMatchObject({ exposed: true, filterable: true, sortable: true });
    expect(catalog.entities.users?.relations).toEqual({});
  });

  it.each([
    ["enum without values", { entities: { a: { fields: { s: { type: "enum" } } } } }, ["entities", "a", "fields", "s"]],
    ["values on a non enum", { entities: { a: { fields: { s: { type: "string", values: ["x"] } } } } }, ["entities", "a", "fields", "s"]],
    [
      "relation to unknown entity",
      { entities: { a: { fields: { id: { type: "string" } }, relations: { b: { kind: "one", entity: "zz", from: "id", to: "id" } } } } },
      ["entities", "a", "relations", "b"],
    ],
    [
      "relation from unknown field",
      { entities: { a: { fields: { id: { type: "string" } }, relations: { b: { kind: "one", entity: "a", from: "nope", to: "id" } } } } },
      ["entities", "a", "relations", "b"],
    ],
    [
      "relation to unknown target field",
      { entities: { a: { fields: { id: { type: "string" } }, relations: { b: { kind: "one", entity: "a", from: "id", to: "nope" } } } } },
      ["entities", "a", "relations", "b"],
    ],
    [
      "relation colliding with a field",
      { entities: { a: { fields: { id: { type: "string" } }, relations: { id: { kind: "one", entity: "a", from: "id", to: "id" } } } } },
      ["entities", "a", "relations", "id"],
    ],
    [
      "defaultLimit above maxLimit",
      { entities: { a: { fields: { id: { type: "string" } }, defaultLimit: 50, maxLimit: 10 } } },
      ["entities", "a", "defaultLimit"],
    ],
  ])("rejects %s", (_name, input, path) => {
    const [error] = parseCatalog(input);
    expect(error?.code).toBe("INVALID_CATALOG");
    expect(error?.path).toEqual(path);
  });

  it("rejects bad identifiers", () => {
    const [error] = parseCatalog({ entities: { "drop table": { fields: {} } } });
    expect(error?.code).toBe("INVALID_CATALOG");
  });
});

describe("parsePolicy", () => {
  const catalog = catalogOrThrow(baseCatalog);

  it.each([
    ["unknown entity", { rules: [{ id: "a", entity: "nope", actions: ["find"] }] }, ["rules", 0, "entity"]],
    [
      "unknown row filter field",
      { rules: [{ id: "a", entity: "users", actions: ["find"], rowFilter: { field: "nope", op: "eq", value: 1 } }] },
      ["rules", 0, "rowFilter"],
    ],
    [
      "unknown field in access list",
      { rules: [{ id: "a", entity: "users", actions: ["find"], fields: { deny: ["nope"] } }] },
      ["rules", 0, "fields"],
    ],
    [
      "duplicate ids",
      { rules: [{ id: "a", entity: "users", actions: ["find"] }, { id: "a", entity: "posts", actions: ["find"] }] },
      ["rules", 1, "id"],
    ],
    [
      "scoped wildcard",
      { rules: [{ id: "a", entity: "*", actions: ["find"], maxLimit: 5 }] },
      ["rules", 0],
    ],
    [
      "minGroupSize on a rule that grants find",
      { rules: [{ id: "a", entity: "users", actions: ["count", "find"], minGroupSize: 3 }] },
      ["rules", 0, "minGroupSize"],
    ],
    [
      "minGroupSize on a deny rule for find",
      { rules: [{ id: "a", effect: "deny", entity: "users", actions: ["find"], minGroupSize: 3 }] },
      ["rules", 0, "minGroupSize"],
    ],
    [
      "isNull without a value in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.verified", op: "isNull" } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "isNull with a string in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.verified", op: "isNull", value: "true" } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "eq without a value in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.x", op: "eq" } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "eq against a list in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.x", op: "eq", value: ["a"] } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "contains against a list in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.roles", op: "contains", value: ["a"] } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "in with a scalar in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.x", op: "in", value: "a" } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "nin with an empty list in when",
      { rules: [{ id: "a", entity: "users", actions: ["find"], when: { field: "claims.x", op: "nin", value: [] } }] },
      ["rules", 0, "when", "value"],
    ],
    [
      "a malformed comparison nested in when",
      {
        rules: [
          {
            id: "a",
            entity: "users",
            actions: ["find"],
            when: { and: [{ field: "sub", op: "eq", value: "u1" }, { not: { field: "claims.level", op: "gt" } }] },
          },
        ],
      },
      ["rules", 0, "when", "and", 1, "not", "value"],
    ],
  ])("rejects %s", (_name, input, path) => {
    const [error] = parsePolicy(input, catalog);
    expect(error?.code).toBe("INVALID_POLICY");
    expect(error?.path).toEqual(path);
  });

  it("rejects malformed principal refs", () => {
    const [error] = parsePolicy(
      { rules: [{ id: "a", entity: "users", actions: ["find"], rowFilter: { field: "orgId", op: "eq", value: { $principal: "password" } } }] },
      catalog,
    );
    expect(error?.code).toBe("INVALID_POLICY");
  });

  it("accepts minGroupSize on a count only rule and well formed when values", () => {
    const when = {
      and: [
        { field: "claims.verified", op: "isNull", value: false },
        { field: "claims.tier", op: "in", value: ["gold", "silver"] },
        { field: "claims.roles", op: "contains", value: "staff" },
        { field: "claims.level", op: "gte", value: 2 },
      ],
    };
    const [error] = parsePolicy({ rules: [{ id: "a", entity: "users", actions: ["count"], when, minGroupSize: 3 }] }, catalog);
    expect(error).toBeNull();
  });

  it("accepts row filters over hidden fields", () => {
    const [error, policy] = parsePolicy(
      { rules: [{ id: "a", entity: "users", actions: ["find"], rowFilter: { field: "orgId", op: "eq", value: { $principal: "claims.org" } } }] },
      catalog,
    );
    expect(error).toBeNull();
    expect(policy?.rules[0]?.effect).toBe("allow");
  });
});

describe("createWard", () => {
  it("throws a typed error on bad config", () => {
    expect(() => createWard({ catalog: { entities: { a: { fields: { s: { type: "enum" } } } } }, policy: { rules: [] } })).toThrow(WardConfigError);
    expect(() => createWard({ catalog: baseCatalog, policy: { rules: [{ id: "a", entity: "zz", actions: ["find"] }] } })).toThrow(/INVALID_POLICY/);
  });

  it("plans and shapes end to end", () => {
    const ward = createWard({
      catalog: baseCatalog,
      policy: {
        rules: [
          { id: "users-org", entity: "users", actions: ["find"], rowFilter: { field: "orgId", op: "eq", value: { $principal: "claims.org" } } },
          { id: "posts-all", entity: "posts", actions: ["find"] },
        ],
      },
    });
    const principal = { sub: "u1", claims: { org: "o1" } };

    const [planError, plan] = ward.plan(principal, { op: "find", entity: "posts", fields: ["id", "author.id"] });
    expect(planError).toBeNull();
    expect(plan).toMatchObject({ joins: [{ relation: "author", where: { field: "orgId", op: "eq", value: "o1" } }] });

    const [shapeError, result] = ward.shape(plan!, { rows: [{ id: "p1", author: { id: "u1", orgId: "o1" } }] });
    expect(shapeError).toBeNull();
    expect(result).toEqual({ op: "find", rows: [{ id: "p1", author: { id: "u1" } }], notices: [] });
  });
});

describe("policy literal hardening", () => {
  const catalog = catalogOrThrow(baseCatalog);
  const rule = { id: "users", entity: "users", actions: ["find"] };

  it.each([
    ["isNull without a value", { field: "id", op: "isNull" }],
    ["isNull with a string", { field: "id", op: "isNull", value: "true" }],
    ["in with an empty list", { field: "id", op: "in", value: [] }],
    ["nin with a scalar", { field: "id", op: "nin", value: "u1" }],
    ["eq with a list", { field: "id", op: "eq", value: ["u1"] }],
    ["gt without a value", { field: "id", op: "gt" }],
  ])("rejects nested rowFilter %s at parse time", (_label, comparison) => {
    const rowFilter = { and: [{ field: "orgId", op: "eq", value: { $principal: "claims.org" } }, { not: { or: [comparison] } }] };
    expect(parsePolicy({ rules: [{ ...rule, rowFilter }] }, catalog)[0]).toMatchObject({
      code: "INVALID_POLICY", path: ["rules", 0, "rowFilter", "and", 1, "not", "or", 0, "value"],
    });
  });

  it.each([42, true, ["u"]])("rejects startsWith with non-string literal %j in when", (value) => {
    expect(parsePolicy({ rules: [{ ...rule, when: { not: { field: "sub", op: "startsWith", value } } }] }, catalog)[0]).toMatchObject({
      code: "INVALID_POLICY", path: ["rules", 0, "when", "not", "value"],
    });
  });

  it.each([42, true, "staff"])("accepts contains scalar member %s in when", (value) => {
    expect(parsePolicy({ rules: [{ ...rule, when: { field: "claims.roles", op: "contains", value } }] }, catalog)[0]).toBeNull();
  });

  it.each([
    ["eq", "u1", ["u1"]],
    ["in", ["u1"], "u1"],
    ["isNull", true, "true"],
    ["startsWith", "u", 42],
  ])("defers %s principal reference shape checks until planning", (op, validValue, invalidValue) => {
    const policy = { rules: [{ ...rule, rowFilter: { field: "id", op, value: { $principal: "claims.value" } } }] };
    expect(parsePolicy(policy, catalog)[0]).toBeNull();
    const ward = createWard({ catalog: baseCatalog, policy: policy as never });
    const query = { op: "find", entity: "users", fields: ["id"] };
    expect(ward.plan({ sub: "u1", claims: { value: validValue } }, query)[0]).toBeNull();
    expect(ward.plan({ sub: "u1", claims: { value: invalidValue } }, query)[0]?.code).toBe("FORBIDDEN");
  });

  it("rejects an unknown field nested in a row filter during createWard", () => {
    const policy = { rules: [{ ...rule, rowFilter: { not: { field: "missing", op: "eq", value: "u1" } } }] };
    expect(parsePolicy(policy, catalog)[0]).toMatchObject({ code: "INVALID_POLICY", path: ["rules", 0, "rowFilter"] });
    expect(() => createWard({ catalog: baseCatalog, policy: policy as never })).toThrow(/INVALID_POLICY/);
  });
});
