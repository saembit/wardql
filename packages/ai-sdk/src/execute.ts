import { fail, wardError, type Plan, type Ward } from "@wardql/core";
import { emitAudit, type AuditHooks, type WardAuditEvent } from "./audit";
import { isWithheldCode } from "./errors";
import { toToolOutput, type WardToolOutput } from "./output";
import { reportError, runPipeline, type PipelineOptions, type PipelineState } from "./pipeline";

export interface WardExecuteOptions extends PipelineOptions, AuditHooks {}

/** The part of the AI SDK's `ToolExecutionOptions` this package reads */
export interface WardCallOptions {
  readonly toolCallId?: string;
}

const UNEXPECTED_ERROR = wardError("EXECUTION_FAILED", "The tool hit an unexpected exception");

// Before a plan exists the entity and op come from untrusted input, so only known names are kept
function readTarget(ward: Ward, input: unknown, plan: Plan | null): Pick<WardAuditEvent, "entity" | "op"> {
  if (plan) {
    return { entity: plan.entity, op: plan.op };
  }
  if (input === null || typeof input !== "object") {
    return { entity: null, op: null };
  }

  const { entity, op } = input as Record<string, unknown>;
  const isKnownEntity = typeof entity === "string" && Object.hasOwn(ward.catalog.entities, entity);
  return { entity: isKnownEntity ? entity : null, op: op === "find" || op === "count" ? op : null };
}

function toAuditEvent(
  options: WardExecuteOptions,
  input: unknown,
  call: WardCallOptions | undefined,
  state: PipelineState,
  startedAt: number,
): WardAuditEvent {
  const [error] = state.result;
  const { sub, act } = options.principal;
  return {
    ...(typeof call?.toolCallId === "string" ? { toolCallId: call.toolCallId } : {}),
    // Refused queries are still attributed, the verified caller is known before planning
    caller: { sub, act: act ?? null },
    audit: state.plan?.audit ?? null,
    ...readTarget(options.ward, input, state.plan),
    outcome: error ? error.code : "ok",
    durationMs: performance.now() - startedAt,
    ...(error && isWithheldCode(error.code) ? { error } : {}),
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
