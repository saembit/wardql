import {
  emitAudit, fail, readAuditTarget, reportError, runPipeline, toAuditCaller, toAuditError, wardError,
  type PipelineOptions, type PipelineState,
} from "@wardql/core";
import type { AuditHooks, WardAuditEvent } from "./audit";
import { toToolOutput, type WardToolOutput } from "./output";

export interface WardExecuteOptions extends PipelineOptions, AuditHooks {}

/** The part of the AI SDK's `ToolExecutionOptions` this package reads */
export interface WardCallOptions {
  readonly toolCallId?: string;
}

const UNEXPECTED_ERROR = wardError("EXECUTION_FAILED", "The tool hit an unexpected exception");

function toAuditEvent(
  options: WardExecuteOptions,
  input: unknown,
  call: WardCallOptions | undefined,
  state: PipelineState,
  startedAt: number,
): WardAuditEvent {
  const [error] = state.result;
  const detail = toAuditError(error, state.withheldError);
  return {
    ...(typeof call?.toolCallId === "string" ? { toolCallId: call.toolCallId } : {}),
    // Refused queries are still attributed, the verified caller is known before planning
    caller: toAuditCaller(options.principal),
    audit: state.plan?.audit ?? null,
    ...readAuditTarget(options.ward, input, state.plan),
    outcome: error ? error.code : "ok",
    durationMs: performance.now() - startedAt,
    ...(detail ? { error: detail } : {}),
  };
}

/**
 * Builds the tool's execute function: plan, execute, shape, audit.
 * It never throws, every failure becomes an `{ error }` tool result
 * @params options - the ward, the verified principal, the executor, and the hooks
 * @returns {Function} - async `(input, call) => WardToolOutput`
 */
export function createWardExecute(options: WardExecuteOptions) {
  return async (input: unknown, call?: WardCallOptions): Promise<WardToolOutput> => {
    const startedAt = performance.now();
    try {
      const state = await runPipeline(options, input);
      await emitAudit(options, toAuditEvent(options, input, call, state, startedAt));
      return toToolOutput(state.result);
    } catch (error: unknown) {
      reportError(options, error, "internal");
      return toToolOutput(fail(UNEXPECTED_ERROR));
    }
  };
}
