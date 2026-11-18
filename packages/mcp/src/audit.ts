import type { AuditHooks as CoreAuditHooks, BaseAuditEvent } from "@wardql/core";

/** What happened to one tool call, without rows, query values, or tokens */
export interface WardAuditEvent extends BaseAuditEvent {
  /** The JSON-RPC request id from the MCP transport */
  readonly requestId?: string | number;
}

export type AuditHooks = CoreAuditHooks<WardAuditEvent>;
