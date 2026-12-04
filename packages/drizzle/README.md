<div align="center">

# @wardql/drizzle

**Run wardql's policy-scoped plans through Drizzle and Postgres.**

[![npm](https://img.shields.io/npm/v/@wardql/drizzle)](https://www.npmjs.com/package/@wardql/drizzle) [![CI](https://github.com/saembit/wardql/actions/workflows/ci.yml/badge.svg)](https://github.com/saembit/wardql/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/saembit/wardql/blob/main/LICENSE)

</div>

## 📖 About

So this package is the Postgres execution side of wardql. Give it a plan from `@wardql/core` and your Drizzle database plus tables, and `execute` resolves to `[error, { rows } | { count }]`, then that raw output goes into `ward.shape(plan, raw)` to produce the result you return.

The planner decides what a principal may ask for, this adapter only turns that already policy-scoped plan into parameterized Drizzle SQL. It does not authenticate anybody, and it does not expose driver errors to callers.

## ✨ Features

- **Postgres through Drizzle**: accepts a Drizzle Postgres database or transaction and `pgTable` definitions.
- **Startup mapping checks**: pass `catalog: ward.catalog` and catch missing entity or field mappings before the first query.
- **Finds and counts**: returns raw rows for `find` plans and a raw count for `count` plans, ready for `ward.shape`.
- **Safe failures**: mapping and malformed-plan failures are wardql errors, while raw database failures go only to `onError`.
- **Spec-aligned values**: parameterized filters, SQL NULL behavior, literal case-sensitive text matching, and UTC handling for offset-less datetimes.

## ⚙️ Installation

```sh
pnpm add @wardql/drizzle @wardql/core drizzle-orm
```

## 🚀 Usage

```ts
import { createWard } from "@wardql/core";
import { createDrizzleExecutor } from "@wardql/drizzle";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
});

const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  customerId: text("customer_id"),
  status: text("status").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

const tables = { customers, orders };

const ward = createWard({
  catalog: {
    entities: {
      customers: {
        fields: {
          id: { type: "string" },
          tenantId: { type: "string", exposed: false },
          name: { type: "string" },
        },
      },
      orders: {
        fields: {
          id: { type: "string" },
          tenantId: { type: "string", exposed: false },
          customerId: { type: "string" },
          status: { type: "string" },
          createdAt: { type: "datetime" },
        },
        relations: {
          customer: { kind: "one", entity: "customers", from: "customerId", to: "id" },
        },
      },
    },
  },
  policy: {
    rules: [{
      id: "orders-staff",
      entity: "orders",
      actions: ["find", "count"],
      when: { field: "claims.roles", op: "contains", value: "staff" },
      rowFilter: { field: "tenantId", op: "eq", value: { $principal: "claims.tenantId" } },
    }],
  },
});

// `db` is your initialized Drizzle Postgres database or transaction
const executor = createDrizzleExecutor({
  db,
  tables,
  catalog: ward.catalog,
  onError: (error, plan) => console.error("wardql query failed", { error, plan }),
});

const principal = { sub: "u_alice", claims: { tenantId: "t1", roles: ["staff"] } };
const [planError, plan] = ward.plan(principal, {
  op: "find",
  entity: "orders",
  fields: ["id", "status", "createdAt"],
  limit: 20,
});
if (planError) {
  throw new Error(planError.message);
}

const [executeError, raw] = await executor.execute(plan);
if (executeError) {
  throw new Error(executeError.message);
}

const [shapeError, result] = ward.shape(plan, raw);
if (shapeError) {
  throw new Error(shapeError.message);
}

console.log(result);
```

Now `raw` is deliberately not the final response. `ward.shape` validates and applies the last result-side rules, so keep the three stages together: `ward.plan`, `executor.execute`, `ward.shape`.

## 🗺️ Mapping tables to the catalog

So `tables` maps a catalog entity name to its `pgTable`, for example `{ customers, orders }`. Catalog field names must be the table's JavaScript property names, not the SQL column names, so `tenantId` maps to `text("tenant_id")`, not a catalog field named `tenant_id`.

Hidden fields still need columns. A field with `exposed: false` is commonly what a policy uses for a tenant filter, and the executor must resolve it even though it never returns it to the caller.

Pass `catalog: ward.catalog` to `createDrizzleExecutor` to check every catalog entity and field once at creation. A missing table or column throws `WardConfigError`, since that is a startup configuration bug. If you need the same check as a value, call `checkDrizzleMapping(catalog, tables)`, which returns `[error, value]`.

Now date/time columns get one more check, and it runs both ways. A `timestamp`, `timestamptz`, or `date` column, in string or date mode, must back a `datetime` field, and a `datetime` field must be backed by one of those three. So a `datetime` field over a `text`, `varchar`, or any other column is refused with `ADAPTER_MISCONFIGURED`, otherwise its values would be bound raw and compared as strings while the planner compares instants. `time`, `time with time zone`, and `interval` columns are refused too, since a datetime cannot be compared with them without leaning on the session `TimeZone`; keep them out of the catalog or expose them some other way.

Treat passing `catalog` as required. A plan names fields but carries no field types, so at query time the adapter cannot tell a `datetime` field over a `text` column from an ordinary `string` field, and without `catalog` that mistake goes undetected. The check at creation is the only thing that guarantees every `datetime` field sits on a real date/time column.

## 🔗 Relations and joins

Now a one-level many-to-one relation in a plan becomes a left join. The adapter applies the related entity's policy filter from the plan in the join's `ON` condition, so a related row that is not allowed becomes `null` without removing its parent row. To-many relations and nested relation joins are outside this adapter's scope.

## 🧩 Query semantics

So Postgres does the comparison work, which means SQL's three-valued NULL logic applies: comparisons against NULL, including `ne`, `nin`, and `not` over an unknown comparison, do not match rows. Use `isNull` when NULL rows are what you want.

- Offset-less datetime strings are read as UTC, and that holds whatever the Postgres session `TimeZone` is and whatever Drizzle `mode` the column uses. Every value compared with a date/time column is parsed by wardql and bound with an explicit cast: a `timestamptz` column gets the UTC instant, a `timestamp` column (without time zone) is treated as UTC wall clock time, and a `date` column counts as midnight UTC of its day, so `gte "2026-06-01T10:00:00Z"` does not match `2026-06-01`.
- Selected date/time columns, root and joined, come back as ISO 8601 UTC strings whatever the Drizzle `mode` and whatever the session `TimeZone` and `DateStyle`: `timestamptz` and `timestamp` as `YYYY-MM-DDTHH:mm:ss.sssZ` (a `timestamp` is UTC wall clock, so it gets the `Z`), `date` as `YYYY-MM-DD`. The formatting happens in the select list with `to_char`, which never reads `DateStyle`, after an explicit `AT TIME ZONE 'UTC'`, so no session setting can move it. Postgres stores microseconds but wardql returns milliseconds, so the extra digits are truncated, never rounded, and `23:59:59.999999` stays on its own day. NULL stays `null`. Filters and `orderBy` still use the real column, not the text.
- A stored value with no ISO 8601 form, such as `infinity`, a BC date, or a year past 9999, fails the find with `EXECUTION_FAILED` instead of being returned as `null` or as the wrong year.
- `contains` and `startsWith` use literal, case-sensitive Postgres `LIKE`; `%`, `_`, and backslashes are escaped with `escapeLikePattern` before the pattern is bound.
- No implicit tiebreak is added to `orderBy`, so a page sorted on non-unique values is only as stable as Postgres makes it.

## ⚠️ Errors

| Code | Meaning |
|---|---|
| `ADAPTER_MISCONFIGURED` | An entity or field has no table or column mapping, a date/time column is of an unsupported type or backs a field that is not a `datetime`, a `datetime` field is not backed by a `timestamp`, `timestamptz`, or `date` column, or the plan is malformed |
| `EXECUTION_FAILED` | The database query failed, its caller-facing message carrying only the SQLSTATE when one is available, or a selected date/time value has no ISO 8601 form |

Now the raw driver error, including SQL and parameter detail, is sent to `onError(error, plan)` and never returned to the caller. Keep that hook for server-side logging and observability.

## 🧪 Development

```sh
pnpm --filter @wardql/drizzle test
pnpm --filter @wardql/drizzle typecheck
```
