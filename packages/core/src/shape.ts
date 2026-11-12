import { z } from "zod";
import { wardError } from "./errors";
import { fail, ok, type Result } from "./result";
import type { CountResult, FindResult, QueryResult } from "./schema/envelope";
import type { CountPlan, FindPlan, Notice, Plan } from "./schema/plan";

type JSONValue = z.infer<ReturnType<typeof z.json>>;
type Row = Record<string, unknown>;

/**
 * Converts adapter values (Dates, bigints, nested objects) into plain JSON
 * @params value - a raw column value
 * @returns {JSONValue} - the JSON safe value
 */
export function toJSONValue(value: unknown): JSONValue {
  return convert(value, new WeakSet());
}

function toBase64(bytes: Uint8Array): string {
  // Build in chunks so huge buffers never overflow the argument limit
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(""));
}

function convert(value: unknown, seen: WeakSet<object>): JSONValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value !== "object") {
    return null;
  }
  if (ArrayBuffer.isView(value)) {
    return toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }

  // Cycles from ORM back references become null instead of recursing forever
  if (seen.has(value)) {
    return null;
  }
  seen.add(value);
  const converted = Array.isArray(value)
    ? value.map((inner) => convert(inner, seen))
    : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, convert(inner, seen)]));
  seen.delete(value);
  return converted;
}

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pick(row: Row, keys: readonly string[]): Record<string, JSONValue> {
  return Object.fromEntries(keys.map((key) => [key, toJSONValue(row[key])]));
}

// Projects to exactly what the plan selected, so a sloppy adapter can never leak extra columns
function projectRow(plan: FindPlan, row: Row): Record<string, JSONValue> {
  const joined = plan.joins.map((join) => {
    const related = row[join.relation];
    return [join.relation, isRow(related) ? pick(related, join.select) : null] as const;
  });
  return { ...pick(row, plan.select), ...Object.fromEntries(joined) };
}

function shapeFind(plan: FindPlan, raw: unknown): Result<FindResult> {
  const rows = isRow(raw) ? raw.rows : undefined;
  if (!Array.isArray(rows) || !rows.every(isRow)) {
    return fail(wardError("INVALID_RESULT", "Adapter must return { rows: object[] }"));
  }

  const isTruncated = rows.length > plan.limit;
  const notices: Notice[] = isTruncated
    ? [{ code: "ROWS_TRUNCATED", message: `Only the first ${plan.limit} rows were returned` }]
    : [];
  return ok({
    op: "find",
    rows: rows.slice(0, plan.limit).map((row) => projectRow(plan, row)),
    notices: [...plan.notices, ...notices],
  });
}

function shapeCount(plan: CountPlan, raw: unknown): Result<CountResult> {
  const count = isRow(raw) ? raw.count : undefined;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    return fail(wardError("INVALID_RESULT", "Adapter must return { count: non negative integer }"));
  }

  // Tiny groups are suppressed so counts cannot single out individuals
  const isSuppressed = plan.minGroupSize !== null && count > 0 && count < plan.minGroupSize;
  if (!isSuppressed) {
    return ok({ op: "count", count, suppressed: false, notices: [...plan.notices] });
  }
  const notice: Notice = {
    code: "SMALL_GROUP_SUPPRESSED",
    message: "This count is too small to report",
  };
  return ok({ op: "count", count: null, suppressed: true, notices: [...plan.notices, notice] });
}

/**
 * Turns raw adapter output into the result returned to the LLM, enforcing the plan again
 * @params plan - the plan that was executed
 * @params raw - adapter output, `{ rows }` for find or `{ count }` for count
 * @returns {Result<QueryResult>} - the shaped result or INVALID_RESULT
 */
export function shapeResult(plan: Plan, raw: unknown): Result<QueryResult> {
  try {
    return plan.op === "find" ? shapeFind(plan, raw) : shapeCount(plan, raw);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail(wardError("INVALID_RESULT", `Adapter output could not be shaped: ${detail}`));
  }
}
