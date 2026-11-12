import { z } from "zod";
import { ERROR_CODES } from "../errors";
import { noticeSchema } from "./plan";
import { querySchema } from "./query";

export const PROTOCOL_VERSION = "0.1";

/**
 * Wire request. The host attaches `auth`, the LLM only ever produces `query`
 */
export const requestEnvelopeSchema = z.strictObject({
  wardql: z.literal(PROTOCOL_VERSION),
  requestId: z.string().min(1).optional(),
  query: querySchema,
  auth: z.strictObject({
    scheme: z.literal("bearer"),
    token: z.string().min(1),
  }),
});

export const findResultSchema = z.strictObject({
  op: z.literal("find"),
  rows: z.array(z.record(z.string(), z.json())),
  notices: z.array(noticeSchema),
});

export const countResultSchema = z.strictObject({
  op: z.literal("count"),
  count: z.int().nonnegative().nullable(),
  suppressed: z.boolean(),
  notices: z.array(noticeSchema),
});

export const queryResultSchema = z.discriminatedUnion("op", [findResultSchema, countResultSchema]);

export const errorSchema = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  path: z.array(z.union([z.string(), z.number()])),
});

export const responseEnvelopeSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    requestId: z.string().optional(),
    result: queryResultSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    requestId: z.string().optional(),
    error: errorSchema,
  }),
]);

export type RequestEnvelope = z.output<typeof requestEnvelopeSchema>;
export type ResponseEnvelope = z.output<typeof responseEnvelopeSchema>;
export type FindResult = z.output<typeof findResultSchema>;
export type CountResult = z.output<typeof countResultSchema>;
export type QueryResult = z.output<typeof queryResultSchema>;
