import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const browserBackendSchema = z.enum(["chromium", "firefox", "safari", "edge"]);

export type BrowserBackend = z.infer<typeof browserBackendSchema>;

export const retentionPolicySchema = z.enum(["temporary", "savedProfile", "persistent"]);

export type RetentionPolicy = z.infer<typeof retentionPolicySchema>;

export const referenceStateSchema = z.enum([
  "available",
  "unavailable",
  "reconciling",
  "cleanup_pending",
  "preserved",
  "closed",
]);

export type ReferenceState = z.infer<typeof referenceStateSchema>;

export const sessionReferenceSchema = z
  .object({
    machineId: z.string().min(1),
    sessionId: z.string().min(1),
    sessionName: z.string().min(1),
    backend: browserBackendSchema,
    taskId: z.string().min(1),
    actorId: z.string().min(1),
    ownershipEpoch: z.number().int().nonnegative(),
    retentionPolicy: retentionPolicySchema,
    profileName: z.string().nullable(),
    state: referenceStateSchema,
    cleanupReason: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    lastRenewedAt: z.number().int().nonnegative(),
    lastVerifiedAt: z.number().int().nonnegative(),
  })
  .strict();

export type SessionReference = z.infer<typeof sessionReferenceSchema>;

export const runshelfControlSchema = z.looseObject({
  state: z.string().optional(),
  epoch: z.number().int().nonnegative().optional(),
  browserRetention: retentionPolicySchema.optional(),
  browserProfileName: z.string().nullable().optional(),
  taskID: z.string().nullable().optional(),
});

export type RunShelfControl = z.infer<typeof runshelfControlSchema>;

export const runshelfRenewRowSchema = z.looseObject({
  sessionID: z.string().optional(),
  epoch: z.number().int().nonnegative().optional(),
  retentionMode: retentionPolicySchema.optional(),
  profileName: z.string().nullable().optional(),
});

export type RunShelfRenewRow = z.infer<typeof runshelfRenewRowSchema>;

export const runshelfPayloadSchema = z.looseObject({
  version: z.string().optional(),
  sessionID: z.string().optional(),
  name: z.string().optional(),
  deleted: z.boolean().optional(),
  epoch: z.number().int().nonnegative().optional(),
  retentionMode: retentionPolicySchema.optional(),
  profileName: z.string().nullable().optional(),
  control: runshelfControlSchema.optional(),
  cleaned: z.array(z.unknown()).optional(),
  alreadyGone: z.array(z.unknown()).optional(),
  preserved: z.array(z.unknown()).optional(),
  renewed: z.array(runshelfRenewRowSchema).optional(),
});

export type RunShelfPayload = z.infer<typeof runshelfPayloadSchema>;

export const runshelfCliEnvelopeSchema = z.looseObject({
  ok: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z
    .looseObject({
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .nullable()
    .optional(),
});

export const threadWorkSummarySchema = z.looseObject({
  activity: z.array(z.unknown()).optional(),
  waits: z.array(z.unknown()).optional(),
  requiredInput: z.array(z.unknown()).optional(),
  postponement: z.unknown().nullable().optional(),
  primary: z
    .looseObject({
      reason: z.looseObject({ code: z.string().optional() }).optional(),
    })
    .optional(),
});

export const runshelfExecResultSchema = z
  .object({
    exitCode: z.number().int(),
    ok: z.boolean(),
    data: z.record(z.string(), z.unknown()).nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
  })
  .strict();

export type RunShelfExecResult = z.infer<typeof runshelfExecResultSchema>;

export type RunShelfData = NonNullable<RunShelfExecResult["data"]>;

export const hostContract = defineRpcContract({
  exec: {
    input: z
      .object({
        args: z.array(z.string()).min(1).max(64),
        timeoutMs: z.number().int().min(1000).max(300_000).optional(),
      })
      .strict(),
    output: runshelfExecResultSchema,
  },
  probe: {
    input: z.object({}).strict(),
    output: z
      .object({
        available: z.boolean(),
        binaryPath: z.string().nullable(),
        version: z.string().nullable(),
      })
      .strict(),
  },
});

const taskTargetInput = z
  .object({
    taskId: z.string().min(1),
    session: z.string().min(1),
  })
  .strict();

export const sessionOutputSchema = z
  .object({
    reference: sessionReferenceSchema.nullable(),
    result: z.record(z.string(), z.unknown()).nullable(),
  })
  .strict();

export const listOutputSchema = z
  .object({
    references: z.array(sessionReferenceSchema),
  })
  .strict();

export const finishOutputSchema = z
  .object({
    cleaned: z.array(z.string()),
    pending: z.array(z.string()),
    preserved: z.array(z.string()),
  })
  .strict();

export const reconcileOutputSchema = z
  .object({
    reconciled: z.number().int().nonnegative(),
    cleaned: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
  })
  .strict();

export type SessionOutput = z.infer<typeof sessionOutputSchema>;

export type ListOutput = z.infer<typeof listOutputSchema>;

export type FinishOutput = z.infer<typeof finishOutputSchema>;

export type ReconcileOutput = z.infer<typeof reconcileOutputSchema>;

export const rpcContract = defineRpcContract({
  up: {
    input: z
      .object({
        taskId: z.string().min(1),
        backend: browserBackendSchema,
        name: z.string().min(1),
        machine: z.string().min(1).optional(),
        url: z.string().min(1).optional(),
        browserProfile: z.string().min(1).optional(),
        keep: z.boolean().optional(),
        actor: z.string().min(1).optional(),
      })
      .strict(),
    output: sessionOutputSchema,
  },
  list: {
    input: z
      .object({
        taskId: z.string().min(1).optional(),
        machineId: z.string().min(1).optional(),
      })
      .strict(),
    output: listOutputSchema,
  },
  inspect: { input: taskTargetInput, output: sessionOutputSchema },
  navigate: {
    input: taskTargetInput.extend({
      url: z.string().min(1),
      diff: z.boolean().optional(),
      full: z.boolean().optional(),
    }),
    output: sessionOutputSchema,
  },
  snapshot: {
    input: taskTargetInput.extend({
      diff: z.boolean().optional(),
      full: z.boolean().optional(),
    }),
    output: sessionOutputSchema,
  },
  click: {
    input: taskTargetInput.extend({
      ref: z.string().min(1).optional(),
      selector: z.string().min(1).optional(),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      diff: z.boolean().optional(),
      full: z.boolean().optional(),
    }),
    output: sessionOutputSchema,
  },
  type: {
    input: taskTargetInput.extend({
      ref: z.string().min(1).optional(),
      selector: z.string().min(1).optional(),
      text: z.string(),
      submit: z.boolean().optional(),
      diff: z.boolean().optional(),
      full: z.boolean().optional(),
    }),
    output: sessionOutputSchema,
  },
  eval: {
    input: taskTargetInput.extend({
      expr: z.string().min(1),
    }),
    output: sessionOutputSchema,
  },
  wait: {
    input: taskTargetInput.extend({
      selector: z.string().min(1).optional(),
      text: z.string().min(1).optional(),
      timeoutSeconds: z.number().int().min(1).max(300).optional(),
    }),
    output: sessionOutputSchema,
  },
  console: {
    input: taskTargetInput.extend({ sinceLast: z.boolean().optional() }),
    output: sessionOutputSchema,
  },
  network: {
    input: taskTargetInput.extend({ sinceLast: z.boolean().optional() }),
    output: sessionOutputSchema,
  },
  screenshot: {
    input: taskTargetInput.extend({
      output: z.string().min(1),
      maxWidth: z.number().int().min(1).optional(),
      format: z.enum(["png", "jpeg"]).optional(),
      quality: z.number().int().min(1).max(100).optional(),
    }),
    output: sessionOutputSchema,
  },
  peek: {
    input: taskTargetInput.extend({
      output: z.string().min(1).optional(),
    }),
    output: sessionOutputSchema,
  },
  promote: {
    input: taskTargetInput.extend({
      browserProfile: z.string().min(1).optional(),
      keep: z.boolean().optional(),
    }),
    output: sessionOutputSchema,
  },
  stop: { input: taskTargetInput, output: sessionOutputSchema },
  release: { input: taskTargetInput, output: sessionOutputSchema },
  finish: {
    input: z
      .object({
        taskId: z.string().min(1),
        session: z.string().min(1).optional(),
      })
      .strict(),
    output: finishOutputSchema,
  },
  profilesList: {
    input: z
      .object({
        machine: z.string().min(1),
        backend: browserBackendSchema.optional(),
        actor: z.string().min(1).optional(),
      })
      .strict(),
    output: z.object({ result: z.record(z.string(), z.unknown()) }).strict(),
  },
  profilesDelete: {
    input: z
      .object({
        machine: z.string().min(1),
        name: z.string().min(1),
        backend: browserBackendSchema.optional(),
        actor: z.string().min(1).optional(),
      })
      .strict(),
    output: z.object({ result: z.record(z.string(), z.unknown()) }).strict(),
  },
  reconcile: {
    input: z
      .object({
        machineId: z.string().min(1).optional(),
        taskId: z.string().min(1).optional(),
      })
      .strict(),
    output: reconcileOutputSchema,
  },
});
