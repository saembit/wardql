import { fail, ok, type Catalog, type Result, type WardError } from "@wardql/core";
import { columnsOf, resolveColumn, resolveTable, type TableMap } from "./columns";

// Checks one entity: it has a table, and every catalog field, hidden ones included, has a column
function checkEntity(catalog: Catalog, tables: TableMap, entity: string): WardError | null {
  const [tableError, table] = resolveTable(tables, entity, ["entities", entity]);
  if (tableError) {
    return tableError;
  }

  const columns = columnsOf(table);
  const fields = Object.keys(catalog.entities[entity]?.fields ?? {});
  for (const field of fields) {
    const [columnError] = resolveColumn(columns, entity, field, ["entities", entity, "fields", field]);
    if (columnError) {
      return columnError;
    }
  }
  return null;
}

/**
 * Checks that every catalog entity has a Drizzle table and every catalog field a column,
 * so a mapping mistake shows up at startup instead of on the first query that touches it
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
