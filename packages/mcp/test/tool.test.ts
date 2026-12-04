import { fail, ok, wardError } from "@wardql/core";
import { afterEach, describe, expect, it } from "vitest";
import { FIND_ORDERS, RAW_ORDER_ROWS, createHarness, toPrincipal, ward, type Harness } from "./fixtures";

let harness: Harness;

afterEach(async () => {
  await harness.close();
});

describe("a valid call", () => {
  it("returns shaped rows and strips columns the plan never selected", async () => {
    harness = await createHarness();
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(false);
    expect(outcome.body).toMatchObject({
      op: "find",
      rows: [
        { id: "o1", status: "open", total: 10 },
        { id: "o2", status: "paid", total: 25 },
      ],
    });
    expect(outcome.text).not.toContain("tenantId");
    expect(outcome.text).not.toContain("do not show");
  });

  it("returns a count", async () => {
    harness = await createHarness();
    const outcome = await harness.call({ op: "count", entity: "orders" });
    expect(outcome.body).toMatchObject({ op: "count", count: RAW_ORDER_ROWS.length, suppressed: false });
  });

  it("audits who asked and which rule allowed it, without rows", async () => {
    harness = await createHarness({ resolvePrincipal: async () => ok(toPrincipal("aliceBot")) });
    await harness.call(FIND_ORDERS);

    const [event] = harness.events;
    expect(event).toMatchObject({
      audit: { sub: "u_alice", act: "support_bot", rule: "orders-staff" },
      entity: "orders",
      op: "find",
      outcome: "ok",
    });
    expect(event?.requestId).toBeDefined();
    expect(event?.durationMs).toBeGreaterThanOrEqual(0);
    expect(event).not.toHaveProperty("error");
    expect(JSON.stringify(event)).not.toContain("o1");
  });

  it("plans for the resolved principal, ignoring identity in the arguments", async () => {
    harness = await createHarness({ resolvePrincipal: async () => ok(toPrincipal("carol")) });
    const outcome = await harness.call({ ...FIND_ORDERS, sub: "u_alice", principal: toPrincipal("alice") });
    expect(outcome.body).toMatchObject({ code: "INVALID_REQUEST" });
    expect(harness.events[0]).toMatchObject({ audit: null, outcome: "INVALID_REQUEST" });
  });
});

describe("query errors the model can fix", () => {
  it("answers FORBIDDEN for a principal no rule allows", async () => {
    harness = await createHarness({ resolvePrincipal: async () => ok(toPrincipal("nobody")) });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(true);
    expect(outcome.body).toMatchObject({ code: "FORBIDDEN" });
    expect(harness.events[0]).toMatchObject({ audit: null, entity: "orders", op: "find", outcome: "FORBIDDEN" });
  });

  it("attributes a refused query to the verified caller", async () => {
    const carol = toPrincipal("carol");
    harness = await createHarness({ resolvePrincipal: async () => ok(carol) });
    await harness.call({ op: "find", entity: "orders", fields: ["id", "customerId"] });

    expect(harness.events[0]).toMatchObject({
      caller: { sub: carol.sub, act: carol.act ?? null },
      audit: null,
      outcome: "FIELD_FORBIDDEN",
    });
  });

  it("passes a malformed query error through with its code and path", async () => {
    harness = await createHarness();
    const outcome = await harness.call({ ...FIND_ORDERS, where: { field: "total", op: "between", value: 1 } });

    expect(outcome.isError).toBe(true);
    expect(outcome.body["code"]).toBe("INVALID_REQUEST");
    expect(outcome.body["path"]).toEqual(expect.arrayContaining(["where"]));
    expect(typeof outcome.body["message"]).toBe("string");
  });

  it("points at the unknown field", async () => {
    harness = await createHarness();
    const outcome = await harness.call({ ...FIND_ORDERS, fields: ["id", "tenantId"] });
    expect(outcome.body).toMatchObject({ code: "UNKNOWN_FIELD", path: ["fields", 1] });
  });

  it("keeps unknown entity names out of the audit event", async () => {
    harness = await createHarness();
    const outcome = await harness.call({ op: "drop", entity: "constructor", fields: ["id"] });
    expect(outcome.isError).toBe(true);
    expect(harness.events[0]).toMatchObject({ entity: null, op: null });
  });
});

describe("host and adapter failures", () => {
  it.each(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"] as const)("reports returned %s to onError without exposing detail", async (code) => {
    const detail = wardError(code, "select secret_column from private_table", ["private_column"]);
    const reported: unknown[] = [];
    harness = await createHarness({
      execute: async () => fail(detail),
      onError: (error, stage) => reported.push([error, stage]),
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(reported).toEqual([[detail, "execute"]]);
    expect(outcome.body).toEqual({ code, message: expect.stringMatching(/server side problem/), path: [] });
    expect(outcome.text).not.toContain("secret_column");
    expect(outcome.text).not.toContain("private_column");
    expect(harness.events[0]?.error).toEqual(detail);
  });

  it("reports shaping errors using the existing internal stage", async () => {
    const reported: unknown[] = [];
    harness = await createHarness({
      execute: async () => ok({ rows: "secret_column" }),
      onError: (error, stage) => reported.push([error, stage]),
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(reported).toEqual([[harness.events[0]?.error, "internal"]]);
    expect(outcome.body).toMatchObject({ code: "INVALID_RESULT", path: [] });
    expect(outcome.text).not.toContain("secret_column");
  });

  it("still names the verified caller on an internal exception and withholds its detail", async () => {
    const failure = new Error("secret_column");
    const reported: unknown[] = [];
    harness = await createHarness({
      ward: { ...ward, plan: () => { throw failure; } },
      onError: (error, stage) => reported.push([error, stage]),
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(reported).toEqual([[failure, "internal"]]);
    expect(harness.events[0]).toMatchObject({ caller: { sub: expect.any(String) }, audit: null, error: { message: "The tool handler hit an unexpected exception" } });
    expect(outcome.body).toMatchObject({ code: "EXECUTION_FAILED", path: [] });
    expect(outcome.text).not.toContain("secret_column");
  });

  it("answers safely when onError throws for a returned failure", async () => {
    harness = await createHarness({
      execute: async () => fail(wardError("EXECUTION_FAILED", "secret_column")),
      onError: () => { throw new Error("logger failed"); },
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.body).toMatchObject({ code: "EXECUTION_FAILED", path: [] });
    expect(outcome.text).not.toContain("secret_column");
  });

  it("strips extra error properties before serializing", async () => {
    const detail = { ...wardError("TYPE_MISMATCH", "Expected a number", ["where", "value"]), secret: "private" };
    harness = await createHarness({ ward: { ...ward, plan: () => fail(detail) } });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.body).toEqual({ code: detail.code, message: detail.message, path: detail.path });
    expect(outcome.text).not.toContain("private");
  });

  it("withholds a query error code returned by the executor and audits the original", async () => {
    const detail = wardError("TYPE_MISMATCH", "pg: invalid input for salary=123456", ["where", "value"]);
    const errors: { error: unknown; stage: string }[] = [];
    harness = await createHarness({ execute: async () => fail(detail), onError: (error, stage) => errors.push({ error, stage }) });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(true);
    expect(Object.keys(outcome.body as object).sort()).toEqual(["code", "message", "path"]);
    expect(outcome.body).toMatchObject({ code: "EXECUTION_FAILED", path: [] });
    expect(outcome.text).not.toContain("salary");
    expect(errors).toEqual([{ error: detail, stage: "execute" }]);
    expect(harness.events[0]).toMatchObject({ outcome: "EXECUTION_FAILED", error: detail, audit: { rule: "orders-staff" } });
  });

  it("gives the model a generic message and the audit hook the detail", async () => {
    const detail = wardError("EXECUTION_FAILED", "Database query failed (SQLSTATE 42P01)");
    harness = await createHarness({ execute: async () => fail(detail) });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(true);
    expect(outcome.body).toMatchObject({ code: "EXECUTION_FAILED", path: [] });
    expect(outcome.text).not.toContain("42P01");
    expect(harness.events[0]).toMatchObject({
      audit: { sub: "u_alice", rule: "orders-staff" },
      outcome: "EXECUTION_FAILED",
      error: detail,
    });
  });

  it("withholds ADAPTER_MISCONFIGURED detail too", async () => {
    const detail = wardError("ADAPTER_MISCONFIGURED", "No Drizzle table is mapped for entity `orders`", ["entity"]);
    harness = await createHarness({ execute: async () => fail(detail) });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.body).toMatchObject({ code: "ADAPTER_MISCONFIGURED", path: [] });
    expect(outcome.text).not.toContain("Drizzle");
    expect(harness.events[0]?.error).toEqual(detail);
  });

  it("withholds the detail when the adapter output is malformed", async () => {
    harness = await createHarness({ execute: async () => ok({ rows: "nope" }) });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.isError).toBe(true);
    expect(outcome.body).toMatchObject({ code: "INVALID_RESULT", path: [] });
    expect(harness.events[0]?.error?.code).toBe("INVALID_RESULT");
  });

  it("turns a throwing executor into a generic error", async () => {
    const seen: unknown[] = [];
    harness = await createHarness({
      execute: async () => {
        throw new Error("select * from orders where secret = 'hunter2'");
      },
      onError: (error, stage) => seen.push([stage, error]),
    });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(true);
    expect(outcome.body).toMatchObject({ code: "EXECUTION_FAILED" });
    expect(outcome.text).not.toContain("hunter2");
    expect(JSON.stringify(harness.events)).not.toContain("hunter2");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject(["execute", expect.any(Error)]);
  });
});

describe("authentication", () => {
  it("answers a generic UNAUTHENTICATED when the principal cannot be resolved", async () => {
    const reason = wardError("UNAUTHENTICATED", "token expired for u_alice at 1700000000");
    harness = await createHarness({ resolvePrincipal: async () => fail(reason) });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(true);
    expect(outcome.body).toEqual({ code: "UNAUTHENTICATED", message: "Authentication failed", path: [] });
    expect(harness.events[0]).toMatchObject({ caller: null, audit: null, outcome: "UNAUTHENTICATED" });
    expect(JSON.stringify(harness.events)).not.toContain("u_alice");
  });

  it("fails closed when resolvePrincipal throws", async () => {
    harness = await createHarness({
      resolvePrincipal: async () => {
        throw new Error("session store down");
      },
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.body).toEqual({ code: "UNAUTHENTICATED", message: "Authentication failed", path: [] });
  });

  it("fails closed when resolvePrincipal returns garbage", async () => {
    harness = await createHarness({ resolvePrincipal: async () => undefined as never });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.isError).toBe(true);
    expect(outcome.body).toMatchObject({ code: "UNAUTHENTICATED" });
  });
});

describe("audit hook failures", () => {
  it("does not break the call when onAudit throws", async () => {
    const reported: unknown[] = [];
    harness = await createHarness({
      onAudit: () => {
        throw new Error("audit sink down");
      },
      onAuditError: (error) => reported.push(error),
    });
    const outcome = await harness.call(FIND_ORDERS);

    expect(outcome.isError).toBe(false);
    expect(outcome.body).toMatchObject({ op: "find" });
    expect(reported).toHaveLength(1);
  });

  it("does not break the call when onAudit rejects and onAuditError throws", async () => {
    harness = await createHarness({
      onAudit: async () => {
        throw new Error("audit sink down");
      },
      onAuditError: () => {
        throw new Error("logger down");
      },
    });
    const outcome = await harness.call(FIND_ORDERS);
    expect(outcome.isError).toBe(false);
  });
});
