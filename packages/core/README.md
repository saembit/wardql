<div align="center">

# @wardql/core

**Let your agents ask for data without ever handing them the keys.**

</div>

<!--TODO: badges once published-->

## 📖 About

So `@wardql/core` is the policy-enforcing query planner behind wardql. It
validates untrusted agent queries, applies access policy for a verified
principal, and emits a safe query plan for an adapter to execute.

Read the [wardql README](https://github.com/saembit/wardql#readme) for installation and usage, then see
the [wardql specification](https://github.com/saembit/wardql/blob/main/spec/SPEC.md) for the protocol and security
model.

## ✨ Features

- **Constrained query DSL**: agents request data without writing raw SQL.
- **Deterministic policy**: access control stays in host code, outside prompts.
- **Safe query plans**: adapters receive a validated, policy-scoped plan.
