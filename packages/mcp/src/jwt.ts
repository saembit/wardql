import { fail, ok, parsePrincipal, type Principal, type Result } from "@wardql/core";
import { jwtVerify, type JWTPayload } from "jose";
import { unauthenticatedError } from "./errors";
import { resolveAlgorithms, resolveKey, type JWTKey, type JWTKeyOptions } from "./jwt-options";

export interface PrincipalFromJWTOptions extends JWTKeyOptions {
  /** Expected `iss`, a token from any other issuer is refused */
  readonly issuer: string | readonly string[];
  /** Expected `aud`, a token minted for another service is refused */
  readonly audience: string | readonly string[];
  /** Builds `Principal.claims` from the verified payload instead of the default mapping */
  readonly mapClaims?: (payload: JWTPayload) => Record<string, unknown>;
  /** Allowed clock skew in seconds for `exp` and `nbf`, defaults to 0 */
  readonly clockToleranceSeconds?: number;
  /** Receives the underlying failure for server side logging. It can carry claim values, never return it */
  readonly onError?: (error: unknown) => void;
}

export type VerifyJWT = (token: string) => Promise<Result<Principal>>;

// Claims that describe the token itself, plus `act` which maps to Principal.act
const CONSUMED_CLAIMS: ReadonlySet<string> = new Set(["iss", "sub", "aud", "exp", "nbf", "iat", "jti", "act"]);

// A token that never expires is a credential leak waiting to happen, so `exp` is mandatory
const REQUIRED_CLAIMS = ["sub", "exp"];

function defaultClaims(payload: JWTPayload): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([name]) => !CONSUMED_CLAIMS.has(name)));
}

// RFC 8693 4.1, the actor is an object whose `sub` names the party acting for the user
function readActor(payload: JWTPayload): Result<string | undefined> {
  const actor: unknown = payload["act"];
  if (actor === undefined) {
    return ok(undefined);
  }
  if (actor === null || typeof actor !== "object" || Array.isArray(actor)) {
    return fail(unauthenticatedError());
  }

  const actorSub: unknown = (actor as Record<string, unknown>)["sub"];
  if (typeof actorSub !== "string" || actorSub.length === 0) {
    return fail(unauthenticatedError());
  }
  return ok(actorSub);
}

function toPrincipal(payload: JWTPayload, options: PrincipalFromJWTOptions): Result<Principal> {
  // A present but malformed actor fails closed, otherwise an agent would pass as the user
  const [actorError, act] = readActor(payload);
  if (actorError) {
    return fail(actorError);
  }

  const claims = options.mapClaims ? options.mapClaims(payload) : defaultClaims(payload);
  const [principalError, principal] = parsePrincipal({ sub: payload.sub, ...(act ? { act } : {}), claims });
  if (principalError) {
    return fail(unauthenticatedError());
  }
  return ok(principal);
}

async function verifyToken(token: string, key: JWTKey, algorithms: string[], options: PrincipalFromJWTOptions) {
  const verifyOptions = {
    issuer: [...[options.issuer].flat()],
    audience: [...[options.audience].flat()],
    algorithms,
    requiredClaims: REQUIRED_CLAIMS,
    clockTolerance: options.clockToleranceSeconds ?? 0,
  };
  // The two branches only differ in which jose overload they pick
  return typeof key === "function" ? jwtVerify(token, key, verifyOptions) : jwtVerify(token, key, verifyOptions);
}

function reportError(options: PrincipalFromJWTOptions, error: unknown): void {
  try {
    options.onError?.(error);
  } catch {
    // A broken logger must not turn a refusal into a thrown error
  }
}

/**
 * Builds a verifier that turns a bearer JWT into a wardql principal. It checks the signature,
 * `exp`, `nbf`, `iss`, and `aud`, maps `sub` to `Principal.sub` and the RFC 8693 `act.sub` to
 * `Principal.act`, and puts the remaining non registered claims in `Principal.claims`
 * @params options - `jwks` or `secret`, `issuer`, `audience`, and optional `algorithms` and `mapClaims`
 * @throws {WardConfigError} - when the key or algorithm options are unsafe, a startup bug
 * @returns {VerifyJWT} - async `(token) => [error, principal]`, every failure is the same UNAUTHENTICATED error
 */
export function principalFromJWT(options: PrincipalFromJWTOptions): VerifyJWT {
  const key = resolveKey(options);
  const algorithms = resolveAlgorithms(options);

  return async (token) => {
    if (typeof token !== "string" || token.length === 0) {
      return fail(unauthenticatedError());
    }

    try {
      const { payload } = await verifyToken(token, key, algorithms, options);
      return toPrincipal(payload, options);
    } catch (error: unknown) {
      // Expired, bad signature, wrong audience, and a throwing mapClaims all look the same on purpose.
      // jose errors can carry claim values, so the detail only goes to the host's own hook
      reportError(options, error);
      return fail(unauthenticatedError());
    }
  };
}
