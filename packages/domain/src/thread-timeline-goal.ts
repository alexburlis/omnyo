import { z } from "zod";

export const threadTimelineGoalStatusSchema = z.enum([
  "active",
  "paused",
  "blocked",
  "usageLimited",
  "budgetLimited",
  "complete",
]);

export const CLAUDE_GOAL_EXTENSION_KIND = "provider-claude-code/goal";

export const codexGoalPayloadSchema = z.object({
  objective: z.string(),
  status: threadTimelineGoalStatusSchema,
  tokenBudget: z.number().nullable(),
  tokensUsed: z.number(),
  timeUsedSeconds: z.number(),
});

export const claudeGoalPayloadSchema = z.object({
  provider: z.literal("claude-code"),
  objective: z.string(),
  status: z.literal("active"),
  iterations: z.number().int().nonnegative(),
  lastReason: z.string().nullable(),
});

const snapshot = {
  sourceSeq: z.number().int().nonnegative(),
  updatedAt: z.number(),
};

export const threadTimelineGoalSchema = z.union([
  codexGoalPayloadSchema.extend(snapshot),
  claudeGoalPayloadSchema.extend(snapshot),
]);

export type ThreadTimelineGoal = z.infer<typeof threadTimelineGoalSchema>;
