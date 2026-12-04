import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  emitAudit, fail, readAuditTarget, reportError, runPipeline, toAuditCaller, toAuditError, toModelError,
  unauthenticatedError, wardError, type Plan, type Principal, type QueryResult, type Result, type Ward, type WardError,
} from "@wardql/core";
import type { AuditHooks, WardAuditEvent } from "./audit";

/** What the MCP SDK hands a tool handler: `authInfo`, `requestId`, `sessionId`, `signal`, and more */
export type WardRequestExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export type FailureStage = "resolvePrincipal" | "execute" | "internal";

export interface WardHandlerOptions extends AuditHooks {
  readonly ward: Ward;
  /** Runs a plan, for example `createDrizzleExecutor(...).execute` */
  readonly execute: (plan: Plan) => Promise<Result<unknown>>;
  /** Builds the principal from what the host or transport verified, never from tool arguments */
  readonly resolvePrincipal: (extra: WardRequestExtra) => Promise<Result<Principal>>;
  /** Receives exceptions and returned withheld errors, for server side logging only */
  readonly onError?: (error: unknown, stage: FailureStage) => void;
}

interface PipelineState {
  readonly principal: Principal | null;
  readonly plan: Plan | null;
  readonly result: Result<QueryResult>;
  /** The executor's own error when the pipeline replaced it, for the audit event only */
  readonly withheldError?: WardError;
}

const UNEXPECTED_ERROR = wardError("EXECUTION_FAILED", "The tool handler hit an unexpected exception");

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

async function runResolvedPipeline(options: WardHandlerOptions, args: unknown, extra: WardRequestExtra): Promise<PipelineState> {
  const [principalError, principal] = await resolveSafely(options, extra);
  if (principalError) {
    return { principal: null, plan: null, result: fail(principalError) };
  }
  const state = await runPipeline({
    ward: options.ward,
    principal,
    execute: options.execute,
    onError: (error, stage) => reportError(options, error, stage === "shape" ? "internal" : stage),
  }, args);
  if (state.isUnexpectedFailure) {
    // The caller verified before the failure, so the audit event still names them
    return { principal, plan: null, result: fail(UNEXPECTED_ERROR) };
  }
  const { plan, result, withheldError } = state;
  return { principal, plan, result, ...(withheldError ? { withheldError } : {}) };
}

function toAuditEvent(ward: Ward, args: unknown, extra: WardRequestExtra, state: PipelineState, startedAt: number): WardAuditEvent {
  const [error] = state.result;
  const detail = toAuditError(error, state.withheldError);
  return {
    requestId: extra.requestId,
    caller: state.principal ? toAuditCaller(state.principal) : null,
    audit: state.plan?.audit ?? null,
    ...readAuditTarget(ward, args, state.plan),
    outcome: error ? error.code : "ok",
    durationMs: performance.now() - startedAt,
    ...(detail ? { error: detail } : {}),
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
    return await runResolvedPipeline(options, args, extra);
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
