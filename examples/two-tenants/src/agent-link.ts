import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { AGENT_NAME } from "./tokens";

export interface ToolListing {
  readonly name: string;
  readonly description: string;
  readonly entities: readonly string[];
}

export interface AgentLink {
  /** Runs `tools/list` and returns the one tool the server advertises */
  listTools(): Promise<ToolListing[]>;
  /** Runs `tools/call` with the given bearer token riding along, and returns the result text */
  callTool(name: string, token: string, args: Record<string, unknown>): Promise<ToolReply>;
  close(): Promise<void>;
}

export interface ToolReply {
  readonly isError: boolean;
  readonly text: string;
}

function toAuthInfo(token: string): AuthInfo {
  return { token, clientId: AGENT_NAME, scopes: [] };
}

function readEntities(inputSchema: unknown): string[] {
  const properties = (inputSchema as { properties?: Record<string, { enum?: unknown }> }).properties;
  const names = properties?.["entity"]?.enum;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
}

/**
 * Connects an MCP client to the server over the SDK's in memory transport. The client side
 * stands in for an HTTP transport: it attaches the caller's bearer token to every message as
 * `authInfo`, which is what the server reads in `resolvePrincipal`
 * @params server - the MCP server to talk to
 * @returns {Promise<AgentLink>} - list, call, and close helpers over a real MCP session
 */
export async function connectAgent(server: McpServer): Promise<AgentLink> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  // The script runs one call at a time, so one slot for the current bearer is enough
  let currentToken = "";
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) => send(message, { ...options, authInfo: toAuthInfo(currentToken) });

  const client = new Client({ name: AGENT_NAME, version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    listTools: async () => {
      const { tools } = await client.listTools();
      return tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", entities: readEntities(tool.inputSchema) }));
    },
    callTool: async (name, token, args) => {
      currentToken = token;
      const result = await client.callTool({ name, arguments: args });
      const [first] = result.content as { type: string; text?: string }[];
      return { isError: result.isError === true, text: first?.text ?? "" };
    },
    close: () => client.close(),
  };
}
