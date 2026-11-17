import { describe, expect, it } from "vitest";
import { isWardToolFailure } from "../src";
import { FIND_ORDERS, RAW_ORDER_ROWS, createHarness, toPrincipal } from "./fixtures";

describe("a valid call", () => {
  it("returns shaped rows and strips columns the plan never selected", async () => {
    const output = await createHarness().call(FIND_ORDERS);

    expect(isWardToolFailure(output)).toBe(false);
    expect(output).toMatchObject({
      op: "find",
      rows: [
        { id: "o1", status: "open", total: 10 },
        { id: "o2", status: "paid", total: 25 },
      ],
    });
    expect(JSON.stringify(output)).not.toContain("tenantId");
    expect(JSON.stringify(output)).not.toContain("do not show");
  });

  it("returns a count", async () => {
    const output = await createHarness().call({ op: "count", entity: "orders" });
    expect(output).toMatchObject({ op: "count", count: RAW_ORDER_ROWS.length, suppressed: false });
  });

  it("hands the executor a plan scoped to the principal's tenant", async () => {
    const plans: unknown[] = [];
    const harness = createHarness({
      principal: toPrincipal("bob"),
      execute: async (plan) => {
        plans.push(plan);
        return [null, { rows: [] }];
      },
    });
    await harness.call({ ...FIND_ORDERS, where: { field: "status", op: "eq", value: "open" } });

    expect(plans[0]).toMatchObject({
      where: { and: [{ field: "tenantId", op: "eq", value: "t2" }, { field: "status", op: "eq", value: "open" }] },
    });
  });

  it("plans for the host's principal, ignoring identity in the input", async () => {
    const harness = createHarness({ principal: toPrincipal("carol") });
    const output = await harness.call({ ...FIND_ORDERS, sub: "u_alice", principal: toPrincipal("alice") });

    expect(output).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(harness.events[0]).toMatchObject({ caller: { sub: "c_carol", act: null }, audit: null });
  });
});

describe("query errors the model can fix", () => {
  it("answers FORBIDDEN for a principal no rule allows", async () => {
    const harness = createHarness({ principal: toPrincipal("nobody") });
    const output = await harness.call(FIND_ORDERS);

    expect(isWardToolFailure(output)).toBe(true);
    expect(output).toMatchObject({ error: { code: "FORBIDDEN", path: expect.any(Array) } });
    expect(harness.errors).toEqual([]);
  });

  it("passes a malformed query error through with its code, message, and path", async () => {
    const output = await createHarness().call({ ...FIND_ORDERS, where: { field: "total", op: "between", value: 1 } });

    expect(output).toMatchObject({ error: { code: "INVALID_REQUEST", message: expect.any(String) } });
    expect(output).toMatchObject({ error: { path: expect.arrayContaining(["where"]) } });
  });

  it("points at the unknown field", async () => {
    const output = await createHarness().call({ ...FIND_ORDERS, fields: ["id", "nope"] });
    expect(output).toMatchObject({ error: { code: "UNKNOWN_FIELD", path: ["fields", 1] } });
  });

  it("refuses a field the rule denies", async () => {
    const output = await createHarness().call({ ...FIND_ORDERS, fields: ["id", "internalNotes"] });
    expect(output).toMatchObject({ error: { code: "FIELD_FORBIDDEN", path: ["fields", 1] } });
  });

  it("answers UNKNOWN_ENTITY for an entity outside the catalog", async () => {
    const output = await createHarness().call({ ...FIND_ORDERS, entity: "invoices" });
    expect(output).toMatchObject({ error: { code: "UNKNOWN_ENTITY" } });
  });

  it.each([null, "select * from orders", 42, []])("refuses non object input %j without throwing", async (input) => {
    const harness = createHarness();
    const output = await harness.call(input);

    expect(output).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(harness.events[0]).toMatchObject({ entity: null, op: null, outcome: "INVALID_REQUEST" });
  });

  it("never runs the executor for a refused query", async () => {
    let callCount = 0;
    const harness = createHarness({
      principal: toPrincipal("nobody"),
      execute: async () => {
        callCount += 1;
        return [null, { rows: [] }];
      },
    });
    await harness.call(FIND_ORDERS);
    expect(callCount).toBe(0);
  });
});
