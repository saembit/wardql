import { fail, ok, type Result } from "@wardql/core";
import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { unrepresentableDatetimeError } from "./errors";
import { columnKindOf, type ColumnKind, type TemporalKind } from "./temporal";

type Row = Record<string, unknown>;

/** A flat select list with every date/time column swapped for its ISO text, plus which keys those are */
export interface OutputSelection {
  readonly selection: Readonly<Record<string, PgColumn | SQL>>;
  readonly temporalKeys: ReadonlyMap<string, TemporalKind>;
}

// to_char never reads DateStyle and only reads TimeZone for a timestamptz, which is first turned into
// UTC wall clock with AT TIME ZONE 'UTC'. MS truncates the microseconds Postgres stores. The era
// prefix is there so a BC value is refused instead of passing as the same year AD
const INSTANT_FORMAT = `'BCYYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const DAY_FORMAT = `'BCYYYY-MM-DD'`;

const INSTANT_PATTERN = /^AD(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;
const DAY_PATTERN = /^AD(\d{4}-\d{2}-\d{2})$/;

// A timestamp column already holds UTC wall clock, and a date is cast to a plain timestamp so
// Postgres never promotes it through the session zone. to_char turns infinity into NULL, so a
// non finite value is selected as its own text instead, which the pattern check then refuses
function formatTemporal(column: PgColumn, kind: TemporalKind): SQL {
  const wallClock =
    kind === "timestamptz" ? sql`(${column} at time zone 'UTC')` : kind === "date" ? sql`cast(${column} as timestamp)` : sql`${column}`;
  const format = sql.raw(kind === "date" ? DAY_FORMAT : INSTANT_FORMAT);
  return sql`case when isfinite(${column}) then to_char(${wallClock}, ${format}) else cast(${column} as text) end`;
}

/**
 * Replaces each timestamp, timestamptz, and date column in a select list with an expression that
 * yields ISO 8601 UTC text whatever the Drizzle mode and the session TimeZone and DateStyle.
 * Only the select list changes, filters and sorting keep using the real column
 * @params columns - flat result key to column
 * @returns {OutputSelection} - the select list to run and the keys whose text must be checked
 */
export function toOutputSelection(columns: Readonly<Record<string, PgColumn>>): OutputSelection {
  const temporalKeys = new Map(
    Object.entries(columns).flatMap(([key, column]) => {
      const kind = columnKindOf(column);
      return isTemporalKind(kind) ? [[key, kind] as const] : [];
    }),
  );
  const selection = Object.fromEntries(
    Object.entries(columns).map(([key, column]) => {
      const kind = temporalKeys.get(key);
      return [key, kind ? formatTemporal(column, kind) : column];
    }),
  );
  return { selection, temporalKeys };
}

function isTemporalKind(kind: ColumnKind): kind is TemporalKind {
  return kind === "timestamptz" || kind === "timestamp" || kind === "date";
}

function toISOValue(kind: TemporalKind, value: unknown): Result<string | null> {
  if (value === null || value === undefined) {
    return ok(null);
  }
  const pattern = kind === "date" ? DAY_PATTERN : INSTANT_PATTERN;
  const match = typeof value === "string" ? pattern.exec(value) : null;
  if (!match?.[1]) {
    return fail(unrepresentableDatetimeError());
  }
  return ok(match[1]);
}

/**
 * Strips the era marker from each date/time value of a fetched row, refusing any value that is
 * not a plain ISO 8601 UTC datetime or date, such as infinity, a BC value, or a year past 9999
 * @params row - one flat row as Postgres returned it
 * @params temporalKeys - the keys `toOutputSelection` formatted
 * @returns {Result<Row>} - a new row with ISO strings or null, or `EXECUTION_FAILED`
 */
export function toOutputRow(row: Row, temporalKeys: ReadonlyMap<string, TemporalKind>): Result<Row> {
  const converted = Object.entries(row).map(([key, value]) => {
    const kind = temporalKeys.get(key);
    return [key, kind ? toISOValue(kind, value) : ok(value)] as const;
  });
  const failed = converted.find(([, [error]]) => error !== null);
  if (failed?.[1][0]) {
    return fail(failed[1][0]);
  }
  return ok(Object.fromEntries(converted.map(([key, [, value]]) => [key, value])));
}
