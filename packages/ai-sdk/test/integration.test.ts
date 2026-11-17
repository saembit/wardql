import { generateText, stepCountIs } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wardTools, type WardAuditEvent } from "../src";
import { toPrincipal, ward } from "./fixtures";
import { createStorefront, type Storefront } from "./storefront";

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

// A model that issues one tool call, then answers in text once it has the tool result
function scriptModel(toolInput: unknown): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: [
      {
        content: [{ type: "tool-call", toolCallId: "call_1", toolName: "wardql_query", input: JSON.stringify(toolInput) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: USAGE,
        warnings: [],
      },
      {
        content: [{ type: "text", text: "done" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: USAGE,
        warnings: [],
      },
    ],
  });
}

let store: Storefront;

beforeAll(async () => {
  store = await createStorefront();
});

afterAll(async () => {
  await store.client.close();
});

async function runAgent(principalName: string, toolInput: unknown) {
  const events: WardAuditEvent[] = [];
  const model = scriptModel(toolInput);
  const tools = wardTools({
    ward,
    principal: toPrincipal(principalName),
    execute: store.executor.execute,
    onAudit: (event) => {
      events.push(event);
    },
  });

  const result = await generateText({ model, tools, prompt: "List every order", stopWhen: stepCountIs(2) });
  const [toolResult] = result.steps[0]?.toolResults ?? [];
  // What the SDK sent back to the model as the tool result on the second call
  const secondPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt.filter((message) => message.role === "tool"));
  return { result, model, events, output: toolResult?.output as Record<string, any>, secondPrompt };
}

describe("driven by generateText against Postgres", () => {
  it("scopes rows to the principal's tenant, whatever the model asks for", async () => {
    // The model tries to reach across tenants with its own filter
    const crossTenant = { field: "id", op: "in", value: ["o1", "o6", "o7"] };
    const alice = await runAgent("alice", { op: "find", entity: "orders", fields: ["id", "total"], where: crossTenant });
    const bob = await runAgent("bob", { op: "find", entity: "orders", fields: ["id", "total"], where: crossTenant });

    expect(alice.output["rows"]).toEqual([{ id: "o1", total: 10 }]);
    expect(bob.output["rows"].map((row: { id: string }) => row.id).sort()).toEqual(["o6", "o7"]);
    expect(alice.result.text).toBe("done");
    expect(alice.secondPrompt).toContain("o1");
    expect(alice.secondPrompt).not.toContain("o6");
    expect(alice.secondPrompt).not.toContain("t2 secret");
    expect(alice.events[0]).toMatchObject({ toolCallId: "call_1", caller: { sub: "u_alice" }, outcome: "ok", audit: { rule: "orders-staff" } });
  });

  it("counts within the tenant only", async () => {
    const alice = await runAgent("alice", { op: "count", entity: "orders" });
    const bob = await runAgent("bob", { op: "count", entity: "orders" });

    expect(alice.output).toMatchObject({ op: "count", count: 3 });
    expect(bob.output).toMatchObject({ op: "count", count: 2 });
  });

  it("advertises the per principal description and schema to the model", async () => {
    const { model } = await runAgent("carol", { op: "find", entity: "orders", fields: ["id"] });
    const [advertised] = model.doGenerateCalls[0]?.tools ?? [];
    const expected = ward.tool({ claims: {}, ...toPrincipal("carol") });

    expect(advertised).toMatchObject({ type: "function", name: "wardql_query", description: expected.description });
    expect(advertised).toMatchObject({ inputSchema: expected.inputSchema });
  });

  it("hands the model a planner error it can fix, not an SDK validation error", async () => {
    const { output, secondPrompt, result, events } = await runAgent("alice", { op: "find", entity: "orders", fields: ["id", "tenantId"] });

    expect(output).toMatchObject({ error: { code: "UNKNOWN_FIELD", path: ["fields", 1] } });
    expect(secondPrompt).toContain("error-json");
    expect(secondPrompt).toContain("UNKNOWN_FIELD");
    expect(result.steps[0]?.content.some((part) => part.type === "tool-error")).toBe(false);
    expect(events[0]).toMatchObject({ outcome: "UNKNOWN_FIELD", caller: { sub: "u_alice", act: null } });
  });

  it("refuses a denied field for a customer and attributes the attempt", async () => {
    const { output, events } = await runAgent("carol", { op: "find", entity: "orders", fields: ["id", "internalNotes"] });

    expect(output).toMatchObject({ error: { code: "FIELD_FORBIDDEN" } });
    expect(events[0]).toMatchObject({ caller: { sub: "c_carol" }, audit: null, entity: "orders", outcome: "FIELD_FORBIDDEN" });
  });
});
