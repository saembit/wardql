import { wardError, type WardError } from "@wardql/core";

/**
 * Builds the error for a misconfigured adapter option, a startup bug in the host
 * @params message - what is wrong with the option
 * @params path - path into the options object
 * @returns {WardError} - an ADAPTER_MISCONFIGURED error
 */
export function misconfiguredError(message: string, path: readonly string[]): WardError {
  return wardError("ADAPTER_MISCONFIGURED", message, path);
}
