import { z } from "zod";
import { fromZodError, wardError, type WardError } from "../errors";
import { fail, ok, type Result } from "../result";
import { deepFreeze, getOwn, identifierSchema } from "./common";

export const FIELD_TYPES = ["string", "integer", "number", "boolean", "datetime", "enum"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const fieldDefinitionSchema = z.strictObject({
  type: z.enum(FIELD_TYPES),
  values: z.array(z.string()).min(1).optional(),
  description: z.string().optional(),
  exposed: z.boolean().default(true),
  filterable: z.boolean().default(true),
  sortable: z.boolean().default(true),
});

export const relationDefinitionSchema = z.strictObject({
  kind: z.literal("one"),
  entity: identifierSchema,
  from: identifierSchema,
  to: identifierSchema,
  description: z.string().optional(),
});

export const entityDefinitionSchema = z.strictObject({
  description: z.string().optional(),
  fields: z.record(identifierSchema, fieldDefinitionSchema),
  relations: z.record(identifierSchema, relationDefinitionSchema).default({}),
  defaultLimit: z.int().positive().optional(),
  maxLimit: z.int().positive().optional(),
});

export const limitsSchema = z.strictObject({
  defaultLimit: z.int().positive().default(20),
  maxLimit: z.int().positive().default(100),
  maxOffset: z.int().nonnegative().default(10_000),
  maxFields: z.int().positive().default(50),
  maxOrderBy: z.int().positive().default(3),
  maxFilterDepth: z.int().positive().default(5),
  maxFilterNodes: z.int().positive().default(32),
  maxInValues: z.int().positive().default(100),
});

export const catalogSchema = z.strictObject({
  entities: z.record(identifierSchema, entityDefinitionSchema),
  limits: limitsSchema.prefault({}),
});

export type FieldDefinition = z.output<typeof fieldDefinitionSchema>;
export type RelationDefinition = z.output<typeof relationDefinitionSchema>;
export type EntityDefinition = z.output<typeof entityDefinitionSchema>;
export type Limits = z.output<typeof limitsSchema>;
export type Catalog = z.output<typeof catalogSchema>;
export type CatalogInput = z.input<typeof catalogSchema>;

function checkField(field: FieldDefinition, path: (string | number)[]): WardError | null {
  if (field.type === "enum" && !field.values) {
    return wardError("INVALID_CATALOG", "Enum fields need a `values` list", path);
  }
  if (field.type !== "enum" && field.values) {
    return wardError("INVALID_CATALOG", "Only enum fields take `values`", path);
  }
  return null;
}

function checkRelation(
  catalog: Catalog,
  entity: EntityDefinition,
  name: string,
  relation: RelationDefinition,
  path: (string | number)[],
): WardError | null {
  const target = getOwn(catalog.entities, relation.entity);
  if (!target) {
    return wardError("INVALID_CATALOG", `Relation targets unknown entity \`${relation.entity}\``, path);
  }
  if (!getOwn(entity.fields, relation.from)) {
    return wardError("INVALID_CATALOG", `Relation key \`${relation.from}\` is not a field`, path);
  }
  if (!getOwn(target.fields, relation.to)) {
    return wardError("INVALID_CATALOG", `Relation target key \`${relation.to}\` is not a field`, path);
  }
  if (getOwn(entity.fields, name)) {
    return wardError("INVALID_CATALOG", `Relation \`${name}\` collides with a field name`, path);
  }
  return null;
}

function checkEntity(catalog: Catalog, name: string, entity: EntityDefinition): WardError | null {
  const base = ["entities", name];
  const fieldErrors = Object.entries(entity.fields).map(([fieldName, field]) =>
    checkField(field, [...base, "fields", fieldName]),
  );
  const relationErrors = Object.entries(entity.relations).map(([relationName, relation]) =>
    checkRelation(catalog, entity, relationName, relation, [...base, "relations", relationName]),
  );
  const firstError = [...fieldErrors, ...relationErrors].find((error) => error !== null);
  if (firstError) {
    return firstError;
  }

  const maxLimit = entity.maxLimit ?? catalog.limits.maxLimit;
  if (entity.defaultLimit !== undefined && entity.defaultLimit > maxLimit) {
    return wardError("INVALID_CATALOG", "defaultLimit exceeds maxLimit", [...base, "defaultLimit"]);
  }
  return null;
}

/**
 * Parses and cross checks a catalog describing the data an agent may query
 * @params input - raw catalog config
 * @returns {Result<Catalog>} - the parsed catalog or an INVALID_CATALOG error
 */
export function parseCatalog(input: unknown): Result<Catalog> {
  const parsed = catalogSchema.safeParse(input);
  if (!parsed.success) {
    return fail(fromZodError("INVALID_CATALOG", parsed.error));
  }

  const catalog = parsed.data;
  const entityError = Object.entries(catalog.entities)
    .map(([name, entity]) => checkEntity(catalog, name, entity))
    .find((error) => error !== null);
  if (entityError) {
    return fail(entityError);
  }
  return ok(deepFreeze(catalog));
}
