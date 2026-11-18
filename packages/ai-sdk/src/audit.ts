import type { AuditCaller, AuditHooks as CoreAuditHooks, BaseAuditEvent } from "@wardql/core";

/** What happened to one tool call, without rows, query values, or tokens */
export interface WardAuditEvent extends BaseAuditEvent<AuditCaller> {
  /** The tool call id the AI SDK gave this execution */
  readonly toolCallId?: string;
}

export type AuditHooks = CoreAuditHooks<WardAuditEvent>;
