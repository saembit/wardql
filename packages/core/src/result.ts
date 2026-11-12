import type { WardError } from "./errors";

/** Error first tuple, check the error before touching the value */
export type Result<T> = readonly [WardError, null] | readonly [null, T];

export function ok<T>(value: T): Result<T> {
  return [null, value];
}

export function fail<T = never>(error: WardError): Result<T> {
  return [error, null];
}
