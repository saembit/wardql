import { wardError, type ErrorPath, type WardError } from "../errors";
import type { FieldDefinition, FieldType } from "../schema/catalog";
import type { Operator, Scalar } from "../schema/common";
import type { Comparison, FilterValue } from "../schema/filter";

const ORDERED_TYPES: ReadonlySet<FieldType> = new Set(["integer", "number", "datetime"]);
const TEXT_OPERATORS: ReadonlySet<Operator> = new Set(["contains", "startsWith"]);
const ORDER_OPERATORS: ReadonlySet<Operator> = new Set(["lt", "lte", "gt", "gte"]);
const SET_OPERATORS: ReadonlySet<Operator> = new Set(["in", "nin"]);
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

export function isDatetime(value: string): boolean {
  return ISO_DATETIME_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Checks a single scalar against a field's declared type
 * @params field - the catalog field
 * @params value - the candidate value
 * @returns {boolean} - true when the value fits the field
 */
export function matchesFieldType(field: FieldDefinition, value: Scalar): boolean {
  switch (field.type) {
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "datetime":
      return typeof value === "string" && isDatetime(value);
    case "enum":
      return typeof value === "string" && (field.values ?? []).includes(value);
  }
}

function describeType(field: FieldDefinition): string {
  if (field.type === "enum") {
    return `one of ${(field.values ?? []).map((v) => JSON.stringify(v)).join(", ")}`;
  }
  return field.type === "datetime" ? "an ISO 8601 datetime string" : `a ${field.type}`;
}

function checkOperatorSupported(field: FieldDefinition, op: Operator, path: ErrorPath): WardError | null {
  if (TEXT_OPERATORS.has(op) && field.type !== "string") {
    return wardError("UNSUPPORTED_OPERATOR", `\`${op}\` only works on string fields`, [...path, "op"]);
  }
  if (ORDER_OPERATORS.has(op) && !ORDERED_TYPES.has(field.type)) {
    return wardError("UNSUPPORTED_OPERATOR", `\`${op}\` only works on numbers and datetimes`, [...path, "op"]);
  }
  return null;
}

function checkSetValue(field: FieldDefinition, value: FilterValue, maxInValues: number, path: ErrorPath): WardError | null {
  if (!Array.isArray(value) || value.length === 0) {
    return wardError("TYPE_MISMATCH", "Expected a non empty array", path);
  }
  if (value.length > maxInValues) {
    return wardError("QUERY_TOO_COMPLEX", `At most ${maxInValues} values are allowed`, path);
  }
  const badIndex = value.findIndex((item) => !matchesFieldType(field, item));
  if (badIndex >= 0) {
    return wardError("TYPE_MISMATCH", `Expected ${describeType(field)}`, [...path, badIndex]);
  }
  return null;
}

/**
 * Checks that a comparison's operator and value fit the field it targets
 * @params field - the catalog field being compared
 * @params comparison - the comparison node
 * @params maxInValues - cap on `in`/`nin` list sizes
 * @params path - JSON path of the comparison
 * @returns {WardError | null} - the first problem found, or null
 */
export function checkComparison(
  field: FieldDefinition,
  comparison: Comparison<FilterValue>,
  maxInValues: number,
  path: ErrorPath,
): WardError | null {
  const { op, value } = comparison;
  const valuePath = [...path, "value"];
  const unsupported = checkOperatorSupported(field, op, path);
  if (unsupported) {
    return unsupported;
  }

  if (op === "isNull") {
    return typeof value === "boolean" ? null : wardError("TYPE_MISMATCH", "isNull takes true or false", valuePath);
  }
  if (value === undefined) {
    return wardError("TYPE_MISMATCH", `\`${op}\` requires a value`, valuePath);
  }
  if (SET_OPERATORS.has(op)) {
    return checkSetValue(field, value, maxInValues, valuePath);
  }
  if (Array.isArray(value) || !matchesFieldType(field, value as Scalar)) {
    return wardError("TYPE_MISMATCH", `Expected ${describeType(field)}`, valuePath);
  }
  return null;
}
