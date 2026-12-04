import { getOwn } from "../schema/common";
import { fromZodError, wardError, type WardError } from "../errors";
import { matchRule, resolveRowFilter, visibleFields } from "../policy/access";
import { fail, ok, type Result } from "../result";
import type { Catalog, EntityDefinition } from "../schema/catalog";
import type { Filter } from "../schema/filter";
import type { Audit, CountPlan, FindPlan, Notice, Plan } from "../schema/plan";
import type { Policy, Rule } from "../schema/policy";
import { parsePrincipal, type Principal } from "../schema/principal";
import { querySchema, type CountQuery, type FindQuery, type OrderBy } from "../schema/query";
import { resolveField, type FieldScope } from "../validate/fields";
import { checkFilterComplexity, validateQueryFilter } from "../validate/filter";
import { checkRawSize } from "../validate/raw";
import { planSelection } from "./select";

export interface PlanInput {
  readonly catalog: Catalog;
  readonly policy: Policy;
  readonly principal: Principal;
  readonly query: unknown;
}

const PLAN_FAILED_MESSAGE = "The query could not be processed";

interface Scoped {
  readonly rule: Rule;
  readonly scope: FieldScope;
  readonly where: Filter | null;
  readonly audit: Audit;
}

// Policy row filter always comes first and is never optional
function combineFilters(rowFilter: Filter | null, userFilter: Filter | undefined): Filter | null {
  if (rowFilter && userFilter) {
    return { and: [rowFilter, userFilter] };
  }
  return rowFilter ?? userFilter ?? null;
}

function scopeQuery(input: PlanInput, query: FindQuery | CountQuery, entity: EntityDefinition): Result<Scoped> {
  const { catalog, policy, principal } = input;
  const [ruleError, rule] = matchRule(policy, principal, query.entity, query.op);
  if (ruleError) {
    return fail(ruleError);
  }

  const [rowError, rowFilter] = resolveRowFilter(catalog, rule, principal);
  if (rowError) {
    return fail(rowError);
  }

  const scope: FieldScope = { entityName: query.entity, entity, visible: visibleFields(entity, rule) };
  if (query.where) {
    const whereError =
      checkFilterComplexity(query.where, catalog.limits, ["where"]) ??
      validateQueryFilter(query.where, scope, catalog.limits, ["where"]);
    if (whereError) {
      return fail(whereError);
    }
  }

  const audit: Audit = { sub: principal.sub, act: principal.act ?? null, rule: rule.id };
  return ok({ rule, scope, where: combineFilters(rowFilter, query.where), audit });
}

function checkOrderBy(scope: FieldScope, orderBy: readonly OrderBy[], maxOrderBy: number): WardError | null {
  if (orderBy.length > maxOrderBy) {
    return wardError("QUERY_TOO_COMPLEX", `At most ${maxOrderBy} sort keys are allowed`, ["orderBy"]);
  }
  for (const [index, order] of orderBy.entries()) {
    const [error] = resolveField(scope, order.field, "sort", ["orderBy", index, "field"]);
    if (error) {
      return error;
    }
  }
  return null;
}

function resolveLimit(input: PlanInput, query: FindQuery, rule: Rule, entity: EntityDefinition): { limit: number; notices: Notice[] } {
  const { limits } = input.catalog;
  const maxLimit = Math.min(rule.maxLimit ?? Number.POSITIVE_INFINITY, entity.maxLimit ?? limits.maxLimit);
  const defaultLimit = Math.min(entity.defaultLimit ?? limits.defaultLimit, maxLimit);
  const requested = query.limit ?? defaultLimit;
  if (requested <= maxLimit) {
    return { limit: requested, notices: [] };
  }
  return {
    limit: maxLimit,
    notices: [{ code: "LIMIT_CLAMPED", message: `Limit reduced from ${requested} to ${maxLimit}` }],
  };
}

function planFind(input: PlanInput, query: FindQuery, entity: EntityDefinition): Result<FindPlan> {
  const { limits } = input.catalog;
  if (query.fields.length > limits.maxFields) {
    return fail(wardError("QUERY_TOO_COMPLEX", `At most ${limits.maxFields} fields are allowed`, ["fields"]));
  }
  if ((query.offset ?? 0) > limits.maxOffset) {
    return fail(wardError("QUERY_TOO_COMPLEX", `Offset is limited to ${limits.maxOffset}`, ["offset"]));
  }

  const [scopeError, scoped] = scopeQuery(input, query, entity);
  if (scopeError) {
    return fail(scopeError);
  }

  const fields = [...new Set(query.fields)];
  const [selectError, selection] = planSelection({ ...input, scope: scoped.scope, rule: scoped.rule }, fields);
  if (selectError) {
    return fail(selectError);
  }

  const orderBy = query.orderBy ?? [];
  const orderError = checkOrderBy(scoped.scope, orderBy, limits.maxOrderBy);
  if (orderError) {
    return fail(orderError);
  }

  const { limit, notices: limitNotices } = resolveLimit(input, query, scoped.rule, entity);
  const dedupeNotices: Notice[] =
    fields.length < query.fields.length ? [{ code: "DUPLICATE_FIELDS_REMOVED", message: "Repeated fields were removed" }] : [];

  return ok({
    op: "find",
    entity: query.entity,
    select: [...selection.select],
    joins: [...selection.joins],
    where: scoped.where,
    orderBy: orderBy.map((order) => ({ field: order.field, direction: order.direction })),
    limit,
    offset: query.offset ?? 0,
    notices: [...dedupeNotices, ...limitNotices],
    audit: scoped.audit,
  });
}

function planCount(input: PlanInput, query: CountQuery, entity: EntityDefinition): Result<CountPlan> {
  const [scopeError, scoped] = scopeQuery(input, query, entity);
  if (scopeError) {
    return fail(scopeError);
  }
  return ok({
    op: "count",
    entity: query.entity,
    where: scoped.where,
    minGroupSize: scoped.rule.minGroupSize ?? null,
    notices: [],
    audit: scoped.audit,
  });
}

/**
 * Turns an untrusted LLM query into a policy scoped plan for a verified principal.
 * Pure: no I/O, same input always gives the same output
 * @params input - catalog, policy, verified principal, and the raw query
 * @returns {Result<Plan>} - the plan to execute, or the reason it was refused
 */
export function planQuery(input: PlanInput): Result<Plan> {
  // Never throw on untrusted input, any unexpected failure becomes a refusal. The thrown message
  // can describe internals, so the model only gets a generic one
  // TODO: report the original once the ward has an error hook to hand it to
  try {
    return planUnsafe(input);
  } catch {
    return fail(wardError("INVALID_REQUEST", PLAN_FAILED_MESSAGE));
  }
}

function planUnsafe(input: PlanInput): Result<Plan> {
  const [principalError, principal] = parsePrincipal(input.principal);
  if (principalError) {
    return fail(wardError("INVALID_REQUEST", "Principal is invalid, this is a host configuration bug"));
  }

  const sizeError = checkRawSize(input.query);
  if (sizeError) {
    return fail(sizeError);
  }

  const parsed = querySchema.safeParse(input.query);
  if (!parsed.success) {
    return fail(fromZodError("INVALID_REQUEST", parsed.error));
  }

  const query = parsed.data;
  const entity = getOwn(input.catalog.entities, query.entity);
  if (!entity) {
    return fail(wardError("UNKNOWN_ENTITY", `There is no entity \`${query.entity}\``, ["entity"]));
  }

  const verified = { ...input, principal };
  return query.op === "find" ? planFind(verified, query, entity) : planCount(verified, query, entity);
}
