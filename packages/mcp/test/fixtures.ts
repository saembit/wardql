import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { createWard, ok, parsePrincipal, type Plan, type Principal, type Result, type Ward, type WardConfig } from "@wardql/core";
import { registerWardTool, type WardAuditEvent, type WardToolOptions } from "../src";

const SUITE_PATH = join(import.meta.dirname, "../../../spec/conformance/storefront.json");

interface Suite extends WardConfig {
  readonly principals: Record<string, unknown>;
}

const suite = JSON.parse(readFileSync(SUITE_PATH, "utf8")) as Suite;

export const ward: Ward = createWard({ catalog: suite.catalog, policy: suite.policy });

// Rows as a careless adapter would return them, with columns the plan never selected
export const RAW_ORDER_ROWS = [
  { id: "o1", status: "open", total: 10, tenantId: "t1", internalNotes: "do not show" },
  { id: "o2", status: "paid", total: 25, tenantId: "t1", internalNotes: "do not show" },
];

export function toPrincipal(name: string): Principal {
  const [error, principal] = parsePrincipal(suite.principals[name]);
  if (error) {
    throw new Error(`Bad fixture principal ${name}: ${error.message}`);
  }
  return principal;
}

export async function fakeExecute(plan: Plan): Promise<Result<unknown>> {
  return ok(plan.op === "find" ? { rows: RAW_ORDER_ROWS } : { count: RAW_ORDER_ROWS.length });
}

export interface Harness {
  readonly client: Client;
  readonly server: McpServer;
  readonly events: WardAuditEvent[];
  call(args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
}

export interface ToolOutcome {
  readonly isError: boolean;
  readonly text: string;
  readonly body: Record<string, unknown>;
}

export async function connectClient(server: McpServer, authInfo?: AuthInfo): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  if (authInfo) {
    // Stand in for an HTTP transport that verified a bearer token and attached it to each message
    const send = clientTransport.send.bind(clientTransport);
    clientTransport.send = (message, options) => send(message, { ...options, authInfo });
  }

  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

export async function callTool(client: Client, args: Record<string, unknown>, name = "wardql_query"): Promise<ToolOutcome> {
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  const text = first?.text ?? "";
  return { isError: result.isError === true, text, body: JSON.parse(text) as Record<string, unknown> };
}

type HarnessOptions = Partial<WardToolOptions> & { readonly authInfo?: AuthInfo };

/**
 * Wires a real MCP client to a server carrying the ward tool, over the in memory transport
 * @params options - overrides for the tool options, defaults to alice and the fake executor
 * @returns {Promise<Harness>} - the client, the collected audit events, and a call helper
 */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const { authInfo, ...toolOptions } = options;
  const events: WardAuditEvent[] = [];
  const server = new McpServer({ name: "test-server", version: "0.0.0" });
  registerWardTool(server, {
    ward,
    execute: fakeExecute,
    resolvePrincipal: async () => ok(toPrincipal("alice")),
    onAudit: (event) => {
      events.push(event);
    },
    ...toolOptions,
  });

  const client = await connectClient(server, authInfo);
  return { client, server, events, call: (args) => callTool(client, args), close: () => client.close() };
}

export const FIND_ORDERS = { op: "find", entity: "orders", fields: ["id", "status", "total"] };
