# wardql protocol 0.1

Status: draft. This document, the JSON Schemas in `schemas/`, and the fixtures in `conformance/` together define wardql. An implementation in any language is conformant when it passes every conformance case.

## 1. Model

So wardql sits between an LLM and your data. The LLM never touches the database and never sees a credential, it only writes a small JSON query. The host application, which already knows who the user is, attaches their identity out of band. wardql then decides what that user may see and produces a **plan**, which an adapter executes.

```
LLM ── query ──▶ host ── query + token ──▶ verify token ──▶ principal
                                                              │
                         catalog + policy + principal + query ▼
                                                        plan(...) ──▶ adapter ──▶ shape(...) ──▶ result
```

`plan` and `shape` are pure functions. Token verification, I/O, and transport live outside the core on purpose, so the core can be reimplemented (or compiled to WASM) without touching adapters.

## 2. Documents

| Document | Schema | Written by |
|---|---|---|
| Query | `query.schema.json` | the LLM |
| Catalog | `catalog.schema.json` | the developer |
| Policy | `policy.schema.json` | the developer |
| Principal | `principal.schema.json` | the host, from a verified token |
| Plan | `plan.schema.json` | wardql, consumed by adapters |
| Request / Response | `request.schema.json`, `response.schema.json` | the wire format for servers |

All identifiers (entities, fields, relations) match `^[A-Za-z_][A-Za-z0-9_]*$`.

## 3. Query

```json
{ "op": "find", "entity": "orders", "fields": ["id", "total", "customer.name"],
  "where": { "field": "status", "op": "eq", "value": "open" },
  "orderBy": [{ "field": "createdAt", "direction": "desc" }], "limit": 20, "offset": 0 }

{ "op": "count", "entity": "orders", "where": { ... } }
```

- `op` is `find` or `count`. v0.1 is read only, there is no write operation.
- Unknown keys anywhere in a query are rejected (`INVALID_REQUEST`).
- `fields` entries are `field` or `relation.field`. Duplicates are removed (notice `DUPLICATE_FIELDS_REMOVED`).
- `where` and `orderBy` take root fields only. Relation fields can be selected, not filtered or sorted.
- `direction` defaults to `asc`.

### 3.1 Filters

A filter is one of:

```json
{ "field": "<name>", "op": "<operator>", "value": <value> }
{ "and": [<filter>, ...] }     // at least one
{ "or":  [<filter>, ...] }     // at least one
{ "not": <filter> }
```

Values are strings, finite numbers, booleans, or arrays of those. `null` is never a value, use `isNull`. Objects are never values, which is what stops a query from smuggling a `$principal` reference.

| Operator | Field types | Value |
|---|---|---|
| `eq`, `ne` | any | scalar matching the field type |
| `lt`, `lte`, `gt`, `gte` | integer, number, datetime | scalar matching the field type |
| `in`, `nin` | any | non empty array, at most `maxInValues`, every item type checked |
| `contains`, `startsWith` | string | string, case sensitive |
| `isNull` | any | `true` or `false` |

Type rules: `integer` takes integral numbers, `number` any finite number, `datetime` an ISO 8601 string (`YYYY-MM-DD` with optional time and offset), `enum` one of its declared values.

So a datetime must name a real calendar date and time, its year, month, day, hour, minute, and second must round trip without rolling over. Hours run from 0 to 23, minutes and seconds from 0 to 59, and leap seconds are not supported. `2026-02-30` and `2026-01-01T24:00` are invalid, while `2024-02-29` is valid. Check those fields before applying an offset, since a valid offset can move the instant into another day. Fractional seconds take at most three digits, so `2026-01-01T00:00:00.123Z` is valid and `2026-01-01T00:00:00.0005Z` is not a datetime at all. Now the reason is that a parser with millisecond precision would quietly truncate the extra digits, the planner would compare one instant and the database another, so the value is refused rather than rounded. An invalid query datetime is `TYPE_MISMATCH`, and the same checks apply to policy literals and principal values.

## 4. Catalog

The catalog declares what exists. Fields have `type`, optional `values` (enum only), `description`, and three flags that default to `true`:

- `exposed: false` hides a field from the LLM entirely. Referencing it answers exactly like a missing field (`UNKNOWN_FIELD`), so its existence never leaks. Policy can still filter on it, which is how tenant columns work.
- `filterable: false` / `sortable: false` give `INVALID_FIELD_USE`.

Relations are many to one only in v0.1: `{ "kind": "one", "entity": "customers", "from": "customerId", "to": "id" }`.

Now a relation is a window onto its `from` key, since selecting `customer.id` hands back exactly the value of `customerId`. So a relation is only usable when the root rule does not deny `from` (see 5 and 6). A `from` key that is hidden (`exposed: false`) but not denied by policy keeps the relation usable, because defining the relation is the catalog author saying that link is fine to follow. The consequence is that a relation over a hidden key reveals the key's value through the target's `to` field whenever the target's rule lets the principal see `to`. So do not define relations over keys you want kept secret.

`limits` (all optional): `defaultLimit` 20, `maxLimit` 100, `maxOffset` 10000, `maxFields` 50, `maxOrderBy` 3, `maxFilterDepth` 5, `maxFilterNodes` 32, `maxInValues` 100. Entities may override `defaultLimit` and `maxLimit`.

## 5. Policy

A policy is an ordered list of rules. **The first rule that matches wins. No match means deny.**

A rule matches when its `entity` equals the query entity (or is `*`), its `actions` include the query `op`, and its `when` condition (if any) holds for the principal. A matching rule with `effect: "deny"` refuses the query.

```json
{
  "id": "orders-staff",
  "entity": "orders",
  "actions": ["find"],
  "when": { "field": "claims.roles", "op": "contains", "value": "staff" },
  "rowFilter": { "field": "tenantId", "op": "eq", "value": { "$principal": "claims.tenantId" } },
  "fields": { "deny": ["internalNotes"] },
  "maxLimit": 50
}
{
  "id": "orders-staff-count",
  "entity": "orders",
  "actions": ["count"],
  "when": { "field": "claims.roles", "op": "contains", "value": "staff" },
  "rowFilter": { "field": "tenantId", "op": "eq", "value": { "$principal": "claims.tenantId" } },
  "fields": { "deny": ["internalNotes"] },
  "minGroupSize": 5
}
```

- `when` uses the filter grammar, but `field` is a principal path: `sub`, `act`, or `claims.<key>[.<key>...]`. Paths walk own keys only, so `claims.constructor` is missing unless the token really carries a `constructor` claim. See 5.1 for how a condition is evaluated.
- Every comparison in `when` is shape checked when the policy is parsed: `isNull` takes `true` or `false`, `in` and `nin` a non empty array of scalars, `startsWith` a string, every other operator a single scalar. `contains` accepts a string, number, or boolean as the member to look for in an array claim. Anything else is `INVALID_POLICY` with a path to the comparison's `value`, for example `["rules", 0, "when", "and", 1, "value"]`. A malformed comparison could leave a deny rule that never fires.
- `rowFilter` uses the filter grammar over entity fields (hidden ones included). Values may be `{ "$principal": "<path>" }`, substituted at plan time. A resolved array is copied into the plan, never shared with the principal or the policy, and literal arrays in the policy are copied the same way.
- Row filter literals are shape checked at parse time too: `isNull` needs a boolean, `in` and `nin` a non empty scalar list, `startsWith` a string, and other operators a scalar. Mistakes are `INVALID_POLICY` with a path to the bad value under `["rules", <index>, "rowFilter", ...]`. A field absent from the rule's entity is also `INVALID_POLICY`. Principal references may stand in for a scalar or list, their resolved shape and field type are checked at plan time and a mismatch is `FORBIDDEN`. Field type checks on literals still run at plan time, so an invalid datetime literal in a row filter is `FORBIDDEN` too.
- **Fail closed.** If a `$principal` path is missing, is `null`, is an object, is an empty array, is an empty string, is an array containing an empty string, or gives a value that does not type check against the field, the query is `FORBIDDEN`. So a missing claim can never widen access, and neither can a blank one, since `""` would turn `contains` or `startsWith` into match everything.
- `fields` is either `{ "allow": [...] }` or `{ "deny": [...] }` over exposed fields. A denied field cannot be selected, filtered, or sorted (`FIELD_FORBIDDEN`), which blocks inference through filters. A field is denied when a deny list names it or an allow list leaves it out, and that goes for a relation's `from` key too: a denied key closes every relation built on it (see 4). Hidden fields can be named in either list, so a rule with an allow list must name a hidden relation key to keep that relation usable.
- `maxLimit` caps `limit`. `minGroupSize` suppresses `count` results (see 7). It is `INVALID_POLICY` (path `["rules", <index>, "minGroupSize"]`) on a rule whose `actions` include `find`, since `find` returns the rows themselves and the threshold would protect nothing. Give counts a rule of their own. Now the same goes across rules: suppression only protects filters on fields the principal cannot reach through `find`. If another rule lets the same principal `find` on the entity and filter on the same fields, a `find` with the count's filter lists the rows, and their number is the exact count. Nothing checks this when the policy is parsed, since telling whether two `when` conditions can both hold is not reliable, so it is on the policy author: give the `find` rule a `fields` list that leaves out whatever the count is meant to guard.
- Wildcard (`*`) rules cannot have `rowFilter`, `fields`, `maxLimit`, or `minGroupSize`.
- **No unreachable rules.** A rule is `INVALID_POLICY` (path `["rules", <index>]`) when an earlier rule with no `when` has the same entity (or `*`) and lists every action the later rule lists. That earlier rule always matches first, so the later one is dead code, and dead code in a policy usually means somebody thinks a rule applies when it never does. An earlier rule that has a `when` never shadows anything, since its condition may not hold.
- Rule ids must be unique (`INVALID_POLICY`).

Once parsed, the catalog and policy are deep frozen. Nothing downstream (the planner, an adapter, a host plugin) can mutate shared policy state between requests, and plans never alias it.

### 5.1 Evaluating `when`

So `when` uses three valued (Kleene) logic: a comparison is true, false, or **unknown**. Think of unknown as "the token did not say", which is different from "the token said no".

- A missing attribute (absent, or JSON `null`) is unknown for every operator except `isNull`, which is always true or false.
- `not` of unknown is unknown. `and` is false if any child is false, otherwise unknown if any child is unknown, otherwise true. `or` is true if any child is true, otherwise unknown if any child is unknown, otherwise false.
- **Only a definite true matches.** Unknown never matches, even under `not`. So `{ "not": { "field": "claims.contractor", "op": "eq", "value": true } }` does not match a principal with no `contractor` claim; to match those, say so with `isNull`.
- A present attribute with the wrong shape is unknown too, exactly like a missing one: `eq` against an array claim, `contains` on a string claim, `contains` on an array with no member of the literal's type or with any member that is not a scalar, `"true"` compared to `true`, an ordered operator on anything that is not a finite number or ISO datetime, or `in` against a list with no item of the claim's type. So a host that sends `contractor: "yes"` instead of `true` can never satisfy `not(contractor eq true)`.
- Now an impossible calendar date or time on either side of an ordered comparison is unknown too, even when a date parser would roll it forward. Neither an invalid datetime claim nor an invalid datetime literal can become a match through `not`. String equality and string operators still treat strings as strings, since principal attributes have no declared field type.

Operators on principal attributes:

| Operator | Matches when |
|---|---|
| `eq`, `ne` | the attribute is a scalar and is (or is not) strictly equal to the value |
| `in`, `nin` | the attribute is a scalar and is (or is not) in the literal array |
| `contains` | the attribute is an array and has the value as a member. Array membership only, there is no substring matching, so `"superadmin"` never contains `"admin"`. An array with a member that is not a scalar, or a non empty array with no member of the value's type (`["13"]` against `13`), is unknown, so `not(contains)` cannot match it. An empty array contains nothing, which is a definite false |
| `startsWith` | both are strings and the attribute starts with the value |
| `lt`, `lte`, `gt`, `gte` | both are finite numbers, compared numerically, or both are ISO 8601 datetime strings, compared by instant (so `2026-01-01T01:00:00+01:00` and `2026-01-01T00:00:00Z` are the same instant). A datetime with no offset is UTC, never the host's local time, so rule matching does not depend on the server's timezone. Plain strings, mixed types, and anything else never match |
| `isNull` | the attribute is missing (value `true`) or present (value `false`) |

## 6. Planning

Given a catalog, policy, principal, and untrusted query, `plan` proceeds in this order and stops at the first error:

1. Validate the principal against `principal.schema.json`. `INVALID_REQUEST`. The host builds the principal, so an invalid one is a host bug, but it is still refused rather than trusted.
2. Bound the raw query before parsing it: at most 64 levels of nesting and 10000 JSON nodes (every object, array, and scalar counts). `QUERY_TOO_COMPLEX` with an empty `path`, since nothing has been parsed yet to point into. The walk must not recurse, otherwise the guard is the stack overflow it is meant to prevent.
3. Parse the query shape. `INVALID_REQUEST`
4. Look up the entity. `UNKNOWN_ENTITY`
5. Match a rule for `(entity, op)`. `FORBIDDEN`
6. Resolve the row filter. `FORBIDDEN` (fail closed)
7. Check filter depth and size, then every comparison: field, use, operator, value. `QUERY_TOO_COMPLEX`, `UNKNOWN_FIELD`, `FIELD_FORBIDDEN`, `INVALID_FIELD_USE`, `UNSUPPORTED_OPERATOR`, `TYPE_MISMATCH`
8. For `find`: field count and offset limits come before step 5. Then selected fields in order. A relation field needs the root rule not to deny the relation's `from` key, otherwise it is `FIELD_FORBIDDEN` with the path of that relation field in `fields`. Then it matches a `find` rule on the related entity, and that rule's row filter and field access apply to the join. Then `orderBy`, then the limit.

The plan's `where` is the row filter alone, the user filter alone, or `{ "and": [rowFilter, userFilter] }` when both exist, row filter first. Adapters must apply `where` exactly and must apply each join's `where` to the joined rows, so a related row the principal cannot see comes back as `null` rather than filtering out the parent.

`limit` is `min(rule.maxLimit, entity.maxLimit ?? limits.maxLimit)`, the default is `min(entity.defaultLimit ?? limits.defaultLimit, that max)`, and a larger request is clamped (notice `LIMIT_CLAMPED`).

Every plan carries `audit: { sub, act, rule }` so logs show who asked, which agent asked for them, and which rule allowed it.

Names coming from the query (entities, fields, relations) are looked up as own keys only. Now in JavaScript a plain object lookup of `constructor` or `__proto__` finds something on the prototype, which is exactly how an attacker reaches things nobody declared, so those names answer `UNKNOWN_ENTITY` or `UNKNOWN_FIELD` like any other undeclared name. Ports in other languages get this for free with a real map type, but should test it anyway.

`plan` never throws. Any unexpected failure inside it becomes `INVALID_REQUEST` with a generic message, so a bug or a hostile input turns into a refusal rather than a crash or an unhandled exception in the host. The message never repeats what was thrown, since that text can describe internals.

### 6.1 Tool descriptions

So the tool definition handed to the LLM (name, description, and query JSON Schema) is part of the access surface too, since it tells the model what exists.

- The host-facing tool helper (`ward.tool(principal, options?)` in TypeScript, where options is `{ name?: string, detail?: "full" | "entities" }`) requires a principal. The description lists only the entities the principal can reach, the actions it can use on each, the fields its matched rule lets it see, and only the relations it could actually select: the root entity's `find` rule does not deny the relation's `from` key, and the principal can `find` the target entity. The query schema's `entity` enum is narrowed to the same entities. When nothing is reachable the description says so. Detail defaults to `"full"`; `"entities"` omits fields and relations while keeping the same principal scope. A custom name goes in the options object, for example `ward.tool(principal, { name: "store_query" })`.
- Called on a catalog alone with no policy and principal (`describeTool(catalog)` in TypeScript), it describes every exposed field, relation, and action. That is a developer view of the whole catalog, for docs and debugging, and must not be handed to an LLM acting for a user.
- Hidden (`exposed: false`) fields never appear in either view. A relation over a hidden key is still listed when the rules above allow it, which is the catalog author's choice (see 4).

Now `find` and `count` can match different rules, so their visible fields can differ too. A full description lists fields separately for each action when that happens, which tells the model which fields it may use in each query. When the fields are the same, or only one action is available, keep a single field list. Entity-only descriptions stay the same.

## 7. Shaping results

Adapters return `{ "rows": [...] }` for `find` or `{ "count": n }` for `count`. `shape` re-enforces the plan:

- Each row is projected to exactly `select` plus one nested object (or `null`) per join, projected to that join's `select`. Extra columns an adapter returned are dropped, missing ones become `null`. Only a row's own properties count, so in JavaScript a value inherited through the prototype is missing too, for the root row and the joined object alike.
- Rows past `limit` are dropped (notice `ROWS_TRUNCATED`).
- If `minGroupSize` is set and `count < minGroupSize`, zero included, the result is `{ "count": null, "suppressed": true }` (notice `SMALL_GROUP_SUPPRESSED`). The notice message must not reveal the threshold, otherwise the LLM learns the bound it is being kept under. Zero is suppressed on purpose: if it came back as `0`, then "0 versus suppressed" would say whether anybody matches, and a binary search over one person's salary (`name eq X and salary gte N`) would recover it in about 20 counts.
- Malformed adapter output is `INVALID_RESULT`. Catalog fields are all scalars, so an object or array under any selected field, root or joined, makes the whole result `INVALID_RESULT` rather than handing the nested value to the model. Values are converted to JSON first (dates to ISO strings, big integers to numbers or strings, binary to base64), so those pass.
- `shape` never throws. Any unexpected failure while shaping becomes `INVALID_RESULT`.

Now `minGroupSize` protects a single count, not a series of them. Someone who can count everyone in sales (40) and everyone in sales hired before March (39) can subtract the two and learn about a group of one, even though neither count was small. This differencing attack is a known limitation of 0.1 (see 10); if it matters for your data, deny the fields that allow narrow slices with the rule's `fields`, or do not grant `count` on that entity at all.

Suppression also only protects filters on fields the principal cannot reach through `find` (see 5). A count rule with `minGroupSize` next to a `find` rule for the same principal and entity guards nothing for the fields the `find` rule allows, because listing the rows with the same filter gives the exact count. So the `find` rule's `fields` should leave out the fields the threshold is there for, `tier` say, and keep the ones lookups need.

So suppression also does not stop padding. Someone who knows a group of five (say, everyone in ops) can count `department eq "ops" or (name eq X and salary gte N)`, and the answer is 5 or 6, both above the threshold, so the target's bit comes back unsuppressed. Same advice as for differencing.

## 8. Errors and notices

Errors are `{ code, message, path }`. `path` is a JSON path into the query. `code` and `path` are normative. `message` is for humans and LLMs and may differ between implementations. Messages should be specific enough for an LLM to fix its query in one retry.

`FORBIDDEN` messages must not reveal which rule or claim failed.

Entity existence is disclosed on purpose. An entity the principal cannot touch answers `FORBIDDEN`, an entity that does not exist answers `UNKNOWN_ENTITY`, so a caller can tell the two apart. That is accepted: entity names are schema, not secrets, and a clear `UNKNOWN_ENTITY` is what lets an LLM fix a typo in one retry. Fields are different, a hidden field answers exactly like a missing one (see 4), because column names such as `tenantId` or `salaryBand` can be sensitive. If an entity name itself is sensitive, leave it out of the catalog.

`SMALL_GROUP_SUPPRESSED` messages must not reveal `minGroupSize`.

`INVALID_CATALOG` and `INVALID_POLICY` are configuration errors, raised when the documents are parsed, never during a query. `path` points into the catalog or policy document.

Notices are `{ code, message }`, compared by code only.

### 8.1 Adapter and host codes

Some codes never come out of `plan` or `shape`, they belong to the code around the core:

| Code | Raised by | Meaning |
|---|---|---|
| `UNAUTHENTICATED` | host | the token could not be verified, so there is no principal |
| `ADAPTER_MISCONFIGURED` | adapter | the plan names an entity or field the adapter has no mapping for, or the plan itself is malformed. This is a host bug, not something the LLM can fix |
| `EXECUTION_FAILED` | adapter | the data source failed. Messages must not echo SQL text or parameter values |

Host tool boundaries expose exactly `{ code, message, path }`, with no extra error properties. `EXECUTION_FAILED`, `ADAPTER_MISCONFIGURED`, and `INVALID_RESULT` keep their code but use a generic message and an empty path. Every `UNAUTHENTICATED` becomes `{ code: "UNAUTHENTICATED", message: "Authentication failed", path: [] }`. Other errors preserve their code, message, and path, but only when they are well formed: a code from the list in this section, a string message, and a path of strings and non negative integers. Anything else becomes the generic `EXECUTION_FAILED` with an empty path, so the boundary is an allow list, not a filter over known bad codes.

So a JWT helper that maps an actor's subject to the principal's `act` must refuse an actor object that itself contains `act`. A delegation chain cannot fit in that single actor field, silently dropping earlier actors would lose identity information. Any nested `act`, even a null or malformed one, gets the same generic `UNAUTHENTICATED` response.

The host pipeline plans for a verified principal, executes the plan, and shapes the result. It never throws: executor exceptions and unexpected failures become generic `EXECUTION_FAILED` errors. Now an error the executor returns is never a planner error, whatever code it carries, so the model always gets a withheld one: `EXECUTION_FAILED`, `ADAPTER_MISCONFIGURED`, and `INVALID_RESULT` keep their code, and any other code (a `TYPE_MISMATCH` built from a driver message, say) becomes `EXECUTION_FAILED`. Original exceptions and every error the executor returns go to `onError(error, stage)` for host logging only, the original also goes into the audit event, and a throwing hook cannot break the call. Audit hooks are awaited, their failures go to `onAuditError`, and neither hook can break a call. Before a plan exists, audit entity names must be own properties of the catalog and operations must be `find` or `count`, otherwise each value is null.

### 8.2 Adapter semantics

So adapters must agree on a few things the planner can't enforce:

- Comparisons follow SQL three valued logic. A NULL column never matches `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `in`, `nin`, `contains`, or `startsWith`, and `not` over an unknown stays unknown, so rows with NULL in a compared column are excluded by `ne`, `nin`, and `not`. Use `isNull` to reach them.
- A datetime with no offset is UTC, whatever time zone the data source's session is set to. So an adapter normalizes every value it compares with a date or time column itself rather than handing the raw text to the database, and refuses column types it cannot compare that way.
- Results go the same way. So an adapter returns a selected datetime as an ISO 8601 UTC string, `YYYY-MM-DDTHH:mm:ss.sssZ`, and a date as `YYYY-MM-DD`, whatever its driver hands back and whatever time zone or date style the session uses. A datetime stored without a zone is UTC wall clock, so it gets the `Z` too. Now the protocol carries milliseconds, so finer precision is truncated, never rounded, since rounding can push a value into the next second or even the next day. A value with no such form (infinity, a date before year 1, a year past 9999) fails the query rather than being dropped or guessed at, and NULL stays `null`. Only the returned value changes, filtering and sorting still run on the stored value.
- `contains` and `startsWith` are literal and case sensitive. Wildcard characters in the value (`%` and `_` in SQL) must be escaped.
- No implicit tiebreak is added to `orderBy`, so paging over non unique sort keys is only as stable as the data source makes it.

## 9. Conformance

Each file in `conformance/` is a suite: a catalog, a policy, named principals, and cases.

- `"type": "plan"` cases give a principal (a name or an inline object) and a query, and expect either a `plan` or an `error`.
- `"type": "shape"` cases give a plan and raw adapter output, and expect a `result` or an `error`.
- `"type": "policy"` cases give a policy of their own, parsed against the suite's catalog, and expect an `error`. They pin the checks that run when a policy is parsed rather than during a query.

When comparing, notices are reduced to their codes, and error `path` is checked only when the case gives one.

## 10. Out of scope for 0.1

Writes, aggregates beyond `count`, filtering or sorting on relation fields, to-many relations, cursor pagination, rate limiting (a host concern), and token verification (a host concern, see the `@wardql/*` host helpers once they land).

### Known limitations

- **Count differencing.** `minGroupSize` suppresses each small count on its own, it does not stop a caller from combining several counts (A minus B) to learn about a smaller group. Rate limiting and auditing at the host make this slower and visible, not impossible.
- **Count padding.** Suppression does not stop a caller from combining a group it already knows with a target through `or` (known group or target) so the count crosses the threshold and the target's contribution shows up as plus one (see 7). Same mitigations as differencing.
- **Suppression next to `find`.** `minGroupSize` does nothing for a filter the same principal can also run as a `find`, since the rows come back and can be counted. Whether a `find` rule and a count rule can both match is not checked when the policy is parsed, so keep the threshold's fields out of the `find` rule's `fields` (see 5 and 7).
- **Entity existence is disclosed** through `UNKNOWN_ENTITY` versus `FORBIDDEN` (see 8). Accepted, since entity names are not secret.
