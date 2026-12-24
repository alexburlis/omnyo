import { z } from "zod";

export const featureFlagsSchema = z.object({
  explicitWaits: z.boolean().optional(),
  placeholder: z.boolean(),
  timelineWindowEventBudget: z.number().int().positive(),
});

export type FeatureFlags = z.infer<typeof featureFlagsSchema>;

export const defaultFeatureFlags: FeatureFlags = {
  explicitWaits: false,
  placeholder: false,
  timelineWindowEventBudget: 1_500,
};
