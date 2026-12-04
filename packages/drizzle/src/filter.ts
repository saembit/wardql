import { fail, isComparison, ok, type Comparison, type ErrorPath, type Filter, type FilterValue, type Result, type Scalar } from "@wardql/core";
import { and, eq, gt, gte, inArray, isNotNull, isNull, like, lt, lte, ne, not, notInArray, or, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { resolveColumn, type ColumnMap } from "./columns";
import { malformedPlanError } from "./errors";
import { columnKindOf } from "./temporal";
import { escapeLikePattern, toColumnValue } from "./values";

/** The columns a filter may reference, plus the entity name for error messages */
export interface FilterScope {
  readonly entity: string;
  readonly columns: ColumnMap;
}

type Leaf = Comparison<FilterValue>;

const SCALAR_OPERATORS = { eq, ne, lt, lte, gt, gte } as const;

function isScalarValue(value: FilterValue | undefined): value is Scalar {
  return value !== undefined && !Array.isArray(value);
}

function translateScalar(column: PgColumn, leaf: Leaf, op: keyof typeof SCALAR_OPERATORS, path: ErrorPath): Result<SQL> {
  if (!isScalarValue(leaf.value)) {
    return fail(malformedPlanError(`\`${op}\` requires a single value`, [...path, "value"]));
  }

  const [valueError, value] = toColumnValue(column, leaf.value, [...path, "value"]);
  if (valueError) {
    return fail(valueError);
  }
  return ok(SCALAR_OPERATORS[op](column, value));
}

function translateSet(column: PgColumn, leaf: Leaf, op: "in" | "nin", path: ErrorPath): Result<SQL> {
  const items = leaf.value;
  if (items === undefined || !Array.isArray(items) || items.length === 0) {
    return fail(malformedPlanError(`\`${op}\` requires a non empty array`, [...path, "value"]));
  }

  const converted = items.map((item, index) => toColumnValue(column, item, [...path, "value", index]));
  const failed = converted.find(([error]) => error !== null);
  if (failed?.[0]) {
    return fail(failed[0]);
  }
  const values = converted.flatMap(([, value]) => (value === null ? [] : [value]));
  return ok(op === "in" ? inArray(column, values) : notInArray(column, values));
}

function translateText(column: PgColumn, leaf: Leaf, path: ErrorPath): Result<SQL> {
  if (typeof leaf.value !== "string") {
    return fail(malformedPlanError(`\`${leaf.op}\` requires a string`, [...path, "value"]));
  }
  // LIKE on a date/time column would compare its text form, which follows the session DateStyle and TimeZone
  if (columnKindOf(column) !== "other") {
    return fail(malformedPlanError(`\`${leaf.op}\` cannot be used on a date/time column`, [...path, "op"]));
  }

  // The pattern is bound as a parameter, and LIKE is case sensitive in Postgres
  const escaped = escapeLikePattern(leaf.value);
  return ok(like(column, leaf.op === "contains" ? `%${escaped}%` : `${escaped}%`));
}

function translateNull(column: PgColumn, leaf: Leaf, path: ErrorPath): Result<SQL> {
  if (typeof leaf.value !== "boolean") {
    return fail(malformedPlanError("`isNull` takes true or false", [...path, "value"]));
  }
  return ok(leaf.value ? isNull(column) : isNotNull(column));
}

function translateComparison(leaf: Leaf, scope: FilterScope, path: ErrorPath): Result<SQL> {
  const [columnError, column] = resolveColumn(scope.columns, scope.entity, leaf.field, [...path, "field"]);
  if (columnError) {
    return fail(columnError);
  }

  switch (leaf.op) {
    case "eq":
    case "ne":
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return translateScalar(column, leaf, leaf.op, path);
    case "in":
    case "nin":
      return translateSet(column, leaf, leaf.op, path);
    case "contains":
    case "startsWith":
      return translateText(column, leaf, path);
    case "isNull":
      return translateNull(column, leaf, path);
    default:
      return fail(malformedPlanError("Unsupported operator", [...path, "op"]));
  }
}

function translateGroup(key: "and" | "or", children: readonly Filter[], scope: FilterScope, path: ErrorPath): Result<SQL> {
  const translated = children.map((child, index) => translateFilter(child, scope, [...path, key, index]));
  const failed = translated.find(([error]) => error !== null);
  if (failed?.[0]) {
    return fail(failed[0]);
  }

  const parts = translated.flatMap(([, part]) => (part ? [part] : []));
  const combined = key === "and" ? and(...parts) : or(...parts);
  if (!combined) {
    return fail(malformedPlanError(`\`${key}\` requires at least one filter`, [...path, key]));
  }
  return ok(combined);
}

/**
 * Translates a wardql filter tree into a parameterized Drizzle SQL condition.
 * Values only ever reach the database as bound parameters
 * @params filter - the filter from a plan
 * @params scope - the entity's columns and name
 * @params path - JSON path of the filter inside the plan
 * @returns {Result<SQL>} - the condition, or the first translation error
 */
export function translateFilter(filter: Filter, scope: FilterScope, path: ErrorPath = ["where"]): Result<SQL> {
  if (isComparison(filter)) {
    return translateComparison(filter, scope, path);
  }
  if ("and" in filter) {
    return translateGroup("and", filter.and, scope, path);
  }
  if ("or" in filter) {
    return translateGroup("or", filter.or, scope, path);
  }

  const [innerError, inner] = translateFilter(filter.not, scope, [...path, "not"]);
  if (innerError) {
    return fail(innerError);
  }
  return ok(not(inner));
}
