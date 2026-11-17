<div align="center">

# wardql

**Let your agents ask for data without ever handing them the keys.**

</div>

<!--TODO: badges once published-->

## 📖 About

So wardql is a query middleware for agentic AI. Your chatbot or agent never writes SQL and never sees a token, it writes a small JSON query, and the host app attaches who the user actually is. wardql checks that query against your catalog and access policy and hands back a plan that is already scoped to that user, then an adapter runs it.

Now the point is that access control lives in deterministic code, not in the prompt. A prompt injection can make the model ask for anything it wants, however the answer it gets back is still filtered to the current user's tenant, rows, and fields.

## ✨ Features

- **Constrained query DSL**: `find` and `count`, filters, sorting, limits, one level relations. No raw SQL, unknown keys are rejected.
- **Policy as data**: ordered first match rules with row filters, field allow/deny lists, limit caps, and fail closed claim resolution.
- **Hidden fields**: tenant columns the LLM can't even see exist, but policy can filter on.
- **Inference guards**: denied fields can't be filtered or sorted on, small counts are suppressed.
- **Audit ready plans**: every plan records the user, the acting agent, and the rule that allowed it.
- **Language agnostic**: the protocol is JSON Schema plus a conformance suite, the TypeScript package is the reference implementation.
- **LLM tool definitions**: generate a tool description and input schema tailored to what the current user can reach.

## ⚙️ Installation

```sh
pnpm add @wardql/core
```

<!--TODO: not published yet-->

## 🚀 Usage

```ts
import { createWard } from "@wardql/core";

const ward = createWard({
  catalog: {
    entities: {
      orders: {
        fields: {
          id: { type: "string" },
          tenantId: { type: "string", exposed: false },
          status: { type: "enum", values: ["open", "paid"] },
          total: { type: "number" },
        },
      },
    },
  },
  policy: {
    rules: [
      {
        id: "orders-staff",
        entity: "orders",
        actions: ["find", "count"],
        when: { field: "claims.roles", op: "contains", value: "staff" },
        rowFilter: { field: "tenantId", op: "eq", value: { $principal: "claims.tenantId" } },
      },
    ],
  },
});

// Principal comes from a token your host already verified, never from the LLM
const principal = { sub: "u_alice", act: "support_bot", claims: { tenantId: "t1", roles: ["staff"] } };

// Hand this to your LLM as a tool
const tool = ward.tool(principal);

// The LLM's tool call input goes straight in
const [error, plan] = ward.plan(principal, llmToolInput);
if (error) {
  // Send error back to the LLM so it can fix the query
}

// Run plan with an adapter (Drizzle and MCP adapters are next), then
const [shapeError, result] = ward.shape(plan, await adapter.execute(plan));
```

## 🧱 Layout

| Path | What |
|---|---|
| `spec/SPEC.md` | the protocol |
| `spec/schemas/` | JSON Schemas, generated from the Zod source with `pnpm spec:gen` |
| `spec/conformance/` | fixtures every implementation must pass |
| `packages/core` | `@wardql/core`, the reference planner |
| `packages/ai-sdk` | `@wardql/ai-sdk`, a Vercel AI SDK tool built per request |

## 🛠️ Development

```sh
pnpm install
pnpm test        # unit tests + conformance suite
pnpm typecheck
pnpm build
pnpm spec:gen    # regenerate spec/schemas after changing a Zod schema
```

## 🗺️ Roadmap

- [x] Spec, JSON Schemas, conformance suite
- [x] `@wardql/core`
- [x] `@wardql/drizzle` Postgres adapter
- [x] `@wardql/mcp` server and JWT verification helper
- [x] `@wardql/ai-sdk` Vercel AI SDK tool
- [ ] Demo: two tenants and a failing prompt injection
- [ ] `@wardql/prisma`, `@wardql/trpc`, Cedar/OPA policy engines
- [ ] Core in dusk compiled to WASM, Geas policies

## 📄 License

Licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 Saembit LLC and contributors, see [NOTICE](NOTICE).

Apache-2.0 ships the software as is, with no warranty and no liability (sections 7 and 8), and gives every user an explicit patent grant from contributors (section 3).
