import { getOwn } from "../schema/common";
import { wardError, type ErrorPath } from "../errors";
import { fail, ok, type Result } from "../result";
import type { EntityDefinition, FieldDefinition } from "../schema/catalog";

export type FieldUse = "select" | "filter" | "sort";

export interface FieldScope {
  readonly entityName: string;
  readonly entity: EntityDefinition;
  readonly visible: ReadonlySet<string>;
}

/**
 * Resolves a field name an LLM referenced, hiding unexposed fields and enforcing policy
 * @params scope - the entity and the fields policy lets this principal see
 * @params name - the field name from the query
 * @params use - how the query uses the field
 * @params path - JSON path of the reference
 * @returns {Result<FieldDefinition>} - the field definition or an error
 */
export function resolveField(scope: FieldScope, name: string, use: FieldUse, path: ErrorPath): Result<FieldDefinition> {
  const field = getOwn(scope.entity.fields, name);

  // Unexposed fields answer exactly like missing ones so their existence never leaks
  if (!field || !field.exposed) {
    return fail(wardError("UNKNOWN_FIELD", `\`${scope.entityName}\` has no field \`${name}\``, path));
  }
  if (!scope.visible.has(name)) {
    return fail(wardError("FIELD_FORBIDDEN", `You are not allowed to access \`${scope.entityName}.${name}\``, path));
  }
  if (use === "filter" && !field.filterable) {
    return fail(wardError("INVALID_FIELD_USE", `\`${name}\` cannot be used in a filter`, path));
  }
  if (use === "sort" && !field.sortable) {
    return fail(wardError("INVALID_FIELD_USE", `\`${name}\` cannot be used for sorting`, path));
  }
  return ok(field);
}
