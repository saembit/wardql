import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCatalog, parsePolicy, parsePrincipal, planQuery, shapeResult, type Plan } from "../src";

const CONFORMANCE_DIR = join(import.meta.dirname, "../../../spec/conformance");

interface ExpectedError {
  code: string;
  path?: (string | number)[];
}

interface Suite {
  suite: string;
  catalog: unknown;
  policy: unknown;
  principals: Record<string, unknown>;
  cases: SuiteCase[];
}

type SuiteCase =
  | { type: "plan"; name: string; principal: string | object; query: unknown; expect: { plan?: unknown; error?: ExpectedError } }
  | { type: "shape"; name: string; plan: Plan; raw: unknown; expect: { result?: unknown; error?: ExpectedError } }
  | { type: "policy"; name: string; policy: unknown; expect: { error: ExpectedError } };

// Notices compare by code only so message wording can differ between implementations
function normalize<T extends { notices: { code: string }[] }>(value: T): Omit<T, "notices"> & { notices: string[] } {
  return { ...value, notices: value.notices.map((notice) => notice.code) };
}

function expectError(actual: { code: string; path: readonly (string | number)[] } | null, expected: ExpectedError): void {
  expect(actual).not.toBeNull();
  expect(actual?.code).toBe(expected.code);
  if (expected.path) {
    expect(actual?.path).toEqual(expected.path);
  }
}

const suiteFiles = readdirSync(CONFORMANCE_DIR).filter((file) => file.endsWith(".json"));

describe.each(suiteFiles)("conformance %s", (file) => {
  const suite = JSON.parse(readFileSync(join(CONFORMANCE_DIR, file), "utf8")) as Suite;
  const [catalogError, catalog] = parseCatalog(suite.catalog);
  if (catalogError) {
    throw new Error(`Suite catalog invalid: ${catalogError.message}`);
  }
  const [policyError, policy] = parsePolicy(suite.policy, catalog);
  if (policyError) {
    throw new Error(`Suite policy invalid: ${policyError.message}`);
  }

  it.each(suite.cases.map((testCase) => [testCase.name, testCase] as const))("%s", (_name, testCase) => {
    // Policy cases parse a policy of their own against the suite catalog
    if (testCase.type === "policy") {
      const [error] = parsePolicy(testCase.policy, catalog);
      expectError(error, testCase.expect.error);
      return;
    }
    if (testCase.type === "plan") {
      const rawPrincipal = typeof testCase.principal === "string" ? suite.principals[testCase.principal] : testCase.principal;
      const [principalError, principal] = parsePrincipal(rawPrincipal);
      expect(principalError).toBeNull();

      const [error, plan] = planQuery({ catalog, policy, principal: principal!, query: testCase.query });
      if (testCase.expect.error) {
        expectError(error, testCase.expect.error);
        return;
      }
      expect(error).toBeNull();
      expect(normalize(plan!)).toEqual(testCase.expect.plan);
      return;
    }

    const [error, result] = shapeResult(testCase.plan, testCase.raw);
    if (testCase.expect.error) {
      expectError(error, testCase.expect.error);
      return;
    }
    expect(error).toBeNull();
    expect(normalize(result!)).toEqual(testCase.expect.result);
  });
});
