import { jsonSchema, tool, type JSONSchema7, type Tool } from "ai";
import {
  WardConfigError,
  describeTool,
  parsePrincipal,
  type Plan,
  type PrincipalInput,
  type Result,
  type ToolDefinition,
  type ToolDetail,
  type Ward,
} from "@wardql/core";
import type { AuditHooks } from "./audit";
import { createWardExecute } from "./execute";
import { toModelOutput, type WardToolOutput } from "./output";
import type { FailureStage } from "./pipeline";

export interface WardToolOptions extends AuditHooks {
  readonly ward: Ward;
  /** The principal the host already verified for this request, for example from its session. Never from model input */
  readonly principal: PrincipalInput;
  /** Runs a plan, for example `createDrizzleExecutor(...).execute` */
  readonly execute: (plan: Plan) => Promise<Result<unknown>>;
  /** Receives the real cause of every failure the model only sees a generic message for */
  readonly onError?: (error: unknown, stage: FailureStage) => void;
  /** `full` (default) lists the fields this principal can see, `entities` names entities only */
  readonly detail?: ToolDetail;
}

export interface WardToolsOptions extends WardToolOptions {
  /** The key the tool is registered under, defaults to core's `wardql_query` */
  readonly name?: string;
}

/** An AI SDK tool whose input is validated by the wardql planner and whose `execute` is always present */
export type WardTool = Tool<unknown, WardToolOutput> & {
  readonly execute: NonNullable<Tool<unknown, WardToolOutput>["execute"]>;
};

function buildTool(options: WardToolsOptions): { readonly definition: ToolDefinition; readonly wardTool: WardTool } {
  const [principalError, principal] = parsePrincipal(options.principal);
  if (principalError) {
    throw new WardConfigError(principalError);
  }

  const { ward, detail, name } = options;
  const definition = describeTool(ward.catalog, {
    policy: ward.policy,
    principal,
    ...(detail ? { detail } : {}),
    ...(name ? { name } : {}),
  });
  const execute = createWardExecute({ ...options, principal });

  const wardTool = tool({
    description: definition.description,
    // No validate function on purpose, the planner is the sole validator and answers {code, message, path}
    inputSchema: jsonSchema<unknown>(definition.inputSchema as JSONSchema7),
    execute: (input: unknown, call): Promise<WardToolOutput> => execute(input, call),
    toModelOutput: ({ output }) => toModelOutput(output),
  });
  return { definition, wardTool };
}

/**
 * Builds a Vercel AI SDK tool that queries through wardql as one verified principal. Build it per
 * request: the description and the input schema only cover what this principal can reach
 * @params options - ward, principal, execute, plus optional detail and hooks
 * @throws {WardConfigError} - when the principal is malformed, which is a host bug
 * @returns {WardTool} - the tool, pass it to `generateText` or `streamText` under any name
 */
export function wardTool(options: WardToolOptions): WardTool {
  return buildTool(options).wardTool;
}

/**
 * Builds the same tool as `wardTool`, keyed by its tool name so it spreads into a `tools` object
 * @params options - ward, principal, execute, plus optional name, detail, and hooks
 * @throws {WardConfigError} - when the principal is malformed, which is a host bug
 * @returns {Record<string, WardTool>} - `{ [name]: tool }`, the name defaults to `wardql_query`
 */
export function wardTools(options: WardToolsOptions): Record<string, WardTool> {
  const { definition, wardTool: built } = buildTool(options);
  return { [definition.name]: built };
}
