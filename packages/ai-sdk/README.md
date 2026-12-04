<div align="center">

# @wardql/ai-sdk

**Hand `generateText` a data tool, keep the access control on your side.**

[![npm](https://img.shields.io/npm/v/@wardql/ai-sdk)](https://www.npmjs.com/package/@wardql/ai-sdk) [![CI](https://github.com/saembit/wardql/actions/workflows/ci.yml/badge.svg)](https://github.com/saembit/wardql/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/saembit/wardql/blob/main/LICENSE)

</div>

## 📖 About

So this package is the [Vercel AI SDK](https://ai-sdk.dev) side of wardql. If you already call `generateText` or `streamText` from [`ai`](https://www.npmjs.com/package/ai), you don't need an MCP server in between, **wardTool** gives you a regular AI SDK tool and every call to it goes through the same pipeline: `ward.plan`, your executor, `ward.shape`. The model only ever writes the query, the identity is the principal your host passes in, never something from the tool input.

Now the nice part is that you build the tool per request, for a principal you already verified. So the description and the input schema come from `ward.tool(principal, { name, detail })` and only cover the entities, actions, fields, and relations that user can reach. A shared MCP server lists its tools before it knows who is asking, so it has to advertise a catalog wide listing with no field names, here the model gets the tailored one for free.

## ✨ Features

- **wardTool**: one AI SDK tool, built per request for one verified principal.
- **wardTools**: the same tool keyed by its name, ready to spread into a `tools` object.
- **Per user description**: the model only sees what this principal can reach, hidden and denied fields never show up.
- **Errors the model can use**: wardql errors come back as `{ error: { code, message, path } }` so the model fixes its query in one retry.
- **Nothing leaks**: host and adapter failures are generic for the model, the detail only goes to your hooks.
- **Audit events**: who asked, which agent acted, which rule allowed it, how long it took, on refused queries too. No rows, no query values, no tokens.

## ⚙️ Installation

```sh
pnpm add @wardql/ai-sdk @wardql/core ai
```

`ai` is a peer dependency, version 7.

## 🚀 Usage

```ts
import { generateText, stepCountIs } from "ai";
import { createWard } from "@wardql/core";
import { createDrizzleExecutor } from "@wardql/drizzle";
import { wardTools } from "@wardql/ai-sdk";

const ward = createWard({ catalog, policy });
const executor = createDrizzleExecutor({ db, tables });

export async function POST(request: Request) {
  // Your host verifies who is asking, the same way it does for every other route
  const session = await requireSession(request);
  const principal = { sub: session.userId, act: "support_bot", claims: { tenantId: session.tenantId, roles: session.roles } };

  const result = await generateText({
    model,
    prompt: await request.text(),
    stopWhen: stepCountIs(5),
    tools: {
      ...wardTools({ ward, principal, execute: executor.execute, onAudit: (event) => auditLog.write(event) }),
    },
  });
  return Response.json({ text: result.text });
}
```

`wardTools` returns `{ wardql_query: tool }`, pass `name` to change the key. If you would rather pick the key yourself, `wardTool` returns the bare tool:

```ts
const tools = { queryStore: wardTool({ ward, principal, execute: executor.execute }) };
```

### Options

| Option | What |
|---|---|
| `ward` | the ward from `createWard` |
| `principal` | `{ sub, act?, claims? }`, already verified by your host for this request |
| `execute` | runs a plan and returns `[error, raw]`, for example `createDrizzleExecutor(...).execute` |
| `detail` | `"full"` (default) lists the fields this principal can see, `"entities"` names entities only |
| `onAudit` | receives one event per tool call, awaited with no timeout before the result goes back |
| `onAuditError` | receives whatever `onAudit` threw |
| `onError` | receives the real cause of a host or adapter failure, with the stage (`execute`, `shape`, `internal`) |
| `name` | `wardTools` only, the key the tool is registered under |

The core helper now takes an options object, `ward.tool(principal, { name?: string, detail?: "full" | "entities" })`. The adapter forwards its `name` and `detail` options to that helper.

### Where the principal comes from

So identity is the host's job here. This package does not verify tokens and does not read anything about the user from the model's input, it plans every call for the principal you passed when you built the tool. Build a new tool for each request, don't cache one across users, since the principal and the tailored description are baked in.

A malformed principal (an empty `sub` for example) throws a `WardConfigError` when you call `wardTool`, since that is a host bug and not something the model caused.

### Errors and audit

| Outcome | What the model gets | What `onAudit` gets |
|---|---|---|
| ok | the shaped result, `{ op, rows, notices }` or `{ op, count, suppressed, notices }` | `outcome: "ok"`, `caller`, `audit` from the plan |
| query error (`INVALID_REQUEST`, `FORBIDDEN`, `UNKNOWN_FIELD`, `FIELD_FORBIDDEN`, ...) | `{ error: { code, message, path } }` | `outcome: <code>`, `caller` (who tried), `audit: null` |
| `EXECUTION_FAILED`, `ADAPTER_MISCONFIGURED`, `INVALID_RESULT`, or anything thrown | `{ error }` with the code and a generic message | `outcome: <code>`, `caller`, plus the real error in `error` |
| any other error the executor returns | `{ error }` with `EXECUTION_FAILED` and a generic message | `outcome: "EXECUTION_FAILED"`, `caller`, plus the executor's own error in `error` |

`execute` never throws, so the SDK never turns a refusal into a `tool-error` part and the model always gets something it can read. Failures are also sent to the model as an `error-json` tool result (through `toModelOutput`), so providers that can flag a tool result as an error do so. `caller` is `{ sub, act }` from your principal, and it is on every event, a refused query is still attributed to the user and the agent that tried it.

Core owns the shared pipeline, error redaction, and audit helpers, and the audit types remain available from `@wardql/ai-sdk`. Returned withheld errors reach `onError(error, stage)` as well as exceptions; a throwing error hook cannot break the call. `UNAUTHENTICATED` always becomes `Authentication failed` with an empty path. An error the executor returns is never a planner error, so a code other than the three withheld ones (an `UNAUTHENTICATED` or `TYPE_MISMATCH` from the executor included) becomes `EXECUTION_FAILED`, and the original goes to `onError` and the audit event. Other errors expose exactly `code`, `message`, and `path`, and anything that is not a well formed error with a known code becomes the generic `EXECUTION_FAILED`.

`onAudit` is awaited with no timeout, so a hook that never settles holds the tool result forever. If your audit sink can hang (a network write, say), bound it yourself, for example by racing the write against a timer inside the hook.

Use `isWardToolFailure(output)` to tell a failure from a result when you read `toolResults` yourself.

## 🧩 Who validates the input

The input schema is the JSON Schema core generates, wrapped with the SDK's `jsonSchema()` and no `validate` function. That is on purpose: the SDK's own validation failures never reach `execute` and are not shaped like wardql errors, so the wardql planner is the only validator and it is what answers with `{ code, message, path }`. The advertised schema is guidance for the model, the planner is the enforcement.

## 🧪 Development

```sh
pnpm --filter @wardql/ai-sdk test
pnpm --filter @wardql/ai-sdk typecheck
```
