import type { Audit, Plan } from "./schema/plan";
import type { Principal } from "./schema/principal";
import type { Ward } from "./ward";
import { ERROR_CODES, wardError, type ErrorCode, type WardError } from "./errors";
import { getOwn } from "./schema/common";

// One message for every authentication failure, so a caller cannot probe why a token was refused
const UNAUTHENTICATED_MESSAGE = "Authentication failed";
const WITHHELD_MESSAGE = "The query could not be executed, this is a server side problem and retrying will not help";

const KNOWN_CODES: ReadonlySet<string> = new Set(ERROR_CODES);

// Host and adapter failures the model cannot fix, their detail may describe internals
const WITHHELD_CODES: ReadonlySet<ErrorCode> = new Set(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"]);

/**
 * Builds the single generic error used for every authentication failure
 * @returns {WardError} - an UNAUTHENTICATED error with no detail
 */
export function unauthenticatedError(): WardError {
  return wardError("UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
}

/**
 * Tells whether an error's detail must stay on the server
 * @params code - the error code
 * @returns {boolean} - true when the model should only see a generic message
 */
export function isWithheldCode(code: ErrorCode): boolean {
  return WITHHELD_CODES.has(code);
}

function isPathSegment(segment: unknown): boolean {
  return typeof segment === "string" || (typeof segment === "number" && Number.isInteger(segment) && segment >= 0);
}

// Reads own properties only and checks each one, a hook or adapter may hand over anything at runtime
function readWardError(error: unknown): WardError | null {
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    return null;
  }
  const record = error as Readonly<Record<string, unknown>>;
  const code = getOwn(record, "code");
  const message = getOwn(record, "message");
  const path = getOwn(record, "path");
  if (typeof code !== "string" || !KNOWN_CODES.has(code) || typeof message !== "string") {
    return null;
  }
  if (!Array.isArray(path) || !path.every(isPathSegment)) {
    return null;
  }
  return { code: code as ErrorCode, message, path: [...(path as (string | number)[])] };
}

function toModelErrorUnsafe(input: unknown): WardError {
  const error = readWardError(input);
  if (!error) {
    return wardError("EXECUTION_FAILED", WITHHELD_MESSAGE);
  }
  if (error.code === "UNAUTHENTICATED") {
    return unauthenticatedError();
  }
  return isWithheldCode(error.code) ? wardError(error.code, WITHHELD_MESSAGE) : error;
}

/**
 * Builds the error the model sees, keeping host side detail out of it. Anything that is not a
 * well formed error (unknown code, non string message, bad path) becomes a generic EXECUTION_FAILED
 * @params error - the real error
 * @returns {WardError} - exactly `{ code, message, path }`, generic for withheld or malformed errors
 */
export function toModelError(error: WardError): WardError {
  try {
    return toModelErrorUnsafe(error);
  } catch {
    // A throwing getter on the error is itself malformed input, the model gets the generic error
    return wardError("EXECUTION_FAILED", WITHHELD_MESSAGE);
  }
}

export type AuditOutcome = "ok" | ErrorCode;

/** The verified user and the agent acting for them */
export interface AuditCaller {
  readonly sub: string;
  readonly act: string | null;
}

/** What happened to one tool call. It never carries rows, query values, or tokens */
export interface BaseAuditEvent<Caller extends AuditCaller | null = AuditCaller | null> {
  /** Who made the call, set whenever the principal verified, including refused queries. Null when authentication failed */
  readonly caller: Caller;
  /** Who asked, which agent acted for them, and which rule allowed it. Null when no plan was made */
  readonly audit: Audit | null;
  /** The entity queried, null unless it names a catalog entity */
  readonly entity: string | null;
  readonly op: "find" | "count" | null;
  readonly outcome: AuditOutcome;
  readonly durationMs: number;
  /** The detail withheld from the model, only set for host and adapter failures */
  readonly error?: WardError;
}

export interface AuditHooks<Event extends BaseAuditEvent = BaseAuditEvent> {
  /** Receives one event per tool call */
  readonly onAudit?: (event: Event) => void | Promise<void>;
  /** Receives whatever `onAudit` threw, so a broken audit sink is still noticed */
  readonly onAuditError?: (error: unknown) => void;
}

function reportAuditError<Event extends BaseAuditEvent>(hooks: AuditHooks<Event>, error: unknown): void {
  try {
    hooks.onAuditError?.(error);
  } catch {
    // Nothing is left to report to, and the tool call must still answer
  }
}

/**
 * Sends an audit event to the host's hook. A throwing or rejecting hook is reported to
 * `onAuditError` and then dropped, it never breaks the tool call
 * @params hooks - the host's audit hooks
 * @params event - the event to send
 * @returns {Promise<void>} - resolves once the hook settled
 */
export async function emitAudit<Event extends BaseAuditEvent>(hooks: AuditHooks<Event>, event: Event): Promise<void> {
  try {
    await hooks.onAudit?.(event);
  } catch (error: unknown) {
    reportAuditError(hooks, error);
  }
}

/**
 * Picks the detail an audit event carries: the executor's own error when the pipeline replaced it,
 * otherwise the error itself when its detail was withheld from the model
 * @params error - the error the call ended with, null on success
 * @params withheldError - the original error the pipeline replaced, if any
 * @returns {WardError | undefined} - the detail for the audit event, undefined when there is none
 */
export function toAuditError(error: WardError | null, withheldError?: WardError): WardError | undefined {
  if (withheldError) {
    return withheldError;
  }
  return error && isWithheldCode(error.code) ? error : undefined;
}

/**
 * Keeps only the verified subject and actor for an audit event
 * @params principal - the verified principal
 * @returns {AuditCaller} - caller identity without claims
 */
export function toAuditCaller(principal: Principal): AuditCaller {
  return { sub: principal.sub, act: principal.act ?? null };
}

/**
 * Reads a plan's target, or keeps only catalog entity names and supported operations from input
 * @params ward - the ward whose catalog defines known entities
 * @params input - untrusted query input
 * @params plan - the plan, when planning succeeded
 * @returns {object} - entity and op, each null when unknown
 */
export function readAuditTarget(ward: Ward, input: unknown, plan: Plan | null): Pick<BaseAuditEvent, "entity" | "op"> {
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
