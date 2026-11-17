import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWard, ok, type Plan, type PrincipalInput, type Result, type Ward, type WardConfig } from "@wardql/core";
import { wardTool, type WardAuditEvent, type WardTool, type WardToolOptions, type WardToolOutput } from "../src";

const SUITE_PATH = join(import.meta.dirname, "../../../spec/conformance/storefront.json");

interface Suite extends WardConfig {
  readonly principals: Record<string, PrincipalInput>;
}

export const suite = JSON.parse(readFileSync(SUITE_PATH, "utf8")) as Suite;

export const ward: Ward = createWard({ catalog: suite.catalog, policy: suite.policy });

// Rows as a careless adapter would return them, with columns the plan never selected
export const RAW_ORDER_ROWS = [
  { id: "o1", status: "open", total: 10, tenantId: "t1", internalNotes: "do not show" },
  { id: "o2", status: "paid", total: 25, tenantId: "t1", internalNotes: "do not show" },
];

export const FIND_ORDERS = { op: "find", entity: "orders", fields: ["id", "status", "total"] };

export function toPrincipal(name: string): PrincipalInput {
  const principal = suite.principals[name];
  if (!principal) {
    throw new Error(`Unknown fixture principal ${name}`);
  }
  return principal;
}

export async function fakeExecute(plan: Plan): Promise<Result<unknown>> {
  return ok(plan.op === "find" ? { rows: RAW_ORDER_ROWS } : { count: RAW_ORDER_ROWS.length });
}

/**
 * Calls a tool's execute the way the AI SDK does, with a tool call id and no messages
 * @params tool - the ward tool
 * @params input - the untrusted input the model wrote
 * @params toolCallId - the id the SDK would assign
 * @returns {Promise<WardToolOutput>} - the tool result
 */
export async function callTool(tool: WardTool, input: unknown, toolCallId = "call_1"): Promise<WardToolOutput> {
  return (await tool.execute(input, { toolCallId, messages: [], context: {} })) as WardToolOutput;
}

export interface Harness {
  readonly tool: WardTool;
  readonly events: WardAuditEvent[];
  readonly errors: { readonly error: unknown; readonly stage: string }[];
  call(input: unknown): Promise<WardToolOutput>;
}

/**
 * Builds a ward tool that collects its audit events and reported errors
 * @params options - overrides for the tool options, defaults to alice and the fake executor
 * @returns {Harness} - the tool, what the hooks received, and a call helper
 */
export function createHarness(options: Partial<WardToolOptions> = {}): Harness {
  const events: WardAuditEvent[] = [];
  const errors: { error: unknown; stage: string }[] = [];
  const tool = wardTool({
    ward,
    principal: toPrincipal("alice"),
    execute: fakeExecute,
    onAudit: (event) => {
      events.push(event);
    },
    onError: (error, stage) => {
      errors.push({ error, stage });
    },
    ...options,
  });
  return { tool, events, errors, call: (input) => callTool(tool, input) };
}
