import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSpecSchemas, createWard, describeTool, fromZodError, querySchema, toJSONValue } from "../src";

const suite = JSON.parse(readFileSync(join(import.meta.dirname, "../../../spec/conformance/storefront.json"), "utf8"));
const ward = createWard({ catalog: suite.catalog, policy: suite.policy });

describe("describeTool", () => {
  it("lists every exposed field without a principal", () => {
    const tool = describeTool(ward.catalog);
    expect(tool.name).toBe("wardql_query");
    expect(tool.description).toContain("internalNotes");
    expect(tool.description).not.toContain("tenantId");
  });

  it("tailors entities, actions, and fields to the principal", () => {
    const tool = ward.tool(suite.principals.carol, { name: "orders_lookup" });
    expect(tool.name).toBe("orders_lookup");
    expect(tool.description).toContain("- orders: Customer orders [find]");
    expect(tool.description).not.toContain("employees");
    expect(tool.description).not.toContain("customerId");
    expect(JSON.stringify(tool.inputSchema)).toContain('"enum":["orders"]');
  });

  it("keeps the default name when the name option is empty", () => {
    expect(ward.tool(suite.principals.carol, { name: "" }).name).toBe("wardql_query");
  });

  it("emits a flat object schema tool APIs accept", () => {
    const { inputSchema } = ward.tool(suite.principals.alice);
    expect(inputSchema).toMatchObject({ type: "object", additionalProperties: false, required: ["op", "entity"] });
    expect(inputSchema).not.toHaveProperty("oneOf");
    expect(inputSchema).toMatchObject({ properties: { op: { enum: ["find", "count"] } } });
  });

  it("names entities without fields for a shared tool", () => {
    const tool = describeTool(ward.catalog, { detail: "entities" });
    expect(tool.description).toContain("- orders: Customer orders [find, count]");
    expect(tool.description).toContain("- employees [find, count]");
    expect(tool.description).not.toContain("salary");
    expect(tool.description).not.toContain("relations:");
    expect(tool.description).toContain("{code, message, path}");
  });

  it("accepts name and detail options while keeping the principal's scope", () => {
    const tool = ward.tool(suite.principals.carol, { name: "orders_lookup", detail: "entities" });
    expect(tool.name).toBe("orders_lookup");
    expect(tool.description).toContain("- orders: Customer orders [find]");
    expect(tool.description).not.toContain("fields:");
    expect(tool.description).not.toContain("relations:");
    expect(tool.description).not.toContain("employees");
    expect(JSON.stringify(tool.inputSchema)).toContain('"enum":["orders"]');
  });

  it("says so when nothing is reachable", () => {
    const tool = ward.tool(suite.principals.nobody);
    expect(tool.description).toContain("No data is available");
  });
});

describe("toJSONValue", () => {
  it.each([
    [new Date("2026-01-02T03:04:05.000Z"), "2026-01-02T03:04:05.000Z"],
    [new Date("nope"), null],
    [10n, 10],
    [2n ** 64n, "18446744073709551616"],
    [Number.NaN, null],
    [undefined, null],
    [Symbol("x"), null],
    [[1, new Date(0)], [1, "1970-01-01T00:00:00.000Z"]],
    [{ a: { b: 1n } }, { a: { b: 1 } }],
  ])("%s", (input, expected) => {
    expect(toJSONValue(input)).toEqual(expected);
  });
});

describe("fromZodError", () => {
  it("points at the most relevant union branch", () => {
    const parsed = querySchema.safeParse({ op: "count", entity: "orders", where: { and: [{ field: "x", op: "like", value: 1 }] } });
    expect(parsed.success).toBe(false);
    const error = fromZodError("INVALID_REQUEST", parsed.error!);
    expect(error.path).toEqual(["where", "and", 0, "op"]);
  });
});

describe("spec schemas", () => {
  // Committed schemas must match the Zod source, run `pnpm spec:gen` after changing schemas
  it.each(Object.entries(buildSpecSchemas()))("%s.schema.json is up to date", (name, schema) => {
    const path = join(import.meta.dirname, `../../../spec/schemas/${name}.schema.json`);
    const committed = JSON.parse(readFileSync(path, "utf8"));
    expect(committed).toEqual(schema);
  });
});
