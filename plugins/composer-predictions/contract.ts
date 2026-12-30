import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const commitmentsSchema = z
  .array(
    z
      .object({
        requestSeq: z.number().int().nonnegative(),
        task: z.string().trim().min(1).max(120),
        status: z.enum(["verified", "open", "cancelled"]),
        evidence: z.string().trim().max(180),
        referenceSeq: z.number().int().nonnegative().nullable(),
      })
      .strict(),
  )
  .max(64);

const archiveReadinessSchema = z
  .object({
    ready: z.boolean(),
    objective: z
      .object({
        commitments: commitmentsSchema.optional(),
        goal: z.string().trim().min(1).max(160),
        status: z.enum(["fulfilled", "ongoing", "uncertain"]),
      })
      .optional(),
    kind: z.enum(["action", "informational", "open", "unassessed"]).optional(),
    owner: z.enum(["agent", "user", "external", "unknown"]).optional(),
    reason: z.string().trim().min(1).max(1000),
    waitingOn: z.string().trim().min(1).max(120).nullable().default(null),
    ask: z.string().trim().min(1).max(200).nullable().default(null),
    recap: z.string().trim().min(1).max(400).nullable().default(null),
  })
  .strict()
  .transform((value) => ({
    ...value,
    ready:
      value.ready &&
      value.objective?.status === "fulfilled" &&
      (value.kind === "action" || value.kind === "informational") &&
      value.ask === null &&
      value.waitingOn === null &&
      value.owner === undefined,
  }));

export function archiveVerdictLabel(
  readiness: z.infer<typeof archiveReadinessSchema>,
): string {
  if (readiness.ready) return "Likely ready to archive";

  if (readiness.kind === "unassessed") return "Unassessed";

  if (readiness.kind === "informational" || readiness.kind === "action")
    return "Keeping open";

  return readiness.waitingOn === null
    ? "More work remains"
    : `Waiting on ${readiness.waitingOn}`;
}

export const predictionSchema = z.object({
  threadId: z.string(),
  generation: z.number().int().nonnegative(),
  basis: z.string().nullable().default(null),
  status: z.enum(["idle", "predicting", "ready", "none", "failed", "disabled"]),
  text: z.string().nullable(),
  noSuggestionReason: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .nullable()
    .default(null),
  message: z.string().nullable(),
  archiveReadiness: archiveReadinessSchema.nullable(),
  assessmentVersion: z.number().int().nonnegative().optional(),
  forced: z.boolean().optional(),
  sameChat: z.literal(true).optional(),
});

export type PredictionState = z.infer<typeof predictionSchema>;

export const ASSESSMENT_VERSION = 4;

export const nativeFailureSchema = z
  .object({
    status: z.enum([
      "completed",
      "interrupted",
      "failed",
      "inProgress",
      "unknown",
    ]),
    code: z.enum([
      "contextWindowExceeded",
      "sessionBudgetExceeded",
      "usageLimitExceeded",
      "serverOverloaded",
      "cyberPolicy",
      "misalignmentPolicyViolation",
      "internalServerError",
      "unauthorized",
      "badRequest",
      "threadRollbackFailed",
      "sandboxError",
      "other",
      "httpConnectionFailed",
      "responseStreamConnectionFailed",
      "responseStreamDisconnected",
      "responseTooManyFailedAttempts",
      "activeTurnNotSteerable",
      "unknown",
    ]),
    httpStatus: z.number().int().min(100).max(599).nullable(),
  })
  .strict();

export const predictionFailureCauseSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("timeout"),
      timeoutMs: z.number().nonnegative().nullable(),
    })
    .strict(),
  z.object({ kind: z.literal("native") }).strict(),
  z
    .object({
      kind: z.literal("http"),
      status: z.number().int().min(100).max(599),
    })
    .strict(),
  z
    .object({
      kind: z.literal("transport"),
      code: z.enum([
        "ECONNRESET",
        "ECONNREFUSED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ETIMEDOUT",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_HEADERS_TIMEOUT",
        "UND_ERR_BODY_TIMEOUT",
        "UND_ERR_SOCKET",
      ]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("native-rpc"),
      code: z.number().int().min(-32768).max(32767),
    })
    .strict(),
  z
    .object({
      kind: z.literal("native-process"),
      code: z.enum([
        "start_failed",
        "exited",
        "connection_closed",
        "session_closed",
        "invalid_message",
        "notification_failed",
        "invalid_prediction",
        "invalid_lineage",
        "source_model_changed",
      ]),
    })
    .strict(),
  z.object({ kind: z.literal("unknown") }).strict(),
]);

export const predictionFailureSchema = z
  .object({
    threadId: z.string(),
    generation: z.number().int().nonnegative(),
    sourceSeq: z.number().int().nullable(),
    hostId: z.string().nullable(),
    requestId: z.string().uuid().nullable(),
    stage: z.enum(["preparation", "inference", "validation"]),
    failedAt: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative().nullable(),
    attempt: z.number().int().nonnegative(),
    retryAt: z.number().int().nullable(),
    message: z.string(),
    native: nativeFailureSchema.nullable(),
    cause: predictionFailureCauseSchema.nullable().default(null),
  })
  .strict();

const predictionSkipReasonSchema = z.enum([
  "busy",
  "queued",
  "awaiting-answer",
  "closed",
  "child",
  "hidden",
  "no-environment",
  "no-completed-turn",
  "owned-work",
  "changed",
]);

export type PredictionSkipReason = z.infer<typeof predictionSkipReasonSchema>;

export const predictionSkipMessages: Record<PredictionSkipReason, string> = {
  busy: "The chat was still running.",
  queued: "The chat had queued work.",
  "awaiting-answer": "The chat was waiting for an answer.",
  closed: "The chat was archived or deleted.",
  child: "Background predictions skip child chats.",
  hidden: "Background predictions skip hidden chats.",
  "no-environment": "The chat had no available environment.",
  "no-completed-turn": "The chat's last turn did not complete.",
  "owned-work": "The chat still owned running or waiting work.",
  changed: "The chat changed before the prediction finished.",
};

export const predictionSkipSchema = z
  .object({
    threadId: z.string(),
    sourceSeq: z.number().int().nullable(),
    skippedAt: z.number().int().nonnegative(),
    reason: predictionSkipReasonSchema,
    message: z.string(),
  })
  .strict();

export const predictionDiagnosticsSchema = z
  .object({
    threadId: z.string(),
    lastFailure: predictionFailureSchema.nullable(),
    lastSkip: predictionSkipSchema.nullable(),
  })
  .strict();

const threadInput = z.object({ threadId: z.string().min(1) }).strict();

const generationInput = threadInput.extend({
  generation: z.number().int().nonnegative(),
});

export const predictedGlanceCardSchema = z
  .object({
    status: z.enum(["working", "needs-you", "blocked", "done"]),
    phase: z.enum(["investigate", "build", "test", "ship", "done"]),
    goal: z.string().trim().min(1).max(120).nullable(),
    headline: z.string().trim().min(1).max(160),
    sidebarSummary: z.string().trim().min(1).max(64).nullable(),
    blocker: z.string().trim().min(1).max(300).nullable(),
    next: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();

export type PredictedGlanceCard = z.infer<typeof predictedGlanceCardSchema>;

export const modeRpcContract = defineRpcContract({
  mode: {
    input: z.null(),
    output: z.object({ automatic: z.boolean() }).strict(),
  },
});

export const AUTO_CODEX_PREDICTION_MODEL = "auto";

export const DEFAULT_CODEX_PREDICTION_MODEL = "gpt-6.1-sol";

export const predictionProviderSchema = z.enum(["same-chat", "codex"]);

export const predictionModelSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);

export const predictionPoolModelsSchema = z
  .object({
    codexRoutingEnabled: z.boolean(),
    defaultModel: z.string().min(1),
    autoModel: z.literal(AUTO_CODEX_PREDICTION_MODEL),
    eligibleAccountCount: z.number().int().nonnegative(),
    totalAccountCount: z.number().int().nonnegative(),
    ineligibleCounts: z
      .object({
        exhausted: z.number().int().nonnegative(),
        hasCredits: z.number().int().nonnegative(),
        unverifiedBalance: z.number().int().nonnegative(),
        disabled: z.number().int().nonnegative(),
      })
      .strict(),
    models: z.array(
      z
        .object({
          id: z.string().min(1),
          eligibleAccounts: z.number().int().nonnegative(),
          totalAccounts: z.number().int().nonnegative(),
          plans: z.array(z.string().min(1)),
        })
        .strict(),
    ),
  })
  .strict();

export const predictionConfigChangedSchema = z
  .object({
    enabled: z.boolean(),
    provider: predictionProviderSchema,
    codexModel: predictionModelSchema,
  })
  .strict();

export const predictionConfigStateSchema = z
  .object({
    enabled: z.boolean(),
    provider: predictionProviderSchema,
    codexModel: predictionModelSchema,
    pool: predictionPoolModelsSchema.nullable(),
    poolError: z.string().nullable(),
  })
  .strict();

export type PredictionConfigState = z.infer<typeof predictionConfigStateSchema>;

export const rpcContract = defineRpcContract({
  state: {
    input: threadInput,
    output: predictionSchema,
    experimental_threadBootstrap: true,
  },
  request: {
    input: threadInput.extend({
      fresh: z.boolean().default(false),
      force: z.boolean().default(false),
    }),
    output: predictionSchema,
  },
  diagnostics: { input: threadInput, output: predictionDiagnosticsSchema },
  config: {
    input: z.object({ refresh: z.boolean().default(false) }).strict(),
    output: predictionConfigStateSchema,
  },
  configure: {
    input: z
      .object({
        enabled: z.boolean().optional(),
        provider: predictionProviderSchema.optional(),
        codexModel: predictionModelSchema.optional(),
      })
      .strict(),
    output: predictionConfigStateSchema,
  },
  dismiss: { input: generationInput, output: predictionSchema },
  cancel: { input: generationInput, output: predictionSchema },
});

export const poolPredictionSchema = z
  .object({
    text: z.string().nullable(),
    noSuggestionReason: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .nullable()
      .default(null),
    promptVersion: z.string(),
    archiveReadiness: archiveReadinessSchema.nullable(),
    tag: z.string().nullable().default(null),
    glance: predictedGlanceCardSchema.nullable().optional(),
  })
  .strict();
