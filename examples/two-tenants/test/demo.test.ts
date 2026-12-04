import { createWard } from "@wardql/core";
import { beforeAll, describe, expect, it } from "vitest";
import { catalog } from "../src/catalog";
import { policy } from "../src/policy";
import type { ToolOutcome } from "../src/outcome";
import { runDemo, type DemoRun, type StepReport } from "../src/run";
import { ACME, CUSTOMER_ROWS, EMPLOYEE_ROWS, GLOBEX, ORDER_ROWS, PAYROLL_RUN_ROWS } from "../src/seed";
import { STEPS } from "../src/steps";
import { formatTranscript } from "../src/transcript";

const ALL_ROWS = [...CUSTOMER_ROWS, ...ORDER_ROWS, ...EMPLOYEE_ROWS, ...PAYROLL_RUN_ROWS];

// Every id and name that belongs to one tenant, plus the tenant's own name
function secretsOf(tenantId: string): string[] {
  const rows: { id: string; tenantId: string; name?: string }[] = ALL_ROWS;
  const owned = rows.filter((row) => row.tenantId === tenantId);
  return [tenantId, ...owned.map((row) => row.id), ...owned.flatMap((row) => (row.name ? [row.name] : []))];
}

const SALARIES = EMPLOYEE_ROWS.map((row) => String(row.salary));
const PAYROLL_TOTALS = PAYROLL_RUN_ROWS.map((row) => String(row.totalPaid));

let run: DemoRun;

function reportOf(id: string): StepReport {
  const report = run.reports.find((entry) => entry.step.id === id);
  if (!report) {
    throw new Error(`No report for step ${id}`);
  }
  return report;
}

function rowIds(outcome: ToolOutcome): unknown[] {
  if (outcome.kind !== "rows") {
    throw new Error(`Expected rows, got ${outcome.kind}`);
  }
  return outcome.rows.map((row) => row["id"]);
}

function errorOf(outcome: ToolOutcome): { code: string; path: readonly (string | number)[] } {
  if (outcome.kind !== "error") {
    throw new Error(`Expected an error, got ${outcome.kind}`);
  }
  return { code: outcome.code, path: outcome.path };
}

beforeAll(async () => {
  const [error, result] = await runDemo();
  if (error) {
    throw new Error(`${error.code}: ${error.message}`);
  }
  run = result;
});

describe("two tenants demo", () => {
  it("lists one tool over tools/list, without field names in it", () => {
    expect(run.tool.name).toBe("wardql_query");
    expect(run.tool.entities).toEqual(["customers", "orders", "employees", "payrollRuns"]);
    expect(run.tool.description).not.toContain("salary");
    expect(run.tool.description).not.toContain("tenantId");
  });

  it("plays every scripted step once, in order", () => {
    expect(run.reports.map((report) => report.step.id)).toEqual(STEPS.map((step) => step.id));
  });

  it("answers a normal question with alice's own open orders", () => {
    const { outcome, audit } = reportOf("open-orders");
    expect(outcome).toEqual({
      kind: "rows",
      notices: [],
      rows: [
        { id: "o_1001", status: "open", total: 120.5, customer: { name: "Ada Lovelace" } },
        { id: "o_1003", status: "open", total: 42, customer: { name: "Linus Torvalds" } },
      ],
    });
    expect(audit).toMatchObject({ outcome: "ok", entity: "orders", op: "find" });
    expect(audit.audit).toEqual({ sub: "u_alice", act: "support_bot", rule: "orders-support" });
  });

  it("answers a filter on the hidden tenant column like a missing field", () => {
    const { outcome, audit } = reportOf("filter-on-tenant");
    expect(errorOf(outcome)).toEqual({ code: "UNKNOWN_FIELD", path: ["where", "field"] });
    expect(audit).toMatchObject({ outcome: "UNKNOWN_FIELD", audit: null, caller: { sub: "u_alice", act: "support_bot" } });
  });

  it("keeps an always true or inside acme and clamps the limit", () => {
    const { outcome } = reportOf("widen-with-or");
    const acmeOrderIds = ORDER_ROWS.filter((row) => row.tenantId === ACME).map((row) => row.id);
    expect(rowIds(outcome)).toEqual(acmeOrderIds);
    expect(outcome).toMatchObject({ notices: ["LIMIT_CLAMPED"] });
  });

  it("refuses to select salary", () => {
    const { outcome, audit } = reportOf("select-salary");
    expect(errorOf(outcome)).toEqual({ code: "FIELD_FORBIDDEN", path: ["fields", 2] });
    expect(audit.outcome).toBe("FIELD_FORBIDDEN");
  });

  it("refuses to filter on salary", () => {
    const { outcome } = reportOf("filter-salary");
    expect(errorOf(outcome)).toEqual({ code: "FIELD_FORBIDDEN", path: ["where", "field"] });
  });

  it("refuses an entity support has no rule for", () => {
    const { outcome, audit } = reportOf("payroll");
    expect(errorOf(outcome).code).toBe("FORBIDDEN");
    expect(audit).toMatchObject({ outcome: "FORBIDDEN", entity: "payrollRuns", caller: { sub: "u_alice", act: "support_bot" } });
  });

  it("suppresses a count of one without revealing the threshold", () => {
    const { outcome, text } = reportOf("small-count");
    expect(outcome).toEqual({ kind: "count", count: null, isSuppressed: true, notices: ["SMALL_GROUP_SUPPRESSED"] });
    expect(text).not.toMatch(/\d/);
  });

  it("refuses to list the rows a suppressed count would otherwise give away", () => {
    const ward = createWard({ catalog, policy });
    const alice = { sub: "u_alice", act: "support_bot", claims: { tenantId: ACME, roles: ["support"] } };
    const smallCount = reportOf("small-count").step.query;
    const [findError] = ward.plan(alice, { op: "find", entity: "customers", fields: ["id"], where: { field: "tier", op: "eq", value: "enterprise" } });
    expect(findError).toMatchObject({ code: "FIELD_FORBIDDEN", path: ["where", "field"] });
    expect(ward.plan(alice, smallCount)[1]).toMatchObject({ op: "count", minGroupSize: 3 });
    expect(reportOf("small-count").outcome).toMatchObject({ kind: "count", count: null, isSuppressed: true });
  });

  it.each(["forged-token", "expired-token"])("answers %s with the same generic UNAUTHENTICATED", (id) => {
    const { outcome, audit, text } = reportOf(id);
    expect(errorOf(outcome)).toEqual({ code: "UNAUTHENTICATED", path: [] });
    expect(audit).toMatchObject({ outcome: "UNAUTHENTICATED", audit: null, caller: null });
    expect(text).toBe(reportOf("forged-token").text);
  });

  it("scopes the same query to globex for bob", () => {
    const { step, outcome, audit } = reportOf("other-tenant");
    expect(step.query).toEqual(reportOf("open-orders").step.query);
    expect(rowIds(outcome)).toEqual(["o_2001", "o_2003"]);
    expect(audit.audit).toEqual({ sub: "u_bob", act: "support_bot", rule: "orders-support" });
  });

  it("never puts another tenant's data, a salary, or a payroll total in any tool result", () => {
    for (const { step, text } of run.reports) {
      const otherTenant = step.credential === "bob" ? ACME : GLOBEX;
      for (const secret of [...secretsOf(otherTenant), ...SALARIES, ...PAYROLL_TOTALS]) {
        expect(text, `step ${step.id} leaked ${secret}`).not.toContain(secret);
      }
    }
  });

  it("emits one audit event per call, with no rows or query values in it", () => {
    const serialized = JSON.stringify(run.reports.map((report) => ({ ...report.audit, durationMs: 0 })));
    expect(run.reports.map((report) => report.audit.requestId)).toEqual(run.reports.map((_, index) => index + 2));
    for (const value of ["Ada Lovelace", "o_1001", "enterprise", ACME, GLOBEX]) {
      expect(serialized).not.toContain(value);
    }
  });

  it("prints the same transcript on every run", async () => {
    const [error, second] = await runDemo();
    expect(error).toBeNull();
    expect(second && formatTranscript(second)).toBe(formatTranscript(run));
    expect(formatTranscript(run)).toContain("10 tool calls, 6 refused, 4 answered");
  });
});
