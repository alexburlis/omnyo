import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(256);

export const homeTarget = z.strictObject({
  assignmentId: id,
  generation: z.int().positive(),
  projectId: id,
});

export type HomeTarget = z.infer<typeof homeTarget>;

export const selection = z.strictObject({
  kind: z.literal("picked"),
  threadId: id,
  messageId: id,
  revision: id,
  start: z.int().nonnegative(),
  end: z.int().positive(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

export type HomeSelection = z.infer<typeof selection>;

const draft = z.strictObject({
  target: homeTarget,
  roleRevision: id,
  selection: selection.nullable(),
  sourceThreadId: id.optional(),
  question: z
    .string()
    .max(16384)
    .refine((value) => value.trim().length > 0),
  operationKey: z.uuid(),
});

export type HomeDraft = z.infer<typeof draft>;

export const homeDependency = z.strictObject({
  kind: z.enum([
    "role",
    "skill",
    "grant",
    "artifact",
    "excerpt",
    "observation",
    "source",
  ]),
  id,
  revision: id,
});

export type HomeDependency = z.infer<typeof homeDependency>;

export const homeAnswer = z.strictObject({
  outcome: z.string().max(32768),
  uncertainty: z.string().max(4096),
  decision: z.string().max(4096).nullable(),
  evidence: z
    .array(
      z.strictObject({
        label: id,
        url: z.url({ protocol: /^https$/ }).refine((value) => {
          const parsed = new URL(value);

          return !parsed.username && !parsed.password;
        }),
      }),
    )
    .max(32),
  files: z.string().max(4096),
});

export type HomeAnswer = z.infer<typeof homeAnswer>;

export const homeCheckpoint = z.strictObject({
  objective: z.string().min(1).max(2048),
  revision: id,
  result: z.string().max(4096),
  openQuestion: z.string().max(2048).nullable(),
  nextCheck: z.string().min(1).max(2048),
  artifacts: z
    .array(
      z.strictObject({
        reference: id,
        owner: id,
        revision: id,
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        length: z.int().nonnegative(),
        retention: id,
      }),
    )
    .max(32),
});

export type HomeCheckpoint = z.infer<typeof homeCheckpoint>;

const request = z.strictObject({
  id,
  requestKey: z.uuid(),
  position: z.int().nonnegative(),
  replySequence: z.int().positive().optional(),
  phase: z.enum([
    "queued",
    "submitting",
    "unknown",
    "accepted",
    "running",
    "held",
    "completed",
    "failed",
    "cancelled",
    "stopped",
    "restricted",
  ]),
  question: z.string().nullable(),
  excerpt: z.string().nullable(),
  reason: z.string().nullable(),
  answer: homeAnswer.nullable(),
  checkpoint: homeCheckpoint.nullable(),
  placement: z.string().nullable(),
  threadId: id.nullable(),
  evidenceThreadId: id.optional(),
});

const inspection = z.strictObject({
  target: homeTarget,
  name: id,
  project: id,
  role: z.string(),
  skills: z.array(id).optional(),
  roleRevision: id,
  route: z.string(),
  usage: z.string(),
  hold: z.string().nullable(),
  paused: z.boolean(),
  profileId: id.optional(),
  homeId: id.nullable(),
  scheduledReplies: z
    .array(
      z.strictObject({
        id,
        intended: z.int(),
        title: z.string(),
        result: z.string(),
      }),
    )
    .optional(),
  investigationCallbacks: z
    .array(
      z.strictObject({
        repo: id,
        prNumber: z.int().positive(),
        head: id,
        check: z.string(),
        url: z.url(),
        historical: z.boolean(),
        summary: z.string(),
      }),
    )
    .optional(),
  active: z.boolean(),
  obligations: z.array(z.string()),
  requests: z.array(request),
});

export type HomeInspection = z.infer<typeof inspection>;

const recipient = z.strictObject({
  target: homeTarget,
  name: id,
  project: id,
  hasConversation: z.boolean(),
});

export type HomeRecipient = z.infer<typeof recipient>;

export const botHomeContract = defineRpcContract({
  bot_home_targets: {
    input: z.strictObject({ threadId: id, statusOnly: z.boolean().optional() }),
    output: z.array(recipient),
  },
  bot_home_inspect: { input: homeTarget, output: inspection },
  bot_home_preview: {
    input: z.strictObject({ target: homeTarget, selection }),
    output: z.strictObject({ excerpt: z.string() }),
  },
  bot_home_ask: { input: draft, output: inspection },
  bot_home_cancel: {
    input: z.strictObject({ target: homeTarget, requestId: id }),
    output: inspection,
  },
  bot_home_pause: { input: homeTarget, output: inspection },
  bot_home_refresh: { input: homeTarget, output: inspection },
  bot_home_close: {
    input: z.strictObject({
      target: homeTarget,
      homeId: id,
      transfer: z.array(id).max(100),
    }),
    output: inspection,
  },
});
