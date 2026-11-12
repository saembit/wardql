import { z } from "zod";

export const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const FIELD_PATH_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

export const identifierSchema = z
  .string()
  .regex(IDENTIFIER_PATTERN, "Must be an identifier such as `orders` or `created_at`");

export const fieldPathSchema = z
  .string()
  .regex(FIELD_PATH_PATTERN, "Must be a field name or `relation.field`");

// Null is never a comparison value, use the isNull operator instead
export const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);
export type Scalar = z.infer<typeof scalarSchema>;

export const OPERATORS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "in",
  "nin",
  "contains",
  "startsWith",
  "isNull",
] as const;

export const operatorSchema = z.enum(OPERATORS);
export type Operator = z.infer<typeof operatorSchema>;

export const ACTIONS = ["find", "count"] as const;
export const actionSchema = z.enum(ACTIONS);
export type Action = z.infer<typeof actionSchema>;

export function isScalar(value: unknown): value is Scalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * Reads an own property only, so keys like `constructor` or `__proto__` never hit the prototype
 * @params record - the record to read
 * @params key - untrusted key
 * @returns {T | undefined} - the value, or undefined when not an own key
 */
export function getOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Recursively freezes parsed config so nothing downstream can mutate shared policy state
 * @params value - the value to freeze
 * @returns {T} - the same value, frozen
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const inner of Object.values(value)) {
    deepFreeze(inner);
  }
  return Object.freeze(value);
}
