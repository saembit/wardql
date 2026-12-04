export { ERROR_CODES, fromZodError, wardError } from "./errors";
export type { ErrorCode, ErrorPath, WardError } from "./errors";
export { fail, ok } from "./result";
export type { Result } from "./result";

export { ACTIONS, OPERATORS } from "./schema/common";
export type { Action, Operator, Scalar } from "./schema/common";
export { filterSchema, isComparison } from "./schema/filter";
export type { Comparison, Filter, FilterNode, FilterValue } from "./schema/filter";
export { FIELD_TYPES, catalogSchema, parseCatalog } from "./schema/catalog";
export type {
  Catalog,
  CatalogInput,
  EntityDefinition,
  FieldDefinition,
  FieldType,
  Limits,
  RelationDefinition,
} from "./schema/catalog";
export { parsePolicy, policySchema } from "./schema/policy";
export type { Condition, Policy, PolicyFilter, PolicyInput, Rule } from "./schema/policy";
export { parsePrincipal, principalSchema, readPrincipalPath } from "./schema/principal";
export type { Principal, PrincipalInput } from "./schema/principal";
export { makeQuerySchema, makeToolInputSchema, querySchema } from "./schema/query";
export type { CountQuery, FindQuery, OrderBy, Query, QueryInput } from "./schema/query";
export { NOTICE_CODES, planSchema } from "./schema/plan";
export type { Audit, CountPlan, FindPlan, Join, Notice, NoticeCode, Plan } from "./schema/plan";
export {
  PROTOCOL_VERSION,
  queryResultSchema,
  requestEnvelopeSchema,
  responseEnvelopeSchema,
} from "./schema/envelope";
export type {
  CountResult,
  FindResult,
  QueryResult,
  RequestEnvelope,
  ResponseEnvelope,
} from "./schema/envelope";

export { evaluateCondition } from "./policy/condition";
export { matchRule, resolveRowFilter, visibleFields } from "./policy/access";
export { planQuery } from "./planner/plan";
export type { PlanInput } from "./planner/plan";
export { shapeResult, toJSONValue } from "./shape";
export { isDatetime, parseDatetime } from "./validate/datetime";
export { DEFAULT_TOOL_NAME, describeTool } from "./tool";
export type { DescribeToolOptions, ToolDefinition, ToolDetail } from "./tool";
export { WardConfigError, createWard } from "./ward";
export type { Ward, WardConfig, WardToolOptions } from "./ward";
export { buildSpecSchemas } from "./spec-schemas";
export type { SpecSchemaName } from "./spec-schemas";

export { emitAudit, isWithheldCode, readAuditTarget, toAuditCaller, toAuditError, toModelError, unauthenticatedError } from "./host";
export type { AuditCaller, AuditHooks, AuditOutcome, BaseAuditEvent } from "./host";
export { reportError, runPipeline } from "./pipeline";
export type { ErrorHooks, PipelineFailureStage, PipelineOptions, PipelineState } from "./pipeline";
