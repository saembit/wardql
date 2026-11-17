import { doublePrecision, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  tier: text("tier").notNull(),
});

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  customerId: text("customer_id").notNull(),
  status: text("status").notNull(),
  total: doublePrecision("total").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const employees = pgTable("employees", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  department: text("department").notNull(),
  salary: integer("salary").notNull(),
});

export const payrollRuns = pgTable("payroll_runs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  period: text("period").notNull(),
  totalPaid: integer("total_paid").notNull(),
});

// Catalog entity name to the table that stores it
export const tables = { customers, orders, employees, payrollRuns };

export const DDL = `
  create table customers (id text primary key, tenant_id text not null, name text not null, tier text not null);
  create table orders (id text primary key, tenant_id text not null, customer_id text not null, status text not null, total double precision not null, created_at timestamptz not null);
  create table employees (id text primary key, tenant_id text not null, name text not null, department text not null, salary integer not null);
  create table payroll_runs (id text primary key, tenant_id text not null, period text not null, total_paid integer not null);
`;
