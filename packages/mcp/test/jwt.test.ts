import { WardConfigError } from "@wardql/core";
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from "jose";
import { describe, expect, it } from "vitest";
import { principalFromJWT } from "../src";

const SECRET = new TextEncoder().encode("0123456789abcdef0123456789abcdef");
const OTHER_SECRET = new TextEncoder().encode("fedcba9876543210fedcba9876543210");
const ISSUER = "https://issuer.example";
const AUDIENCE = "wardql-mcp";
const GENERIC_ERROR = { code: "UNAUTHENTICATED", message: "Authentication failed", path: [] };

const verify = principalFromJWT({ secret: SECRET, issuer: ISSUER, audience: AUDIENCE });

interface TokenOptions {
  readonly claims?: JWTPayload;
  readonly sub?: string | null;
  readonly issuer?: string;
  readonly audience?: string;
  readonly expiresAt?: string | number | null;
  readonly secret?: Uint8Array;
}

async function signToken(options: TokenOptions = {}): Promise<string> {
  const jwt = new SignJWT({ tenantId: "t1", roles: ["staff"], ...options.claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt();
  if (options.sub !== null) {
    jwt.setSubject(options.sub ?? "u_alice");
  }
  if (options.expiresAt !== null) {
    jwt.setExpirationTime(options.expiresAt ?? "5m");
  }
  return jwt.sign(options.secret ?? SECRET);
}

function encodePart(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

describe("principalFromJWT with HS256", () => {
  it("maps a valid token to a principal", async () => {
    const [error, principal] = await verify(await signToken());
    expect(error).toBeNull();
    expect(principal).toEqual({ sub: "u_alice", claims: { tenantId: "t1", roles: ["staff"] } });
  });

  it("maps the RFC 8693 actor claim to act", async () => {
    const token = await signToken({ claims: { act: { sub: "support_bot" } } });
    const [error, principal] = await verify(token);
    expect(error).toBeNull();
    expect(principal).toEqual({ sub: "u_alice", act: "support_bot", claims: { tenantId: "t1", roles: ["staff"] } });
  });

  it("refuses a malformed actor claim instead of dropping it", async () => {
    const [error] = await verify(await signToken({ claims: { act: "support_bot" } }));
    expect(error).toEqual(GENERIC_ERROR);
  });

  it("runs claims through mapClaims", async () => {
    const mapped = principalFromJWT({
      secret: SECRET,
      issuer: ISSUER,
      audience: AUDIENCE,
      mapClaims: (payload) => ({ tenantId: payload["tenantId"], isMapped: true }),
    });
    const [, principal] = await mapped(await signToken());
    expect(principal).toEqual({ sub: "u_alice", claims: { tenantId: "t1", isMapped: true } });
  });

  it.each([
    ["an expired token", () => signToken({ expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    ["the wrong audience", () => signToken({ audience: "another-service" })],
    ["the wrong issuer", () => signToken({ issuer: "https://evil.example" })],
    ["a missing sub", () => signToken({ sub: null })],
    ["a missing exp", () => signToken({ expiresAt: null })],
    ["a bad signature", () => signToken({ secret: OTHER_SECRET })],
    ["a token not yet valid", () => signToken({ claims: { nbf: Math.floor(Date.now() / 1000) + 600 } })],
    ["garbage", async () => "not.a.jwt"],
    ["an empty string", async () => ""],
  ])("refuses %s with the same generic error", async (_label, makeToken) => {
    const token = await makeToken();
    const [error, principal] = await verify(token);
    expect(error).toEqual(GENERIC_ERROR);
    expect(principal).toBeNull();
  });

  it("refuses alg none", async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = { sub: "u_alice", iss: ISSUER, aud: AUDIENCE, exp: now + 300, roles: ["staff"] };
    const unsigned = `${encodePart({ alg: "none", typ: "JWT" })}.${encodePart(payload)}.`;
    const [error] = await verify(unsigned);
    expect(error).toEqual(GENERIC_ERROR);
  });

  it("refuses an algorithm outside the allow list", async () => {
    const strict = principalFromJWT({ secret: SECRET, issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS512"] });
    const [error] = await strict(await signToken());
    expect(error).toEqual(GENERIC_ERROR);
  });

  it("never echoes the token or its claims, and reports the cause only to onError", async () => {
    const causes: unknown[] = [];
    const logged = principalFromJWT({
      secret: SECRET,
      issuer: ISSUER,
      audience: AUDIENCE,
      onError: (error) => {
        causes.push(error);
        throw new Error("logger down");
      },
    });
    const token = await signToken({ sub: "u_secret_subject", audience: "another-service" });
    const [error] = await logged(token);

    const text = JSON.stringify(error);
    expect(text).not.toContain(token);
    expect(text).not.toContain("u_secret_subject");
    expect(text).not.toContain("another-service");
    expect(causes).toHaveLength(1);
  });

  it("fails closed when mapClaims throws or returns non JSON", async () => {
    const base = { secret: SECRET, issuer: ISSUER, audience: AUDIENCE };
    const throwing = principalFromJWT({
      ...base,
      mapClaims: () => {
        throw new Error("boom");
      },
    });
    const invalid = principalFromJWT({ ...base, mapClaims: () => ({ when: new Date() }) });
    const token = await signToken();
    expect((await throwing(token))[0]).toEqual(GENERIC_ERROR);
    expect((await invalid(token))[0]).toEqual(GENERIC_ERROR);
  });
});

describe("principalFromJWT with a typ check", () => {
  const strict = principalFromJWT({ secret: SECRET, issuer: ISSUER, audience: AUDIENCE, typ: "at+jwt" });

  async function signTyped(typ?: string): Promise<string> {
    return new SignJWT({ roles: ["staff"] })
      .setProtectedHeader(typ === undefined ? { alg: "HS256" } : { alg: "HS256", typ })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject("u_alice")
      .setExpirationTime("5m")
      .sign(SECRET);
  }

  it.each(["at+jwt", "application/at+jwt"])("accepts an access token typed %s", async (typ) => {
    expect(await strict(await signTyped(typ))).toEqual([null, { sub: "u_alice", claims: { roles: ["staff"] } }]);
  });

  it.each([
    ["an ID token", "id_token+jwt"],
    ["a plain JWT", "JWT"],
    ["a token with no typ", undefined],
  ])("refuses %s replayed as an access token", async (_label, typ) => {
    expect((await strict(await signTyped(typ)))[0]).toEqual(GENERIC_ERROR);
  });

  it("leaves typ unchecked by default", async () => {
    expect((await verify(await signTyped("id_token+jwt")))[0]).toBeNull();
  });
});

describe("principalFromJWT with a JWKS", () => {
  it("verifies an ES256 token against an inline key set", async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" }] };
    const verifyJWKS = principalFromJWT({ jwks, issuer: ISSUER, audience: AUDIENCE });
    const token = await new SignJWT({ roles: ["hr"] })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject("u_bob")
      .setExpirationTime("5m")
      .sign(privateKey);

    expect(await verifyJWKS(token)).toEqual([null, { sub: "u_bob", claims: { roles: ["hr"] } }]);
    // An HMAC token must not verify against public keys
    expect((await verifyJWKS(await signToken()))[0]).toEqual(GENERIC_ERROR);
  });
});

describe("principalFromJWT options", () => {
  const base = { issuer: ISSUER, audience: AUDIENCE };

  it.each([
    ["none in the allow list", { ...base, secret: SECRET, algorithms: ["none"] }],
    ["an empty allow list", { ...base, secret: SECRET, algorithms: [] }],
    ["an asymmetric algorithm with a secret", { ...base, secret: SECRET, algorithms: ["RS256"] }],
    ["HMAC with a JWKS", { ...base, jwks: { keys: [] }, algorithms: ["HS256"] }],
    ["a short secret", { ...base, secret: "too-short" }],
    ["neither key", { ...base }],
    ["both keys", { ...base, secret: SECRET, jwks: { keys: [] } }],
    ["an empty typ", { ...base, secret: SECRET, typ: "" }],
    ["a typ that is not a string", { ...base, secret: SECRET, typ: ["at+jwt"] as unknown as string }],
  ])("throws at startup for %s", (_label, options) => {
    expect(() => principalFromJWT(options)).toThrow(WardConfigError);
  });
});

describe("actor delegation chains", () => {
  it.each([{ sub: "previous_bot" }, null, "previous_bot", {}, { sub: "previous_bot", act: { sub: "first_bot" } }])(
    "refuses a nested act %j with the generic authentication error",
    async (act) => {
      const token = await signToken({ claims: { act: { sub: "support_bot", act } } });
      expect(await verify(token)).toEqual([GENERIC_ERROR, null]);
    },
  );

  it("refuses a delegation chain before custom claim mapping", async () => {
    let hasMapped = false;
    const mapped = principalFromJWT({ secret: SECRET, issuer: ISSUER, audience: AUDIENCE, mapClaims: () => {
      hasMapped = true;
      return {};
    } });
    const token = await signToken({ claims: { act: { sub: "support_bot", act: { sub: "previous_bot" } } } });
    expect(await mapped(token)).toEqual([GENERIC_ERROR, null]);
    expect(hasMapped).toBe(false);
  });
});
