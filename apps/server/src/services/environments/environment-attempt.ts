import type { EnvironmentRow } from "@omnyo/db";
import { z } from "zod";

export const environmentAttemptSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  hostId: z.string(),
  attempt: z.number().int(),
  environmentProviderId: z.string(),
  environmentProviderPluginId: z.string(),
  environmentProviderInstanceKey: z.string().nullable(),
});

export type EnvironmentAttempt = z.infer<typeof environmentAttemptSchema>;

const identity = environmentAttemptSchema.keyof().options;

export function sameEnvironmentAttempt(
  row: EnvironmentRow,
  ref: Pick<EnvironmentRow, keyof EnvironmentAttempt>,
) {
  return identity.every((key) => row[key] === ref[key]);
}
