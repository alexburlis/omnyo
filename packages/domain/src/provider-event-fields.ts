import { z } from "zod";
import { jsonValueSchema } from "./json-value.js";

export const threadEventItemStatusSchema = z.enum([
  "pending",
  "completed",
  "failed",
  "interrupted",
]);

export type ThreadEventItemStatus = z.infer<typeof threadEventItemStatusSchema>;

export const threadEventTurnStatusSchema = z.enum([
  "completed",
  "failed",
  "interrupted",
]);

export type ThreadEventTurnStatus = z.infer<typeof threadEventTurnStatusSchema>;

const threadEventPlanStepStatusSchema = z.enum([
  "pending",
  "active",
  "completed",
  "failed",
]);

export const threadEventPlanStepSchema = z.object({
  step: z.string(),
  status: threadEventPlanStepStatusSchema.optional(),
});

export type ThreadEventPlanStep = z.infer<typeof threadEventPlanStepSchema>;

export const threadEventSearchModeSchema = z.enum(["content", "path", "list"]);

export type ThreadEventSearchMode = z.infer<typeof threadEventSearchModeSchema>;

export const threadEventTokenUsageBreakdownSchema = z.object({
  totalTokens: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  cacheReadInputTokens: z.number().nonnegative().optional(),
  cacheWriteInputTokens: z.number().nonnegative().optional(),
  outputTokens: z.number(),
  reasoningOutputTokens: z.number(),
});

export type ThreadEventTokenUsageBreakdown = z.infer<
  typeof threadEventTokenUsageBreakdownSchema
>;

export const threadUsageCostSchema = z.object({
  amount: z.number().nonnegative(),
  currency: z.string().min(1),
});

export type ThreadUsageCost = z.infer<typeof threadUsageCostSchema>;

export const promptCacheTtlMsSchema = z.number().int().positive();

export const threadEventWarningCategorySchema = z.enum([
  "deprecation",
  "config",
  "general",
  "compaction-skipped",
]);

export type ThreadEventWarningCategory = z.infer<
  typeof threadEventWarningCategorySchema
>;

export const providerRawEventSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: jsonValueSchema.optional(),
});

export type ProviderRawEvent = z.infer<typeof providerRawEventSchema>;
