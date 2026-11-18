import type { WardError } from "./errors";
import { planQuery } from "./planner/plan";
import type { Result } from "./result";
import { parseCatalog, type Catalog, type CatalogInput } from "./schema/catalog";
import type { QueryResult } from "./schema/envelope";
import type { Plan } from "./schema/plan";
import { parsePolicy, type Policy, type PolicyInput } from "./schema/policy";
import type { Principal } from "./schema/principal";
import { shapeResult } from "./shape";
import { describeTool, type ToolDefinition, type ToolDetail } from "./tool";

export interface WardConfig {
  readonly catalog: CatalogInput;
  readonly policy: PolicyInput;
}

export interface WardToolOptions {
  readonly name?: string;
  readonly detail?: ToolDetail;
}

export interface Ward {
  readonly catalog: Catalog;
  readonly policy: Policy;
  plan(principal: Principal, query: unknown): Result<Plan>;
  shape(plan: Plan, raw: unknown): Result<QueryResult>;
  /**
   * Describes only the entities and fields this principal can reach
   * @params principal - the verified principal
   * @params options - optional name and detail level, full by default
   * @returns {ToolDefinition} - the scoped tool definition
   */
  tool(principal: Principal, options?: WardToolOptions): ToolDefinition;
}

export class WardConfigError extends Error {
  readonly error: WardError;

  constructor(error: WardError) {
    super(`${error.code}: ${error.message}`);
    this.name = "WardConfigError";
    this.error = error;
  }
}

/**
 * Parses config once and returns the pure planning functions bound to it.
 * Throws on bad config since that is a startup bug, not a runtime condition
 * @params config - catalog and policy
 * @throws {WardConfigError} - when the catalog or policy is invalid
 * @returns {Ward} - plan, shape, and tool helpers
 */
export function createWard(config: WardConfig): Ward {
  const [catalogError, catalog] = parseCatalog(config.catalog);
  if (catalogError) {
    throw new WardConfigError(catalogError);
  }

  const [policyError, policy] = parsePolicy(config.policy, catalog);
  if (policyError) {
    throw new WardConfigError(policyError);
  }

  return {
    catalog,
    policy,
    plan: (principal, query) => planQuery({ catalog, policy, principal, query }),
    shape: (plan, raw) => shapeResult(plan, raw),
    tool: (principal, { name, detail } = {}) => describeTool(catalog, {
      policy,
      principal,
      ...(name ? { name } : {}),
      ...(detail ? { detail } : {}),
    }),
  };
}
