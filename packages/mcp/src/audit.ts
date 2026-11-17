import type { Audit, ErrorCode, WardError } from "@wardql/core";

export type AuditOutcome = "ok" | ErrorCode;

/** The verified user and the agent acting for them */
export interface AuditCaller {
  readonly sub: string;
  readonly act: string | null;
}

/** What happened to one tool call. It never carries rows, query values, or tokens */
export interface WardAuditEvent {
  /** The JSON-RPC request id from the MCP transport */
  readonly requestId?: string | number;
  /** Who made the call, set whenever the principal verified, including refused queries. Null when authentication failed */
  readonly caller: AuditCaller | null;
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

export interface AuditHooks {
  /** Receives one event per tool call */
  readonly onAudit?: (event: WardAuditEvent) => void | Promise<void>;
  /** Receives whatever `onAudit` threw, so a broken audit sink is still noticed */
  readonly onAuditError?: (error: unknown) => void;
}

function reportAuditError(hooks: AuditHooks, error: unknown): void {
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
export async function emitAudit(hooks: AuditHooks, event: WardAuditEvent): Promise<void> {
  if (!hooks.onAudit) {
    return;
  }

  try {
    await hooks.onAudit(event);
  } catch (error: unknown) {
    reportAuditError(hooks, error);
  }
}
