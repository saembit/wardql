import type { Filter } from "@wardql/core";
import { getTableColumns } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { escapeLikePattern, translateFilter, type FilterScope } from "../src";
import { orders } from "./fixtures";

const scope: FilterScope = { entity: "orders", columns: getTableColumns(orders) };
const dialect = new PgDialect();

// Renders the condition the way Drizzle would send it, SQL text and bound params apart
function render(filter: Filter): { sql: string; params: unknown[] } {
  const [error, condition] = translateFilter(filter, scope);
  if (error) {
    throw new Error(`translate failed: ${error.message}`);
  }
  const { sql, params } = dialect.sqlToQuery(condition);
  return { sql, params };
}

describe("translateFilter", () => {
  it.each([
    ["eq", "="],
    ["ne", "<>"],
    ["lt", "<"],
    ["lte", "<="],
    ["gt", ">"],
    ["gte", ">="],
  ] as const)("translates %s into a bound comparison", (op, symbol) => {
    expect(render({ field: "total", op, value: 5 })).toEqual({ sql: `"orders"."total" ${symbol} $1`, params: [5] });
  });

  it("maps the field to the column by JS property name", () => {
    expect(render({ field: "customerId", op: "eq", value: "c1" }).sql).toBe('"orders"."customer_id" = $1');
  });

  it("translates in, nin, and isNull", () => {
    expect(render({ field: "status", op: "in", value: ["open", "paid"] })).toEqual({ sql: '"orders"."status" in ($1, $2)', params: ["open", "paid"] });
    expect(render({ field: "status", op: "nin", value: ["open"] })).toEqual({ sql: '"orders"."status" not in ($1)', params: ["open"] });
    expect(render({ field: "customerId", op: "isNull", value: true }).sql).toBe('"orders"."customer_id" is null');
    expect(render({ field: "customerId", op: "isNull", value: false }).sql).toBe('"orders"."customer_id" is not null');
  });

  it("escapes LIKE wildcards and binds the pattern", () => {
    expect(render({ field: "status", op: "contains", value: "50%_\\" })).toEqual({ sql: '"orders"."status" like $1', params: ["%50\\%\\_\\\\%"] });
    expect(render({ field: "status", op: "startsWith", value: "a_b" })).toEqual({ sql: '"orders"."status" like $1', params: ["a\\_b%"] });
    expect(escapeLikePattern("plain")).toBe("plain");
  });

  it("nests and, or, and not", () => {
    const filter: Filter = {
      and: [
        { field: "tenantId", op: "eq", value: "t1" },
        { or: [{ field: "status", op: "eq", value: "open" }, { not: { field: "total", op: "gt", value: 9 } }] },
      ],
    };
    expect(render(filter)).toEqual({
      sql: '("orders"."tenant_id" = $1 and ("orders"."status" = $2 or not "orders"."total" > $3))',
      params: ["t1", "open", 9],
    });
  });

  it("never puts a value into the SQL text", () => {
    const hostile = "x' OR 1=1; drop table orders; --";
    const { sql, params } = render({ or: [{ field: "status", op: "eq", value: hostile }, { field: "status", op: "contains", value: hostile }] });
    expect(sql).not.toContain("drop table");
    expect(params).toEqual([hostile, `%${hostile}%`]);
  });

  it("binds datetimes as UTC instants", () => {
    expect(render({ field: "createdAt", op: "gte", value: "2024-03-01" }).params).toEqual(["2024-03-01T00:00:00.000Z"]);
    expect(render({ field: "createdAt", op: "lt", value: "2024-03-01T10:30" }).params).toEqual(["2024-03-01T10:30:00.000Z"]);
    expect(render({ field: "createdAt", op: "lt", value: "2024-03-01T02:00:00+02:00" }).params).toEqual(["2024-03-01T00:00:00.000Z"]);
  });

  it("casts the bound instant explicitly, so the session TimeZone never reads it", () => {
    expect(render({ field: "createdAt", op: "gte", value: "2024-03-01T02:00:00+02:00" })).toEqual({
      sql: '"orders"."created_at" >= cast($1 as timestamptz)',
      params: ["2024-03-01T00:00:00.000Z"],
    });
    expect(render({ field: "createdAt", op: "in", value: ["2024-03-01", "2024-03-02T00:00"] })).toEqual({
      sql: '"orders"."created_at" in (cast($1 as timestamptz), cast($2 as timestamptz))',
      params: ["2024-03-01T00:00:00.000Z", "2024-03-02T00:00:00.000Z"],
    });
  });

  it.each(["Asia/Tokyo", "America/New_York"])("binds a datetime with no offset as UTC under TZ=%s", (zone) => {
    const originalTZ = process.env.TZ;
    process.env.TZ = zone;
    try {
      // Make sure the zone really applied, otherwise the test proves nothing
      expect(new Date(2024, 2, 1).getTimezoneOffset()).not.toBe(0);
      expect(render({ field: "createdAt", op: "lt", value: "2024-03-01T10:30" }).params).toEqual(["2024-03-01T10:30:00.000Z"]);
    } finally {
      if (originalTZ === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTZ;
      }
    }
  });

  it("returns an error tuple for an unmapped column", () => {
    const [error, condition] = translateFilter({ and: [{ field: "constructor", op: "eq", value: "x" }] }, scope);
    expect(condition).toBeNull();
    expect(error).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: ["where", "and", 0, "field"] });
  });

  it.each<[string, Filter]>([
    ["eq without a value", { field: "status", op: "eq" }],
    ["eq with an array", { field: "status", op: "eq", value: ["a"] }],
    ["in with a scalar", { field: "status", op: "in", value: "open" }],
    ["in with an empty array", { field: "status", op: "in", value: [] }],
    ["contains with a number", { field: "status", op: "contains", value: 1 }],
    ["isNull with a string", { field: "status", op: "isNull", value: "yes" }],
    ["a datetime that does not parse", { field: "createdAt", op: "gt", value: "tomorrow" }],
    ["a number against a datetime column", { field: "createdAt", op: "eq", value: 1 }],
    ["LIKE on a datetime column", { field: "createdAt", op: "startsWith", value: "2024" }],
    ["an operator outside the grammar", { field: "status", op: "regex", value: "a" } as unknown as Filter],
  ])("rejects %s", (_name, filter) => {
    const [error, condition] = translateFilter({ not: filter }, scope);
    expect(condition).toBeNull();
    expect(error?.code).toBe("ADAPTER_MISCONFIGURED");
    expect(error?.path.slice(0, 2)).toEqual(["where", "not"]);
  });
});
