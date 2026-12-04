import type { PgColumn } from "drizzle-orm/pg-core";

/** Date/time column kinds a datetime value can be compared against without the session TimeZone */
export type TemporalKind = "timestamptz" | "timestamp" | "date";

/** How the adapter binds values against a column */
export type ColumnKind = TemporalKind | "unsupportedTemporal" | "other";

// Matched against the lower cased SQL type, in order, so the zoned forms win over plain timestamp
const SQL_TYPE_KINDS: readonly (readonly [RegExp, TemporalKind])[] = [
  [/^timestamp\s*(\(\s*\d+\s*\))?\s+with time zone$/, "timestamptz"],
  [/^timestamptz\s*(\(\s*\d+\s*\))?$/, "timestamptz"],
  [/^timestamp\s*(\(\s*\d+\s*\))?(\s+without time zone)?$/, "timestamp"],
  [/^date$/, "date"],
];

// Anything else that names a date/time type: time, timetz, interval, arrays of them, and so on
const TEMPORAL_WORD_PATTERN = /\b(date|time|timetz|timestamp|timestamptz|interval)\b/;

/**
 * Classifies a column by its Postgres type, whatever Drizzle mode it was declared with.
 * String mode and date mode columns of the same SQL type get the same kind
 * @params column - the Drizzle column
 * @returns {ColumnKind} - the temporal kind, `unsupportedTemporal` for other date/time types, or `other`
 */
export function columnKindOf(column: PgColumn): ColumnKind {
  const sqlType = column.getSQLType().trim().toLowerCase();
  const match = SQL_TYPE_KINDS.find(([pattern]) => pattern.test(sqlType));
  if (match) {
    return match[1];
  }
  return TEMPORAL_WORD_PATTERN.test(sqlType) ? "unsupportedTemporal" : "other";
}
