import { z } from "zod";

/** Every error code wardql can return, stable across implementations */
export const ERROR_CODES = [
  "INVALID_REQUEST",
  "UNKNOWN_ENTITY",
  "UNKNOWN_FIELD",
  "INVALID_FIELD_USE",
  "UNSUPPORTED_OPERATOR",
  "TYPE_MISMATCH",
  "QUERY_TOO_COMPLEX",
  "FORBIDDEN",
  "FIELD_FORBIDDEN",
  "INVALID_CATALOG",
  "INVALID_POLICY",
  "INVALID_RESULT",
  "UNAUTHENTICATED",
  "ADAPTER_MISCONFIGURED",
  "EXECUTION_FAILED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
export type ErrorPath = readonly (string | number)[];

export interface WardError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly path: ErrorPath;
}

/**
 * Builds a wardql error value
 * @params code - stable error code
 * @params message - human and LLM readable explanation
 * @params path - JSON path into the offending input
 * @returns {WardError} - the error value
 */
export function wardError(code: ErrorCode, message: string, path: ErrorPath = []): WardError {
  return { code, message, path: [...path] };
}

type ZodIssue = z.core.$ZodIssue;

function countUnrecognizedKeys(issues: readonly ZodIssue[]): number {
  return issues.filter((issue) => issue.code === "unrecognized_keys").length;
}

// Unions fail every branch at once, so pick the branch the input most looks like
function pickRelevantIssue(issue: ZodIssue): ZodIssue {
  if (issue.code !== "invalid_union" || issue.errors.length === 0) {
    return issue;
  }

  const [bestBranch] = [...issue.errors].sort(
    (a, b) => countUnrecognizedKeys(a) - countUnrecognizedKeys(b),
  );
  const [first] = bestBranch ?? [];
  if (!first) {
    return issue;
  }

  const nested = pickRelevantIssue(first);
  return { ...nested, path: [...issue.path, ...nested.path] } as ZodIssue;
}

function toErrorPath(path: readonly PropertyKey[]): ErrorPath {
  return path.filter((key): key is string | number => typeof key !== "symbol");
}

/**
 * Converts a Zod failure into a single wardql error pointing at the most relevant issue
 * @params code - error code to report
 * @params error - the Zod error
 * @returns {WardError} - the error value
 */
export function fromZodError(code: ErrorCode, error: z.ZodError): WardError {
  // Report the most specific issue so an LLM can fix its query in one retry
  const [first] = error.issues;
  if (!first) {
    return wardError(code, "Input is invalid");
  }

  const issue = pickRelevantIssue(first);
  const path = toErrorPath(issue.path);
  const where = path.length > 0 ? ` at ${path.join(".")}` : "";
  return wardError(code, `${issue.message}${where}`, path);
}
