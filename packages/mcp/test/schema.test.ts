import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SignJWT } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionServer, principalFromJWT, registerWardTool, type WardAuditEvent } from "../src";
import { FIND_ORDERS, callTool, connectClient, createHarness, fakeExecute, toPrincipal, ward } from "./fixtures";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

interface ListedSchema {
  readonly type: string;
  readonly properties?: Record<string, { enum?: string[] }>;
  readonly required?: string[];
}

describe("the shared tool listing", () => {
  it("advertises a flat object schema covering the whole catalog", async () => {
    const harness = await createHarness();
    closers.push(harness.close);
    const { tools } = await harness.client.listTools();
    const [tool] = tools;
    const schema = tool?.inputSchema as ListedSchema;

    expect(tool?.name).toBe("wardql_query");
    expect(schema.type).toBe("object");
    expect(schema).not.toHaveProperty("oneOf");
    expect(schema.properties?.["op"]?.enum).toEqual(["find", "count"]);
    expect(schema.properties?.["entity"]?.enum).toEqual(["customers", "orders", "employees"]);
    expect(Object.keys(schema.properties ?? {})).toEqual(["op", "entity", "fields", "where", "orderBy", "limit", "offset"]);
    expect(schema.required).toEqual(["op", "entity"]);
  });

  it("says access is per user and lists no field names", async () => {
    const harness = await createHarness();
    closers.push(harness.close);
    const { tools } = await harness.client.listTools();
    const description = tools[0]?.description ?? "";

    expect(description).toContain("enforced server side for each user");
    expect(description).not.toContain("salary");
    expect(description).not.toContain("internalNotes");
    expect(JSON.stringify(tools[0]?.inputSchema)).not.toContain("tenantId");
  });

  it("honors a custom name and description", async () => {
    const harness = await createHarness({ name: "store_query", description: "Custom" });
    closers.push(harness.close);
    const { tools } = await harness.client.listTools();
    expect(tools[0]).toMatchObject({ name: "store_query", description: "Custom" });
  });
});

describe("createSessionServer", () => {
  it("describes only what the session principal can reach", async () => {
    const events: WardAuditEvent[] = [];
    const [error, server] = createSessionServer(toPrincipal("carol"), {
      ward,
      execute: fakeExecute,
      onAudit: (event) => {
        events.push(event);
      },
    });
    expect(error).toBeNull();
    const client = await connectClient(server as McpServer);
    closers.push(() => client.close());

    const { tools } = await client.listTools();
    const schema = tools[0]?.inputSchema as ListedSchema;
    expect(schema.properties?.["entity"]?.enum).toEqual(["orders"]);
    expect(tools[0]?.description).toContain("orders");
    expect(tools[0]?.description).not.toContain("employees");
    expect(tools[0]?.description).not.toContain("internalNotes");

    const outcome = await callTool(client, { op: "find", entity: "orders", fields: ["id", "total"] });
    expect(outcome.body).toMatchObject({ rows: [{ id: "o1", total: 10 }, { id: "o2", total: 25 }] });
    expect(events[0]).toMatchObject({ audit: { sub: "c_carol", rule: "orders-customer" }, outcome: "ok" });
  });

  it("returns an error for a malformed principal", () => {
    const [error, server] = createSessionServer({ sub: "" }, { ward, execute: fakeExecute });
    expect(error?.code).toBe("INVALID_REQUEST");
    expect(server).toBeNull();
  });
});

describe("tokens stay out of results and audit events", () => {
  const SECRET = new TextEncoder().encode("0123456789abcdef0123456789abcdef");
  const verify = principalFromJWT({ secret: SECRET, issuer: "https://issuer.example", audience: "wardql-mcp" });

  async function signFor(sub: string, roles: string[], audience = "wardql-mcp"): Promise<string> {
    return new SignJWT({ tenantId: "t1", roles })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://issuer.example")
      .setAudience(audience)
      .setSubject(sub)
      .setExpirationTime("5m")
      .sign(SECRET);
  }

  async function runWithToken(token: string, execute = fakeExecute): Promise<string> {
    const events: WardAuditEvent[] = [];
    const server = new McpServer({ name: "test-server", version: "0.0.0" });
    registerWardTool(server, {
      ward,
      execute,
      // Identity comes from what the transport attached, never from the tool arguments
      resolvePrincipal: async (extra) => verify(extra.authInfo?.token ?? ""),
      onAudit: (event) => {
        events.push(event);
      },
    });
    const client = await connectClient(server, { token, clientId: "test-client", scopes: [] });
    closers.push(() => client.close());

    const outcomes = [
      await callTool(client, FIND_ORDERS),
      await callTool(client, { op: "count", entity: "employees" }),
      await callTool(client, { op: "find", entity: "orders" }),
    ];
    expect(events).toHaveLength(outcomes.length);
    return JSON.stringify({ outcomes, events });
  }

  it("for a valid token", async () => {
    const token = await signFor("u_alice", ["staff"]);
    const seen = await runWithToken(token);
    expect(seen).toContain('"outcome":"ok"');
    expect(seen).toContain("FORBIDDEN");
    expect(seen).not.toContain(token);
    expect(seen).not.toContain(token.split(".")[2]);
  });

  it("for a refused token and a failing executor", async () => {
    const refused = await signFor("u_alice", ["staff"], "another-service");
    const seenRefused = await runWithToken(refused);
    expect(seenRefused).toContain("UNAUTHENTICATED");
    expect(seenRefused).not.toContain('"outcome":"ok"');
    expect(seenRefused).not.toContain(refused);

    const token = await signFor("u_alice", ["staff"]);
    const seenFailing = await runWithToken(token, async () => {
      throw new Error(`driver echoed ${token}`);
    });
    expect(seenFailing).toContain("EXECUTION_FAILED");
    expect(seenFailing).not.toContain(token);
  });
});
