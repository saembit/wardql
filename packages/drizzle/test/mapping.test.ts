import { WardConfigError } from "@wardql/core";
import { pgTable, text } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDrizzleMapping, createDrizzleExecutor } from "../src";
import { createStorefront, tables, type Storefront } from "./fixtures";

let store: Storefront;

beforeAll(async () => {
  store = await createStorefront();
});

afterAll(async () => {
  await store.client.close();
});

describe("checkDrizzleMapping", () => {
  it("accepts a catalog where every entity and field is mapped", () => {
    expect(checkDrizzleMapping(store.ward.catalog, tables)).toEqual([null, undefined]);
  });

  it("reports an entity with no table, pointing into the catalog", () => {
    const { orders: _orders, ...withoutOrders } = tables;
    const [error] = checkDrizzleMapping(store.ward.catalog, withoutOrders);
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["entities", "orders"] });
  });

  it("reports a field with no column, hidden fields included", () => {
    // Same SQL table but missing the tenant column the catalog hides from the model
    const thinOrders = pgTable("orders", { id: text("id") });
    const [error] = checkDrizzleMapping(store.ward.catalog, { ...tables, orders: thinOrders });
    expect(error?.code).toBe("ADAPTER_MISCONFIGURED");
    expect(error?.path.slice(0, 3)).toEqual(["entities", "orders", "fields"]);
  });
});

describe("createDrizzleExecutor with a catalog", () => {
  it("creates the executor when the mapping is complete", () => {
    expect(() => createDrizzleExecutor({ db: store.db, tables, catalog: store.ward.catalog })).not.toThrow();
  });

  it("throws a WardConfigError at creation when the mapping is incomplete", () => {
    const { customers: _customers, ...withoutCustomers } = tables;
    const create = () => createDrizzleExecutor({ db: store.db, tables: withoutCustomers, catalog: store.ward.catalog });
    expect(create).toThrow(WardConfigError);
  });

  it("skips the check when no catalog is given", () => {
    expect(() => createDrizzleExecutor({ db: store.db, tables: {} })).not.toThrow();
  });
});
