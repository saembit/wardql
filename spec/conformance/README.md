# Conformance suites

So these fixtures are what "a wardql implementation" means. A port in any language (Python, Go, dusk to WASM) loads each suite, parses its `catalog` and `policy`, runs every case, and compares results the way [SPEC.md section 9](../SPEC.md#9-conformance) describes.

Suite shape:

```json
{
  "suite": "name",
  "catalog": { ... },
  "policy": { ... },
  "principals": { "alice": { "sub": "...", "claims": { ... } } },
  "cases": [
    { "type": "plan", "name": "...", "principal": "alice", "query": { ... }, "expect": { "plan": { ... } } },
    { "type": "plan", "name": "...", "principal": "alice", "query": { ... }, "expect": { "error": { "code": "...", "path": [ ... ] } } },
    { "type": "shape", "name": "...", "plan": { ... }, "raw": { ... }, "expect": { "result": { ... } } },
    { "type": "policy", "name": "...", "policy": { "rules": [ ... ] }, "expect": { "error": { "code": "INVALID_POLICY", "path": [ ... ] } } }
  ]
}
```

Comparison rules:

- Notices compare by `code` only, expected notices are written as a list of codes.
- Errors compare by `code`, and by `path` when the case gives one. Messages are never compared.
- A `policy` case parses its own policy against the suite's catalog and expects that parse to fail.
- Everything else is deep equality.

The TypeScript runner lives at `packages/core/test/conformance.test.ts`.
