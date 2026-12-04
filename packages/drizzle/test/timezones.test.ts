import { PGlite } from "@electric-sql/pglite";
import { createWard, type Filter, type PolicyInput } from "@wardql/core";
import { date, interval, pgTable, text, time, timestamp, type PgColumnBuilderBase, type PgTable } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDrizzleMapping, createDrizzleExecutor } from "../src";

// One instant per row, stored in every kind of date/time column Postgres has for it
const DDL = `
  create table events (id text primary key, at_tz timestamptz not null, at_ts timestamp not null, on_day date not null);
  insert into events values
    ('released', '2026-05-31T12:00:00Z', '2026-05-31 12:00:00', '2026-05-31'),
    ('boundary', '2026-06-01T00:00:00Z', '2026-06-01 00:00:00', '2026-06-01'),
    ('embargoed', '2026-06-01T05:00:00Z', '2026-06-01 05:00:00', '2026-06-02');
`;

const COLUMN_VARIANTS: readonly [string, PgTable][] = [
  ["timestamptz in string mode", pgTable("events", { id: text("id"), at: timestamp("at_tz", { withTimezone: true, mode: "string" }) })],
  ["timestamptz in date mode", pgTable("events", { id: text("id"), at: timestamp("at_tz", { withTimezone: true }) })],
  ["timestamp in string mode", pgTable("events", { id: text("id"), at: timestamp("at_ts", { mode: "string" }) })],
  ["timestamp in date mode", pgTable("events", { id: text("id"), at: timestamp("at_ts") })],
  ["date in string mode", pgTable("events", { id: text("id"), at: date("on_day") })],
  ["date in date mode", pgTable("events", { id: text("id"), at: date("on_day", { mode: "date" }) })],
];

// Zones on both sides of UTC, so a value read in the session zone moves one way or the other
const ZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati"];

const catalog = { entities: { events: { fields: { id: { type: "string" }, at: { type: "datetime" } } } } } as const;
const principal = { sub: "u1", claims: {} };

let client: PGlite;
let db: PgliteDatabase;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client);
  await client.exec(DDL);
});

afterAll(async () => {
  await client.close();
});

function policyWith(rowFilter?: Filter): PolicyInput {
  return { rules: [{ id: "events", entity: "events", actions: ["find"], ...(rowFilter ? { rowFilter } : {}) }] };
}

// Plans, executes, and shapes a find, returning the ids sorted so row order never matters
async function findIds(table: PgTable, policy: PolicyInput, where?: Filter): Promise<string[]> {
  const ward = createWard({ catalog, policy });
  const [planError, plan] = ward.plan(principal, { op: "find", entity: "events", fields: ["id"], ...(where ? { where } : {}) });
  if (planError) {
    throw new Error(`plan failed: ${planError.message}`);
  }
  const executor = createDrizzleExecutor({ db, tables: { events: table }, catalog: ward.catalog });
  const [executeError, raw] = await executor.execute(plan);
  if (executeError) {
    throw new Error(`execute failed: ${executeError.message}`);
  }
  const [shapeError, result] = ward.shape(plan, raw);
  if (shapeError || result.op !== "find") {
    throw new Error("shape failed");
  }
  return result.rows.map((row) => String(row.id)).sort();
}

describe.each(ZONES)("offset-less datetimes are UTC under session TimeZone %s", (zone) => {
  beforeAll(async () => {
    await client.exec(`set timezone = '${zone}'`);
  });

  it.each(COLUMN_VARIANTS)("a policy row filter on %s does not move with the session zone", async (_label, table) => {
    const policy = policyWith({ field: "at", op: "lte", value: "2026-06-01T00:00:00" });
    expect(await findIds(table, policy)).toEqual(["boundary", "released"]);
  });

  it.each(COLUMN_VARIANTS)("a model where on %s compares instants, whatever the offset", async (_label, table) => {
    const policy = policyWith();
    expect(await findIds(table, policy, { field: "at", op: "gte", value: "2026-06-01T09:00:00+09:00" })).toEqual(["boundary", "embargoed"]);
    expect(await findIds(table, policy, { field: "at", op: "lt", value: "2026-06-01T00:00:00.001" })).toEqual(["boundary", "released"]);
    expect(await findIds(table, policy, { field: "at", op: "eq", value: "2026-06-01" })).toEqual(["boundary"]);
    expect(await findIds(table, policy, { field: "at", op: "in", value: ["2026-06-01T02:00:00+02:00"] })).toEqual(["boundary"]);
    expect(await findIds(table, policy, { field: "at", op: "nin", value: ["2026-06-01T00:00"] })).toEqual(["embargoed", "released"]);
  });

  it.each(COLUMN_VARIANTS.filter(([label]) => label.startsWith("date")))(
    "a %s column is midnight UTC on its day, never truncating the bound to a day",
    async (_label, table) => {
      const policy = policyWith();
      // 2026-06-01 is midnight, so it is before 10:00 that day and not at or after it
      expect(await findIds(table, policy, { field: "at", op: "lt", value: "2026-06-01T10:00:00Z" })).toEqual(["boundary", "released"]);
      expect(await findIds(table, policy, { field: "at", op: "gte", value: "2026-06-01T10:00:00Z" })).toEqual(["embargoed"]);
      expect(await findIds(table, policy, { field: "at", op: "eq", value: "2026-06-01T10:00:00Z" })).toEqual([]);
      // 19:00 at -05:00 is midnight UTC of the next day
      expect(await findIds(table, policy, { field: "at", op: "eq", value: "2026-06-01T19:00:00-05:00" })).toEqual(["embargoed"]);
    },
  );
});

describe("checkDrizzleMapping and date/time columns", () => {
  const withColumn = (column: PgColumnBuilderBase) => ({ events: pgTable("events", { id: text("id"), at: column }) });

  it.each(COLUMN_VARIANTS)("accepts a datetime field on %s", (_label, table) => {
    expect(checkDrizzleMapping(createWard({ catalog, policy: policyWith() }).catalog, { events: table })).toEqual([null, undefined]);
  });

  it.each([
    ["time", time("at")],
    ["time with time zone", time("at", { withTimezone: true })],
    ["interval", interval("at")],
  ])("rejects a column of type %s, since it cannot be compared without the session zone", (_label, column) => {
    const [error] = checkDrizzleMapping(createWard({ catalog, policy: policyWith() }).catalog, withColumn(column));
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["entities", "events", "fields", "at"] });
  });

  it("rejects a date/time column behind a field that is not a datetime", () => {
    const stringCatalog = { entities: { events: { fields: { id: { type: "string" }, at: { type: "string" } } } } } as const;
    const ward = createWard({ catalog: stringCatalog, policy: policyWith() });
    const [error] = checkDrizzleMapping(ward.catalog, withColumn(timestamp("at", { withTimezone: true, mode: "string" })));
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["entities", "events", "fields", "at"] });
  });
});
