import { asSchema } from "ai";
import { WardConfigError, type PrincipalInput } from "@wardql/core";
import { describe, expect, it } from "vitest";
import { wardTool, wardTools, type WardTool } from "../src";
import { FIND_ORDERS, callTool, fakeExecute, toPrincipal, ward } from "./fixtures";

function build(name: string, extra: object = {}): WardTool {
  return wardTool({ ward, principal: toPrincipal(name), execute: fakeExecute, ...extra });
}

async function readSchema(tool: WardTool): Promise<Record<string, any>> {
  return (await asSchema(tool.inputSchema).jsonSchema) as Record<string, any>;
}

function readDescription(tool: WardTool): string {
  return typeof tool.description === "string" ? tool.description : "";
}

describe("the tool definition", () => {
  it("describes exactly what ward.tool(principal) describes", async () => {
    const tool = build("alice");
    const expected = ward.tool({ claims: {}, ...toPrincipal("alice") });

    expect(readDescription(tool)).toBe(expected.description);
    expect(await readSchema(tool)).toEqual(expected.inputSchema);
  });

  it("tailors the description and the entity enum to each principal", async () => {
    const staff = build("alice");
    const customer = build("carol");
    const humanResources = build("bob");

    expect((await readSchema(staff))["properties"].entity.enum).toEqual(["customers", "orders"]);
    expect((await readSchema(customer))["properties"].entity.enum).toEqual(["orders"]);
    expect((await readSchema(humanResources))["properties"].entity.enum).toEqual(["customers", "orders", "employees"]);

    expect(readDescription(staff)).toContain("shippingAddress");
    expect(readDescription(customer)).not.toContain("shippingAddress");
    expect(readDescription(customer)).not.toContain("customers");
  });

  it("never lists hidden or denied fields", () => {
    const description = readDescription(build("alice"));
    expect(description).not.toContain("tenantId");
    expect(description).not.toContain("internalNotes");
  });

  it("says so when the principal can reach nothing", () => {
    expect(readDescription(build("nobody"))).toContain("No data is available to this user.");
  });

  it("names entities only with detail entities", () => {
    const description = readDescription(build("alice", { detail: "entities" }));
    expect(description).toContain("- orders");
    expect(description).not.toContain("fields:");
  });

  it("adds no second validator, the planner answers bad input", async () => {
    const tool = build("alice");
    const schema = asSchema(tool.inputSchema);

    expect(schema.validate).toBeUndefined();
    expect(await callTool(tool, { op: "find", entity: "orders" })).toMatchObject({ error: { code: "INVALID_REQUEST" } });
  });

  it("flags failures as errors for the model and results as json", async () => {
    const tool = build("alice");
    const result = await callTool(tool, FIND_ORDERS);
    const failure = await callTool(tool, { ...FIND_ORDERS, fields: ["nope"] });

    expect(await tool.toModelOutput?.({ toolCallId: "call_1", input: FIND_ORDERS, output: result })).toEqual({ type: "json", value: result });
    expect(await tool.toModelOutput?.({ toolCallId: "call_1", input: FIND_ORDERS, output: failure })).toEqual({
      type: "error-json",
      value: failure,
    });
  });

  it("throws on a malformed principal, since that is a host bug", () => {
    const bad = { sub: "" } as PrincipalInput;
    expect(() => wardTool({ ward, principal: bad, execute: fakeExecute })).toThrow(WardConfigError);
    expect(() => wardTools({ ward, principal: bad, execute: fakeExecute })).toThrow(/INVALID_REQUEST/);
  });
});

describe("wardTools", () => {
  it("keys the tool by the default tool name", async () => {
    const tools = wardTools({ ward, principal: toPrincipal("alice"), execute: fakeExecute });
    expect(Object.keys(tools)).toEqual(["wardql_query"]);
    expect(await callTool(tools["wardql_query"] as WardTool, FIND_ORDERS)).toMatchObject({ op: "find" });
  });

  it("keys the tool by a custom name", () => {
    const tools = wardTools({ ward, principal: toPrincipal("alice"), execute: fakeExecute, name: "query_store" });
    expect(Object.keys(tools)).toEqual(["query_store"]);
  });
});
