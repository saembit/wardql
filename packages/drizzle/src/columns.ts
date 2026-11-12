import { fail, ok, type ErrorPath, type Result } from "@wardql/core";
import { getTableColumns, is } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { unmappedEntityError, unmappedFieldError } from "./errors";

/** Catalog entity name to the Drizzle table that stores it */
export type TableMap = Readonly<Record<string, PgTable>>;

/** Catalog field name to column, keyed by the table's JS property names */
export type ColumnMap = Readonly<Record<string, PgColumn>>;

/**
 * Looks up the Drizzle table mapped to a catalog entity
 * @params tables - entity name to table
 * @params entity - catalog entity name
 * @params path - JSON path into the plan, used in the error
 * @returns {Result<PgTable>} - the table, or an error when nothing is mapped
 */
export function resolveTable(tables: TableMap, entity: string, path: ErrorPath): Result<PgTable> {
  // Own keys only, so names like `constructor` never resolve off the prototype
  const table = Object.hasOwn(tables, entity) ? tables[entity] : undefined;
  if (!table || !is(table, PgTable)) {
    return fail(unmappedEntityError(entity, path));
  }
  return ok(table);
}

/**
 * Reads the columns of a table or table alias by JS property name
 * @params table - a Drizzle pgTable or an alias of one
 * @returns {ColumnMap} - property name to column
 */
export function columnsOf(table: PgTable): ColumnMap {
  return getTableColumns(table);
}

/**
 * Looks up the column mapped to a catalog field
 * @params columns - the entity's columns
 * @params entity - catalog entity name, used in the error
 * @params field - catalog field name
 * @params path - JSON path into the plan, used in the error
 * @returns {Result<PgColumn>} - the column, or an error when nothing is mapped
 */
export function resolveColumn(
  columns: ColumnMap,
  entity: string,
  field: string,
  path: ErrorPath,
): Result<PgColumn> {
  const column = Object.hasOwn(columns, field) ? columns[field] : undefined;
  if (!column) {
    return fail(unmappedFieldError(entity, field, path));
  }
  return ok(column);
}

/**
 * Looks up several columns, stopping at the first one that is not mapped
 * @params columns - the entity's columns
 * @params entity - catalog entity name, used in the error
 * @params fields - catalog field names
 * @params path - JSON path of the field list in the plan
 * @returns {Result<readonly PgColumn[]>} - columns in field order, or the first error
 */
export function resolveColumns(
  columns: ColumnMap,
  entity: string,
  fields: readonly string[],
  path: ErrorPath,
): Result<readonly PgColumn[]> {
  const resolved = fields.map((field, index) => resolveColumn(columns, entity, field, [...path, index]));
  const failed = resolved.find(([error]) => error !== null);
  if (failed?.[0]) {
    return fail(failed[0]);
  }
  return ok(resolved.flatMap(([, column]) => (column ? [column] : [])));
}
