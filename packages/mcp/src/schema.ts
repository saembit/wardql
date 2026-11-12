import { z } from "zod";

type JSONSchema = Record<string, unknown>;

/**
 * Wraps a JSON Schema in a Zod schema the MCP SDK can register. The SDK only takes Zod, so the
 * schema accepts any object and carries the JSON Schema as metadata for `tools/list`.
 * Validation is left to the wardql planner, which answers with `{code, message, path}`
 * @params jsonSchema - the object JSON Schema to advertise
 * @returns {z.ZodType} - a permissive object schema that serializes to `jsonSchema`
 */
export function toAdvertisedSchema(jsonSchema: JSONSchema) {
  return z.looseObject({}).meta(jsonSchema);
}
