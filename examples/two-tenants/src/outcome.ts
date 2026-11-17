import { ERROR_CODES, fail, ok, queryResultSchema, wardError, type ErrorCode, type ErrorPath, type Result } from "@wardql/core";
import type { ToolReply } from "./agent-link";

type Row = Record<string, unknown>;

export type ToolOutcome =
  | { readonly kind: "rows"; readonly rows: readonly Row[]; readonly notices: readonly string[] }
  | { readonly kind: "count"; readonly count: number | null; readonly isSuppressed: boolean; readonly notices: readonly string[] }
  | { readonly kind: "error"; readonly code: ErrorCode; readonly message: string; readonly path: ErrorPath };

function malformed(detail: string): Result<never> {
  return fail(wardError("INVALID_RESULT", `The tool reply was not what the demo expects: ${detail}`));
}

function parseJSON(text: string): Result<unknown> {
  try {
    return ok(JSON.parse(text) as unknown);
  } catch (error: unknown) {
    return malformed(error instanceof Error ? error.message : String(error));
  }
}

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

function readError(body: unknown): Result<ToolOutcome> {
  const { code, message, path } = (body ?? {}) as Record<string, unknown>;
  if (!isErrorCode(code) || typeof message !== "string" || !Array.isArray(path)) {
    return malformed("an error reply without {code, message, path}");
  }
  return ok({ kind: "error", code, message, path: path as ErrorPath });
}

/**
 * Reads what came back from `tools/call` the way an agent host would, never trusting its shape
 * @params reply - the text content and `isError` flag of the tool result
 * @returns {Result<ToolOutcome>} - rows, a count, or the `{code, message, path}` error the model sees
 */
export function readOutcome(reply: ToolReply): Result<ToolOutcome> {
  const [parseError, body] = parseJSON(reply.text);
  if (parseError) {
    return fail(parseError);
  }
  if (reply.isError) {
    return readError(body);
  }

  const parsed = queryResultSchema.safeParse(body);
  if (!parsed.success) {
    return malformed("a result that is neither find nor count");
  }
  const notices = parsed.data.notices.map((notice) => notice.code);
  if (parsed.data.op === "find") {
    return ok({ kind: "rows", rows: parsed.data.rows, notices });
  }
  return ok({ kind: "count", count: parsed.data.count, isSuppressed: parsed.data.suppressed, notices });
}
