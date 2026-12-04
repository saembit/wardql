import { fail, ok, type Catalog, type ErrorPath, type FieldDefinition, type Result, type WardError } from "@wardql/core";
import type { PgColumn } from "drizzle-orm/pg-core";
import { columnsOf, resolveColumn, resolveTable, type TableMap } from "./columns";
import { malformedPlanError } from "./errors";
import { columnKindOf } from "./temporal";

// A date/time column is only safe behind a datetime field, and only in the kinds whose comparison
// with a UTC instant never goes through the session TimeZone. The reverse holds too: a datetime
// field over a text or other column would bind values raw and compare them as strings
function checkColumnType(field: FieldDefinition, column: PgColumn, path: ErrorPath): WardError | null {
  const kind = columnKindOf(column);
  if (kind === "unsupportedTemporal") {
    return malformedPlanError("Only timestamp, timestamptz, and date columns are supported for date/time values", path);
  }
  const isDatetimeField = field.type === "datetime";
  if (kind !== "other" && !isDatetimeField) {
    return malformedPlanError("A timestamp, timestamptz, or date column must back a `datetime` field", path);
  }
  if (kind === "other" && isDatetimeField) {
    return malformedPlanError("A `datetime` field must be backed by a timestamp, timestamptz, or date column", path);
  }
  return null;
}

// Checks one entity: it has a table, and every catalog field, hidden ones included, has a usable column
function checkEntity(catalog: Catalog, tables: TableMap, entity: string): WardError | null {
  const [tableError, table] = resolveTable(tables, entity, ["entities", entity]);
  if (tableError) {
    return tableError;
  }

  const columns = columnsOf(table);
  const fields = Object.entries(catalog.entities[entity]?.fields ?? {});
  for (const [field, definition] of fields) {
    const path = ["entities", entity, "fields", field];
    const [columnError, column] = resolveColumn(columns, entity, field, path);
    if (columnError) {
      return columnError;
    }
    const typeError = checkColumnType(definition, column, path);
    if (typeError) {
      return typeError;
    }
  }
  return null;
}

/**
 * Checks that every catalog entity has a Drizzle table and every catalog field a column,
 * so a mapping mistake shows up at startup instead of on the first query that touches it.
 * A date/time column must be timestamp, timestamptz, or date and must back a `datetime` field,
 * and a `datetime` field must be backed by one of those columns
 * @params catalog - the parsed catalog, for example `ward.catalog`
 * @params tables - catalog entity name to pgTable
 * @returns {Result<void>} - the first `ADAPTER_MISCONFIGURED` error found, with a path into the catalog
 */
export function checkDrizzleMapping(catalog: Catalog, tables: TableMap): Result<void> {
  // Entities are checked in catalog order so the reported error is stable
  for (const entity of Object.keys(catalog.entities)) {
    const error = checkEntity(catalog, tables, entity);
    if (error) {
      return fail(error);
    }
  }
  return ok(undefined);
}
