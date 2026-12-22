import { z } from "zod";

export const claudeGoalStateSchema = z
  .object({
    provider: z.literal("claude-code"),
    objective: z.string(),
    status: z.literal("active"),
    iterations: z.number().int().nonnegative(),
    lastReason: z.string().nullable(),
  })
  .nullable();

const activeGoalMessage = z.object({
  type: z.literal("active_goal"),
  value: z
    .object({
      condition: z.string(),
      iterations: z.number().int().nonnegative(),
      last_reason: z.string().optional(),
    })
    .nullable(),
});

export function claudeGoalDelta(message: unknown) {
  const parsed = activeGoalMessage.safeParse(message);

  if (!parsed.success) return null;
  const goal = parsed.data.value;

  return {
    kind: "extension.state",
    extensionKind: "provider-claude-code/goal",
    payload:
      goal === null
        ? null
        : {
            provider: "claude-code",
            objective: goal.condition,
            status: "active",
            iterations: goal.iterations,
            lastReason: goal.last_reason ?? null,
          },
  } as const;
}
