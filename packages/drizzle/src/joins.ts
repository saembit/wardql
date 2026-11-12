import { fail, ok, type Join, type Result } from "@wardql/core";
import { and, eq, type SQL } from "drizzle-orm";
import { alias, type PgColumn, type PgTable } from "drizzle-orm/pg-core";
import { columnsOf, resolveColumn, resolveColumns, resolveTable, type ColumnMap, type TableMap } from "./columns";
import { translateFilter, type FilterScope } from "./filter";

const JOIN_ALIAS_PREFIX = "__wardql_join_";

/** Flat result keys can never clash with a field, since identifiers hold no dots */
export const RELATION_SEPARATOR = ".";

/** A relation resolved to an aliased table, its ON condition, and its flat select keys */
export interface JoinTarget {
  readonly table: PgTable;
  readonly on: SQL;
  readonly selection: Readonly<Record<string, PgColumn>>;
}

/**
 * Names the flat result key that tells whether a related row matched
 * @params relation - the relation name
 * @returns {string} - the marker key
 */
export function matchKey(relation: string): string {
  return `${relation}${RELATION_SEPARATOR}`;
}

/**
 * Names the flat result key of a related column
 * @params relation - the relation name
 * @params field - the related field name
 * @returns {string} - the flat key
 */
export function relatedKey(relation: string, field: string): string {
  return `${relation}${RELATION_SEPARATOR}${field}`;
}

// The join's row filter lives in ON, so a hidden related row becomes null instead of dropping the parent
function buildOn(root: FilterScope, related: FilterScope, join: Join, index: number): Result<SQL> {
  const [fromError, fromColumn] = resolveColumn(root.columns, root.entity, join.from, ["joins", index, "from"]);
  if (fromError) {
    return fail(fromError);
  }
  const [toError, toColumn] = resolveColumn(related.columns, related.entity, join.to, ["joins", index, "to"]);
  if (toError) {
    return fail(toError);
  }

  const keysMatch = eq(fromColumn, toColumn);
  if (!join.where) {
    return ok(keysMatch);
  }
  const [whereError, where] = translateFilter(join.where, related, ["joins", index, "where"]);
  if (whereError) {
    return fail(whereError);
  }
  return ok(and(keysMatch, where) ?? keysMatch);
}

function buildSelection(columns: ColumnMap, join: Join, index: number): Result<Record<string, PgColumn>> {
  const [toError, toColumn] = resolveColumn(columns, join.entity, join.to, ["joins", index, "to"]);
  if (toError) {
    return fail(toError);
  }
  const [selectError, selected] = resolveColumns(columns, join.entity, join.select, ["joins", index, "select"]);
  if (selectError) {
    return fail(selectError);
  }

  // The join key is never null on a matched row, so it marks whether anything matched
  const entries = join.select.flatMap((field, position) => {
    const column = selected[position];
    return column ? [[relatedKey(join.relation, field), column] as const] : [];
  });
  return ok(Object.fromEntries([[matchKey(join.relation), toColumn], ...entries]));
}

/**
 * Resolves one plan join into an aliased table, ON condition, and flat selection
 * @params tables - entity name to table
 * @params root - the root entity's columns and name
 * @params join - the join from the plan
 * @params index - position of the join in the plan, used for the alias and error paths
 * @returns {Result<JoinTarget>} - the join target, or a mapping error
 */
export function buildJoinTarget(tables: TableMap, root: FilterScope, join: Join, index: number): Result<JoinTarget> {
  const [tableError, table] = resolveTable(tables, join.entity, ["joins", index, "entity"]);
  if (tableError) {
    return fail(tableError);
  }

  // Every join gets its own alias so one table can be joined more than once
  const aliased = alias(table, `${JOIN_ALIAS_PREFIX}${index}`);
  const related: FilterScope = { entity: join.entity, columns: columnsOf(aliased) };
  const [onError, on] = buildOn(root, related, join, index);
  if (onError) {
    return fail(onError);
  }
  const [selectionError, selection] = buildSelection(related.columns, join, index);
  if (selectionError) {
    return fail(selectionError);
  }
  return ok({ table: aliased, on, selection });
}

/**
 * Resolves every join in a plan, stopping at the first error
 * @params tables - entity name to table
 * @params root - the root entity's columns and name
 * @params joins - the joins from the plan
 * @returns {Result<readonly JoinTarget[]>} - join targets in plan order
 */
export function buildJoinTargets(tables: TableMap, root: FilterScope, joins: readonly Join[]): Result<readonly JoinTarget[]> {
  const built = joins.map((join, index) => buildJoinTarget(tables, root, join, index));
  const failed = built.find(([error]) => error !== null);
  if (failed?.[0]) {
    return fail(failed[0]);
  }
  return ok(built.flatMap(([, target]) => (target ? [target] : [])));
}
