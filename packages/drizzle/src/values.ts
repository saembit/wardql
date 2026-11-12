import { fail, ok, type ErrorPath, type Result, type Scalar } from "@wardql/core";
import type { PgColumn } from "drizzle-orm/pg-core";
import { malformedPlanError } from "./errors";

const LIKE_SPECIAL_PATTERN = /[\\%_]/g;
const HAS_TIME_PATTERN = /T\d{2}:\d{2}/;
const HAS_OFFSET_PATTERN = /(Z|[+-]\d{2}:\d{2})$/;

/**
 * Escapes LIKE wildcards so a user string only ever matches literally.
 * Backslash is the default LIKE escape character in Postgres, so no ESCAPE clause is needed
 * @params text - the raw search string
 * @returns {string} - the string with `\`, `%` and `_` escaped
 */
export function escapeLikePattern(text: string): string {
  return text.replace(LIKE_SPECIAL_PATTERN, (special) => `\\${special}`);
}

// A time with no offset is read as UTC so results never depend on the server timezone
function parseDatetime(text: string): Date {
  const isLocalTime = HAS_TIME_PATTERN.test(text) && !HAS_OFFSET_PATTERN.test(text);
  return new Date(isLocalTime ? `${text}Z` : text);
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

  const date = parseDatetime(value);
  if (Number.isNaN(date.getTime())) {
    return fail(malformedPlanError("Expected an ISO 8601 datetime string", path));
  }
  return ok(date);
}
