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
