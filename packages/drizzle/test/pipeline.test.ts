import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStorefront, findIds, runQuery, toPrincipal, type Storefront } from "./fixtures";

const HR_T1 = { sub: "u_hana", claims: { tenantId: "t1", roles: ["hr"] } };
const BY_ID = [{ field: "id" }];

let store: Storefront;

beforeAll(async () => {
  store = await createStorefront();
});

afterAll(async () => {
  await store.client.close();
});

describe("tenant isolation", () => {
  it("staff only see orders in their own tenant", async () => {
    expect(await findIds(store, "alice", { entity: "orders", orderBy: BY_ID })).toEqual(["o1", "o2", "o3", "o4", "o5"]);
    expect(await findIds(store, "bob", { entity: "orders", orderBy: BY_ID })).toEqual(["o6", "o7"]);
  });

  it("a user filter cannot widen the tenant scope", async () => {
    const where = { or: [{ field: "total", op: "gte", value: 0 }, { field: "status", op: "eq", value: "open" }] };
    expect(await findIds(store, "bob", { entity: "orders", where, orderBy: BY_ID })).toEqual(["o6", "o7"]);
    expect(await runQuery(store, "bob", { op: "count", entity: "orders", where })).toMatchObject({ count: 2 });
  });

  it("customers only see their own orders inside their tenant", async () => {
    // o7 carries carol's id but lives in t2, o3 is t1 but belongs to dan
    expect(await findIds(store, "carol", { entity: "orders", orderBy: BY_ID })).toEqual(["o1", "o2"]);
  });

  it("staff only see customers in their own tenant", async () => {
    expect(await findIds(store, "bob", { entity: "customers" })).toEqual(["c_zed"]);
  });
});

describe("joins", () => {
  it("nests the related row and yields null across tenants", async () => {
    const query = { op: "find", entity: "orders", fields: ["id", "customer.name", "customer.tier"], orderBy: BY_ID };
    const result = await runQuery(store, "alice", query);
    expect(result).toMatchObject({
      rows: [
        { id: "o1", customer: { name: "Carol", tier: "pro" } },
        { id: "o2", customer: { name: "Carol", tier: "pro" } },
        { id: "o3", customer: { name: "Dan 50%_off", tier: null } },
        // The customer exists but in t2, so the parent stays and the relation is null
        { id: "o4", customer: null },
        { id: "o5", customer: null },
      ],
    });
  });

  it("keeps a matched relation whose selected columns are all null", async () => {
    const where = { field: "id", op: "eq", value: "o3" };
    const result = await runQuery(store, "alice", { op: "find", entity: "orders", fields: ["customer.tier"], where });
    expect(result).toMatchObject({ rows: [{ customer: { tier: null } }] });
  });

  it("returns only planned columns from the adapter itself", async () => {
    const query = { op: "find", entity: "orders", fields: ["id", "customer.name"], where: { field: "id", op: "in", value: ["o1", "o4"] }, orderBy: BY_ID };
    const [, plan] = store.ward.plan(toPrincipal(store.principals.alice), query);
    const [error, output] = await store.executor.execute(plan!);
    expect(error).toBeNull();
    expect(output).toEqual({ rows: [{ id: "o1", customer: { name: "Carol" } }, { id: "o4", customer: null }] });
  });
});

describe("LIKE escaping", () => {
  const byName = (op: string, value: string) => findIds(store, "alice", { entity: "customers", where: { field: "name", op, value }, orderBy: BY_ID });

  it("matches % and _ literally", async () => {
    // Unescaped, `50%` would also match eve and `%_o` would match almost everyone
    expect(await byName("contains", "50%")).toEqual(["c_dan"]);
    expect(await byName("contains", "%_o")).toEqual(["c_dan"]);
    expect(await byName("contains", "5%_off")).toEqual([]);
    expect(await byName("contains", "50_")).toEqual([]);
  });

  it("matches a backslash literally", async () => {
    expect(await byName("contains", "back\\slash")).toEqual(["c_gus"]);
    expect(await byName("contains", "\\")).toEqual(["c_gus"]);
  });

  it("anchors startsWith and stays case sensitive", async () => {
    expect(await byName("startsWith", "Dan 50%")).toEqual(["c_dan"]);
    expect(await byName("startsWith", "50%")).toEqual([]);
    expect(await byName("contains", "carol")).toEqual([]);
    expect(await byName("contains", "Carol")).toEqual(["c_carol"]);
  });
});

describe("ordering and paging", () => {
  it("orders descending with limit and offset", async () => {
    const orderBy = [{ field: "total", direction: "desc" }];
    expect(await findIds(store, "alice", { entity: "orders", orderBy, limit: 2, offset: 1 })).toEqual(["o4", "o3"]);
    expect(await findIds(store, "alice", { entity: "orders", orderBy, limit: 2, offset: 4 })).toEqual(["o1"]);
  });

  it("orders by several keys", async () => {
    const orderBy = [{ field: "status" }, { field: "total", direction: "desc" }];
    expect(await findIds(store, "alice", { entity: "orders", orderBy })).toEqual(["o4", "o5", "o1", "o2", "o3"]);
  });
});

describe("count", () => {
  it("counts with the row filter and user filter", async () => {
    expect(await runQuery(store, "alice", { op: "count", entity: "orders" })).toMatchObject({ count: 5, suppressed: false });
    const where = { field: "status", op: "eq", value: "open" };
    expect(await runQuery(store, "alice", { op: "count", entity: "orders", where })).toMatchObject({ count: 2 });
  });

  it("suppresses small groups under the employees HR rule", async () => {
    const byDepartment = (value: string) => ({ op: "count", entity: "employees", where: { field: "department", op: "eq", value } });
    expect(await runQuery(store, "bob", { op: "count", entity: "employees" })).toMatchObject({ count: null, suppressed: true });
    expect(await runQuery(store, HR_T1, { op: "count", entity: "employees" })).toMatchObject({ count: 6, suppressed: false });
    expect(await runQuery(store, HR_T1, byDepartment("eng"))).toMatchObject({ count: 5, suppressed: false });
    expect(await runQuery(store, HR_T1, byDepartment("ops"))).toMatchObject({ count: null, suppressed: true });
    // Zero is suppressed too, otherwise 0 versus suppressed would say whether anyone matches
    expect(await runQuery(store, HR_T1, byDepartment("legal"))).toMatchObject({ count: null, suppressed: true });
  });
});

describe("operators", () => {
  const ordersWhere = (where: object) => findIds(store, "alice", { entity: "orders", where, orderBy: BY_ID });

  it("in and nin", async () => {
    expect(await ordersWhere({ field: "status", op: "in", value: ["open", "paid"] })).toEqual(["o1", "o2", "o5"]);
    expect(await ordersWhere({ field: "status", op: "nin", value: ["open", "paid"] })).toEqual(["o3", "o4"]);
  });

  it("isNull true and false", async () => {
    expect(await ordersWhere({ field: "customerId", op: "isNull", value: true })).toEqual(["o5"]);
    expect(await ordersWhere({ field: "customerId", op: "isNull", value: false })).toEqual(["o1", "o2", "o3", "o4"]);
  });

  it("datetime comparisons", async () => {
    expect(await ordersWhere({ field: "createdAt", op: "gte", value: "2024-03-01" })).toEqual(["o3", "o4", "o5"]);
    expect(await ordersWhere({ field: "createdAt", op: "lt", value: "2024-02-01T00:00:00Z" })).toEqual(["o1"]);
    expect(await ordersWhere({ field: "createdAt", op: "lte", value: "2024-02-01T00:00" })).toEqual(["o1", "o2"]);
    // 02:00 at +02:00 is midnight UTC, so o2 is not strictly after it
    expect(await ordersWhere({ field: "createdAt", op: "gt", value: "2024-02-01T02:00:00+02:00" })).toEqual(["o3", "o4", "o5"]);
    expect(await ordersWhere({ field: "createdAt", op: "eq", value: "2024-04-01T00:00:00.000Z" })).toEqual(["o4"]);
  });

  it("numeric comparisons with and, or, not", async () => {
    const between = { and: [{ field: "total", op: "gt", value: 10 }, { field: "total", op: "lte", value: 30 }] };
    expect(await ordersWhere(between)).toEqual(["o2", "o3"]);
    expect(await ordersWhere({ not: between })).toEqual(["o1", "o4", "o5"]);
    expect(await ordersWhere({ or: [{ field: "total", op: "eq", value: 10 }, { field: "status", op: "ne", value: "open" }] })).toEqual(["o1", "o2", "o3", "o4"]);
  });
});
