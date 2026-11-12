import { PGlite } from "@electric-sql/pglite";
import type { FindPlan, Join } from "@wardql/core";
import { pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDrizzleExecutor, type DrizzleExecutor } from "../src";

const people = pgTable("people", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  managerId: text("manager_id"),
  mentorId: text("mentor_id"),
});

const TENANT_FILTER = { field: "tenantId", op: "eq", value: "t1" } as const;

const selfJoin = (relation: string, from: string): Join => ({
  relation,
  entity: "people",
  from,
  to: "id",
  select: ["name"],
  where: TENANT_FILTER,
  rule: "test",
});

const PLAN: FindPlan = {
  op: "find",
  entity: "people",
  select: ["id", "name"],
  joins: [selfJoin("manager", "managerId"), selfJoin("mentor", "mentorId")],
  where: TENANT_FILTER,
  orderBy: [{ field: "id", direction: "asc" }],
  limit: 20,
  offset: 0,
  notices: [],
  audit: { sub: "u_test", act: null, rule: "test" },
};

let client: PGlite;
let executor: DrizzleExecutor;

beforeAll(async () => {
  client = new PGlite();
  const db = drizzle(client);
  await client.exec("create table people (id text primary key, tenant_id text not null, name text not null, manager_id text, mentor_id text)");
  await db.insert(people).values([
    { id: "p1", tenantId: "t1", name: "Ada", managerId: null, mentorId: null },
    { id: "p2", tenantId: "t1", name: "Bo", managerId: "p1", mentorId: "p3" },
    { id: "p3", tenantId: "t1", name: "Cy", managerId: "p1", mentorId: "p9" },
    { id: "p9", tenantId: "t2", name: "Zo", managerId: null, mentorId: null },
  ]);
  executor = createDrizzleExecutor({ db, tables: { people } });
});

afterAll(async () => {
  await client.close();
});

describe("joining one table more than once", () => {
  it("aliases each join so the root and both relations stay distinct", async () => {
    const [error, output] = await executor.execute(PLAN);
    expect(error).toBeNull();
    expect(output).toEqual({
      rows: [
        { id: "p1", name: "Ada", manager: null, mentor: null },
        { id: "p2", name: "Bo", manager: { name: "Ada" }, mentor: { name: "Cy" } },
        // The mentor lives in t2, so only that relation is null
        { id: "p3", name: "Cy", manager: { name: "Ada" }, mentor: null },
      ],
    });
  });

  it("joins without a row filter when the plan has none", async () => {
    const open = { ...PLAN, joins: [{ ...selfJoin("mentor", "mentorId"), where: null }], where: { field: "id", op: "eq", value: "p3" } } satisfies FindPlan;
    const [error, output] = await executor.execute(open);
    expect(error).toBeNull();
    expect(output).toEqual({ rows: [{ id: "p3", name: "Cy", mentor: { name: "Zo" } }] });
  });
});
