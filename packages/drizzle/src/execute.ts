import { fail, fromZodError, ok, planSchema, type CountPlan, type Plan, type Result } from "@wardql/core";
import { count } from "drizzle-orm";
import { columnsOf, resolveTable, type TableMap } from "./columns";
import { toExecutionError } from "./errors";
import { translateFilter } from "./filter";
import { runFind, type DrizzlePgDatabase } from "./find";

/** Raw adapter output, the input to core's `shapeResult` */
export type DrizzleOutput = { readonly rows: Record<string, unknown>[] } | { readonly count: number };

export interface DrizzleExecutorOptions {
  /** A Drizzle Postgres database or transaction */
  readonly db: DrizzlePgDatabase;
  /** Catalog entity name to pgTable. Catalog fields map to columns by JS property name */
  readonly tables: TableMap;
  /** Receives the raw database error for server side logging, it is never returned to the caller */
  readonly onError?: (error: unknown, plan: Plan) => void;
}

export interface DrizzleExecutor {
  execute(plan: Plan): Promise<Result<DrizzleOutput>>;
}

async function runCount(db: DrizzlePgDatabase, tables: TableMap, plan: CountPlan): Promise<Result<{ count: number }>> {
  const [tableError, table] = resolveTable(tables, plan.entity, ["entity"]);
  if (tableError) {
    return fail(tableError);
  }
  const scope = { entity: plan.entity, columns: columnsOf(table) };
  const [whereError, where] = plan.where ? translateFilter(plan.where, scope) : ok(undefined);
  if (whereError) {
    return fail(whereError);
  }

  // Drizzle's count() is count(*) mapped to a JS number
  const [row] = await db.select({ count: count() }).from(table).where(where);
  return ok({ count: Number(row?.count ?? 0) });
}

function reportError(options: DrizzleExecutorOptions, error: unknown, plan: Plan): void {
  try {
    options.onError?.(error, plan);
  } catch {
    // A broken logger must not turn a returned error into a thrown one
  }
}

/**
 * Creates an executor that runs wardql plans against Postgres through Drizzle
 * @params options - the database, the entity to table map, and an optional error hook
 * @returns {DrizzleExecutor} - `execute(plan)` resolving to `[error, { rows } | { count }]`
 */
export function createDrizzleExecutor(options: DrizzleExecutorOptions): DrizzleExecutor {
  const { db, tables } = options;

  const execute = async (plan: Plan): Promise<Result<DrizzleOutput>> => {
    // Plans normally come straight from core, but never trust the shape at a boundary
    const parsed = planSchema.safeParse(plan);
    if (!parsed.success) {
      return fail(fromZodError("ADAPTER_MISCONFIGURED", parsed.error));
    }

    try {
      const checked = parsed.data;
      return checked.op === "find" ? await runFind(db, tables, checked) : await runCount(db, tables, checked);
    } catch (error: unknown) {
      reportError(options, error, plan);
      return fail(toExecutionError(error));
    }
  };

  return { execute };
}
