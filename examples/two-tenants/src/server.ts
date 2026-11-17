import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createWard } from "@wardql/core";
import { createDrizzleExecutor, type DrizzlePgDatabase } from "@wardql/drizzle";
import { principalFromJWT, registerWardTool, type WardAuditEvent } from "@wardql/mcp";
import { catalog } from "./catalog";
import { policy } from "./policy";
import { tables } from "./schema";
import { AUDIENCE, ISSUER } from "./tokens";

export interface DemoServerOptions {
  readonly db: DrizzlePgDatabase;
  /** The key the identity provider signs with */
  readonly secret: Uint8Array;
  readonly onAudit: (event: WardAuditEvent) => void;
}

/**
 * Builds the shared MCP server: one wardql tool, planned per call for whoever the bearer token says
 * @params options - the database, the JWT secret, and the audit sink
 * @returns {McpServer} - a server ready to connect to a transport
 */
export function createDemoServer(options: DemoServerOptions): McpServer {
  const ward = createWard({ catalog, policy });
  // Passing the catalog checks every entity and field is mapped before the server starts
  const executor = createDrizzleExecutor({ db: options.db, tables, catalog: ward.catalog });
  const verifyJWT = principalFromJWT({ secret: options.secret, issuer: ISSUER, audience: AUDIENCE });

  const server = new McpServer({ name: "two-tenants", version: "0.0.0" });
  registerWardTool(server, {
    ward,
    execute: executor.execute,
    // The principal comes from the token the transport carried, never from the tool arguments
    resolvePrincipal: async (extra) => verifyJWT(extra.authInfo?.token ?? ""),
    onAudit: options.onAudit,
  });
  return server;
}
