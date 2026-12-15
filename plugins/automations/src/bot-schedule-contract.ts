import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { reviewedCheckSchema } from "./script-host-contract.js";
import { automationTriggerSchema } from "./rpc-types.js";

const id = z.string().trim().min(1).max(256);

const target = z.strictObject({
  projectId: id,
  assignmentId: id,
  generation: z.int().positive(),
});

export type ScheduleTarget = z.infer<typeof target>;

const attachment = z.strictObject({
  id,
  revision: id,
  selection: z
    .strictObject({
      start: z.int().nonnegative(),
      end: z.int().positive(),
      digest: id,
    })
    .optional(),
});

const source = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("job"),
    automationId: id,
    cron: z.string().min(1).max(100).optional(),
    precheckId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("ask"),
    local: id,
    question: z.string().trim().min(1).max(16384),
    attachments: z.array(attachment).max(16),
    replace: id.optional(),
  }),
]);

export const scheduleDraft = z.strictObject({
  target,
  source,
  timezone: id,
  missed: z.enum(["skip", "latest-once", "ask"]),
  maxAgeMs: z.int().positive().max(86400000),
  delivery: z.enum(["history", "home", "silent"]),
  inputId: id.optional(),
});

export type ScheduleDraft = z.infer<typeof scheduleDraft>;

const model = z.strictObject({
  providerId: id,
  model: id,
  reasoningLevel: id,
  profileId: id.nullable(),
  accountId: id,
  accountRevision: z.int().nonnegative(),
  launcherRevision: id,
  allowanceId: id,
  cap: z.int().positive(),
  included: z.literal(true),
});

export const scheduleAccess = z.strictObject({
  ownerId: id,
  workspaceId: id,
  botId: id,
  name: id,
  project: id,
  target,
  audience: id,
  destination: id,
  roleRevision: z.int().positive(),
  grantId: id,
  grantRevision: z.int().positive(),
  assignmentRevision: z.int().positive(),
  executionRevision: z.int().nonnegative(),
  policyRevision: z.int().nonnegative(),
  inputGrant: z.strictObject({ id, revision: z.int().positive() }).nullable(),
  ruleRevision: z.int().positive(),
  ceiling: id,
  hostId: id,
  hostIdentity: id,
  model: model.nullable(),
  dependencies: z.array(attachment).max(128),
});

export type ScheduleAccess = z.infer<typeof scheduleAccess>;

const occurrence = z.strictObject({
  at: z.int(),
  local: id,
  timezone: id,
  offset: id,
});

export const scheduleReview = z.strictObject({
  draft: scheduleDraft,
  access: scheduleAccess,
  trigger: automationTriggerSchema,
  mode: z.enum(["agent", "workflow", "script"]),
  name: id,
  summary: z.string().max(65536),
  jobDigest: id,
  check: reviewedCheckSchema.nullable(),
  current: z.string(),
  currentRevision: id.nullable(),
  activeRun: id.nullable(),
  dates: z.array(occurrence),
  revision: id,
});

export type ScheduleReview = z.infer<typeof scheduleReview>;

export const botGraphMarker = z.strictObject({
  automationId: id,
  runId: id,
  revision: id,
  grantRevision: z.int().positive(),
});

export type GraphMarker = z.infer<typeof botGraphMarker>;

const control = z.strictObject({
  projectId: id,
  automationId: id,
  revision: id,
  action: z.enum([
    "pause",
    "resume",
    "cancel",
    "approve",
    "again",
    "bypass",
    "reconcile",
  ]),
  runId: id.optional(),
  requestId: z.uuid(),
});

const slot = z.strictObject({
  id,
  phase: id,
  reason: z.string().nullable(),
  intended: z.int(),
  admitted: z.int().nullable(),
  started: z.int().nullable(),
  receipt: id.nullable(),
  result: z.string().nullable().optional(),
  delivered: z.boolean().optional(),
});

export const scheduleStatus = z.strictObject({
  automationId: id,
  phase: z.enum(["handover", "active", "paused", "cancelled", "finished"]),
  review: scheduleReview,
  next: occurrence.nullable(),
  runs: z.array(slot),
});

export type ScheduleStatus = z.infer<typeof scheduleStatus>;

const scheduleJob = z.strictObject({
  id,
  name: z.string(),
  mode: z.enum(["script", "agent", "workflow"]),
  trigger: automationTriggerSchema,
});

export type ScheduleJob = z.infer<typeof scheduleJob>;

const recovery = z.strictObject({
  automationId: id,
  revision: id,
  action: z.enum(["pause", "cancel", "reconcile", "review"]),
});

export type ScheduleRecovery = z.infer<typeof recovery>;

export const scheduleContract = defineRpcContract({
  bot_schedule_list: {
    input: z.strictObject({
      projectId: id,
      automationId: id.optional(),
      assignmentId: id.optional(),
    }),
    output: z.strictObject({
      targets: z.array(target.extend({ name: id })),
      jobs: z.array(scheduleJob),
      schedules: z.array(scheduleStatus),
      recovery: z.array(recovery),
    }),
  },
  bot_schedule_preview: { input: scheduleDraft, output: scheduleReview },
  bot_schedule_confirm: {
    input: z.strictObject({ draft: scheduleDraft, revision: id }),
    output: scheduleStatus,
  },
  bot_schedule_control: { input: control, output: scheduleStatus.nullable() },
});

export type ScheduleControl = z.infer<typeof control>;

export const botWorkflowContract = defineRpcContract({
  bot_workflow_verify: {
    input: z.strictObject({
      marker: botGraphMarker,
      operation: z.enum([
        "admit",
        "lookup",
        "execute",
        "export",
        "reconcile",
        "deliver",
      ]),
      admission: z.string().max(1_048_576),
    }),
    output: z.literal(true),
  },
  bot_workflow_text: {
    input: z.strictObject({
      marker: botGraphMarker,
      requestId: id,
      prompt: z.string().max(262144),
      graphRunId: id,
    }),
    output: z.string().max(65536),
  },
});
