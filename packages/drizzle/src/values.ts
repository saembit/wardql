import { fail, ok, parseDatetime, type ErrorPath, type Result, type Scalar } from "@wardql/core";
import type { PgColumn } from "drizzle-orm/pg-core";
import { malformedPlanError } from "./errors";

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

/**
 * Converts a plan value into what the column's Drizzle encoder expects.
 * Date mode columns need a Date, everything else binds as is
 * @params column - the column being compared
 * @params value - the literal from the plan
 * @params path - JSON path of the value, used in the error
 * @returns {Result<Scalar | Date>} - the value to bind as a parameter
 */
export function toColumnValue(column: PgColumn, value: Scalar, path: ErrorPath): Result<Scalar | Date> {
  if (column.dataType !== "date" || typeof value !== "string") {
    return ok(value);
  }

  // Core reads a time with no offset as UTC, so results never depend on the server timezone
  const date = parseDatetime(value);
  if (Number.isNaN(date.getTime())) {
    return fail(malformedPlanError("Expected an ISO 8601 datetime string", path));
  }
  return ok(date);
}
