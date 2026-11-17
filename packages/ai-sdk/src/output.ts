import type { ToolResultPart } from "ai";
import type { QueryResult, Result, WardError } from "@wardql/core";
import { toModelError } from "./errors";

/** What the tool answers when a query is refused or fails, shaped so the model can read the code and retry */
export interface WardToolFailure {
  readonly error: WardError;
}

/** The tool result: the shaped query result, or `{ error: { code, message, path } }` */
export type WardToolOutput = QueryResult | WardToolFailure;

/** What the AI SDK forwards to the model for one tool result */
export type ToolResultOutput = ToolResultPart["output"];

type JSONOutputValue = Extract<ToolResultOutput, { type: "json" }>["value"];

/**
 * Tells a refused or failed tool result from a query result
 * @params output - the tool result
 * @returns {boolean} - true when it carries `error`
 */
export function isWardToolFailure(output: WardToolOutput): output is WardToolFailure {
  return "error" in output;
}

/**
 * Builds the tool result from the pipeline's `[error, result]`, withholding host side detail
 * @params result - the pipeline result
 * @returns {WardToolOutput} - the shaped result, or the error the model may see
 */
export function toToolOutput(result: Result<QueryResult>): WardToolOutput {
  const [error, shaped] = result;
  if (error) {
    return { error: toModelError(error) };
  }
  return shaped;
}

/**
 * Builds what the AI SDK sends to the model, flagging failures as errors for providers that support it
 * @params output - the tool result
 * @returns {ToolResultOutput} - an `error-json` part for failures, `json` otherwise
 */
export function toModelOutput(output: WardToolOutput): ToolResultOutput {
  const value = output as JSONOutputValue;
  return isWardToolFailure(output) ? { type: "error-json", value } : { type: "json", value };
}
