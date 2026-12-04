import { describe, expect, it, vi } from "vitest";
import { fail, ok, runPipeline, toModelError, wardError, type PipelineOptions, type Result, type WardError } from "../src";
import { pipelineOptions, principal, query, ward } from "./host-fixtures";

const SECRET = "select secret_column where tenant_id = 'private'";

describe("verified principal pipeline", () => {
  it("executes the scoped plan and shapes away unselected fields", async () => {
    const execute = vi.fn(pipelineOptions.execute);
    const state = await runPipeline({ ...pipelineOptions, execute }, query);
    expect(state.plan).toMatchObject({ where: { field: "tenantId", op: "eq", value: "tenant-secret" } });
    expect(execute).toHaveBeenCalledExactlyOnceWith(state.plan);
    expect(state.result).toEqual(ok({ op: "find", rows: [{ id: "doc" }], notices: [] }));
  });

  it("shapes counts too", async () => {
    const state = await runPipeline({ ...pipelineOptions, execute: async () => ok({ count: 7 }) }, { op: "count", entity: "docs" });
    expect(state.result).toEqual(ok({ op: "count", count: 7, suppressed: false, notices: [] }));
  });

  it("does not execute or shape a refused query", async () => {
    const execute = vi.fn(pipelineOptions.execute);
    const shape = vi.fn(ward.shape);
    const onError = vi.fn();
    const state = await runPipeline({ ...pipelineOptions, ward: { ...ward, shape }, execute, onError }, { ...query, fields: ["secret"] });
    expect(state.plan).toBeNull();
    expect(state.result[0]?.code).toBe("UNKNOWN_FIELD");
    expect(execute).not.toHaveBeenCalled();
    expect(shape).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"] as const)("reports returned %s exactly once without shaping", async (code) => {
    const real = wardError(code, SECRET, ["secret_column"]);
    const onError = vi.fn();
    const shape = vi.fn(ward.shape);
    const state = await runPipeline({ ...pipelineOptions, ward: { ...ward, shape }, execute: async () => fail(real), onError }, query);
    expect(state.plan).not.toBeNull();
    expect(state.result).toEqual(fail(real));
    expect(state.withheldError).toBeUndefined();
    expect(onError).toHaveBeenCalledExactlyOnceWith(real, "execute");
    expect(shape).not.toHaveBeenCalled();
    expect(JSON.stringify(toModelError(real))).not.toContain("secret_column");
  });

  it("reports withheld shaping failures", async () => {
    const onError = vi.fn();
    const state = await runPipeline({ ...pipelineOptions, execute: async () => ok({ rows: SECRET }), onError }, query);
    expect(state.result[0]?.code).toBe("INVALID_RESULT");
    expect(onError).toHaveBeenCalledExactlyOnceWith(state.result[0], "shape");
    expect(state.plan).not.toBeNull();
  });

  it("reports a withheld planning failure as internal", async () => {
    const real = wardError("EXECUTION_FAILED", SECRET);
    const onError = vi.fn();
    const execute = vi.fn(pipelineOptions.execute);
    const state = await runPipeline({ ...pipelineOptions, ward: { ...ward, plan: () => fail(real) }, execute, onError }, query);
    expect(state.result).toEqual(fail(real));
    expect(state.plan).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(real, "internal");
  });

  it.each(["TYPE_MISMATCH", "FORBIDDEN", "UNAUTHENTICATED", "INVALID_REQUEST", "DB_ERROR"])(
    "withholds a returned %s, since an executor error is never a planner error",
    async (code) => {
      const real = { code, message: SECRET, path: ["where", "value"] } as unknown as WardError;
      const onError = vi.fn();
      const state = await runPipeline({ ...pipelineOptions, execute: async () => fail(real), onError }, query);
      expect(state.result[0]?.code).toBe("EXECUTION_FAILED");
      expect(JSON.stringify(state.result)).not.toContain("secret_column");
      expect(state.withheldError).toBe(real);
      expect(onError).toHaveBeenCalledExactlyOnceWith(real, "execute");
      expect(toModelError(state.result[0]!)).toEqual({ code: "EXECUTION_FAILED", message: expect.any(String), path: [] });
    },
  );

  it.each(["boom", 42, ["EXECUTION_FAILED"]])("withholds a returned error that is not an error object: %j", async (real) => {
    const onError = vi.fn();
    const execute = async () => [real, null] as unknown as Result<unknown>;
    const state = await runPipeline({ ...pipelineOptions, execute, onError }, query);
    expect(state.result[0]?.code).toBe("EXECUTION_FAILED");
    expect(onError).toHaveBeenCalledOnce();
  });

  it.each([false, true])("contains an executor exception when async is %s", async (isAsync) => {
    const failure = new Error(SECRET);
    const onError = vi.fn();
    const execute = (): Promise<Result<unknown>> => {
      if (isAsync) {
        return Promise.reject(failure);
      }
      throw failure;
    };
    const state = await runPipeline({ ...pipelineOptions, execute, onError }, query);
    expect(state.result[0]?.code).toBe("EXECUTION_FAILED");
    expect(state.plan).not.toBeNull();
    expect(JSON.stringify(state.result)).not.toContain(SECRET);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure, "execute");
  });

  it.each(["plan", "shape"] as const)("contains unexpected %s exceptions", async (method) => {
    const failure = new Error(SECRET);
    const onError = vi.fn();
    const brokenWard = { ...ward, [method]: () => { throw failure; } };
    const state = await runPipeline({ ...pipelineOptions, ward: brokenWard, onError }, query);
    expect(state).toMatchObject({ plan: null, isUnexpectedFailure: true, result: [{ code: "EXECUTION_FAILED" }, null] });
    expect(JSON.stringify(state.result)).not.toContain(SECRET);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure, "internal");
  });

  it.each(["plan", "execute", "shape"] as const)("survives malformed %s results", async (method) => {
    const onError = vi.fn();
    const options: PipelineOptions = method === "execute"
      ? { ...pipelineOptions, execute: async () => undefined as never, onError }
      : { ...pipelineOptions, ward: { ...ward, [method]: () => undefined as never }, onError };
    const state = await runPipeline(options, query);
    expect(state.result[0]?.code).toBe("EXECUTION_FAILED");
    expect(onError).toHaveBeenCalledOnce();
  });

  it.each(["execute", "shape", "internal"] as const)("survives onError throwing at %s", async (stage) => {
    const failure = wardError("EXECUTION_FAILED", SECRET);
    const onError = vi.fn(() => { throw new Error("logger failed"); });
    const options: PipelineOptions = {
      ...pipelineOptions,
      ward: stage === "internal" ? { ...ward, plan: () => { throw new Error(SECRET); } } : ward,
      execute: async () => stage === "shape" ? ok({ rows: SECRET }) : fail(failure),
      onError,
    };
    await expect(runPipeline(options, query)).resolves.toMatchObject({ result: [expect.objectContaining({ code: expect.any(String) }), null] });
    expect(onError).toHaveBeenCalledOnce();
  });

  it("does not throw when the error hook property itself throws", async () => {
    const options = {
      ...pipelineOptions,
      principal,
      execute: async () => { throw new Error(SECRET); },
      get onError(): never { throw new Error("logger getter failed"); },
    };
    await expect(runPipeline(options, query)).resolves.toMatchObject({ result: [{ code: "EXECUTION_FAILED" }, null] });
  });
});
