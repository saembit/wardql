import type { CountPlan, FindPlan, Join, Plan } from "@wardql/core";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDrizzleExecutor } from "../src";
import { createStorefront, orders, tables, type Storefront } from "./fixtures";

const AUDIT = { sub: "u_test", act: null, rule: "test" };
const SECRET = "secret-param-value";

const findPlan = (overrides: Partial<FindPlan>): FindPlan => ({
  op: "find",
  entity: "orders",
  select: ["id"],
  joins: [],
  where: null,
  orderBy: [],
  limit: 20,
  offset: 0,
  notices: [],
  audit: AUDIT,
  ...overrides,
});

const countPlan = (overrides: Partial<CountPlan>): CountPlan => ({
  op: "count",
  entity: "orders",
  where: null,
  minGroupSize: null,
  notices: [],
  audit: AUDIT,
  ...overrides,
});

let store: Storefront;

beforeAll(async () => {
  store = await createStorefront();
});

afterAll(async () => {
  await store.client.close();
});

describe("mapping errors", () => {
  it.each<[string, Plan, string, (string | number)[]]>([
    ["a find on an unmapped entity", findPlan({ entity: "payroll" }), "ADAPTER_MISCONFIGURED", ["entity"]],
    ["a count on an unmapped entity", countPlan({ entity: "toString" }), "ADAPTER_MISCONFIGURED", ["entity"]],
    ["an unmapped select column", findPlan({ select: ["id", "discount"] }), "ADAPTER_MISCONFIGURED", ["select", 1]],
    ["an unmapped orderBy column", findPlan({ orderBy: [{ field: "discount", direction: "asc" }] }), "ADAPTER_MISCONFIGURED", ["orderBy", 0]],
    ["an unmapped where column", countPlan({ where: { field: "discount", op: "eq", value: 1 } }), "ADAPTER_MISCONFIGURED", ["where", "field"]],
  ])("returns an error tuple for %s", async (_name, plan, code, path) => {
    const [error, output] = await store.executor.execute(plan);
    expect(output).toBeNull();
    expect(error).toMatchObject({ code, path });
  });

  it("returns an error tuple for unmapped join pieces", async () => {
    const join: Join = { relation: "customer", entity: "customers", from: "customerId", to: "id", select: ["name"], where: null, rule: "test" };
    const cases: [Join, string, (string | number)[]][] = [
      [{ ...join, entity: "people" }, "ADAPTER_MISCONFIGURED", ["joins", 0, "entity"]],
      [{ ...join, from: "buyerId" }, "ADAPTER_MISCONFIGURED", ["joins", 0, "from"]],
      [{ ...join, to: "uuid" }, "ADAPTER_MISCONFIGURED", ["joins", 0, "to"]],
      [{ ...join, select: ["nickname"] }, "ADAPTER_MISCONFIGURED", ["joins", 0, "select", 0]],
      [{ ...join, where: { field: "region", op: "eq", value: "eu" } }, "ADAPTER_MISCONFIGURED", ["joins", 0, "where", "field"]],
    ];
    for (const [badJoin, code, path] of cases) {
      const [error] = await store.executor.execute(findPlan({ joins: [badJoin] }));
      expect(error).toMatchObject({ code, path });
    }
  });

  it("rejects a value that is not a pgTable", async () => {
    const executor = createDrizzleExecutor({ db: store.db, tables: { orders: {} as typeof orders } });
    const [error] = await executor.execute(findPlan({}));
    expect(error?.code).toBe("ADAPTER_MISCONFIGURED");
  });

  it("rejects a malformed plan without throwing", async () => {
    const [error, output] = await store.executor.execute({ ...findPlan({}), limit: -1 });
    expect(output).toBeNull();
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["limit"] });
  });
});

describe("database errors", () => {
  // Mapped in Drizzle but never created, so Postgres rejects the query
  const ghosts = pgTable("ghosts", { id: text("id"), size: integer("size") });
  const where = { field: "id", op: "eq", value: SECRET } as const;

  it("returns an error tuple that leaks neither SQL nor parameters", async () => {
    const seen: unknown[] = [];
    const executor = createDrizzleExecutor({ db: store.db, tables: { ghosts }, onError: (error) => seen.push(error) });
    const [error, output] = await executor.execute(findPlan({ entity: "ghosts", where }));

    expect(output).toBeNull();
    expect(error).toEqual({ code: "EXECUTION_FAILED", message: "Database query failed (SQLSTATE 42P01)", path: [] });
    expect(JSON.stringify(error)).not.toContain(SECRET);
    // The host still gets the raw error for its own logs
    expect(seen).toHaveLength(1);
    expect(String((seen[0] as Error).message)).toContain(SECRET);
  });

  it("covers count plans and survives a throwing error hook", async () => {
    const onError = (): void => {
      throw new Error("logger down");
    };
    const executor = createDrizzleExecutor({ db: store.db, tables: { ghosts }, onError });
    const [error] = await executor.execute(countPlan({ entity: "ghosts", where }));
    expect(error?.code).toBe("EXECUTION_FAILED");
    expect(error?.message).not.toContain(SECRET);
  });

  it("hides the value Postgres echoes on a bad cast", async () => {
    const executor = createDrizzleExecutor({ db: store.db, tables });
    const badWhere = { field: "salary", op: "eq", value: SECRET } as const;
    const [error] = await executor.execute(countPlan({ entity: "employees", where: badWhere }));
    expect(error).toMatchObject({ code: "EXECUTION_FAILED", message: "Database query failed (SQLSTATE 22P02)" });
  });
});
