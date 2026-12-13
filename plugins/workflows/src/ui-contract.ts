import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const workflowRunStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

const workflowCallViewSchema = z
  .object({
    id: z.string(),
    index: z.number().int().nonnegative(),
    label: z.string(),
    phase: z.string().nullable(),
    status: workflowRunStatusSchema,
    environmentId: z.string(),
    hostId: z.string().nullable(),
    workspacePath: z.string().nullable(),
    provider: z.string(),
    model: z.string(),
    reasoningLevel: z.string(),
    cached: z.boolean(),
    childThreadId: z.string().nullable(),
    providerRetryAttempts: z.number().int().nonnegative(),
    repairAttempts: z.number().int().nonnegative(),
    error: z.string().nullable(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    finishedAt: z.number().nullable(),
  })
  .strict();

const workflowPhaseViewSchema = z
  .object({
    title: z.string(),
    detail: z.string().nullable(),
    calls: z.array(workflowCallViewSchema),
  })
  .strict();

const workflowRunViewSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    status: workflowRunStatusSchema,
    currentPhase: z.string().nullable(),
    phases: z.array(workflowPhaseViewSchema),
    unphasedCalls: z.array(workflowCallViewSchema),
    resultAvailable: z.boolean(),
    worker: z.lazy(() => workerSchema).optional(),
    error: z.string().nullable(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    finishedAt: z.number().nullable(),
  })
  .strict();

const runLookupInputSchema = z
  .object({
    threadId: z.string().trim().min(1),
    runId: z.string().trim().min(1).nullable(),
  })
  .strict();

const threadLookupInputSchema = z
  .object({ threadId: z.string().trim().min(1) })
  .strict();

const workerSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  revision: z.number(),
  machineId: z.string(),
  projectId: z.string(),
  originThreadId: z.string(),
  host: z.string(),
  destination: z.string(),
  status: z.enum([
    "running",
    "succeeded",
    "cancelled",
    "superseded",
    "stop",
    "takeover",
  ]),
  resumedFromRunId: z.string().nullable(),
  canControl: z.boolean(),
  taskKey: z.string().min(1).optional(),
  calls: z.array(
    z.strictObject({
      position: z.number(),
      title: z.string(),
      owner: z.string(),
      provider: z.string(),
      model: z.string(),
      attempt: z.number(),
      operation: z.string(),
      effect: z.string(),
      dependencies: z.array(z.string()),
      threadId: z.string().nullable(),
      source: z.enum(["live", "attached", "cached", "held", "superseded"]),
      status: z.enum([
        "waiting",
        "complete",
        "running",
        "invalid",
        "failed",
        "held",
      ]),
      reason: z.string().nullable(),
      result: z.string().nullable(),
      evidence: z.array(z.string()),
      wait: z.enum(["question", "callback", "deadline", "note"]).nullable(),
      snoozed: z.boolean(),
      reminder: z.number().nullable(),
      canRepair: z.boolean(),
      canRemind: z.boolean(),
    }),
  ),
});

const workerActionSchema = z.strictObject({
  id: z.string(),
  revision: z.number().int().positive(),
  action: z.enum(["repair", "snooze", "show", "remind", "stop", "takeover"]),
  position: z.number().int().nonnegative().optional(),
});

export type WorkerView = z.infer<typeof workerSchema>;

export type WorkerAction = z.infer<typeof workerActionSchema>;

export const workflowUiRpcContract = defineRpcContract({
  workflowWorkers: {
    input: z.strictObject({
      threadId: z.string().min(1),
      machineId: z.string().optional(),
      runId: z.string().nullable(),
    }),
    output: z.array(workerSchema),
  },
  workflowWorkerAction: { input: workerActionSchema, output: z.boolean() },
  workflowReviewedRun: {
    input: z.strictObject({
      reference: z.string().min(1),
      resumedFromRunId: z.string().nullable(),
    }),
    output: z.string(),
  },
  workflowActiveThreadCounts: {
    input: z.null(),
    output: z
      .object({
        counts: z.array(
          z
            .object({
              threadId: z.string(),
              count: z.number().int().positive(),
            })
            .strict(),
        ),
      })
      .strict(),
  },
  workflowActiveRuns: {
    input: threadLookupInputSchema,
    output: z.object({ runs: z.array(workflowRunViewSchema) }).strict(),
  },
  workflowRunView: {
    input: runLookupInputSchema,
    output: z.object({ run: workflowRunViewSchema.nullable() }).strict(),
  },
  workflowStopRun: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        runId: z.string().trim().min(1),
      })
      .strict(),
    output: z
      .object({ stopped: z.boolean(), run: workflowRunViewSchema })
      .strict(),
  },
});

export type WorkflowCallView = z.infer<typeof workflowCallViewSchema>;

export type WorkflowPhaseView = z.infer<typeof workflowPhaseViewSchema>;

export type WorkflowRunView = z.infer<typeof workflowRunViewSchema>;
