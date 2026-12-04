import { wardError, type WardError } from "./errors";
import { isWithheldCode } from "./host";
import { fail, type Result } from "./result";
import type { QueryResult } from "./schema/envelope";
import type { Plan } from "./schema/plan";
import type { Principal } from "./schema/principal";
import type { Ward } from "./ward";

export type PipelineFailureStage = "execute" | "shape" | "internal";

export interface ErrorHooks<Stage extends string> {
  /** Receives the original failure for host logging, never for model output */
  readonly onError?: (error: unknown, stage: Stage) => void;
}

export interface PipelineOptions extends ErrorHooks<PipelineFailureStage> {
  readonly ward: Ward;
  /** The principal the host verified for this request, already parsed */
  readonly principal: Principal;
  /** Runs a plan, for example `createDrizzleExecutor(...).execute` */
  readonly execute: (plan: Plan) => Promise<Result<unknown>>;
}

export interface PipelineState {
  /** Marks an unexpected exception so hosts can preserve their audit attribution */
  readonly isUnexpectedFailure?: true;
  readonly plan: Plan | null;
  readonly result: Result<QueryResult>;
  /** The executor's own error when the result replaced it with EXECUTION_FAILED, for the audit event only */
  readonly withheldError?: WardError;
}

interface ExecuteOutcome {
  readonly result: Result<unknown>;
  readonly withheldError?: WardError;
}

const UNEXPECTED_ERROR = wardError("EXECUTION_FAILED", "The tool hit an unexpected exception");
const FOREIGN_EXECUTE_ERROR = wardError("EXECUTION_FAILED", "The executor returned an error that is not an execution failure");

/**
 * Hands a failure to the host's `onError` hook, for server side logging only
 * @params options - the pipeline options carrying the hook
 * @params error - the thrown value or the withheld wardql error
 * @params stage - where it happened
 * @returns {void} - nothing, a throwing hook is ignored
 */
export function reportError<Stage extends string>(options: ErrorHooks<Stage>, error: unknown, stage: Stage): void {
  try {
    options.onError?.(error, stage);
  } catch {
    // A broken logger must not turn a tool result into a thrown error
  }
}

// Returned errors the model cannot fix are logged too, not only thrown ones
function reportWithheld(options: PipelineOptions, error: WardError, stage: PipelineFailureStage): void {
  if (isWithheldCode(error.code)) {
    reportError(options, error, stage);
  }
}

// An executor error is never a planner error, so whatever its code the model gets a withheld one.
// The original always goes to the host, and to the audit event when it was replaced
function withholdExecuteError(options: PipelineOptions, error: WardError): ExecuteOutcome {
  reportError(options, error, "execute");
  if (isWithheldCode(error.code)) {
    return { result: fail(error) };
  }
  return { result: fail(FOREIGN_EXECUTE_ERROR), withheldError: error };
}

async function executeSafely(options: PipelineOptions, plan: Plan): Promise<ExecuteOutcome> {
  try {
    const [error, raw] = await options.execute(plan);
    return error ? withholdExecuteError(options, error) : { result: [null, raw] };
  } catch (error: unknown) {
    // Thrown driver errors can echo SQL and values, so only the hook sees the original
    reportError(options, error, "execute");
    return { result: fail(wardError("EXECUTION_FAILED", "The executor threw an exception")) };
  }
}

function shapeSafely(options: PipelineOptions, plan: Plan, raw: unknown): Result<QueryResult> {
  const [error, shaped] = options.ward.shape(plan, raw);
  if (error) {
    reportWithheld(options, error, "shape");
    return fail(error);
  }
  return [null, shaped];
}

async function runSteps(options: PipelineOptions, input: unknown): Promise<PipelineState> {
  const [planError, plan] = options.ward.plan(options.principal, input);
  if (planError) {
    reportWithheld(options, planError, "internal");
    return { plan: null, result: fail(planError) };
  }
  const { result: [executeError, raw], withheldError } = await executeSafely(options, plan);
  if (executeError) {
    return { plan, result: fail(executeError), ...(withheldError ? { withheldError } : {}) };
  }
  return { plan, result: shapeSafely(options, plan, raw) };
}

/**
 * Runs plan, execute, shape for one tool call. It never throws, an unexpected exception
 * becomes a generic EXECUTION_FAILED and the original goes to `onError`
 * @params options - the ward, the verified principal, the executor, and the error hook
 * @params input - the untrusted tool input the model wrote
 * @returns {Promise<PipelineState>} - the plan when one was made, and `[error, result]`
 */
export async function runPipeline(options: PipelineOptions, input: unknown): Promise<PipelineState> {
  try {
    return await runSteps(options, input);
  } catch (error: unknown) {
    reportError(options, error, "internal");
    return { isUnexpectedFailure: true, plan: null, result: fail(UNEXPECTED_ERROR) };
  }
}
