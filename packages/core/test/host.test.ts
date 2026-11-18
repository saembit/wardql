import { describe, expect, it, vi } from "vitest";
import {
  ERROR_CODES, emitAudit, isWithheldCode, readAuditTarget, toAuditCaller, toModelError, unauthenticatedError,
  wardError, type BaseAuditEvent,
} from "../src";
import { principal, query, ward } from "./host-fixtures";

const WITHHELD_CODES = ["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"];
const GENERIC_MESSAGE = "The query could not be executed, this is a server side problem and retrying will not help";

const auditEvent: BaseAuditEvent = {
  caller: toAuditCaller(principal), audit: null, entity: "docs", op: "find", outcome: "ok", durationMs: 1,
};

describe("model error boundaries", () => {
  it.each(ERROR_CODES)("only exposes allowed properties and detail for %s", (code) => {
    const original = { ...wardError(code, "private detail", ["private-path", 1]), secret: "extra detail" };
    const modelError = toModelError(original);
    const isWithheld = WITHHELD_CODES.includes(code);

    expect(isWithheldCode(code)).toBe(isWithheld);
    expect(Object.keys(modelError).sort()).toEqual(["code", "message", "path"]);
    if (code === "UNAUTHENTICATED") {
      expect(modelError).toEqual({ code, message: "Authentication failed", path: [] });
    } else if (isWithheld) {
      expect(modelError).toEqual({ code, message: GENERIC_MESSAGE, path: [] });
    } else {
      expect(modelError).toEqual({ code, message: original.message, path: original.path });
    }
    expect(original.message).toBe("private detail");
    expect(original.path).toEqual(["private-path", 1]);
  });

  it("uses one generic authentication error", () => {
    expect(unauthenticatedError()).toEqual({ code: "UNAUTHENTICATED", message: "Authentication failed", path: [] });
  });
});

describe("audit hooks", () => {
  it("works without hooks", async () => {
    await expect(emitAudit({}, auditEvent)).resolves.toBeUndefined();
  });

  it("awaits the hook before resolving", async () => {
    const onAudit = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 1)));
    const onSettled = vi.fn();
    const completion = emitAudit({ onAudit }, auditEvent).then(onSettled);
    await Promise.resolve();
    expect(onAudit).toHaveBeenCalledWith(auditEvent);
    expect(onSettled).not.toHaveBeenCalled();
    await completion;
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it.each([false, true])("reports hook failure when async is %s", async (isAsync) => {
    const failure = new Error("audit sink failed");
    const onAuditError = vi.fn();
    const onAudit = () => {
      if (isAsync) {
        return Promise.reject(failure);
      }
      throw failure;
    };
    await expect(emitAudit({ onAudit, onAuditError }, auditEvent)).resolves.toBeUndefined();
    expect(onAuditError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("survives both audit hooks failing", async () => {
    const failure = new Error("audit sink failed");
    const onAuditError = vi.fn(() => { throw new Error("logger failed"); });
    await expect(emitAudit({ onAudit: () => { throw failure; }, onAuditError }, auditEvent)).resolves.toBeUndefined();
    expect(onAuditError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("survives a failed hook without an error hook", async () => {
    await expect(emitAudit({ onAudit: () => { throw new Error("sink failed"); } }, auditEvent)).resolves.toBeUndefined();
  });

  it("copies only subject and actor, never claims", () => {
    expect(toAuditCaller(principal)).toEqual({ sub: "user", act: "agent" });
    expect(toAuditCaller({ sub: "human", claims: { secret: "private" } })).toEqual({ sub: "human", act: null });
  });
});

describe("audit targets", () => {
  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "private-table"])("rejects an unknown entity %s", (entity) => {
    expect(readAuditTarget(ward, { entity, op: "count" }, null)).toEqual({ entity: null, op: "count" });
  });

  it.each(["constructor", "__proto__"])("accepts %s only when it is an own catalog key", (entity) => {
    const catalog = { ...ward.catalog, entities: Object.fromEntries([[entity, ward.catalog.entities["docs"]!]]) };
    expect(readAuditTarget({ ...ward, catalog }, { entity, op: "find" }, null)).toEqual({ entity, op: "find" });
  });

  it.each([null, undefined, "docs", 1, []])("ignores non query input %j", (input) => {
    expect(readAuditTarget(ward, input, null)).toEqual({ entity: null, op: null });
  });

  it("keeps only supported operations, independently of the entity", () => {
    expect(readAuditTarget(ward, { entity: "docs", op: "drop", secret: "private" }, null)).toEqual({ entity: "docs", op: null });
    expect(readAuditTarget(ward, query, null)).toEqual({ entity: "docs", op: "find" });
  });

  it("uses the plan without reading untrusted input", () => {
    const [error, plan] = ward.plan(principal, query);
    expect(error).toBeNull();
    const input = { get entity() { throw new Error("input must not be read"); } };
    expect(readAuditTarget(ward, input, plan)).toEqual({ entity: "docs", op: "find" });
  });
});
