<div align="center">

# @wardql/mcp

**Give your MCP clients a query tool, keep the access control on your side.**

[![npm](https://img.shields.io/npm/v/@wardql/mcp)](https://www.npmjs.com/package/@wardql/mcp) [![CI](https://github.com/saembit/wardql/actions/workflows/ci.yml/badge.svg)](https://github.com/saembit/wardql/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/saembit/wardql/blob/main/LICENSE)

</div>

## 📖 About

So this package is the MCP side of wardql. It registers one tool on an [`McpServer`](https://github.com/modelcontextprotocol/typescript-sdk), and every call to that tool goes through the same pipeline: resolve who is asking, `ward.plan`, your executor, `ward.shape`. The model only ever writes the query, the identity always comes from the host or the transport, never from the tool arguments.

It also ships **principalFromJWT**, a small [`jose`](https://github.com/panva/jose) wrapper that turns a verified bearer token into a wardql principal.

## ✨ Features

- **registerWardTool**: one tool on a shared server, planned per call for whoever the transport authenticated.
- **createSessionServer**: one server per authenticated session, with a description tailored to that user.
- **principalFromJWT**: signature, `exp`, `nbf`, `iss`, and `aud` checks, an optional `typ` check, RFC 8693 `act.sub` mapped to `Principal.act`.
- **Errors the model can use**: wardql errors come back as `{code, message, path}` so the model fixes its query in one retry.
- **Nothing leaks**: host and adapter failures are generic for the model, the detail only goes to your host hooks.
- **Audit events**: who asked, which agent acted, which rule allowed it, how long it took. No rows, no query values, no tokens.

## ⚙️ Installation

```sh
pnpm add @wardql/mcp @wardql/core @modelcontextprotocol/sdk
```

## 🚀 Usage

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createWard } from "@wardql/core";
import { createDrizzleExecutor } from "@wardql/drizzle";
import { principalFromJWT, registerWardTool } from "@wardql/mcp";

const ward = createWard({ catalog, policy });
const executor = createDrizzleExecutor({ db, tables, catalog: ward.catalog });
const verifyJWT = principalFromJWT({
  jwks: new URL("https://issuer.example/.well-known/jwks.json"),
  issuer: "https://issuer.example",
  audience: "my-mcp-server",
});

const server = new McpServer({ name: "storefront", version: "1.0.0" });
registerWardTool(server, {
  ward,
  execute: executor.execute,
  // The HTTP transport puts the bearer token it received on extra.authInfo
  resolvePrincipal: async (extra) => verifyJWT(extra.authInfo?.token ?? ""),
  onAudit: (event) => auditLog.write(event),
});
```

Now `resolvePrincipal` gets the SDK's request handler `extra` (`authInfo`, `sessionId`, `requestId`, ...) and returns `[error, principal]`. Whatever error it returns, the model only sees a generic `UNAUTHENTICATED`.

### principalFromJWT

```ts
const verifyJWT = principalFromJWT({ secret: process.env.JWT_SECRET, issuer, audience });
const [error, principal] = await verifyJWT(token);
```

- Pass exactly one of `jwks` (a `URL`, an inline key set, or a jose key resolver) or `secret` (at least 32 bytes).
- `algorithms` is an allow list. Without it, a secret accepts `HS256` only and a JWKS accepts the asymmetric algorithms only. `none` is never accepted, and neither is HMAC against a JWKS, so a public key can't be replayed as a shared secret.
- `typ` is optional and unchecked by default. Set `typ: "at+jwt"` when your issuer mints RFC 9068 access tokens, then an ID token from the same issuer (same signing key, often the same audience) can't be replayed as an access token, since its `typ` header doesn't match. jose compares it case insensitively and ignores an `application/` prefix.
- `sub` and `exp` are required. `act`, when present, must be an object with a `sub`, otherwise the token is refused rather than treated as the user acting directly.
- An `act` object must not contain another `act`, delegation chains are refused with the same generic `UNAUTHENTICATED` error, even when the nested value is null or malformed. `Principal.act` represents one actor, so the helper never silently drops part of a chain.
- Everything except `iss`, `sub`, `aud`, `exp`, `nbf`, `iat`, `jti`, and `act` lands in `Principal.claims`, or pass `mapClaims(payload)` to build the claims yourself.
- Every failure is the same `UNAUTHENTICATED` error with the same message, so expired and forged tokens can't be told apart. Use `onError` if you want the real cause in your own logs.

Bad options throw a `WardConfigError` when you call `principalFromJWT`, since that is a startup bug.

### Errors and audit

| Outcome | What the model gets | What `onAudit` gets |
|---|---|---|
| ok | the shaped result as JSON text | `outcome: "ok"`, `caller`, `audit` from the plan |
| query error (`INVALID_REQUEST`, `FORBIDDEN`, `UNKNOWN_FIELD`, ...) | `isError` with `{code, message, path}` | `outcome: <code>`, `caller` (who tried), `audit: null` |
| `UNAUTHENTICATED` | `isError`, generic message | `outcome: "UNAUTHENTICATED"`, `caller: null`, `audit: null` |
| `EXECUTION_FAILED`, `ADAPTER_MISCONFIGURED`, `INVALID_RESULT` | `isError`, the code and a generic message | `outcome: <code>`, plus the real error in `error` |
| any other error the executor returns | `isError`, `EXECUTION_FAILED` and a generic message | `outcome: "EXECUTION_FAILED"`, plus the executor's own error in `error` |

The handler never throws. An exception inside `resolvePrincipal` or `execute` becomes a generic error for the model and is handed to `onError(error, stage)`. Returned `EXECUTION_FAILED`, `ADAPTER_MISCONFIGURED`, and `INVALID_RESULT` errors now reach `onError` too, with `execute` for executor failures and `internal` for planning or shaping failures. The existing stages remain `resolvePrincipal`, `execute`, and `internal`, and a throwing `onError` cannot break the call. Core owns the shared pipeline, error redaction, and audit helpers, while the audit types remain available from `@wardql/mcp`. `onAudit` is awaited before the result goes back, and if it throws, the error goes to `onAuditError` and the call still answers.

Now an error the executor returns is never a planner error, so whatever its code the model gets a withheld one, a code other than the three above becomes `EXECUTION_FAILED`, and every returned error reaches `onError` with the `execute` stage. Anything that is not a well formed `{ code, message, path }` with a known code also becomes the generic `EXECUTION_FAILED` before it is serialized.

`onAudit` is awaited with no timeout, so a hook that never settles holds the tool response forever. If your audit sink can hang (a network write, say), bound it yourself, for example by racing the write against a timer inside the hook.

## 🧩 The tool schema tradeoff

So the MCP SDK registers tools before any request arrives, which means before any principal is known. A shared server has one tool listing for everybody, so there are two things to decide.

**What the listing says.** `registerWardTool` advertises `describeTool(ward.catalog, { detail: "entities" })` from core: a flat object schema where `entity` is an enum of every entity, and a description that names the entities and says access is enforced per user. It does not list fields. The spec (6.1) says the catalog wide description with every field in it is a developer view that must not be handed to an LLM acting for a user, since a field name like `salary` can itself be sensitive. Entity names are treated as schema, not secrets. The cost is that the model learns the field names by asking, and may need a retry after an `UNKNOWN_FIELD` or `FIELD_FORBIDDEN`.

If you create one server per authenticated session, you can do better. `createSessionServer(principal, options)` builds a server whose description and `entity` enum come from `ward.tool(principal, { name })`, so the model sees exactly the entities, actions, fields, and relations that user can reach:

```ts
const [error, server] = createSessionServer(principal, { ward, execute: executor.execute, onAudit });
```

The core helper accepts `ward.tool(principal, { name?, detail? })`, with `detail: "full"` by default and `"entities"` to omit fields and relations. A custom name is now an option, for example `ward.tool(principal, { name: "store_query" })`.

**How the schema gets there.** `registerTool` only takes Zod schemas, there is no way to hand it a raw JSON Schema, and for anything that is not a Zod object it lists an empty schema. Core already emits a flat object schema for tools (`makeToolInputSchema`, `op` is an enum and `fields` is described as required for `find`), since MCP wants `type: "object"` at the root and several model APIs refuse a root `oneOf`. So this package registers a permissive Zod object that carries that JSON Schema as metadata, so `tools/list` shows the real thing.

Now the thing is the SDK validates arguments against the registered Zod schema before the handler runs, and its failures are plain text. Because the registered schema accepts any object, validation is left entirely to the wardql planner, which is what answers with `{code, message, path}`. The advertised schema is guidance for the model, the planner is the enforcement.

## 🧪 Development

```sh
pnpm --filter @wardql/mcp test
pnpm --filter @wardql/mcp typecheck
```
