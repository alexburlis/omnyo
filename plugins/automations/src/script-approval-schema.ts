import { z } from "zod";

export const approval = z.strictObject({
  id: z.string(),
  threadId: z.string(),
  projectId: z.string(),
  automationId: z.string(),
  name: z.string(),
  hostId: z.string(),
  hostName: z.string(),
  cron: z.string(),
  scheduleLabel: z.string(),
  timezone: z.string(),
  state: z.enum(["pending", "approved", "declined", "revoked", "changed"]),
  review: z.string().nullable(),
  confirmOnDesktop: z.literal(true).optional(),
  unavailable: z.string().nullable(),
  runStatus: z.string().nullable(),
  nextRunAt: z.number().nullable(),
});

export const detail = z.strictObject({
  script: z.string(),
  interpreter: z.string(),
  workingDirectory: z.string(),
  envKeys: z.array(z.string()),
  timeoutMs: z.number(),
});

export type Approval = z.infer<typeof approval>;

export type ApprovalDetail = z.infer<typeof detail>;
