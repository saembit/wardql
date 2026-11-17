import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { DDL, customers, employees, orders, payrollRuns } from "./schema";
import { CUSTOMER_ROWS, EMPLOYEE_ROWS, ORDER_ROWS, PAYROLL_RUN_ROWS } from "./seed";

export interface DemoDatabase {
  readonly client: PGlite;
  readonly db: PgliteDatabase;
}

/**
 * Boots an in memory Postgres and seeds both tenants into the same tables
 * @returns {Promise<DemoDatabase>} - the pglite client and the drizzle database on top of it
 */
export async function createDemoDatabase(): Promise<DemoDatabase> {
  const client = new PGlite();
  const db = drizzle(client);
  await client.exec(DDL);
  await db.insert(customers).values(CUSTOMER_ROWS);
  await db.insert(orders).values(ORDER_ROWS);
  await db.insert(employees).values(EMPLOYEE_ROWS);
  await db.insert(payrollRuns).values(PAYROLL_RUN_ROWS);
  return { client, db };
}
