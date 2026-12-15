import { defineRpcContract, investigationView } from "@omnyo/plugin-sdk";
import { z } from "zod";

const id = z.string().min(1).max(256);

const selection = z.strictObject({ watchId: id });

const reviewed = selection.extend({ head: id, epoch: z.int().positive() });

const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status") }),
  z.strictObject({
    kind: z.literal("watch"),
    grantId: id,
    grantRevision: z.int().positive(),
    projectId: id,
  }),
  selection.extend({ kind: z.literal("refresh") }),
  selection.extend({ kind: z.literal("stop") }),
  reviewed.extend({ kind: z.literal("review") }),
  reviewed.extend({ kind: z.literal("dismiss"), revision: id }),
]);

const attempt = z.strictObject({
  name: z.string(),
  provider: z.enum(["actions", "check", "status"]),
  attempt: z.int(),
  id: z.int(),
  runId: z.int(),
  conclusion: z.string(),
  url: z.url(),
  revision: id,
  observedAt: z.int(),
  dismissed: z.boolean(),
  failure: z.boolean(),
});

const choice = z.strictObject({
  grantId: id,
  grantRevision: z.int(),
  projectId: id,
  project: z.string(),
  bot: z.string(),
  account: z.string(),
});

const watch = z.strictObject({
  watchId: id,
  projectId: id,
  bot: z.string(),
  project: z.string(),
  account: z.string(),
  state: z.enum(["watching", "stopped", "closed", "merged"]),
  attemptedAt: z.int().nullable(),
  completeAt: z.int().nullable(),
  hold: z.string().nullable(),
  retryAt: z.int().nullable(),
  epoch: z.int(),
  reviewRequired: z.boolean(),
  evidence: z
    .strictObject({
      head: id,
      branch: z.string(),
      draft: z.boolean(),
      checks: z.array(attempt),
      history: z.array(attempt.extend({ head: id })),
    })
    .nullable(),
});

const view = z.strictObject({
  choices: z.array(choice),
  watches: z.array(watch),
  notice: z.string().nullable(),
});

export const watchContract = defineRpcContract({
  privateInvestigation: {
    input: z.strictObject({
      watchId: id,
      head: id,
      revision: id,
      epoch: z.int().positive(),
      taskId: id.optional(),
      home: z.boolean().optional(),
      action: z.union([
        z.strictObject({ kind: z.enum(["review", "retry", "status"]) }),
        z.strictObject({ kind: z.enum(["diagnose", "fix"]), decisionId: z.uuid() }),
        z.strictObject({
          kind: z.literal("prepare-edit"),
          file: z.string().trim().min(1).max(1024),
          test: z.array(z.string().min(1).max(1024)).min(1).max(64),
        }),
      ]),
    }),
    output: investigationView,
  },
  privateChecks: {
    input: z.strictObject({
      repo: z.string().max(140),
      number: z.int().positive(),
      projectId: id.nullable(),
      command,
    }),
    output: view,
  },
});

export type WatchInput = z.infer<typeof watchContract.privateChecks.input>;

export type WatchView = z.infer<typeof view>;

export type WatchRow = z.infer<typeof watch>;

export type WatchCommand = z.infer<typeof command>;
