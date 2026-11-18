import { wardError } from "../errors";
import { fail, ok, type Result } from "../result";
import type { Catalog, EntityDefinition, RelationDefinition } from "../schema/catalog";
import { getOwn, isScalar, type Action, type Scalar } from "../schema/common";
import { isComparison, type Filter, type FilterValue } from "../schema/filter";
import type { Policy, PolicyFilter, PolicyValue, Rule } from "../schema/policy";
import { readPrincipalPath, type Principal } from "../schema/principal";
import { validateRowFilter } from "../validate/filter";
import { evaluateCondition } from "./condition";

const FORBIDDEN_MESSAGE = "You are not allowed to perform this query";

/**
 * Finds the first rule that applies. Rules are ordered like a firewall: first match wins,
 * and no match means deny
 * @params policy - the parsed policy
 * @params principal - the verified principal
 * @params entityName - the entity being queried
 * @params action - find or count
 * @returns {Result<Rule>} - the allowing rule, or FORBIDDEN
 */
export function matchRule(policy: Policy, principal: Principal, entityName: string, action: Action): Result<Rule> {
  const rule = policy.rules.find(
    (candidate) =>
      (candidate.entity === "*" || candidate.entity === entityName) &&
      candidate.actions.includes(action) &&
      (!candidate.when || evaluateCondition(candidate.when, principal)),
  );

  if (!rule || rule.effect === "deny") {
    return fail(wardError("FORBIDDEN", FORBIDDEN_MESSAGE));
  }
  return ok(rule);
}

/**
 * Lists the exposed fields a rule lets the principal see
 * @params entity - the entity definition
 * @params rule - the matched rule
 * @returns {ReadonlySet<string>} - visible field names
 */
export function visibleFields(entity: EntityDefinition, rule: Rule): ReadonlySet<string> {
  const exposed = Object.entries(entity.fields)
    .filter(([, field]) => field.exposed)
    .map(([name]) => name);

  if (!rule.fields) {
    return new Set(exposed);
  }
  if ("allow" in rule.fields) {
    const allowed = new Set(rule.fields.allow);
    return new Set(exposed.filter((name) => allowed.has(name)));
  }
  const denied = new Set(rule.fields.deny);
  return new Set(exposed.filter((name) => !denied.has(name)));
}

/**
 * Says whether a rule's field access list denies a field, either by naming it in `deny` or by
 * leaving it out of `allow`. Hidden fields count too, so an allow list must name a hidden
 * relation key to keep that relation usable
 * @params rule - the matched rule
 * @params name - the field name
 * @returns {boolean} - true when the rule denies the field
 */
export function isFieldDenied(rule: Rule, name: string): boolean {
  if (!rule.fields) {
    return false;
  }
  return "allow" in rule.fields ? !rule.fields.allow.includes(name) : rule.fields.deny.includes(name);
}

/**
 * Says whether a relation can be followed under the root entity's rule. Following a relation
 * reveals its `from` key through the target's `to` field, so a denied key closes the relation
 * @params rule - the rule that matched the root entity
 * @params relation - the relation definition
 * @returns {boolean} - true when the relation's key is not denied
 */
export function canFollowRelation(rule: Rule, relation: RelationDefinition): boolean {
  return !isFieldDenied(rule, relation.from);
}

function isUsableClaim(value: unknown): value is Scalar {
  return isScalar(value) && value !== "";
}

function resolveValue(value: PolicyValue | undefined, principal: Principal): Result<FilterValue | undefined> {
  // Literal arrays are copied so a plan never aliases the frozen policy
  if (value === undefined || typeof value !== "object" || !("$principal" in value)) {
    return ok(Array.isArray(value) ? [...value] : value);
  }

  // An empty string claim would turn contains or startsWith into match everything
  const resolved = readPrincipalPath(principal, value.$principal);
  if (isUsableClaim(resolved)) {
    return ok(resolved);
  }
  if (Array.isArray(resolved) && resolved.length > 0 && resolved.every(isUsableClaim)) {
    return ok([...resolved]);
  }
  return fail(wardError("FORBIDDEN", FORBIDDEN_MESSAGE));
}

function substitute(filter: PolicyFilter, principal: Principal): Result<Filter> {
  if (isComparison(filter)) {
    const [error, value] = resolveValue(filter.value, principal);
    if (error) {
      return fail(error);
    }
    return ok(value === undefined ? { field: filter.field, op: filter.op } : { field: filter.field, op: filter.op, value });
  }
  if ("not" in filter) {
    const [error, child] = substitute(filter.not, principal);
    return error ? fail(error) : ok({ not: child });
  }

  const key = "and" in filter ? "and" : "or";
  const children = "and" in filter ? filter.and : filter.or;
  const resolved: Filter[] = [];
  for (const child of children) {
    const [error, value] = substitute(child, principal);
    if (error) {
      return fail(error);
    }
    resolved.push(value);
  }
  return ok(key === "and" ? { and: resolved } : { or: resolved });
}

/**
 * Turns a rule's row filter into literal values for this principal. Fails closed: a missing
 * or badly typed claim denies the query instead of widening it
 * @params catalog - the parsed catalog
 * @params rule - the matched rule
 * @params principal - the verified principal
 * @returns {Result<Filter | null>} - the literal row filter, null when the rule has none
 */
export function resolveRowFilter(catalog: Catalog, rule: Rule, principal: Principal): Result<Filter | null> {
  if (!rule.rowFilter) {
    return ok(null);
  }

  const [error, filter] = substitute(rule.rowFilter, principal);
  if (error) {
    return fail(error);
  }

  const entity = getOwn(catalog.entities, rule.entity);
  const typeError = entity ? validateRowFilter(filter, entity, catalog.limits) : null;
  if (!entity || typeError) {
    return fail(wardError("FORBIDDEN", FORBIDDEN_MESSAGE));
  }
  return ok(filter);
}
