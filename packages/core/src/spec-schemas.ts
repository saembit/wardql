import { z } from "zod";
import { catalogSchema } from "./schema/catalog";
import { requestEnvelopeSchema, responseEnvelopeSchema } from "./schema/envelope";
import { planSchema } from "./schema/plan";
import { policySchema } from "./schema/policy";
import { principalSchema } from "./schema/principal";
import { querySchema } from "./schema/query";

const SCHEMA_BASE_URL = "https://wardql.dev/schemas/0.1";

const SPEC_SCHEMAS = {
  query: { schema: querySchema, io: "input" },
  catalog: { schema: catalogSchema, io: "input" },
  policy: { schema: policySchema, io: "input" },
  principal: { schema: principalSchema, io: "input" },
  plan: { schema: planSchema, io: "output" },
  request: { schema: requestEnvelopeSchema, io: "input" },
  response: { schema: responseEnvelopeSchema, io: "output" },
} as const;

export type SpecSchemaName = keyof typeof SPEC_SCHEMAS;

/**
 * Builds the language agnostic JSON Schemas published under spec/schemas
 * @returns {Record<SpecSchemaName, object>} - one JSON Schema per protocol document
 */
export function buildSpecSchemas(): Record<SpecSchemaName, Record<string, unknown>> {
  const entries = Object.entries(SPEC_SCHEMAS).map(([name, { schema, io }]) => {
    const jsonSchema = z.toJSONSchema(schema as z.ZodType, { io, target: "draft-2020-12" });
    return [name, { $id: `${SCHEMA_BASE_URL}/${name}.schema.json`, ...jsonSchema }];
  });
  return Object.fromEntries(entries) as Record<SpecSchemaName, Record<string, unknown>>;
}
