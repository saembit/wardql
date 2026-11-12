import { z } from "zod";
import { fieldPathSchema, identifierSchema } from "./common";
import { filterSchema } from "./filter";

export const orderBySchema = z.strictObject({
  field: identifierSchema,
  direction: z.enum(["asc", "desc"]).default("asc"),
});

/**
 * Builds the query schema, optionally narrowing `entity` to a known list for tool definitions
 * @params entitySchema - schema for the entity name
 * @returns {z.ZodDiscriminatedUnion} - the query schema
 */
export function makeQuerySchema(entitySchema: z.ZodType<string> = identifierSchema) {
  const entity = entitySchema.describe("Entity to query");
  const where = filterSchema
    .optional()
    .describe("Filter. Comparison {field, op, value} or {and: [...]}, {or: [...]}, {not: ...}");

  const findQuerySchema = z.strictObject({
    op: z.literal("find").describe("List rows"),
    entity,
    fields: z.array(fieldPathSchema).min(1).describe("Fields to return, `relation.field` for related data"),
    where,
    orderBy: z.array(orderBySchema).optional(),
    limit: z.int().positive().optional(),
    offset: z.int().nonnegative().optional(),
  });

  const countQuerySchema = z.strictObject({
    op: z.literal("count").describe("Count matching rows"),
    entity,
    where,
  });

  return z.discriminatedUnion("op", [findQuerySchema, countQuerySchema]);
}

export const querySchema = makeQuerySchema();

/**
 * Builds the flat object schema advertised to LLMs as a tool input. Tool APIs (MCP, several model
 * providers) need `type: "object"` at the root, so `find` and `count` share one object here and
 * the planner enforces the per op rules with `querySchema`
 * @params entitySchema - schema for the entity name, usually an enum of what the user can reach
 * @returns {z.ZodObject} - the flat tool input schema
 */
export function makeToolInputSchema(entitySchema: z.ZodType<string> = identifierSchema) {
  return z.strictObject({
    op: z.enum(["find", "count"]).describe('"find" lists rows, "count" counts matching rows'),
    entity: entitySchema.describe("Entity to query"),
    fields: z
      .array(fieldPathSchema)
      .min(1)
      .optional()
      .describe('Required for "find". Fields to return, `relation.field` for related data'),
    where: filterSchema
      .optional()
      .describe("Filter. Comparison {field, op, value} or {and: [...]}, {or: [...]}, {not: ...}"),
    orderBy: z.array(orderBySchema).optional().describe('"find" only'),
    limit: z.int().positive().optional().describe('"find" only'),
    offset: z.int().nonnegative().optional().describe('"find" only'),
  });
}

export type Query = z.output<typeof querySchema>;
export type FindQuery = Extract<Query, { op: "find" }>;
export type CountQuery = Extract<Query, { op: "count" }>;
export type QueryInput = z.input<typeof querySchema>;
export type OrderBy = z.output<typeof orderBySchema>;
