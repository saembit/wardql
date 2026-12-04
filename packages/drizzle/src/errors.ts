import { wardError, type ErrorPath, type WardError } from "@wardql/core";

// Mapping and plan problems are host bugs, never the LLM's fault, so they get adapter codes
const UNMAPPED_ENTITY_CODE = "ADAPTER_MISCONFIGURED";
const UNMAPPED_FIELD_CODE = "ADAPTER_MISCONFIGURED";
const MALFORMED_PLAN_CODE = "ADAPTER_MISCONFIGURED";
const EXECUTION_FAILED_CODE = "EXECUTION_FAILED";

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

/**
 * Builds the error for a plan entity that has no Drizzle table mapped
 * @params entity - catalog entity name
 * @params path - JSON path into the plan
 * @returns {WardError} - the error value
 */
export function unmappedEntityError(entity: string, path: ErrorPath): WardError {
  return wardError(UNMAPPED_ENTITY_CODE, `No Drizzle table is mapped for entity \`${entity}\``, path);
}

/**
 * Builds the error for a plan field that has no column on the mapped table
 * @params entity - catalog entity name
 * @params field - catalog field name
 * @params path - JSON path into the plan
 * @returns {WardError} - the error value
 */
export function unmappedFieldError(entity: string, field: string, path: ErrorPath): WardError {
  const message = `The Drizzle table for \`${entity}\` has no column property \`${field}\``;
  return wardError(UNMAPPED_FIELD_CODE, message, path);
}

/**
 * Builds the error for a plan the adapter cannot translate
 * @params message - what is wrong with the plan
 * @params path - JSON path into the plan
 * @returns {WardError} - the error value
 */
export function malformedPlanError(message: string, path: ErrorPath): WardError {
  return wardError(MALFORMED_PLAN_CODE, message, path);
}

/**
 * Builds the error for a stored date/time value with no ISO 8601 UTC form, such as infinity,
 * a BC date, or a year past 9999. The value itself is never echoed
 * @returns {WardError} - the error value
 */
export function unrepresentableDatetimeError(): WardError {
  return wardError(EXECUTION_FAILED_CODE, "A stored date/time value has no ISO 8601 form wardql can return");
}

function readCode(value: unknown): string | null {
  if (value === null || typeof value !== "object" || !("code" in value)) {
    return null;
  }
  const { code } = value;
  return typeof code === "string" && SQLSTATE_PATTERN.test(code) ? code : null;
}

// Drizzle wraps driver errors, so the SQLSTATE usually sits on the cause
function readSQLState(error: unknown): string | null {
  const cause = error instanceof Error ? error.cause : undefined;
  return readCode(error) ?? readCode(cause);
}

/**
 * Turns a thrown database error into a safe error value.
 * Driver messages echo SQL text and parameter values, so only the SQLSTATE is kept
 * @params error - whatever the database layer threw
 * @returns {WardError} - the error value
 */
export function toExecutionError(error: unknown): WardError {
  const state = readSQLState(error);
  const detail = state ? ` (SQLSTATE ${state})` : "";
  return wardError(EXECUTION_FAILED_CODE, `Database query failed${detail}`);
}
