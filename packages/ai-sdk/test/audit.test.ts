import { describe, expect, it } from "vitest";
import { FIND_ORDERS, callTool, createHarness, toPrincipal } from "./fixtures";

describe("audit events", () => {
  it("records who asked and which rule allowed it, without rows", async () => {
    const harness = createHarness({ principal: toPrincipal("aliceBot") });
    await callTool(harness.tool, FIND_ORDERS, "call_42");

    const [event] = harness.events;
    expect(event).toMatchObject({
      toolCallId: "call_42",
      caller: { sub: "u_alice", act: "support_bot" },
      audit: { sub: "u_alice", act: "support_bot", rule: "orders-staff" },
      entity: "orders",
      op: "find",
      outcome: "ok",
    });
    expect(event?.durationMs).toBeGreaterThanOrEqual(0);
    expect(event).not.toHaveProperty("error");
    expect(JSON.stringify(event)).not.toContain("o1");
  });

  it("attributes a refused query to the caller and the acting agent", async () => {
    const harness = createHarness({ principal: { ...toPrincipal("nobody"), act: "support_bot" } });
    await harness.call(FIND_ORDERS);

    expect(harness.events).toHaveLength(1);
    expect(harness.events[0]).toMatchObject({
      caller: { sub: "u_nobody", act: "support_bot" },
      audit: null,
      entity: "orders",
      op: "find",
      outcome: "FORBIDDEN",
    });
  });

  it("only keeps entity names from the catalog when no plan was made", async () => {
    const harness = createHarness();
    await harness.call({ op: "drop", entity: "t2 secret table" });
    await harness.call({ op: "count", entity: "constructor" });

    expect(harness.events[0]).toMatchObject({ entity: null, op: null, outcome: "INVALID_REQUEST" });
    expect(harness.events[1]).toMatchObject({ entity: null, op: "count", outcome: "UNKNOWN_ENTITY" });
  });

  it("never records query values", async () => {
    const harness = createHarness();
    await harness.call({ ...FIND_ORDERS, where: { field: "status", op: "eq", value: "a-secret-value" } });
    expect(JSON.stringify(harness.events)).not.toContain("a-secret-value");
  });

  it("omits the tool call id when the caller gave none", async () => {
    const harness = createHarness();
    await (harness.tool.execute as (input: unknown) => Promise<unknown>)(FIND_ORDERS);
    expect(harness.events[0]).not.toHaveProperty("toolCallId");
  });

  it("awaits an async audit hook before answering", async () => {
    const order: string[] = [];
    const harness = createHarness({
      onAudit: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("audit");
      },
    });
    await harness.call(FIND_ORDERS);
    order.push("answered");
    expect(order).toEqual(["audit", "answered"]);
  });

  it("answers even when the audit hook throws, and reports it", async () => {
    const auditErrors: unknown[] = [];
    const failure = new Error("audit sink is down");
    const harness = createHarness({
      onAudit: () => {
        throw failure;
      },
      onAuditError: (error) => {
        auditErrors.push(error);
      },
    });

    expect(await harness.call(FIND_ORDERS)).toMatchObject({ op: "find" });
    expect(auditErrors).toEqual([failure]);
  });

  it("answers even when both audit hooks throw", async () => {
    const harness = createHarness({
      onAudit: async () => {
        throw new Error("audit sink is down");
      },
      onAuditError: () => {
        throw new Error("so is the fallback");
      },
    });
    expect(await harness.call(FIND_ORDERS)).toMatchObject({ op: "find" });
  });

  it("works with no hooks at all", async () => {
    const harness = createHarness({ onAudit: undefined, onError: undefined });
    expect(await harness.call(FIND_ORDERS)).toMatchObject({ op: "find" });
    expect(await harness.call({ ...FIND_ORDERS, fields: ["nope"] })).toMatchObject({ error: { code: "UNKNOWN_FIELD" } });
  });
});
