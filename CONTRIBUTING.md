# Contributing to wardql

So thanks for helping make wardql safer and more useful. Small, focused
changes with a clear test or conformance case are easiest to review.

## ⚙️ Setup

wardql uses Node 26 and pnpm 11.26.0. Install dependencies with:

```sh
pnpm install
```

Useful commands:

```sh
pnpm test
pnpm typecheck
pnpm build
pnpm spec:gen
```

Run `pnpm spec:gen` after changing a Zod schema. Generated schema drift fails
CI, so commit the resulting changes in `spec/schemas/` with the schema change.

## 📖 The spec comes first

Behavior changes belong in `spec/SPEC.md` and a conformance fixture under
`spec/conformance/` before or alongside the implementation. The specification,
schemas, and fixtures define the protocol, and every implementation must agree
on them.

Security fixes need a regression test, whether that is a unit test, a
conformance fixture, or both.

## 🧱 Code style

- Return `[error, value]` Result tuples for ordinary failures instead of
  throwing
- Use guard clauses and keep the happy path flat
- Use descriptive names, with acronyms all-caps in identifiers, such as
  `parseURL` and `fetchHTTP`
- Put comments on the line above the code they explain, Capitalized and with
  no trailing period
- Keep files small and focused

## 📝 Commits

Use conventional commits, for example `feat(core): add policy helper` or
`fix(mcp): reject invalid token claims`.

## 🚀 Releasing

Add a changeset for every user-facing package change with `pnpm changeset`.
When the release is ready, run `pnpm version-packages` and commit the resulting
versions and changelogs, then run the manual Release workflow or `pnpm release`.

Publishing must go through pnpm because it rewrites `workspace:*` dependency
ranges and applies each package's `publishConfig.exports` before packing.

## 📄 Licensing

Contributions are accepted under Apache-2.0. Under section 5 of the license,
contributions are provided on the same terms as the project, so inbound equals
outbound. Keep the copyright notice as `Saembit LLC and contributors`.

## Security issues

Please report security issues through [SECURITY.md](SECURITY.md), not public
issues or pull requests.
