import { wardError, type ErrorCode, type WardError } from "@wardql/core";

const WITHHELD_MESSAGE = "The query could not be executed, this is a server side problem and retrying will not help";

// Host and adapter failures the model cannot fix, their detail may describe internals
const WITHHELD_CODES: ReadonlySet<ErrorCode> = new Set(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"]);

/**
 * Tells whether an error's detail must stay on the server
 * @params code - the error code
 * @returns {boolean} - true when the model should only see a generic message
 */
export function isWithheldCode(code: ErrorCode): boolean {
  return WITHHELD_CODES.has(code);
}

/**
 * Builds the error the model sees, keeping host side detail out of it
 * @params error - the real error
 * @returns {WardError} - the same error, or a generic one with the same code and no path
 */
export function toModelError(error: WardError): WardError {
  if (isWithheldCode(error.code)) {
    return wardError(error.code, WITHHELD_MESSAGE);
  }
  const { code, message, path } = error;
  return { code, message, path };
}
