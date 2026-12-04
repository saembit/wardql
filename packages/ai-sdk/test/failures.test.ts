import { fail, ok, wardError, type WardError } from "@wardql/core";
import { describe, expect, it } from "vitest";
import { FIND_ORDERS, createHarness, ward } from "./fixtures";

const SECRET_DETAIL = 'syntax error near "select secret_column from orders where tenant_id = $1"';
const GENERIC = /server side problem/;

function expectNoLeak(output: unknown): void {
  const text = JSON.stringify(output);
  expect(text).not.toContain("secret_column");
  expect(text).not.toContain("tenant_id");
  expect(text).not.toContain("columns.orders");
}

describe("adapter and host failures", () => {
  it("normalizes returned authentication detail before the model sees it", async () => {
    const detail = wardError("UNAUTHENTICATED", SECRET_DETAIL, ["columns.orders"]);
    const harness = createHarness({ ward: { ...ward, plan: () => fail(detail) } });
    const output = await harness.call(FIND_ORDERS);
    expect(output).toEqual({ error: { code: "UNAUTHENTICATED", message: "Authentication failed", path: [] } });
    expectNoLeak(output);
    expect(await harness.tool.toModelOutput?.({ toolCallId: "call_1", input: FIND_ORDERS, output })).toEqual({
      type: "error-json",
      value: output,
    });
  });

  it("strips extra properties from query errors", async () => {
    const detail = { ...wardError("TYPE_MISMATCH", "Expected a number", ["where", "value"]), secret: SECRET_DETAIL };
    const output = await createHarness({ ward: { ...ward, plan: () => fail(detail) } }).call(FIND_ORDERS);
    expect(output).toEqual({ error: { code: detail.code, message: detail.message, path: detail.path } });
    expectNoLeak(output);
  });

  it.each(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"] as const)("withholds the detail of a returned %s", async (code) => {
    const real = wardError(code, SECRET_DETAIL, ["columns.orders"]);
    const harness = createHarness({ execute: async () => fail(real) });
    const output = await harness.call(FIND_ORDERS);

    expect(output).toEqual({ error: { code, message: expect.stringMatching(GENERIC), path: [] } });
    expectNoLeak(output);
    expect(harness.errors).toEqual([{ error: real, stage: "execute" }]);
    expect(harness.events[0]).toMatchObject({ outcome: code, error: real, audit: { rule: "orders-staff" } });
  });

  it("withholds the detail of rows the adapter got wrong", async () => {
    const harness = createHarness({ execute: async () => ok({ rows: "secret_column is not an array" }) });
    const output = await harness.call(FIND_ORDERS);

    expect(output).toMatchObject({ error: { code: "INVALID_RESULT", message: expect.stringMatching(GENERIC), path: [] } });
    expectNoLeak(output);
    expect(harness.errors).toHaveLength(1);
    expect(harness.errors[0]).toMatchObject({ stage: "shape", error: { code: "INVALID_RESULT" } });
    expect(harness.events[0]).toMatchObject({ outcome: "INVALID_RESULT", error: { code: "INVALID_RESULT" } });
  });

  it("turns a thrown executor into a generic EXECUTION_FAILED", async () => {
    const thrown = new Error(SECRET_DETAIL);
    const harness = createHarness({
      execute: async () => {
        throw thrown;
      },
    });
    const output = await harness.call(FIND_ORDERS);

    expect(output).toMatchObject({ error: { code: "EXECUTION_FAILED", message: expect.stringMatching(GENERIC) } });
    expectNoLeak(output);
    expect(harness.errors).toEqual([{ error: thrown, stage: "execute" }]);
    expectNoLeak(harness.events[0]);
  });

  it("survives a ward that throws", async () => {
    const thrown = new Error(SECRET_DETAIL);
    const brokenWard = {
      ...ward,
      plan: () => {
        throw thrown;
      },
    };
    const broken = createHarness({ ward: brokenWard });
    const output = await broken.call(FIND_ORDERS);

    expect(output).toMatchObject({ error: { code: "EXECUTION_FAILED" } });
    expectNoLeak(output);
    expect(broken.errors).toEqual([{ error: thrown, stage: "internal" }]);
    expect(broken.events[0]).toMatchObject({ outcome: "EXECUTION_FAILED", audit: null, caller: { sub: "u_alice" } });
  });

  it("survives an onError hook that throws", async () => {
    const harness = createHarness({
      execute: async () => fail(wardError("EXECUTION_FAILED", SECRET_DETAIL)),
      onError: () => {
        throw new Error("logger is down");
      },
    });
    const output = await harness.call(FIND_ORDERS);
    expect(output).toMatchObject({ error: { code: "EXECUTION_FAILED" } });
  });

  it("does not report query errors to onError", async () => {
    const harness = createHarness();
    await harness.call({ ...FIND_ORDERS, fields: ["nope"] });
    expect(harness.errors).toEqual([]);
    expect(harness.events[0]).not.toHaveProperty("error");
  });

  it("withholds a query error code returned by the executor and audits the original", async () => {
    const odd: WardError = wardError("TYPE_MISMATCH", "total must be a number", ["where", "value"]);
    const harness = createHarness({ execute: async () => fail(odd) });
    const output = await harness.call(FIND_ORDERS);
    expect(output).toEqual({ error: { code: "EXECUTION_FAILED", message: expect.stringMatching(GENERIC), path: [] } });
    expect(harness.errors).toEqual([{ error: odd, stage: "execute" }]);
    expect(harness.events[0]).toMatchObject({ outcome: "EXECUTION_FAILED", error: odd, audit: { rule: "orders-staff" } });
  });
});
