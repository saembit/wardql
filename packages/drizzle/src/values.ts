import { fail, ok, parseDatetime, type ErrorPath, type Result, type Scalar } from "@wardql/core";
import { sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { malformedPlanError } from "./errors";
import { columnKindOf, type TemporalKind } from "./temporal";

const LIKE_SPECIAL_PATTERN = /[\\%_]/g;

/**
 * Escapes LIKE wildcards so a user string only ever matches literally.
 * Backslash is the default LIKE escape character in Postgres, so no ESCAPE clause is needed
 * @params text - the raw search string
 * @returns {string} - the string with `\`, `%` and `_` escaped
 */
export function escapeLikePattern(text: string): string {
  return text.replace(LIKE_SPECIAL_PATTERN, (special) => `\\${special}`);
}

// A timestamptz gets the instant with its Z. A timestamp or date column holds UTC wall clock time
// with no zone, so it is compared against the UTC wall clock as a plain timestamp, which Postgres
// never converts through the session TimeZone. A date column is promoted to midnight of its day
function bindInstant(kind: TemporalKind, instant: Date): SQL {
  const isoText = instant.toISOString();
  if (kind === "timestamptz") {
    return sql`cast(${isoText} as timestamptz)`;
  }
  return sql`cast(${isoText.slice(0, -1)} as timestamp)`;
}

/**
 * Converts a plan value into what is bound against the column. Every value compared with a date/time
 * column is parsed as a datetime (no offset means UTC) and bound with an explicit cast, whatever
 * mode the Drizzle column uses, so the result never depends on the session TimeZone
 * @params column - the column being compared
 * @params value - the literal from the plan
 * @params path - JSON path of the value, used in the error
 * @returns {Result<Scalar | SQL>} - the value or SQL expression to compare with
 */
export function toColumnValue(column: PgColumn, value: Scalar, path: ErrorPath): Result<Scalar | SQL> {
  const kind = columnKindOf(column);
  if (kind === "other") {
    return ok(value);
  }
  if (kind === "unsupportedTemporal") {
    return fail(malformedPlanError("Only timestamp, timestamptz, and date columns can be compared with a datetime", path));
  }

  const instant = typeof value === "string" ? parseDatetime(value) : new Date(Number.NaN);
  if (Number.isNaN(instant.getTime())) {
    return fail(malformedPlanError("Expected an ISO 8601 datetime string", path));
  }
  return ok(bindInstant(kind, instant));
}
