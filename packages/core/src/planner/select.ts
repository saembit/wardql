import { getOwn } from "../schema/common";
import { wardError, type WardError } from "../errors";
import { canFollowRelation, matchRule, resolveRowFilter, visibleFields } from "../policy/access";
import { fail, ok, type Result } from "../result";
import type { Catalog } from "../schema/catalog";
import type { Join } from "../schema/plan";
import type { Policy, Rule } from "../schema/policy";
import type { Principal } from "../schema/principal";
import { resolveField, type FieldScope } from "../validate/fields";

export interface Selection {
  readonly select: readonly string[];
  readonly joins: readonly Join[];
}

interface SelectContext {
  readonly catalog: Catalog;
  readonly policy: Policy;
  readonly principal: Principal;
  readonly scope: FieldScope;
  /** The rule that matched the root entity, its field access decides which relations open */
  readonly rule: Rule;
}

function forbiddenRelation(relation: string, index: number): WardError {
  return wardError("FIELD_FORBIDDEN", `You are not allowed to access \`${relation}\``, ["fields", index]);
}

// Builds a join for a relation the first time one of its fields is selected
function buildJoin(ctx: SelectContext, relationName: string, index: number): Result<{ join: Join; scope: FieldScope }> {
  const relation = getOwn(ctx.scope.entity.relations, relationName);
  if (!relation) {
    return fail(wardError("UNKNOWN_FIELD", `\`${ctx.scope.entityName}\` has no relation \`${relationName}\``, ["fields", index]));
  }

  // The target's `to` field would echo the key, so a key the root rule denies closes the relation
  if (!canFollowRelation(ctx.rule, relation)) {
    return fail(forbiddenRelation(relationName, index));
  }

  const target = getOwn(ctx.catalog.entities, relation.entity);
  const [ruleError, rule] = matchRule(ctx.policy, ctx.principal, relation.entity, "find");
  if (ruleError || !target) {
    return fail(forbiddenRelation(relationName, index));
  }

  const [filterError, where] = resolveRowFilter(ctx.catalog, rule, ctx.principal);
  if (filterError) {
    return fail(forbiddenRelation(relationName, index));
  }

  const join: Join = { relation: relationName, entity: relation.entity, from: relation.from, to: relation.to, select: [], where, rule: rule.id };
  const scope: FieldScope = { entityName: relation.entity, entity: target, visible: visibleFields(target, rule) };
  return ok({ join, scope });
}

/**
 * Splits requested fields into root columns and relation joins, checking each against policy
 * @params ctx - catalog, policy, principal, the root entity scope, and the rule that matched it
 * @params fields - deduplicated field paths from the query
 * @returns {Result<Selection>} - root select list and joins in first appearance order
 */
export function planSelection(ctx: SelectContext, fields: readonly string[]): Result<Selection> {
  const select: string[] = [];
  const joins = new Map<string, { join: Join; scope: FieldScope }>();

  for (const [index, path] of fields.entries()) {
    const [head = "", tail] = path.split(".");
    if (tail === undefined) {
      const [error] = resolveField(ctx.scope, head, "select", ["fields", index]);
      if (error) {
        return fail(error);
      }
      select.push(head);
      continue;
    }

    const existing = joins.get(head);
    const [joinError, built] = existing ? ok(existing) : buildJoin(ctx, head, index);
    if (joinError) {
      return fail(joinError);
    }

    const [fieldError] = resolveField(built.scope, tail, "select", ["fields", index]);
    if (fieldError) {
      return fail(fieldError);
    }
    joins.set(head, { ...built, join: { ...built.join, select: [...built.join.select, tail] } });
  }

  return ok({ select, joins: [...joins.values()].map((entry) => entry.join) });
}
