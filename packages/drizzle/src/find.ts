import { fail, ok, type FindPlan, type Join, type Result } from "@wardql/core";
import { asc, desc, type SQL } from "drizzle-orm";
import type { PgColumn, PgDatabase, PgTable } from "drizzle-orm/pg-core";
import { columnsOf, resolveColumn, resolveColumns, resolveTable, type TableMap } from "./columns";
import { translateFilter, type FilterScope } from "./filter";
import { buildJoinTargets, matchKey, relatedKey, type JoinTarget } from "./joins";
import { toOutputRow, toOutputSelection } from "./output";
import type { TemporalKind } from "./temporal";

// Any Drizzle Postgres database or transaction, whatever its driver and schema generics
export type DrizzlePgDatabase = PgDatabase<any, any, any>;

type Row = Record<string, unknown>;

/** Everything needed to run a find plan, already resolved against the tables */
export interface FindStatement {
  readonly table: PgTable;
  // Date/time columns are selected as ISO 8601 UTC text, listed in temporalKeys
  readonly selection: Readonly<Record<string, PgColumn | SQL>>;
  readonly temporalKeys: ReadonlyMap<string, TemporalKind>;
  readonly joins: readonly JoinTarget[];
  readonly where: SQL | undefined;
  readonly orderBy: readonly SQL[];
}

function buildOrderBy(root: FilterScope, plan: FindPlan): Result<readonly SQL[]> {
  const fields = plan.orderBy.map((order) => order.field);
  const [error, columns] = resolveColumns(root.columns, root.entity, fields, ["orderBy"]);
  if (error) {
    return fail(error);
  }
  return ok(columns.map((column, index) => (plan.orderBy[index]?.direction === "desc" ? desc(column) : asc(column))));
}

function buildRootSelection(root: FilterScope, plan: FindPlan): Result<Record<string, PgColumn>> {
  const [error, columns] = resolveColumns(root.columns, root.entity, plan.select, ["select"]);
  if (error) {
    return fail(error);
  }
  return ok(Object.fromEntries(columns.map((column, index) => [plan.select[index], column])));
}

/**
 * Resolves a find plan against the mapped tables without touching the database
 * @params tables - entity name to table
 * @params plan - the find plan
 * @returns {Result<FindStatement>} - the resolved statement, or a mapping error
 */
export function buildFindStatement(tables: TableMap, plan: FindPlan): Result<FindStatement> {
  const [tableError, table] = resolveTable(tables, plan.entity, ["entity"]);
  if (tableError) {
    return fail(tableError);
  }
  const root: FilterScope = { entity: plan.entity, columns: columnsOf(table) };

  const [selectError, rootSelection] = buildRootSelection(root, plan);
  if (selectError) {
    return fail(selectError);
  }
  const [joinError, joins] = buildJoinTargets(tables, root, plan.joins);
  if (joinError) {
    return fail(joinError);
  }
  const [whereError, where] = plan.where ? translateFilter(plan.where, root) : ok(undefined);
  if (whereError) {
    return fail(whereError);
  }
  const [orderError, orderBy] = buildOrderBy(root, plan);
  if (orderError) {
    return fail(orderError);
  }

  const columns = joins.reduce((merged, join) => ({ ...merged, ...join.selection }), rootSelection);
  const { selection, temporalKeys } = toOutputSelection(columns);
  return ok({ table, selection, temporalKeys, joins, where, orderBy });
}

function nestRelated(join: Join, flat: Row): Row | null {
  const isMatched = flat[matchKey(join.relation)] !== null && flat[matchKey(join.relation)] !== undefined;
  if (!isMatched) {
    return null;
  }
  return Object.fromEntries(join.select.map((field) => [field, flat[relatedKey(join.relation, field)]]));
}

// Rebuilds the row shape core expects, with each relation nested under its name
function nestRow(plan: FindPlan, flat: Row): Row {
  const root = plan.select.map((field) => [field, flat[field]] as const);
  const related = plan.joins.map((join) => [join.relation, nestRelated(join, flat)] as const);
  return Object.fromEntries([...root, ...related]);
}

// Any date/time value that cannot be returned as ISO 8601 fails the whole find
function toOutputRows(flatRows: readonly Row[], temporalKeys: ReadonlyMap<string, TemporalKind>): Result<Row[]> {
  const converted = flatRows.map((flat) => toOutputRow(flat, temporalKeys));
  const failed = converted.find(([error]) => error !== null);
  if (failed?.[0]) {
    return fail(failed[0]);
  }
  return ok(converted.flatMap(([, row]) => (row ? [row] : [])));
}

/**
 * Runs a find plan and returns rows shaped for core's `shapeResult`
 * @params db - the Drizzle Postgres database
 * @params tables - entity name to table
 * @params plan - the find plan
 * @returns {Promise<Result<{ rows: Row[] }>>} - the rows, or a mapping error
 */
export async function runFind(db: DrizzlePgDatabase, tables: TableMap, plan: FindPlan): Promise<Result<{ rows: Row[] }>> {
  const [error, statement] = buildFindStatement(tables, plan);
  if (error) {
    return fail(error);
  }

  const base = db.select(statement.selection).from(statement.table).$dynamic();
  const joined = statement.joins.reduce((query, join) => query.leftJoin(join.table, join.on), base);
  const flatRows: Row[] = await joined
    .where(statement.where)
    .orderBy(...statement.orderBy)
    .limit(plan.limit)
    .offset(plan.offset);
  const [outputError, outputRows] = toOutputRows(flatRows, statement.temporalKeys);
  if (outputError) {
    return fail(outputError);
  }
  return ok({ rows: outputRows.map((flat) => nestRow(plan, flat)) });
}
