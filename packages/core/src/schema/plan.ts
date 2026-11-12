import { z } from "zod";
import { identifierSchema } from "./common";
import { filterSchema } from "./filter";
import { orderBySchema } from "./query";

export const NOTICE_CODES = [
  "LIMIT_CLAMPED",
  "DUPLICATE_FIELDS_REMOVED",
  "ROWS_TRUNCATED",
  "SMALL_GROUP_SUPPRESSED",
] as const;

export const noticeSchema = z.strictObject({
  code: z.enum(NOTICE_CODES),
  message: z.string(),
});

export const auditSchema = z.strictObject({
  sub: z.string(),
  act: z.string().nullable(),
  rule: z.string(),
});

export const joinSchema = z.strictObject({
  relation: identifierSchema,
  entity: identifierSchema,
  from: identifierSchema,
  to: identifierSchema,
  select: z.array(identifierSchema),
  where: filterSchema.nullable(),
  rule: z.string(),
});

export const findPlanSchema = z.strictObject({
  op: z.literal("find"),
  entity: identifierSchema,
  select: z.array(identifierSchema),
  joins: z.array(joinSchema),
  where: filterSchema.nullable(),
  orderBy: z.array(orderBySchema.required()),
  limit: z.int().positive(),
  offset: z.int().nonnegative(),
  notices: z.array(noticeSchema),
  audit: auditSchema,
});

export const countPlanSchema = z.strictObject({
  op: z.literal("count"),
  entity: identifierSchema,
  where: filterSchema.nullable(),
  minGroupSize: z.int().min(2).nullable(),
  notices: z.array(noticeSchema),
  audit: auditSchema,
});

/** What adapters execute. Every filter in a plan is already scoped by policy */
export const planSchema = z.discriminatedUnion("op", [findPlanSchema, countPlanSchema]);

export type Notice = z.output<typeof noticeSchema>;
export type NoticeCode = (typeof NOTICE_CODES)[number];
export type Audit = z.output<typeof auditSchema>;
export type Join = z.output<typeof joinSchema>;
export type FindPlan = z.output<typeof findPlanSchema>;
export type CountPlan = z.output<typeof countPlanSchema>;
export type Plan = z.output<typeof planSchema>;
