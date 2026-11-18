import { z } from "zod";
import { fromZodError, wardError, type WardError } from "../errors";
import { fail, ok, type Result } from "../result";
import type { Catalog, EntityDefinition } from "./catalog";
import { actionSchema, deepFreeze, getOwn, identifierSchema, scalarSchema } from "./common";
import { filterValueSchema, isComparison, makeFilterSchema, type FilterNode, type FilterValue } from "./filter";
import { checkConditionShape } from "../validate/condition";
import { principalPathSchema } from "./principal";

export const principalRefSchema = z.strictObject({ $principal: principalPathSchema });
export type PrincipalRef = z.infer<typeof principalRefSchema>;

export type PolicyValue = FilterValue | PrincipalRef;
export type PolicyFilter = FilterNode<PolicyValue>;

const policyValueSchema = z.union([scalarSchema, z.array(scalarSchema), principalRefSchema]);

// Row filters may reference the principal, conditions compare principal attributes to literals
export const policyFilterSchema = makeFilterSchema<PolicyValue>(policyValueSchema);
export const conditionSchema = makeFilterSchema<FilterValue>(filterValueSchema, principalPathSchema);
export type Condition = FilterNode<FilterValue>;

export const fieldAccessSchema = z.union([
  z.strictObject({ allow: z.array(identifierSchema) }),
  z.strictObject({ deny: z.array(identifierSchema) }),
]);

export const ruleSchema = z.strictObject({
  id: z.string().min(1),
  description: z.string().optional(),
  effect: z.enum(["allow", "deny"]).default("allow"),
  entity: z.union([identifierSchema, z.literal("*")]),
  actions: z.array(actionSchema).min(1),
  when: conditionSchema.optional(),
  rowFilter: policyFilterSchema.optional(),
  fields: fieldAccessSchema.optional(),
  maxLimit: z.int().positive().optional(),
  minGroupSize: z.int().min(2).optional(),
});

export const policySchema = z.strictObject({ rules: z.array(ruleSchema) });

export type Rule = z.output<typeof ruleSchema>;
export type Policy = z.output<typeof policySchema>;
export type PolicyInput = z.input<typeof policySchema>;

function collectFilterFields<V>(node: FilterNode<V>): string[] {
  if (isComparison(node)) {
    return [node.field];
  }
  const children = "not" in node ? [node.not] : "and" in node ? node.and : node.or;
  return children.flatMap(collectFilterFields);
}

function checkFieldNames(entity: EntityDefinition, names: readonly string[], path: (string | number)[]): WardError | null {
  const unknown = names.find((name) => !getOwn(entity.fields, name));
  return unknown ? wardError("INVALID_POLICY", `Unknown field \`${unknown}\``, path) : null;
}

// A rule that grants find hands out the rows themselves, so a count threshold on it protects nothing
function checkGroupSize(rule: Rule, path: (string | number)[]): WardError | null {
  if (rule.minGroupSize === undefined || !rule.actions.includes("find")) {
    return null;
  }
  const message = "minGroupSize only applies to count, move it to a rule that does not grant find";
  return wardError("INVALID_POLICY", message, [...path, "minGroupSize"]);
}

function checkRule(catalog: Catalog, rule: Rule, index: number): WardError | null {
  const path = ["rules", index];
  const conditionError = rule.when ? checkConditionShape(rule.when, [...path, "when"]) : null;
  if (conditionError) {
    return conditionError;
  }
  if (rule.entity === "*") {
    const isScoped = rule.rowFilter || rule.fields || rule.maxLimit || rule.minGroupSize;
    return isScoped
      ? wardError("INVALID_POLICY", "Wildcard rules cannot scope rows, fields, or limits", path)
      : null;
  }

  const entity = getOwn(catalog.entities, rule.entity);
  if (!entity) {
    return wardError("INVALID_POLICY", `Unknown entity \`${rule.entity}\``, [...path, "entity"]);
  }

  const rowFields = rule.rowFilter ? collectFilterFields(rule.rowFilter) : [];
  const accessFields = rule.fields ? ("allow" in rule.fields ? rule.fields.allow : rule.fields.deny) : [];
  return (
    checkFieldNames(entity, rowFields, [...path, "rowFilter"]) ??
    (rule.rowFilter ? checkConditionShape(rule.rowFilter, [...path, "rowFilter"], true) : null) ??
    checkFieldNames(entity, accessFields, [...path, "fields"]) ??
    checkGroupSize(rule, path)
  );
}

// An earlier rule with no condition that covers the same entity and actions always wins first
function findShadowingRule(rules: readonly Rule[], index: number): Rule | undefined {
  const rule = rules[index] as Rule;
  return rules
    .slice(0, index)
    .find(
      (earlier) =>
        !earlier.when &&
        (earlier.entity === "*" || earlier.entity === rule.entity) &&
        rule.actions.every((action) => earlier.actions.includes(action)),
    );
}

/**
 * Parses a policy and checks it against the catalog it governs
 * @params input - raw policy config
 * @params catalog - the parsed catalog
 * @returns {Result<Policy>} - the parsed policy or an INVALID_POLICY error
 */
export function parsePolicy(input: unknown, catalog: Catalog): Result<Policy> {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) {
    return fail(fromZodError("INVALID_POLICY", parsed.error));
  }

  const policy = parsed.data;
  const seenIds = new Set<string>();
  for (const [index, rule] of policy.rules.entries()) {
    if (seenIds.has(rule.id)) {
      return fail(wardError("INVALID_POLICY", `Duplicate rule id \`${rule.id}\``, ["rules", index, "id"]));
    }
    seenIds.add(rule.id);

    const ruleError = checkRule(catalog, rule, index);
    if (ruleError) {
      return fail(ruleError);
    }

    const shadow = findShadowingRule(policy.rules, index);
    if (shadow) {
      const message = `Rule \`${rule.id}\` is unreachable, \`${shadow.id}\` always matches first`;
      return fail(wardError("INVALID_POLICY", message, ["rules", index]));
    }
  }
  return ok(deepFreeze(policy));
}
