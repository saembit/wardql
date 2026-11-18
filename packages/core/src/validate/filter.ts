import { getOwn } from "../schema/common";
import { wardError, type ErrorPath, type WardError } from "../errors";
import type { EntityDefinition, Limits } from "../schema/catalog";
import { isComparison, measureFilter, type Filter, type FilterNode } from "../schema/filter";
import { resolveField, type FieldScope } from "./fields";
import { checkComparison } from "./values";

/**
 * Rejects filters that are too deep or too large to run safely
 * @params filter - the filter to measure
 * @params limits - catalog limits
 * @params path - JSON path of the filter
 * @returns {WardError | null} - QUERY_TOO_COMPLEX or null
 */
export function checkFilterComplexity(filter: Filter, limits: Limits, path: ErrorPath): WardError | null {
  const { depth, nodes } = measureFilter(filter);
  if (depth > limits.maxFilterDepth) {
    return wardError("QUERY_TOO_COMPLEX", `Filter nesting is limited to ${limits.maxFilterDepth} levels`, path);
  }
  if (nodes > limits.maxFilterNodes) {
    return wardError("QUERY_TOO_COMPLEX", `Filters are limited to ${limits.maxFilterNodes} nodes`, path);
  }
  return null;
}

/**
 * Lists the children of an and/or/not node with the JSON path of each
 * @params node - a non comparison filter node
 * @params path - JSON path of the node
 * @returns {[FilterNode<V>, ErrorPath][]} - each child with its path
 */
export function childEntries<V>(node: Exclude<FilterNode<V>, { field: string }>, path: ErrorPath): [FilterNode<V>, ErrorPath][] {
  if ("not" in node) {
    return [[node.not, [...path, "not"]]];
  }
  const key = "and" in node ? "and" : "or";
  const children = "and" in node ? node.and : node.or;
  return children.map((child, index) => [child, [...path, key, index]]);
}

/**
 * Validates an LLM written filter against what the principal may see
 * @params filter - the query filter
 * @params scope - entity and visible fields
 * @params limits - catalog limits
 * @params path - JSON path of the filter
 * @returns {WardError | null} - the first problem found, or null
 */
export function validateQueryFilter(filter: Filter, scope: FieldScope, limits: Limits, path: ErrorPath): WardError | null {
  if (!isComparison(filter)) {
    for (const [child, childPath] of childEntries(filter, path)) {
      const error = validateQueryFilter(child, scope, limits, childPath);
      if (error) {
        return error;
      }
    }
    return null;
  }

  const [fieldError, field] = resolveField(scope, filter.field, "filter", [...path, "field"]);
  if (fieldError) {
    return fieldError;
  }
  return checkComparison(field, filter, limits.maxInValues, path);
}

/**
 * Type checks a policy row filter after principal values were substituted in.
 * Policy filters may touch hidden fields, so only existence and types are checked
 * @params filter - the resolved row filter
 * @params entity - the entity it scopes
 * @params limits - catalog limits
 * @returns {WardError | null} - the first problem found, or null
 */
export function validateRowFilter(filter: Filter, entity: EntityDefinition, limits: Limits): WardError | null {
  if (!isComparison(filter)) {
    const children = "not" in filter ? [filter.not] : "and" in filter ? filter.and : filter.or;
    return children.map((child) => validateRowFilter(child, entity, limits)).find((e) => e !== null) ?? null;
  }

  const field = getOwn(entity.fields, filter.field);
  if (!field) {
    return wardError("INVALID_POLICY", `Unknown field \`${filter.field}\``);
  }
  return checkComparison(field, filter, Number.POSITIVE_INFINITY, []);
}
