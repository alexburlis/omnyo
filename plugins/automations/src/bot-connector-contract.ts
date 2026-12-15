import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const connectorIds = {
  github: "workspace-github",
  slack: "omnyo--slack-bot",
  linear: "omnyo--linear-bot",
  webhook: "automations",
} as const;

export const connectorId = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => value.trim() === value && !/[\u0000-\u001f*]/u.test(value),
  );

const revision = z.int().positive();

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

const key = z.uuid();

export const replyBody = z
  .string()
  .min(1)
  .max(65536)
  .refine((text) => text.trim().length > 0 && !text.includes("\0"));

export const sourceEvent = z.strictObject({
  connector: z.enum(["slack", "github", "linear", "webhook"]),
  installationId: connectorId,
  workspaceId: connectorId,
  connectionId: connectorId,
  eventId: connectorId,
  objectId: connectorId,
  kind: connectorId,
  revision: connectorId,
  actorId: connectorId,
  conversation: connectorId,
  reference: connectorId,
  rootId: connectorId.optional(),
  digest,
  expiresAt: revision,
});

export type SourceEvent = z.infer<typeof sourceEvent>;

export const connectorGrant = z.strictObject({
  id: connectorId,
  revision,
  expiresAt: revision.nullable(),
  operation: connectorId,
  resourceId: connectorId,
  artifact: connectorId,
  contract: connectorId,
  version: connectorId,
});

export const connectorRoute = z.strictObject({
  workspaceId: connectorId,
  profileId: connectorId,
  roleRevision: revision,
  assignmentId: connectorId,
  assignmentRevision: revision,
  generation: revision,
  projectId: connectorId,
  principalId: connectorId,
  audience: connectorId,
  actorId: connectorId,
  organizationId: connectorId,
  accountId: connectorId,
  connectionRevision: connectorId,
  bindingRevision: connectorId,
  rule: z.strictObject({ id: connectorId, revision }),
  intake: connectorGrant,
});

export type ConnectorRoute = z.infer<typeof connectorRoute>;

export const destination = z.strictObject({
  accountId: connectorId,
  organizationId: connectorId,
  workspaceId: connectorId,
  sender: connectorId,
  recipient: connectorId,
  visibility: z.enum(["direct", "channel"]),
  audience: connectorId,
  conversation: connectorId,
  thread: connectorId,
  revision: connectorId,
  grant: connectorGrant,
  slack: z
    .strictObject({
      workspace: connectorId,
      sender: connectorId,
      botUserId: connectorId,
      audienceRevision: digest,
      visibility: z.enum(["dm", "public", "private"]),
    })
    .optional(),
});

export type Destination = z.infer<typeof destination>;

const intent = z.strictObject({
  revision,
  body: replyBody,
  bodyDigest: digest,
  destination,
  digest,
  approvedBy: connectorId,
  expiresAt: revision,
});

export const attemptKey = z.strictObject({
  replyId: key,
  effect: z.literal("slack.reply"),
  attemptId: key,
  number: revision,
  connectionId: connectorId,
  connectionRevision: connectorId,
  intentDigest: digest,
});

export type AttemptKey = z.infer<typeof attemptKey>;

const attempt = z.strictObject({
  key: attemptKey,
  intent,
  startedAt: revision,
});

export type Attempt = z.infer<typeof attempt>;

const issued = { attempt, stopRequested: z.boolean() };

export const deliveryState = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("draft") }),
  z.strictObject({ phase: z.literal("cancelled") }),
  z.strictObject({ phase: z.literal("approved"), intent }),
  z.strictObject({ phase: z.literal("sending"), ...issued }),
  z.strictObject({
    phase: z.literal("uncertain"),
    ...issued,
    reason: z.enum(["unknown", "conflict"]),
  }),
  z.strictObject({
    phase: z.literal("known-failure"),
    retryAt: revision.optional(),
    ...issued,
    receipt: connectorId,
  }),
  z.strictObject({
    phase: z.literal("delivered"),
    ...issued,
    confirmedAt: revision,
    receipt: connectorId,
  }),
]);

export const replyRecord = z.strictObject({
  replyId: key,
  version: revision,
  revision,
  attempts: z.int().nonnegative(),
  body: replyBody,
  route: connectorRoute,
  source: sourceEvent,
  delivery: deliveryState,
});

export type ReplyRecord = z.infer<typeof replyRecord>;

const review = z.strictObject({ destination, digest, expiresAt: revision });

export const replyView = replyRecord.extend({
  review: review.nullable(),
  retry: z.boolean(),
  maySend: z.boolean(),
  hold: z
    .enum(["private", "unavailable", "access-changed", "expired", "stopped"])
    .nullable(),
});

export type ReplyView = z.infer<typeof replyView>;

const address = z.strictObject({ replyId: key });

const at = address.extend({ version: revision });

export const replyCommand = z.discriminatedUnion("action", [
  at.extend({ action: z.literal("save"), body: replyBody }),
  at.extend({ action: z.literal("approve"), digest }),
  at.extend({ action: z.literal("send"), digest }),
  at.extend({ action: z.literal("stop") }),
  at.extend({ action: z.literal("withdraw") }),
  at.extend({ action: z.literal("check") }),
]);

export type ReplyCommand = z.infer<typeof replyCommand>;

export const connectorContract = defineRpcContract({
  bot_reply_read: { input: address, output: replyView },
  bot_reply_change: { input: replyCommand, output: replyView },
  bot_reply_diagnostics: {
    input: address,
    output: z.strictObject({
      correlationId: key,
      stage: z.string(),
      attempts: z.int().nonnegative(),
    }),
  },
});
