import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createWard, parsePrincipal, type Principal, type QueryResult, type Ward, type WardConfig } from "@wardql/core";
import { doublePrecision, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createDrizzleExecutor, type DrizzleExecutor } from "../src";

const SUITE_PATH = join(import.meta.dirname, "../../../spec/conformance/storefront.json");

export const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  tier: text("tier"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  customerId: text("customer_id"),
  status: text("status").notNull(),
  total: doublePrecision("total").notNull(),
  internalNotes: text("internal_notes"),
  shippingAddress: text("shipping_address"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const employees = pgTable("employees", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  department: text("department").notNull(),
  salary: integer("salary").notNull(),
});

export const tables = { customers, orders, employees };

const DDL = `
  create table customers (id text primary key, tenant_id text not null, name text not null, email text, tier text, created_at timestamptz not null);
  create table orders (id text primary key, tenant_id text not null, customer_id text, status text not null, total double precision not null, internal_notes text, shipping_address text, created_at timestamptz not null);
  create table employees (id text primary key, tenant_id text not null, name text not null, department text not null, salary integer not null);
`;

const day = (date: string): Date => new Date(`${date}T00:00:00Z`);

const CUSTOMER_ROWS = [
  { id: "c_carol", tenantId: "t1", name: "Carol", email: "carol@t1.test", tier: "pro", createdAt: day("2023-01-01") },
  { id: "c_dan", tenantId: "t1", name: "Dan 50%_off", email: "dan@t1.test", tier: null, createdAt: day("2023-02-01") },
  { id: "c_eve", tenantId: "t1", name: "Eve 50x off", email: "eve@t1.test", tier: "free", createdAt: day("2023-03-01") },
  { id: "c_finn", tenantId: "t1", name: "Finn 5%Xoff", email: "finn@t1.test", tier: "free", createdAt: day("2023-04-01") },
  { id: "c_gus", tenantId: "t1", name: "Gus back\\slash", email: "gus@t1.test", tier: "free", createdAt: day("2023-05-01") },
  { id: "c_zed", tenantId: "t2", name: "Zed 50%_off", email: "zed@t2.test", tier: "enterprise", createdAt: day("2023-06-01") },
];

// o4 points at a customer in another tenant, and o7 reuses carol's id inside t2
const ORDER_ROWS = [
  { id: "o1", tenantId: "t1", customerId: "c_carol", status: "open", total: 10, internalNotes: "vip", createdAt: day("2024-01-01") },
  { id: "o2", tenantId: "t1", customerId: "c_carol", status: "paid", total: 20, internalNotes: null, createdAt: day("2024-02-01") },
  { id: "o3", tenantId: "t1", customerId: "c_dan", status: "shipped", total: 30, internalNotes: null, createdAt: day("2024-03-01") },
  { id: "o4", tenantId: "t1", customerId: "c_zed", status: "cancelled", total: 40, internalNotes: null, createdAt: day("2024-04-01") },
  { id: "o5", tenantId: "t1", customerId: null, status: "open", total: 50, internalNotes: null, createdAt: day("2024-05-01") },
  { id: "o6", tenantId: "t2", customerId: "c_zed", status: "open", total: 60, internalNotes: "t2 secret", createdAt: day("2024-01-15") },
  { id: "o7", tenantId: "t2", customerId: "c_carol", status: "paid", total: 70, internalNotes: null, createdAt: day("2024-02-15") },
];

const employee = (id: string, tenantId: string, department: string) => ({ id, tenantId, name: `Employee ${id}`, department, salary: 1000 });

// Five in t1 eng, one in t1 ops, three in t2
const EMPLOYEE_ROWS = [
  ...["e1", "e2", "e3", "e4", "e5"].map((id) => employee(id, "t1", "eng")),
  employee("e6", "t1", "ops"),
  ...["e7", "e8", "e9"].map((id) => employee(id, "t2", "eng")),
];

export interface Storefront {
  readonly client: PGlite;
  readonly db: PgliteDatabase;
  readonly ward: Ward;
  readonly executor: DrizzleExecutor;
  readonly principals: Readonly<Record<string, unknown>>;
}

/**
 * Boots an in process Postgres with the storefront suite's schema, seed data, and ward
 * @returns {Promise<Storefront>} - the database, ward, executor, and suite principals
 */
export async function createStorefront(): Promise<Storefront> {
  const suite = JSON.parse(readFileSync(SUITE_PATH, "utf8")) as WardConfig & { principals: Record<string, unknown> };
  const client = new PGlite();
  const db = drizzle(client);
  await client.exec(DDL);
  await db.insert(customers).values(CUSTOMER_ROWS);
  await db.insert(orders).values(ORDER_ROWS);
  await db.insert(employees).values(EMPLOYEE_ROWS);

  const ward = createWard({ catalog: suite.catalog, policy: suite.policy });
  return { client, db, ward, executor: createDrizzleExecutor({ db, tables }), principals: suite.principals };
}

/**
 * Parses a raw principal, throwing when the fixture itself is wrong
 * @params raw - principal JSON
 * @returns {Principal} - the parsed principal
 */
export function toPrincipal(raw: unknown): Principal {
  const [error, principal] = parsePrincipal(raw);
  if (error) {
    throw new Error(`Bad test principal: ${error.message}`);
  }
  return principal;
}

/**
 * Runs the whole pipeline: plan, execute, shape. Throws on any error so tests read flat
 * @params store - the storefront fixture
 * @params principal - a suite principal name or an inline principal
 * @params query - the untrusted query
 * @returns {Promise<QueryResult>} - the shaped result
 */
export async function runQuery(store: Storefront, principal: string | object, query: unknown): Promise<QueryResult> {
  const raw = typeof principal === "string" ? store.principals[principal] : principal;
  const [planError, plan] = store.ward.plan(toPrincipal(raw), query);
  if (planError) {
    throw new Error(`plan failed: ${planError.code} ${planError.message}`);
  }
  const [executeError, output] = await store.executor.execute(plan);
  if (executeError) {
    throw new Error(`execute failed: ${executeError.code} ${executeError.message}`);
  }
  const [shapeError, result] = store.ward.shape(plan, output);
  if (shapeError) {
    throw new Error(`shape failed: ${shapeError.code} ${shapeError.message}`);
  }
  return result;
}

/**
 * Runs a find query and returns just the `id` of each row, in result order
 * @params store - the storefront fixture
 * @params principal - a suite principal name or an inline principal
 * @params query - a find query without `op` and `fields`
 * @returns {Promise<unknown[]>} - the ids
 */
export async function findIds(store: Storefront, principal: string | object, query: object): Promise<unknown[]> {
  const result = await runQuery(store, principal, { op: "find", fields: ["id"], ...query });
  if (result.op !== "find") {
    throw new Error("Expected a find result");
  }
  return result.rows.map((row) => row.id);
}
