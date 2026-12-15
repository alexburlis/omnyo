import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { hookIdPattern, readWebhookDefinition } from "./bot-webhook-model.js";

export {
  webhookMaxBytes,
  webhookPath,
  webhookToleranceSeconds,
  validateWebhookSample,
  webhookExample,
  type WebhookDefinition,
  type WebhookInputs,
} from "./bot-webhook-model.js";

export const webhookId = z.string().regex(hookIdPattern);

const revision = z.int().positive();

const label = z.string().min(1).max(256);

export const webhookDefinition = z.unknown().transform((value, ctx) => {
  const parsed = readWebhookDefinition(value);

  if (parsed) return parsed;
  ctx.addIssue({ code: "custom", message: "Review the webhook mapping." });

  return z.NEVER;
});

export const webhookStatus = z.enum([
  "disconnected",
  "verifying",
  "ready",
  "paused",
  "reauthorize",
  "unavailable",
]);

export const webhookOutcome = z.enum(["accepted", "rejected", "conflict"]);

const view = z.strictObject({
  scope: z.string().regex(/^[a-f0-9]{64}$/u),
  definition: webhookDefinition,
  projectId: label,
  principalId: label,
  actorId: label,
  status: webhookStatus,
  signingVersion: revision.optional(),
  receiptCount: z.int().nonnegative(),
  last: z
    .strictObject({ at: z.int().nonnegative(), outcome: webhookOutcome })
    .nullable(),
});

export type WebhookView = z.infer<typeof view>;

export const webhookSetup = defineRpcContract({
  bot_webhook_configure: {
    input: z.strictObject({
      hookId: webhookId,
      grantId: label,
      version: revision,
      overlapUntil: z.int().positive().nullable(),
    }),
    output: z.strictObject({ version: revision }),
  },
});

export const webhookContract = defineRpcContract({
  bot_webhook_read: {
    input: z.strictObject({ hookId: webhookId }),
    output: view,
  },
});
