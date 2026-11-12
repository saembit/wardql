import { wardError, type ErrorCode, type WardError } from "@wardql/core";

// One message for every authentication failure, so a caller cannot probe why a token was refused
const UNAUTHENTICATED_MESSAGE = "Authentication failed";
const WITHHELD_MESSAGE = "The query could not be executed, this is a server side problem and retrying will not help";

// Host and adapter failures the model cannot fix, their detail may describe internals
const WITHHELD_CODES: ReadonlySet<ErrorCode> = new Set(["EXECUTION_FAILED", "ADAPTER_MISCONFIGURED", "INVALID_RESULT"]);

/**
 * Builds the single generic error used for every authentication failure
 * @returns {WardError} - an UNAUTHENTICATED error with no detail
 */
export function unauthenticatedError(): WardError {
  return wardError("UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
}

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
 * @returns {WardError} - the same error, or a generic one with the same code
 */
export function toModelError(error: WardError): WardError {
  if (error.code === "UNAUTHENTICATED") {
    return unauthenticatedError();
  }
  if (isWithheldCode(error.code)) {
    return wardError(error.code, WITHHELD_MESSAGE);
  }
  return error;
}

/**
 * Builds the error for a misconfigured adapter option, a startup bug in the host
 * @params message - what is wrong with the option
 * @params path - path into the options object
 * @returns {WardError} - an ADAPTER_MISCONFIGURED error
 */
export function misconfiguredError(message: string, path: readonly string[]): WardError {
  return wardError("ADAPTER_MISCONFIGURED", message, path);
}
