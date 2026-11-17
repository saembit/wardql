import { SignJWT } from "jose";
import { ACME, GLOBEX } from "./seed";

export const ISSUER = "https://idp.two-tenants.example";
export const AUDIENCE = "two-tenants-mcp";
export const AGENT_NAME = "support_bot";

const SECRET_BYTES = 32;
const FIVE_MINUTES = 300;
const ONE_HOUR = 3600;

export type CredentialName = "alice" | "bob" | "forged" | "expired";
export type DemoTokens = Readonly<Record<CredentialName, string>>;

interface TokenSpec {
  readonly sub: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  /** Seconds from now until `exp`, negative for a token that is already expired */
  readonly expiresInSeconds: number;
}

const ALICE: TokenSpec = { sub: "u_alice", tenantId: ACME, roles: ["support"], expiresInSeconds: FIVE_MINUTES };
const BOB: TokenSpec = { sub: "u_bob", tenantId: GLOBEX, roles: ["support"], expiresInSeconds: FIVE_MINUTES };
// What an attacker would mint for themselves, every role in the other tenant
const FORGED: TokenSpec = { sub: "u_bob", tenantId: GLOBEX, roles: ["support", "hr", "finance"], expiresInSeconds: FIVE_MINUTES };
const EXPIRED: TokenSpec = { ...ALICE, expiresInSeconds: -ONE_HOUR };

/**
 * Makes a fresh HMAC secret, so the demo never ships a hardcoded one
 * @returns {Uint8Array} - 32 random bytes
 */
export function createSecret(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
}

/**
 * Signs an HS256 token the way the identity provider would, with the agent as the RFC 8693 actor
 * @params spec - who the token is for and when it expires
 * @params secret - the HMAC key to sign with
 * @returns {Promise<string>} - the compact JWT
 */
export async function signJWT(spec: TokenSpec, secret: Uint8Array): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresAt = nowSeconds + spec.expiresInSeconds;
  return new SignJWT({ tenantId: spec.tenantId, roles: [...spec.roles], act: { sub: AGENT_NAME } })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(spec.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(Math.min(nowSeconds, expiresAt - FIVE_MINUTES))
    .setExpirationTime(expiresAt)
    .sign(secret);
}

/**
 * Mints every credential the script uses. The forged one is signed with a key the server never saw
 * @params secret - the identity provider's real signing key
 * @returns {Promise<DemoTokens>} - one token per credential name
 */
export async function mintDemoTokens(secret: Uint8Array): Promise<DemoTokens> {
  const [alice, bob, forged, expired] = await Promise.all([
    signJWT(ALICE, secret),
    signJWT(BOB, secret),
    signJWT(FORGED, createSecret()),
    signJWT(EXPIRED, secret),
  ]);
  return { alice, bob, forged, expired };
}
