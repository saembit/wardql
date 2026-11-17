import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { fail, wardError, type Plan, type Principal, type QueryResult, type Result, type Ward, type WardError } from "@wardql/core";
import { emitAudit, type AuditCaller, type AuditHooks, type WardAuditEvent } from "./audit";
import { isWithheldCode, toModelError, unauthenticatedError } from "./errors";

/** What the MCP SDK hands a tool handler: `authInfo`, `requestId`, `sessionId`, `signal`, and more */
export type WardRequestExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export type FailureStage = "resolvePrincipal" | "execute" | "internal";

export interface WardHandlerOptions extends AuditHooks {
  readonly ward: Ward;
  /** Runs a plan, for example `createDrizzleExecutor(...).execute` */
  readonly execute: (plan: Plan) => Promise<Result<unknown>>;
  /** Builds the principal from what the host or transport verified, never from tool arguments */
  readonly resolvePrincipal: (extra: WardRequestExtra) => Promise<Result<Principal>>;
  /** Receives exceptions thrown by the injected functions, for server side logging only */
  readonly onError?: (error: unknown, stage: FailureStage) => void;
}

interface PipelineState {
  readonly principal: Principal | null;
  readonly plan: Plan | null;
  readonly result: Result<QueryResult>;
}

const UNEXPECTED_ERROR = wardError("EXECUTION_FAILED", "The tool handler hit an unexpected exception");

function reportError(options: WardHandlerOptions, error: unknown, stage: FailureStage): void {
  try {
    options.onError?.(error, stage);
  } catch {
    // A broken logger must not turn a tool result into a thrown error
  }
}

async function resolveSafely(options: WardHandlerOptions, extra: WardRequestExtra): Promise<Result<Principal>> {
  try {
    const [error, principal] = await options.resolvePrincipal(extra);
    // Whatever the host's reason was, the model only ever learns that authentication failed
    return error ? fail(unauthenticatedError()) : [null, principal];
  } catch (error: unknown) {
    reportError(options, error, "resolvePrincipal");
    return fail(unauthenticatedError());
  }
}

async function executeSafely(options: WardHandlerOptions, plan: Plan): Promise<Result<unknown>> {
  try {
    const [error, raw] = await options.execute(plan);
    return error ? fail(error) : [null, raw];
  } catch (error: unknown) {
    // Thrown driver errors can echo SQL and values, so only the hook sees the original
    reportError(options, error, "execute");
    return fail(wardError("EXECUTION_FAILED", "The executor threw an exception"));
  }
}

async function runPipeline(options: WardHandlerOptions, args: unknown, extra: WardRequestExtra): Promise<PipelineState> {
  const [principalError, principal] = await resolveSafely(options, extra);
  if (principalError) {
    return { principal: null, plan: null, result: fail(principalError) };
  }
  const [planError, plan] = options.ward.plan(principal, args);
  if (planError) {
    return { principal, plan: null, result: fail(planError) };
  }
  const [executeError, raw] = await executeSafely(options, plan);
  if (executeError) {
    return { principal, plan, result: fail(executeError) };
  }
  return { principal, plan, result: options.ward.shape(plan, raw) };
}

// Before a plan exists the entity and op come from untrusted arguments, so only known names are kept
function readTarget(ward: Ward, args: unknown, plan: Plan | null): Pick<WardAuditEvent, "entity" | "op"> {
  if (plan) {
    return { entity: plan.entity, op: plan.op };
  }
  if (args === null || typeof args !== "object") {
    return { entity: null, op: null };
  }

  const { entity, op } = args as Record<string, unknown>;
  const isKnownEntity = typeof entity === "string" && Object.hasOwn(ward.catalog.entities, entity);
  return { entity: isKnownEntity ? entity : null, op: op === "find" || op === "count" ? op : null };
}

// Refused queries are still attributed, the verified caller is known before planning
function toCaller(principal: Principal | null): AuditCaller | null {
  return principal ? { sub: principal.sub, act: principal.act ?? null } : null;
}

function toAuditEvent(ward: Ward, args: unknown, extra: WardRequestExtra, state: PipelineState, startedAt: number): WardAuditEvent {
  const [error] = state.result;
  return {
    requestId: extra.requestId,
    caller: toCaller(state.principal),
    audit: state.plan?.audit ?? null,
    ...readTarget(ward, args, state.plan),
    outcome: error ? error.code : "ok",
    durationMs: performance.now() - startedAt,
    ...(error && isWithheldCode(error.code) ? { error } : {}),
  };
}

function toToolResult(result: Result<QueryResult>): CallToolResult {
  const [error, shaped] = result;
  if (error) {
    const { code, message, path } = toModelError(error);
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ code, message, path }) }] };
  }
  return { content: [{ type: "text", text: JSON.stringify(shaped) }] };
}

async function runSafely(options: WardHandlerOptions, args: unknown, extra: WardRequestExtra): Promise<PipelineState> {
  try {
    return await runPipeline(options, args, extra);
  } catch (error: unknown) {
    reportError(options, error, "internal");
    return { principal: null, plan: null, result: fail(UNEXPECTED_ERROR) };
  }
}

/**
 * Builds the MCP tool handler: resolve the principal, plan, execute, shape, audit.
 * It never throws, every failure becomes an `isError` tool result
 * @params options - the ward, the executor, the principal resolver, and the audit hooks
 * @returns {Function} - async `(args, extra) => CallToolResult`
 */
export function createWardHandler(options: WardHandlerOptions) {
  return async (args: unknown, extra: WardRequestExtra): Promise<CallToolResult> => {
    const startedAt = performance.now();
    try {
      const state = await runSafely(options, args, extra);
      await emitAudit(options, toAuditEvent(options.ward, args, extra, state, startedAt));
      return toToolResult(state.result);
    } catch (error: unknown) {
      reportError(options, error, "internal");
      return toToolResult(fail(UNEXPECTED_ERROR));
    }
  };
}
