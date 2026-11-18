import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describeTool, fail, ok, parsePrincipal, type PrincipalInput, type Result, type ToolDefinition } from "@wardql/core";
import { createWardHandler, type WardHandlerOptions } from "./handler";
import { toAdvertisedSchema } from "./schema";

export interface WardToolOptions extends WardHandlerOptions {
  /** Tool name, defaults to core's `wardql_query` */
  readonly name?: string;
  /** Replaces the generated description. It is shown to every user, so keep per user detail out of it */
  readonly description?: string;
}

export interface SessionServerOptions extends Omit<WardToolOptions, "resolvePrincipal" | "description"> {
  /** Name and version the server announces, defaults to `wardql` and `0.0.0` */
  readonly serverInfo?: { readonly name: string; readonly version: string };
}

const DEFAULT_SERVER_INFO = { name: "wardql", version: "0.0.0" };

function registerDefinition(server: McpServer, definition: ToolDefinition, options: WardHandlerOptions): RegisteredTool {
  const config = {
    description: definition.description,
    inputSchema: toAdvertisedSchema(definition.inputSchema),
    annotations: { readOnlyHint: true },
  };
  return server.registerTool(definition.name, config, createWardHandler(options));
}

/**
 * Registers the wardql query tool on a shared MCP server. The tool is listed before any
 * principal is known, so it advertises the catalog wide query schema and a description
 * without field names, while every call is still planned for the resolved principal
 * @params server - the MCP server to register on
 * @params options - ward, execute, resolvePrincipal, plus optional name, description, and hooks
 * @returns {RegisteredTool} - the SDK handle, usable to update or remove the tool
 */
export function registerWardTool(server: McpServer, options: WardToolOptions): RegisteredTool {
  const shared = describeTool(options.ward.catalog, { detail: "entities", ...(options.name ? { name: options.name } : {}) });
  const definition = { ...shared, description: options.description ?? shared.description };
  return registerDefinition(server, definition, options);
}

/**
 * Builds an MCP server for one authenticated session. Its tool description and entity list
 * come from `ward.tool(principal)`, so the model only sees what this principal can reach
 * @params principal - the principal the host already verified for this session
 * @params options - ward, execute, plus optional name, serverInfo, and hooks
 * @returns {Result<McpServer>} - `[error, server]`, the error is INVALID_REQUEST for a malformed principal
 */
export function createSessionServer(principal: PrincipalInput, options: SessionServerOptions): Result<McpServer> {
  const [principalError, checked] = parsePrincipal(principal);
  if (principalError) {
    return fail(principalError);
  }

  const server = new McpServer(options.serverInfo ?? DEFAULT_SERVER_INFO);
  const definition = options.ward.tool(checked, { ...(options.name ? { name: options.name } : {}) });
  registerDefinition(server, definition, { ...options, resolvePrincipal: async () => ok(checked) });
  return ok(server);
}
