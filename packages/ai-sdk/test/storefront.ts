import { PGlite } from "@electric-sql/pglite";
import { createDrizzleExecutor, type DrizzleExecutor } from "@wardql/drizzle";
import { doublePrecision, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";

const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  tier: text("tier"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  customerId: text("customer_id"),
  status: text("status").notNull(),
  total: doublePrecision("total").notNull(),
  internalNotes: text("internal_notes"),
  shippingAddress: text("shipping_address"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

const employees = pgTable("employees", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  department: text("department").notNull(),
  salary: integer("salary").notNull(),
});

const DDL = `
  create table customers (id text primary key, tenant_id text not null, name text not null, email text, tier text, created_at timestamptz not null);
  create table orders (id text primary key, tenant_id text not null, customer_id text, status text not null, total double precision not null, internal_notes text, shipping_address text, created_at timestamptz not null);
  create table employees (id text primary key, tenant_id text not null, name text not null, department text not null, salary integer not null);
`;

const day = (date: string): Date => new Date(`${date}T00:00:00Z`);

// Three orders in t1 and two in t2, the t2 rows are what alice must never see
const ORDER_ROWS = [
  { id: "o1", tenantId: "t1", customerId: "c_carol", status: "open", total: 10, internalNotes: "vip", createdAt: day("2024-01-01") },
  { id: "o2", tenantId: "t1", customerId: "c_carol", status: "paid", total: 20, internalNotes: null, createdAt: day("2024-02-01") },
  { id: "o3", tenantId: "t1", customerId: "c_dan", status: "open", total: 30, internalNotes: null, createdAt: day("2024-03-01") },
  { id: "o6", tenantId: "t2", customerId: "c_zed", status: "open", total: 60, internalNotes: "t2 secret", createdAt: day("2024-01-15") },
  { id: "o7", tenantId: "t2", customerId: "c_zed", status: "paid", total: 70, internalNotes: null, createdAt: day("2024-02-15") },
];

export interface Storefront {
  readonly client: PGlite;
  readonly executor: DrizzleExecutor;
}

/**
 * Boots an in process Postgres with the storefront suite's schema and orders for two tenants
 * @returns {Promise<Storefront>} - the database client and a Drizzle executor over it
 */
export async function createStorefront(): Promise<Storefront> {
  const client = new PGlite();
  const db = drizzle(client);
  await client.exec(DDL);
  await db.insert(orders).values(ORDER_ROWS);
  return { client, executor: createDrizzleExecutor({ db, tables: { customers, orders, employees } }) };
}
