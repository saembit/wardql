import { z } from "zod";
import { identifierSchema, operatorSchema, scalarSchema, type Operator, type Scalar } from "./common";

export type FilterValue = Scalar | readonly Scalar[];

export interface Comparison<V> {
  readonly field: string;
  readonly op: Operator;
  readonly value?: V;
}

export type FilterNode<V> =
  | { readonly and: readonly FilterNode<V>[] }
  | { readonly or: readonly FilterNode<V>[] }
  | { readonly not: FilterNode<V> }
  | Comparison<V>;

/** A filter whose values are plain literals, as written by an LLM or resolved from policy */
export type Filter = FilterNode<FilterValue>;

export const filterValueSchema = z.union([scalarSchema, z.array(scalarSchema)]);

/**
 * Builds a recursive and/or/not filter schema over a given comparison value
 * @params valueSchema - schema for comparison values
 * @params fieldSchema - schema for the field reference
 * @returns {z.ZodType} - the recursive filter schema
 */
export function makeFilterSchema<V>(
  valueSchema: z.ZodType<V>,
  fieldSchema: z.ZodType<string> = identifierSchema,
): z.ZodType<FilterNode<V>> {
  const filter: z.ZodType<FilterNode<V>> = z.lazy(() =>
    z.union([
      z.strictObject({ and: z.array(filter).min(1) }),
      z.strictObject({ or: z.array(filter).min(1) }),
      z.strictObject({ not: filter }),
      z.strictObject({
        field: fieldSchema,
        op: operatorSchema,
        value: valueSchema.optional(),
      }),
    ]),
  );
  return filter;
}

export const filterSchema = makeFilterSchema<FilterValue>(filterValueSchema);

export function isComparison<V>(node: FilterNode<V>): node is Comparison<V> {
  return "field" in node;
}

/**
 * Walks a filter and returns its nesting depth and node count
 * @params node - the filter to measure
 * @returns {{ depth: number, nodes: number }} - the measurements
 */
export function measureFilter<V>(node: FilterNode<V>): { depth: number; nodes: number } {
  if (isComparison(node)) {
    return { depth: 1, nodes: 1 };
  }

  const children = "not" in node ? [node.not] : "and" in node ? node.and : node.or;
  const measured = children.map(measureFilter);
  const depth = 1 + measured.reduce((max, m) => Math.max(max, m.depth), 0);
  const nodes = 1 + measured.reduce((sum, m) => sum + m.nodes, 0);
  return { depth, nodes };
}
