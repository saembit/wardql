import { PGlite } from "@electric-sql/pglite";
import { createWard, WardConfigError, type Filter, type PolicyInput } from "@wardql/core";
import { date, integer, interval, jsonb, pgTable, text, time, timestamp, varchar, type PgColumnBuilderBase, type PgTable } from "drizzle-orm/pg-core";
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

  create table stamps (id text primary key, event_id text, at_tz timestamptz, at_ts timestamp, on_day date);
  insert into stamps values
    ('micro', 'released', '2026-05-31T23:59:59.999999Z', '2026-05-31 23:59:59.999999', '2026-05-31'),
    ('empty', 'missing', null, null, null);

  create table oddities (id text primary key, at_tz timestamptz, at_ts timestamp, on_day date);
  insert into oddities values
    ('infinite', 'infinity', 'infinity', 'infinity'),
    ('before', '-infinity', '-infinity', '-infinity'),
    ('ancient', '0044-03-15 12:00:00Z BC', '0044-03-15 12:00:00 BC', '0044-03-15 BC'),
    ('distant', '12026-01-01T00:00:00Z', '12026-01-01 00:00:00', '12026-01-01');
`;

/** One date/time column declaration, with what a find must return for the stamps rows */
interface ColumnVariant {
  readonly label: string;
  readonly build: () => PgColumnBuilderBase;
  // The joined event `released`, and the stamp `micro`, whose microseconds are truncated, never rounded
  readonly released: string;
  readonly micro: string;
}

const INSTANTS = { released: "2026-05-31T12:00:00.000Z", micro: "2026-05-31T23:59:59.999Z" };
const DAYS = { released: "2026-05-31", micro: "2026-05-31" };

const VARIANTS: readonly ColumnVariant[] = [
  { label: "timestamptz in string mode", build: () => timestamp("at_tz", { withTimezone: true, mode: "string" }), ...INSTANTS },
  { label: "timestamptz in date mode", build: () => timestamp("at_tz", { withTimezone: true }), ...INSTANTS },
  { label: "timestamp in string mode", build: () => timestamp("at_ts", { mode: "string" }), ...INSTANTS },
  { label: "timestamp in date mode", build: () => timestamp("at_ts"), ...INSTANTS },
  { label: "date in string mode", build: () => date("on_day"), ...DAYS },
  { label: "date in date mode", build: () => date("on_day", { mode: "date" }), ...DAYS },
];

const eventsTable = (variant: ColumnVariant) => pgTable("events", { id: text("id"), at: variant.build() });
const stampsTable = (variant: ColumnVariant) => pgTable("stamps", { id: text("id"), eventId: text("event_id"), at: variant.build() });

const COLUMN_VARIANTS: readonly [string, PgTable][] = VARIANTS.map((variant) => [variant.label, eventsTable(variant)]);

// Zones on both sides of UTC, so a value read in the session zone moves one way or the other
const ZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati"];

// The default plus non ISO styles, which change how Postgres prints and reads date/time text
const DATE_STYLES = ["ISO, MDY", "SQL, DMY", "German", "Postgres, YMD"];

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

const stampsCatalog = {
  entities: {
    events: catalog.entities.events,
    stamps: {
      fields: { id: { type: "string" }, eventId: { type: "string" }, at: { type: "datetime" } },
      relations: { event: { kind: "one", entity: "events", from: "eventId", to: "id" } },
    },
  },
} as const;

const stampsPolicy: PolicyInput = {
  rules: [
    { id: "events", entity: "events", actions: ["find"] },
    { id: "stamps", entity: "stamps", actions: ["find"] },
  ],
};

type Row = Record<string, unknown>;

/** What the executor returned and what `ward.shape` made of it */
interface StampsResult {
  readonly raw: readonly Row[];
  readonly shaped: readonly Row[];
}

// Runs a find on stamps joined to its event through plan, execute, and shape
async function findStamps(variant: ColumnVariant, query: object = {}, database: PgliteDatabase = db): Promise<StampsResult> {
  const ward = createWard({ catalog: stampsCatalog, policy: stampsPolicy });
  const fields = ["id", "at", "event.id", "event.at"];
  const [planError, plan] = ward.plan(principal, { op: "find", entity: "stamps", fields, orderBy: [{ field: "id" }], ...query });
  if (planError) {
    throw new Error(`plan failed: ${planError.message}`);
  }
  const tables = { events: eventsTable(variant), stamps: stampsTable(variant) };
  const executor = createDrizzleExecutor({ db: database, tables, catalog: ward.catalog });
  const [executeError, raw] = await executor.execute(plan);
  if (executeError || !("rows" in raw)) {
    throw new Error(`execute failed: ${executeError?.message ?? "no rows"}`);
  }
  const [shapeError, result] = ward.shape(plan, raw);
  if (shapeError || result.op !== "find") {
    throw new Error("shape failed");
  }
  return { raw: raw.rows, shaped: result.rows };
}

// Reduces raw adapter rows to the date/time values a find returned, root and joined
function rawValues(rows: readonly Row[]): unknown[][] {
  return rows.map((row) => {
    const event = row.event as Row | null;
    return [row.id, row.at, event === null ? null : event.at];
  });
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

const SESSIONS = ZONES.flatMap((zone) => DATE_STYLES.map((style) => [zone, style] as const));

describe.each(SESSIONS)("date/time results are ISO 8601 UTC under TimeZone %s and DateStyle %s", (zone, style) => {
  beforeAll(async () => {
    await client.exec(`set timezone = '${zone}'; set datestyle = '${style}'`);
  });

  afterAll(async () => {
    await client.exec(`set timezone = 'UTC'; set datestyle = 'ISO, MDY'`);
  });

  it.each(VARIANTS)("a $label column comes back identical, root and joined, and NULL stays null", async (variant) => {
    const { raw, shaped } = await findStamps(variant);
    expect(rawValues(raw)).toEqual([
      ["empty", null, null],
      ["micro", variant.micro, variant.released],
    ]);
    expect(shaped).toEqual([
      { id: "empty", at: null, event: null },
      { id: "micro", at: variant.micro, event: { id: "released", at: variant.released } },
    ]);
  });
});

describe("date/time results keep filtering and sorting on the real column", () => {
  it.each(VARIANTS)("a $label column is only formatted in the select list", async (variant) => {
    const queries: string[] = [];
    const loggedDb = drizzle(client, { logger: { logQuery: (query) => queries.push(query) } });
    const query = { where: { field: "at", op: "gte", value: "2026-05-31T00:00:00Z" }, orderBy: [{ field: "at", direction: "desc" }] };
    const { shaped } = await findStamps(variant, query, loggedDb);

    expect(shaped.map((row) => row.at)).toEqual([variant.micro]);
    const [statement = ""] = queries;
    const [selectList = "", rest = ""] = statement.split(/ from /i);
    expect(selectList).toContain("to_char(");
    expect(rest).not.toContain("to_char(");
    expect(rest).toMatch(/order by "stamps"\."(at_tz|at_ts|on_day)" desc/);
  });
});

describe("date/time values ISO 8601 cannot hold", () => {
  const odditiesCatalog = { entities: { oddities: { fields: { id: { type: "string" }, at: { type: "datetime" } } } } } as const;
  const odditiesPolicy: PolicyInput = { rules: [{ id: "oddities", entity: "oddities", actions: ["find"] }] };
  const cases = VARIANTS.flatMap((variant) => ["infinite", "before", "ancient", "distant"].map((id) => [variant.label, id, variant] as const));

  it.each(cases)("a %s column holding the %s row fails the find instead of returning it", async (_label, id, variant) => {
    const ward = createWard({ catalog: odditiesCatalog, policy: odditiesPolicy });
    const [planError, plan] = ward.plan(principal, { op: "find", entity: "oddities", fields: ["id", "at"], where: { field: "id", op: "eq", value: id } });
    if (planError) {
      throw new Error(`plan failed: ${planError.message}`);
    }
    const tables = { oddities: pgTable("oddities", { id: text("id"), at: variant.build() }) };
    const [error, raw] = await createDrizzleExecutor({ db, tables, catalog: ward.catalog }).execute(plan);
    expect(raw).toBeNull();
    expect(error).toMatchObject({ code: "EXECUTION_FAILED", path: [] });
  });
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

  it.each([
    ["text", text("at")],
    ["varchar", varchar("at", { length: 32 })],
    ["integer", integer("at")],
    ["jsonb", jsonb("at")],
  ])("rejects a datetime field over a %s column, which would compare raw strings", (_label, column) => {
    const [error] = checkDrizzleMapping(createWard({ catalog, policy: policyWith() }).catalog, withColumn(column));
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["entities", "events", "fields", "at"] });
  });

  it("refuses to create an executor with a datetime field over a text column", () => {
    const ward = createWard({ catalog, policy: policyWith() });
    const create = () => createDrizzleExecutor({ db, tables: withColumn(text("at")), catalog: ward.catalog });
    expect(create).toThrow(WardConfigError);
  });
});
