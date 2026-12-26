import {
  pendingInteractionCommandActionSchema,
  pendingInteractionFileSystemPermissionsSchema,
  pendingInteractionMacOsPermissionsSchema,
  pendingInteractionNetworkPermissionsSchema,
  type PendingInteractionCommandAction,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  codexAsyncQuestionSchema,
  codexGoalSchema,
} from "./extension-kinds.js";
import type { CodexErrorInfo as GeneratedCodexErrorInfo } from "./generated/codex-app-server/schema/v2/CodexErrorInfo.js";

const codexTurnStatusSchema = z.enum([
  "completed",
  "failed",
  "interrupted",
  "inProgress",
]);

export type CodexTurnStatus = z.infer<typeof codexTurnStatusSchema>;

const codexItemStatusSchema = z.enum([
  "inProgress",
  "completed",
  "failed",
  "declined",
]);

export type CodexItemStatus = z.infer<typeof codexItemStatusSchema>;

const codexPlanStepStatusSchema = z.enum([
  "pending",
  "inProgress",
  "completed",
  "failed",
]);

const codexThreadGoalSchema = codexGoalSchema.passthrough();

type ZodObjectSchema = z.ZodObject<z.ZodRawShape>;

const codexStringArraySchema = z.array(z.string());

const codexUserInputSchema = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.looseObject({
      type: z.literal("text"),
      text: z.string(),
      text_elements: z.array(z.unknown()).optional(),
    }),
    z.looseObject({
      type: z.literal("image"),
      url: z.string(),
    }),
    z.looseObject({
      type: z.literal("localImage"),
      path: z.string(),
    }),
    z.looseObject({
      type: z.literal("skill"),
      name: z.string(),
      path: z.string(),
    }),
    z.looseObject({
      type: z.literal("mention"),
      name: z.string(),
      path: z.string(),
    }),
  ]),
);

const codexFileChangeKindSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add") }).passthrough(),
  z.object({ type: z.literal("delete") }).passthrough(),
  z
    .object({
      type: z.literal("update"),
      move_path: z.string().nullable().optional(),
    })
    .passthrough(),
]);

const codexFileChangeSchema = z
  .object({
    path: z.string(),
    kind: codexFileChangeKindSchema,
    diff: z.string(),
  })
  .passthrough();

const codexDynamicToolCallContentItemSchema = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.looseObject({
      type: z.literal("inputText"),
      text: z.string(),
    }),
    z.looseObject({
      type: z.literal("inputImage"),
      imageUrl: z.string(),
    }),
  ]),
);

export type CodexDynamicToolCallContentItem = z.infer<
  typeof codexDynamicToolCallContentItemSchema
>;

const codexWebSearchActionSchema = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.looseObject({
      type: z.literal("search"),
      query: z.string().nullable(),
      queries: z.array(z.string()).nullable(),
    }),
    z.looseObject({
      type: z.literal("openPage"),
      url: z.string().nullable(),
    }),
    z.looseObject({
      type: z.literal("findInPage"),
      url: z.string().nullable(),
      pattern: z.string().nullable(),
    }),
    z.looseObject({
      type: z.literal("other"),
    }),
  ]),
);

const codexSimpleCommandApprovalDecisionSchema = z.enum([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);

export type CodexSimpleCommandApprovalDecision = z.infer<
  typeof codexSimpleCommandApprovalDecisionSchema
>;

const codexExecPolicyAmendmentDecisionSchema = z.object({
  acceptWithExecpolicyAmendment: z.object({
    execpolicy_amendment: z.array(z.string()),
  }),
});

const codexNetworkPolicyAmendmentDecisionSchema = z.object({
  applyNetworkPolicyAmendment: z.object({
    network_policy_amendment: z.object({
      host: z.string(),
      action: z.enum(["allow", "deny"]),
    }),
  }),
});

const codexCommandApprovalDecisionSchema = z.union([
  codexSimpleCommandApprovalDecisionSchema,
  codexExecPolicyAmendmentDecisionSchema,
  codexNetworkPolicyAmendmentDecisionSchema,
]);

export type CodexCommandApprovalDecision = z.infer<
  typeof codexCommandApprovalDecisionSchema
>;

const codexFileSystemPermissionsSchema = z
  .object({
    read: z.array(z.string()).nullable(),
    write: z.array(z.string()).nullable(),
  })
  .transform((value) =>
    pendingInteractionFileSystemPermissionsSchema.parse({
      read: value.read ?? [],
      write: value.write ?? [],
    }),
  );

const codexNetworkPermissionsSchema = z
  .object({
    enabled: z.boolean().nullable(),
  })
  .transform((value) =>
    pendingInteractionNetworkPermissionsSchema.parse(value),
  );

const codexMacOsAutomationPermissionSchema = z.union([
  z.literal("none"),
  z.literal("all"),
  z
    .object({
      bundle_ids: z.array(z.string()),
    })
    .transform((value) => ({
      kind: "bundle_ids" as const,
      bundleIds: value.bundle_ids,
    })),
]);

const codexAdditionalMacOsPermissionsSchema = z
  .object({
    preferences: z.string(),
    automations: codexMacOsAutomationPermissionSchema,
    launchServices: z.boolean(),
    accessibility: z.boolean(),
    calendar: z.boolean(),
    reminders: z.boolean(),
    contacts: z.string(),
  })
  .transform((value) => pendingInteractionMacOsPermissionsSchema.parse(value));

const codexAdditionalPermissionsSchema = z.object({
  network: codexNetworkPermissionsSchema.nullable(),
  fileSystem: codexFileSystemPermissionsSchema.nullable(),
  macos: codexAdditionalMacOsPermissionsSchema.nullable().optional(),
});

export type CodexAdditionalPermissions = z.infer<
  typeof codexAdditionalPermissionsSchema
>;

const codexRequestPermissionsSchema = z.object({
  network: codexNetworkPermissionsSchema.nullable(),
  fileSystem: codexFileSystemPermissionsSchema.nullable(),
});

export type CodexRequestedPermissionProfile = z.infer<
  typeof codexRequestPermissionsSchema
>;

const codexCommandActionInputSchema = z
  .object({
    type: z.string(),
  })
  .passthrough();

const codexCommandActionsSchema = z
  .array(codexCommandActionInputSchema)
  .nullable()
  .optional()
  .transform(
    (value, ctx): PendingInteractionCommandAction[] | null | undefined => {
      if (value == null) {
        return value;
      }

      const parsedActions: PendingInteractionCommandAction[] = [];

      for (const action of value) {
        const parsedAction =
          pendingInteractionCommandActionSchema.safeParse(action);

        if (!parsedAction.success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Invalid command action",
          });

          return z.NEVER;
        }

        parsedActions.push(parsedAction.data);
      }

      return parsedActions;
    },
  );

export const codexCommandExecutionRequestApprovalParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  approvalId: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  cwd: z.string().nullable().optional(),
  commandActions: codexCommandActionsSchema,
  additionalPermissions: codexAdditionalPermissionsSchema.nullable().optional(),
  availableDecisions: z
    .array(codexCommandApprovalDecisionSchema)
    .nullable()
    .optional(),
});

export const codexFileChangeRequestApprovalParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  reason: z.string().nullable().optional(),
  grantRoot: z.string().nullable().optional(),
});

export const codexPermissionsRequestApprovalParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  reason: z.string().nullable(),
  permissions: codexRequestPermissionsSchema,
});

const codexToolRequestUserInputOptionSchema = z.object({
  label: z.string(),
  description: z.string(),
});

const codexToolRequestUserInputQuestionSchema = z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  isSecret: z.boolean().default(false),
  options: z
    .array(codexToolRequestUserInputOptionSchema)
    .nullable()
    .default(null),
});

export const codexToolRequestUserInputParamsSchema = z.object({
  threadId: z.string(),
  turnId: z.string(),
  itemId: z.string(),
  questions: z.array(codexToolRequestUserInputQuestionSchema),
});

const codexThreadItemEnvelopeSchema = z
  .object({
    type: z.string(),
    id: z.string(),
  })
  .passthrough();

export const codexSubAgentActivityItemSchema = z
  .object({
    type: z.literal("subAgentActivity"),
    id: z.string(),
    kind: z.enum(["started", "interacted", "interrupted", "completed"]),
    agentThreadId: z.string(),
    agentPath: z.string(),
  })
  .passthrough();

export type CodexSubAgentActivityItem = z.infer<
  typeof codexSubAgentActivityItemSchema
>;

export const codexAsyncQuestionItemSchema = z.object({
  type: z.literal("agentMessage"),
  id: z.string().min(1),
  delivery: z.literal("async"),
  questions: z.array(codexAsyncQuestionSchema).min(1),
});

export const codexHandledThreadItemSchema = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.looseObject({
      type: z.literal("agentMessage"),
      id: z.string(),
      text: z.string(),
    }),
    z.looseObject({
      type: z.literal("userMessage"),
      id: z.string(),
      content: z.array(codexUserInputSchema),
    }),
    z.looseObject({
      type: z.literal("commandExecution"),
      id: z.string(),
      command: z.string(),
      cwd: z.string(),
      status: codexItemStatusSchema,
      aggregatedOutput: z.string().nullable(),
      exitCode: z.number().nullable(),
      durationMs: z.number().nullable(),
    }),
    z.looseObject({
      type: z.literal("fileChange"),
      id: z.string(),
      changes: z.array(codexFileChangeSchema),
      status: codexItemStatusSchema,
    }),
    z.looseObject({
      type: z.literal("mcpToolCall"),
      id: z.string(),
      server: z.string(),
      tool: z.string(),
      status: codexItemStatusSchema,
      arguments: z.unknown(),
      error: z
        .looseObject({
          message: z.string().optional(),
        })
        .nullable()
        .optional(),
      durationMs: z.number().nullable(),
    }),
    z.looseObject({
      type: z.literal("dynamicToolCall"),
      id: z.string(),
      tool: z.string(),
      arguments: z.unknown(),
      status: codexItemStatusSchema,
      contentItems: z.array(codexDynamicToolCallContentItemSchema).nullable(),
      success: z.boolean().nullable(),
      durationMs: z.number().nullable(),
    }),
    z.looseObject({
      type: z.literal("collabAgentToolCall"),
      id: z.string(),
      tool: z.string(),
      status: codexItemStatusSchema,
      senderThreadId: z.string(),
      receiverThreadIds: z.array(z.string()),
      prompt: z.string().nullable(),
      model: z.string().nullable(),
      reasoningEffort: z.string().nullable(),
      agentsStates: z.record(z.string(), z.unknown()),
    }),
    codexSubAgentActivityItemSchema,
    z.looseObject({
      type: z.literal("webSearch"),
      id: z.string(),
      query: z.string(),
      action: codexWebSearchActionSchema.nullable(),
    }),
    z.looseObject({
      type: z.literal("imageView"),
      id: z.string(),
      path: z.string(),
    }),
    z.looseObject({
      type: z.literal("imageGeneration"),
      id: z.string(),
      status: z.union([
        codexItemStatusSchema,
        z.literal("in_progress").transform(() => "inProgress" as const),
      ]),
      revisedPrompt: z.string().nullable(),
      result: z.string(),
      transparentBackground: z.boolean().nullish(),
      failure: z
        .object({
          type: z.literal("usageLimitExceeded"),
          limitId: z.string(),
          resetsAt: z.number().nullable(),
        })
        .nullable(),
      savedPath: z.string().optional(),
    }),
    z.looseObject({
      type: z.literal("reasoning"),
      id: z.string(),
      summary: codexStringArraySchema,
      content: codexStringArraySchema,
    }),
    z.looseObject({
      type: z.literal("plan"),
      id: z.string(),
      text: z.string(),
    }),
    z.looseObject({
      type: z.literal("contextCompaction"),
      id: z.string(),
    }),
  ]),
);

export type CodexHandledThreadItem = z.infer<
  typeof codexHandledThreadItemSchema
>;

const codexThreadTurnParamsSchema = z
  .object({
    threadId: z.string(),
    turnId: z.string(),
  })
  .passthrough();

const codexErrorHttpStatusSchema = z
  .object({
    httpStatusCode: z.number().nullable(),
  })
  .strip();

export const codexKnownErrorInfoSchema = z.lazy(() =>
  z.union([
    z.literal("contextWindowExceeded"),
    z.literal("sessionBudgetExceeded"),
    z.literal("usageLimitExceeded"),
    z.literal("rateLimitExceeded"),
    z.literal("flexUnavailable"),
    z.literal("serverOverloaded"),
    z.literal("modelNotFound"),
    z.literal("policyCapacityUnavailable"),
    z.literal("cyberPolicy"),
    z.literal("misalignmentPolicyViolation"),
    z.literal("tooManyDenials"),
    z.object({ httpConnectionFailed: codexErrorHttpStatusSchema }),
    z.object({ responseStreamConnectionFailed: codexErrorHttpStatusSchema }),
    z.literal("internalServerError"),
    z.literal("unauthorized"),
    z.literal("badRequest"),
    z.literal("threadRollbackFailed"),
    z.literal("sandboxError"),
    z.object({ responseStreamDisconnected: codexErrorHttpStatusSchema }),
    z.object({ responseTooManyFailedAttempts: codexErrorHttpStatusSchema }),
    z.object({
      activeTurnNotSteerable: z
        .object({
          turnKind: z.enum(["review", "compact"]),
        })
        .strip(),
    }),
    z.literal("other"),
  ]),
);

export type CodexKnownErrorInfo = z.infer<typeof codexKnownErrorInfoSchema>;

const UNRECOGNIZED_CODEX_ERROR_CODE = "unrecognized";

const codexErrorInfoSchema = z.union([
  codexKnownErrorInfoSchema,
  z.object({ unrecognized: z.string() }).strict(),
  z.string().transform((code) => ({ unrecognized: code })),
  z.record(z.string(), z.unknown()).transform((variant) => ({
    unrecognized: Object.keys(variant)[0] ?? UNRECOGNIZED_CODEX_ERROR_CODE,
  })),
]);

export type CodexErrorInfo = z.infer<typeof codexErrorInfoSchema>;

type CodexErrorInfoWire = z.input<typeof codexErrorInfoSchema>;

const codexErrorInfoSchemaMatchesGenerated: GeneratedCodexErrorInfo extends CodexErrorInfoWire
  ? CodexErrorInfoWire extends GeneratedCodexErrorInfo
    ? true
    : false
  : false = true;

void codexErrorInfoSchemaMatchesGenerated;

type CodexErrorInfoObjectVariant<T> = T extends string
  ? never
  : string extends keyof T
    ? never
    : T;

type GeneratedCodexErrorInfoObjectVariant =
  CodexErrorInfoObjectVariant<GeneratedCodexErrorInfo>;

type CodexKnownErrorInfoObjectVariant = Exclude<CodexKnownErrorInfo, string>;

const codexErrorInfoObjectVariantsMatchGenerated: GeneratedCodexErrorInfoObjectVariant extends CodexKnownErrorInfoObjectVariant
  ? CodexKnownErrorInfoObjectVariant extends GeneratedCodexErrorInfoObjectVariant
    ? true
    : false
  : false = true;

void codexErrorInfoObjectVariantsMatchGenerated;

const codexTurnErrorSchema = z
  .object({
    message: z.string(),
    codexErrorInfo: codexErrorInfoSchema.nullish(),
    additionalDetails: z.string().nullish(),
  })
  .passthrough();

export const codexTurnSchema = z
  .object({
    id: z.string(),
    status: codexTurnStatusSchema,
    error: codexTurnErrorSchema.nullable().optional(),
  })
  .passthrough();

export type CodexTurn = z.infer<typeof codexTurnSchema>;

const codexThreadSchema = z
  .object({
    id: z.string(),
    preview: z.string().optional(),
  })
  .passthrough();

const codexTokenUsageBreakdownSchema = z
  .object({
    totalTokens: z.number(),
    inputTokens: z.number(),
    cachedInputTokens: z.number().nonnegative(),
    cacheWriteInputTokens: z.number().nonnegative().optional(),
    outputTokens: z.number(),
    reasoningOutputTokens: z.number(),
  })
  .passthrough();

const codexTokenUsageSchema = z
  .object({
    total: codexTokenUsageBreakdownSchema,
    last: codexTokenUsageBreakdownSchema,
    modelContextWindow: z.number().nullable(),
  })
  .passthrough();

const codexPlanStepSchema = z
  .object({
    step: z.string(),
    status: codexPlanStepStatusSchema,
  })
  .passthrough();

const codexWarningParamsSchema = z
  .object({
    summary: z.string(),
    details: z.string().nullish(),
  })
  .passthrough();

const codexRawResponseItemSchema = z.lazy(() => {
  const output = z.union([
    z.string(),
    z.array(
      z.discriminatedUnion("type", [
        z.looseObject({ type: z.literal("input_text"), text: z.string() }),
        z.looseObject({
          type: z.literal("input_image"),
          image_url: z.string(),
        }),
      ]),
    ),
  ]);

  const call = { call_id: z.string(), name: z.string() };
  const result = { call_id: z.string(), output };

  return z.discriminatedUnion("type", [
    z.looseObject({ type: z.literal("message") }),
    z.looseObject({ type: z.literal("reasoning") }),
    z.looseObject({
      type: z.literal("local_shell_call"),
      call_id: z.string().nullable(),
      status: z.enum(["completed", "in_progress", "incomplete"]),
      action: z.looseObject({
        type: z.literal("exec"),
        command: codexStringArraySchema,
        timeout_ms: z.number().int().nullable(),
        working_directory: z.string().nullable(),
        env: z.record(z.string(), z.string()).nullable(),
        user: z.string().nullable(),
      }),
    }),
    z.looseObject({
      type: z.literal("function_call"),
      ...call,
      arguments: z.string(),
    }),
    z.looseObject({ type: z.literal("function_call_output"), ...result }),
    z.looseObject({ type: z.literal("tool_search_call") }),
    z.looseObject({
      type: z.literal("custom_tool_call"),
      ...call,
      input: z.string(),
    }),
    z.looseObject({ type: z.literal("custom_tool_call_output"), ...result }),
    z.looseObject({ type: z.literal("tool_search_output") }),
    z.looseObject({ type: z.literal("web_search_call") }),
    z.looseObject({ type: z.literal("image_generation_call") }),
    z.looseObject({ type: z.literal("ghost_snapshot") }),
    z.looseObject({ type: z.literal("compaction") }),
    z.looseObject({ type: z.literal("other") }),
  ]);
});

export const codexRawResponseItemCompletedParamsSchema = z
  .object({
    threadId: z.string(),
    turnId: z.string(),
    item: codexRawResponseItemSchema,
  })
  .passthrough();

export const codexThreadClosedParamsSchema = z
  .object({
    threadId: z.string(),
  })
  .passthrough();

export const codexBridgeEnvelopeSchema = z.object({
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type CodexBridgeEnvelope = z.output<typeof codexBridgeEnvelopeSchema>;

function createCodexEventSchema<
  TMethod extends string,
  TParams extends ZodObjectSchema,
>(method: TMethod, params: TParams) {
  return z.object({
    method: z.literal(method),
    params,
  });
}

const codexRateLimitWindowSchema = z
  .object({
    usedPercent: z.number(),
    windowDurationMins: z.number().nullable().optional(),
    resetsAt: z.number().nullable().optional(),
  })
  .passthrough()
  .transform((window) => ({
    usedPercent: window.usedPercent,
    windowDurationMins: window.windowDurationMins ?? null,
    resetsAt: window.resetsAt ?? null,
  }));

const codexCreditsSnapshotSchema = z
  .object({
    hasCredits: z.boolean(),
    unlimited: z.boolean(),
    balance: z.string().nullable().optional(),
  })
  .passthrough()
  .transform((credits) => ({
    hasCredits: credits.hasCredits,
    unlimited: credits.unlimited,
    balance: credits.balance ?? null,
  }));

const codexSpendControlLimitSnapshotSchema = z
  .object({
    limit: z.string(),
    used: z.string(),
    remainingPercent: z.number(),
    resetsAt: z.number(),
  })
  .passthrough();

const codexRateLimitSnapshotUpdateSchema = z
  .object({
    limitId: z.string().nullable().optional(),
    limitName: z.string().nullable().optional(),
    primary: codexRateLimitWindowSchema.nullable().optional(),
    secondary: codexRateLimitWindowSchema.nullable().optional(),
    credits: codexCreditsSnapshotSchema.nullable().optional(),
    individualLimit: codexSpendControlLimitSnapshotSchema.nullable().optional(),
    spendControlReached: z.boolean().nullable().optional(),
    planType: z.string().nullable().optional(),
    rateLimitReachedType: z.string().nullable().optional(),
  })
  .passthrough();

export type CodexRateLimitSnapshotUpdate = z.infer<
  typeof codexRateLimitSnapshotUpdateSchema
>;

export interface CodexRateLimitSnapshot {
  limitId: string | null;
  limitName: string | null;
  primary: z.output<typeof codexRateLimitWindowSchema> | null;
  secondary: z.output<typeof codexRateLimitWindowSchema> | null;
  credits: z.output<typeof codexCreditsSnapshotSchema> | null;
  individualLimit: z.output<typeof codexSpendControlLimitSnapshotSchema> | null;
  spendControlReached: boolean | null;
  planType: string | null;
  rateLimitReachedType: string | null;
}

export const codexRateLimitReadResponseSchema = z
  .object({
    rateLimits: codexRateLimitSnapshotUpdateSchema,
    rateLimitsByLimitId: z
      .record(z.string(), codexRateLimitSnapshotUpdateSchema)
      .nullable()
      .optional(),
  })
  .passthrough()
  .transform((response) => ({
    rateLimits: response.rateLimits,
    rateLimitsByLimitId: response.rateLimitsByLimitId ?? null,
  }));

const turnLifecycleParamsSchema = z.looseObject({
  threadId: z.string(),
  turn: codexTurnSchema,
});

const threadItemParamsSchema = codexThreadTurnParamsSchema.extend({
  item: codexThreadItemEnvelopeSchema,
});

const itemDeltaParamsSchema = codexThreadTurnParamsSchema.extend({
  itemId: z.string(),
  delta: z.string(),
});

export const codexHandledEventSchema = z.discriminatedUnion("method", [
  createCodexEventSchema(
    "account/rateLimits/updated",
    z.looseObject({ rateLimits: codexRateLimitSnapshotUpdateSchema }),
  ),
  createCodexEventSchema("turn/started", turnLifecycleParamsSchema),
  createCodexEventSchema("turn/completed", turnLifecycleParamsSchema),
  createCodexEventSchema(
    "thread/started",
    z.looseObject({ thread: codexThreadSchema }),
  ),
  createCodexEventSchema("thread/archived", codexThreadClosedParamsSchema),
  createCodexEventSchema("thread/unarchived", codexThreadClosedParamsSchema),
  createCodexEventSchema(
    "thread/name/updated",
    codexThreadClosedParamsSchema.extend({ threadName: z.string().optional() }),
  ),
  createCodexEventSchema("thread/compacted", codexThreadTurnParamsSchema),
  createCodexEventSchema(
    "thread/goal/updated",
    codexThreadClosedParamsSchema.extend({ goal: codexThreadGoalSchema }),
  ),
  createCodexEventSchema("thread/goal/cleared", codexThreadClosedParamsSchema),
  createCodexEventSchema("item/started", threadItemParamsSchema),
  createCodexEventSchema("item/completed", threadItemParamsSchema),
  createCodexEventSchema("item/agentMessage/delta", itemDeltaParamsSchema),
  createCodexEventSchema(
    "item/commandExecution/outputDelta",
    itemDeltaParamsSchema,
  ),
  createCodexEventSchema("item/fileChange/outputDelta", itemDeltaParamsSchema),
  createCodexEventSchema(
    "item/reasoning/summaryTextDelta",
    itemDeltaParamsSchema,
  ),
  createCodexEventSchema("item/reasoning/textDelta", itemDeltaParamsSchema),
  createCodexEventSchema("item/plan/delta", itemDeltaParamsSchema),
  createCodexEventSchema(
    "item/mcpToolCall/progress",
    codexThreadTurnParamsSchema.extend({
      itemId: z.string(),
      message: z.string().optional(),
    }),
  ),
  createCodexEventSchema(
    "thread/tokenUsage/updated",
    codexThreadTurnParamsSchema.extend({
      tokenUsage: codexTokenUsageSchema,
    }),
  ),
  createCodexEventSchema(
    "turn/plan/updated",
    codexThreadTurnParamsSchema.extend({
      plan: z.array(codexPlanStepSchema),
      explanation: z.string().nullish(),
    }),
  ),
  createCodexEventSchema(
    "turn/diff/updated",
    codexThreadTurnParamsSchema.extend({
      diff: z.string(),
    }),
  ),
  createCodexEventSchema(
    "error",
    z
      .object({
        threadId: z.string(),
        turnId: z.string().optional(),
        error: codexTurnErrorSchema,
        willRetry: z.boolean().optional(),
      })
      .passthrough(),
  ),
  createCodexEventSchema("deprecationNotice", codexWarningParamsSchema),
  createCodexEventSchema("configWarning", codexWarningParamsSchema),
  createCodexEventSchema(
    "guardianWarning",
    z.object({ threadId: z.string().min(1), message: z.string() }),
  ),
  createCodexEventSchema(
    "warning",
    z
      .object({ threadId: z.string().nullable(), message: z.string() })
      .passthrough(),
  ),
]);

export type CodexHandledEvent = z.infer<typeof codexHandledEventSchema>;

type HandledCodexMethod = CodexHandledEvent["method"];

const handledCodexMethodSet = new Set<string>(
  codexHandledEventSchema.options.map((option) => option.shape.method.value),
);

export function isHandledCodexMethod(
  method: string,
): method is HandledCodexMethod {
  return handledCodexMethodSet.has(method);
}

export const codexTurnCompletedClosureSchema = createCodexEventSchema(
  "turn/completed",
  z.object({
    threadId: z.string(),
    turn: z.object({
      id: z.string(),
      status: codexTurnStatusSchema.optional().catch(undefined),
      error: z.object({ message: z.string() }).nullish().catch(null),
    }),
  }),
);
