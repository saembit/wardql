<div align="center">

# @wardql/core

**Let your agents ask for data without ever handing them the keys.**

[![npm](https://img.shields.io/npm/v/@wardql/core)](https://www.npmjs.com/package/@wardql/core) [![CI](https://github.com/saembit/wardql/actions/workflows/ci.yml/badge.svg)](https://github.com/saembit/wardql/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/saembit/wardql/blob/main/LICENSE)

</div>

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

## ⚙️ Installation

```sh
pnpm add @wardql/core
```
