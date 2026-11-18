import { WardConfigError } from "@wardql/core";
import { createLocalJWKSet, createRemoteJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";
import { misconfiguredError } from "./errors";

/** A JWKS as a URL to fetch, an inline key set, or a jose key resolver */
export type JWKSSource = URL | JSONWebKeySet | JWTVerifyGetKey;

export type JWTKey = Uint8Array | JWTVerifyGetKey;

export interface JWTKeyOptions {
  readonly jwks?: JWKSSource;
  readonly secret?: Uint8Array | string;
  readonly algorithms?: readonly string[];
}

const HMAC_ALGORITHMS = ["HS256", "HS384", "HS512"] as const;
const ASYMMETRIC_ALGORITHMS = [
  "RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519",
] as const;
const DEFAULT_SECRET_ALGORITHMS = ["HS256"] as const;

// RFC 7518 3.2 wants an HMAC key at least as long as the hash output
const MIN_SECRET_BYTES = 32;

function misconfigured(message: string, option: string): WardConfigError {
  return new WardConfigError(misconfiguredError(message, [option]));
}

/**
 * Picks the verification key from the options, exactly one of `jwks` or `secret`
 * @params options - the key options
 * @throws {WardConfigError} - when neither or both are given, or the secret is too short
 * @returns {JWTKey} - secret bytes or a JWKS key resolver
 */
export function resolveKey(options: JWTKeyOptions): JWTKey {
  const hasJWKS = options.jwks !== undefined;
  const hasSecret = options.secret !== undefined;
  if (hasJWKS === hasSecret) {
    throw misconfigured("Pass exactly one of `jwks` or `secret`", "jwks");
  }

  if (options.secret !== undefined) {
    const bytes = typeof options.secret === "string" ? new TextEncoder().encode(options.secret) : options.secret;
    if (bytes.byteLength < MIN_SECRET_BYTES) {
      throw misconfigured(`\`secret\` must be at least ${MIN_SECRET_BYTES} bytes`, "secret");
    }
    return bytes;
  }

  const jwks = options.jwks as JWKSSource;
  if (typeof jwks === "function") {
    return jwks;
  }
  return jwks instanceof URL ? createRemoteJWKSet(jwks) : createLocalJWKSet(jwks);
}

/**
 * Builds the algorithm allow list. Defaults are derived from the key type, and an explicit
 * list may only name algorithms of that key type, so `none` and HMAC with a public key are out
 * @params options - the key options
 * @throws {WardConfigError} - when the list is empty or names an algorithm the key type cannot use
 * @returns {string[]} - the algorithms jose may accept
 */
export function resolveAlgorithms(options: JWTKeyOptions): string[] {
  const hasSecret = options.secret !== undefined;
  const allowed: readonly string[] = hasSecret ? HMAC_ALGORITHMS : ASYMMETRIC_ALGORITHMS;
  if (options.algorithms === undefined) {
    return hasSecret ? [...DEFAULT_SECRET_ALGORITHMS] : [...ASYMMETRIC_ALGORITHMS];
  }
  if (options.algorithms.length === 0) {
    throw misconfigured("`algorithms` must not be empty", "algorithms");
  }

  const rejected = options.algorithms.find((algorithm) => !allowed.includes(algorithm));
  if (rejected !== undefined) {
    const keyKind = hasSecret ? "a shared secret" : "a JWKS";
    throw misconfigured(`Algorithm \`${rejected}\` is not allowed with ${keyKind}`, "algorithms");
  }
  return [...options.algorithms];
}

/**
 * Checks the optional expected `typ` header. Unset leaves the token type unchecked
 * @params typ - the expected token type, such as `at+jwt` for RFC 9068 access tokens
 * @throws {WardConfigError} - when `typ` is given but is not a non empty string
 * @returns {string | undefined} - the type jose must match, or undefined to skip the check
 */
export function resolveTokenType(typ: unknown): string | undefined {
  if (typ === undefined) {
    return undefined;
  }
  if (typeof typ !== "string" || typ.trim().length === 0) {
    throw misconfigured("`typ` must be a non empty string", "typ");
  }
  return typ;
}
