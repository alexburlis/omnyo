import { z } from "zod";
import {
  clientTurnRequestIdSchema,
  submissionIdSchema,
  backgroundTaskStatusSchema,
  backgroundTaskUsageSchema,
  extensionKindSchema,
  gitActivitySchema,
  jsonValueSchema,
  pendingInteractionUserAnswerSchema,
  pendingInteractionUserQuestionQuestionSchema,
  promptTextMentionSchema,
  systemMessageKindSchema,
  systemMessageSubjectSchema,
  threadEventItemPresentationSchema,
  threadEventPlanStepSchema,
  threadEventSearchModeSchema,
  threadMaintenanceKindSchema,
  threadTurnInitiatorSchema,
  workflowProgressSnapshotSchema,
  type JsonObject,
  type ThreadEventItemPresentation,
} from "@omnyo/domain";

export const timelineRowStatusValues = [
  "pending",
  "completed",
  "error",
  "interrupted",
] as const;

export const timelineRowStatusSchema = z.enum(timelineRowStatusValues);

export type TimelineRowStatus = z.infer<typeof timelineRowStatusSchema>;

export const timelineApprovalStatusValues = [
  "waiting_for_approval",
  "denied",
] as const;

export const timelineApprovalStatusSchema = z
  .enum(timelineApprovalStatusValues)
  .nullable();

export type TimelineApprovalStatus = z.infer<
  typeof timelineApprovalStatusSchema
>;

export const timelineActivityIntentSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("read"),
    command: z.string(),
    name: z.string(),
    path: z.string().nullable(),
  }),
  z.object({
    type: z.literal("list_files"),
    command: z.string(),
    path: z.string().nullable(),
  }),
  z.object({
    type: z.literal("search"),
    command: z.string(),
    query: z.string().nullable(),
    path: z.string().nullable(),
  }),
  z.object({
    type: z.literal("unknown"),
    command: z.string(),
  }),
]);

export type TimelineActivityIntent = z.infer<
  typeof timelineActivityIntentSchema
>;

export const timelineRowBaseSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  turnId: z.string().nullable(),
  sourceSeqStart: z.number().int(),
  sourceSeqEnd: z.number().int(),
  startedAt: z.number(),
  createdAt: z.number(),
});

export type TimelineRowBase = z.infer<typeof timelineRowBaseSchema>;

export const timelineConversationAttachmentsSchema = z.object({
  webImages: z.number().int().nonnegative(),
  localImages: z.number().int().nonnegative(),
  localFiles: z.number().int().nonnegative(),
  imageUrls: z.array(z.string()),
  localImagePaths: z.array(z.string()),
  localFilePaths: z.array(z.string()),
  localFileDetails: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      sizeBytes: z.number().int().nonnegative().nullable(),
    }),
  ),
});

export type TimelineConversationAttachments = z.infer<
  typeof timelineConversationAttachmentsSchema
>;

export const timelineConversationTurnRequestKindValues = [
  "message",
  "steer",
] as const;

export const timelineConversationTurnRequestStatusValues = [
  "pending",
  "accepted",
  "rejected",
] as const;

export const timelineConversationTurnRequestSchema = z.object({
  clientRequestId: clientTurnRequestIdSchema.nullable().default(null),
  submissionId: submissionIdSchema.optional(),
  isGrouped: z.boolean(),
  kind: z.enum(timelineConversationTurnRequestKindValues),
  status: z.enum(timelineConversationTurnRequestStatusValues),
});

export type TimelineConversationTurnRequest = z.infer<
  typeof timelineConversationTurnRequestSchema
>;

const timelineConversationRowBaseSchema = timelineRowBaseSchema.extend({
  kind: z.literal("conversation"),
  messageSeq: z.number().int(),
  text: z.string(),
  attachments: timelineConversationAttachmentsSchema.nullable(),
});

export const timelineUserConversationRowSchema =
  timelineConversationRowBaseSchema.extend({
    role: z.literal("user"),
    initiator: threadTurnInitiatorSchema,
    senderThreadId: z.string().nullable(),
    systemMessageKind: systemMessageKindSchema,
    systemMessageSubject: systemMessageSubjectSchema.nullable(),
    maintenance: threadMaintenanceKindSchema.optional(),
    turnRequest: timelineConversationTurnRequestSchema,
    mentions: z.array(promptTextMentionSchema),
    browserAnnotations: z
      .array(
        z.object({ itemId: z.string(), comment: z.string().min(1).max(4000) }),
      )
      .optional(),
  });

export type TimelineUserConversationRow = z.infer<
  typeof timelineUserConversationRowSchema
>;

export const timelineAssistantConversationRowSchema =
  timelineConversationRowBaseSchema.extend({
    role: z.literal("assistant"),
    phase: z.enum(["commentary", "final_answer"]).optional(),
    status: z.enum(["streaming", "completed"]).optional(),
    turnRequest: z.null(),
    turnGit: gitActivitySchema.nullable().default(null),
  });

export const timelineConversationRowSchema = z.discriminatedUnion("role", [
  timelineUserConversationRowSchema,
  timelineAssistantConversationRowSchema,
]);

export type TimelineConversationRow = z.infer<
  typeof timelineConversationRowSchema
>;

export const timelineSystemOperationKindValues = [
  "generic",
  "reasoning",
  "compaction",
  "context-clear",
  "parent-change",
  "thread-provisioning",
  "thread-interrupted",
  "provider-unhandled",
  "warning",
  "deprecation",
] as const;

export const timelineSystemOperationKindSchema = z.enum(
  timelineSystemOperationKindValues,
);

export type TimelineSystemOperationKind = z.infer<
  typeof timelineSystemOperationKindSchema
>;

const timelineGenericSystemOperationKindSchema =
  timelineSystemOperationKindSchema.exclude(["parent-change"]);

export const timelineParentChangeActionValues = [
  "assign",
  "release",
  "transfer",
] as const;

export const timelineParentChangeActionSchema = z.enum(
  timelineParentChangeActionValues,
);

export const timelineParentChangeSchema = z.object({
  action: timelineParentChangeActionSchema,
  previousParentThreadId: z.string().nullable(),
  previousParentThreadTitle: z.string().nullable(),
  nextParentThreadId: z.string().nullable(),
  nextParentThreadTitle: z.string().nullable(),
});

export type TimelineParentChange = z.infer<typeof timelineParentChangeSchema>;

const timelineContentDeferredField = {
  contentDeferred: z.literal(true).optional(),
};

const timelineSystemRowBaseSchema = timelineRowBaseSchema.extend({
  kind: z.literal("system"),
  title: z.string(),
  detail: z.string().nullable(),
  status: timelineRowStatusSchema.nullable(),
});

export const timelineNonOperationSystemRowSchema =
  timelineSystemRowBaseSchema.extend({
    systemKind: z.enum(["debug", "error", "reconnect"]),
    errorCode: z.string().nullable().optional(),
  });

export type TimelineNonOperationSystemRow = z.infer<
  typeof timelineNonOperationSystemRowSchema
>;

export const timelinePreviewActivityRefSchema = z.object({
  kind: z.literal("preview"),
  previewId: z.string(),
  url: z.string(),
  hostName: z.string(),
});

export const timelineChildActivityRefSchema = z.object({
  kind: z.literal("child"),
  threadId: z.string(),
  title: z.string(),
  state: z.enum(["running", "finished", "failed", "interrupted"]),
  summary: z.string().nullable(),
});

export const timelineActivityRefSchema = z.discriminatedUnion("kind", [
  timelinePreviewActivityRefSchema,
  timelineChildActivityRefSchema,
]);

export type TimelineActivityRef = z.infer<typeof timelineActivityRefSchema>;

export type TimelinePreviewActivityRef = z.infer<
  typeof timelinePreviewActivityRefSchema
>;

export type TimelineChildActivityRef = z.infer<
  typeof timelineChildActivityRefSchema
>;

export const timelineGenericOperationSystemRowSchema =
  timelineSystemRowBaseSchema.extend({
    systemKind: z.literal("operation"),
    operationKind: timelineGenericSystemOperationKindSchema,
    activityRef: timelineActivityRefSchema.optional().catch(undefined),
    reasoningId: z.string().optional(),
    speedChange: z.literal(true).optional(),
    completedAt: z.number().nullable(),
    ...timelineContentDeferredField,
  });

export type TimelineGenericOperationSystemRow = z.infer<
  typeof timelineGenericOperationSystemRowSchema
>;

export const timelineParentChangeSystemRowSchema =
  timelineSystemRowBaseSchema.extend({
    systemKind: z.literal("operation"),
    operationKind: z.literal("parent-change"),
    status: timelineRowStatusSchema,
    parentChange: timelineParentChangeSchema,
    completedAt: z.number().nullable(),
  });

export type TimelineParentChangeSystemRow = z.infer<
  typeof timelineParentChangeSystemRowSchema
>;

export const timelineOperationSystemRowSchema = z.discriminatedUnion(
  "operationKind",
  [
    timelineGenericOperationSystemRowSchema,
    timelineParentChangeSystemRowSchema,
  ],
);

export const timelineSystemRowSchema = z.discriminatedUnion("systemKind", [
  timelineNonOperationSystemRowSchema,
  timelineOperationSystemRowSchema,
]);

export type TimelineSystemRow = z.infer<typeof timelineSystemRowSchema>;

export const timelineDiffStatsSchema = z.object({
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
});

export type TimelineDiffStats = z.infer<typeof timelineDiffStatsSchema>;

export const timelineFileChangeSchema = z.object({
  path: z.string(),
  kind: z.string().nullable(),
  movePath: z.string().nullable(),
  diff: z.string().nullable(),
  diffStats: timelineDiffStatsSchema,
});

export type TimelineFileChange = z.infer<typeof timelineFileChangeSchema>;

const timelineWorkRowBaseSchema = timelineRowBaseSchema.extend({
  kind: z.literal("work"),
  status: timelineRowStatusSchema,
});

interface TimelineWorkRowBase extends TimelineRowBase {
  kind: "work";
  status: TimelineRowStatus;
}

export const timelineRowPresentationSchema = threadEventItemPresentationSchema;

export type TimelineRowPresentation = ThreadEventItemPresentation;

const timelineRowPresentationField = {
  presentation: timelineRowPresentationSchema.optional(),
};

export const timelineOutputPreviewSchema = z.object({
  experimental_fullOutputAvailability: z.enum([
    "available",
    "detail-limit",
    "retention-expired",
  ]),
  totalChars: z.number().int().nonnegative(),
});

export type TimelineOutputPreview = z.infer<typeof timelineOutputPreviewSchema>;

function workRowWithCallId<
  const WorkKind extends string,
  Shape extends z.ZodRawShape,
>(workKind: WorkKind, shape: Shape) {
  return timelineWorkRowBaseSchema.extend({
    workKind: z.literal(workKind),
    callId: z.string(),
    ...shape,
    ...timelineRowPresentationField,
  });
}

function completedWorkRow<
  const WorkKind extends string,
  Shape extends z.ZodRawShape,
>(workKind: WorkKind, shape: Shape) {
  return workRowWithCallId(workKind, {
    ...shape,
    completedAt: z.number().nullable(),
  });
}

export const timelineCommandWorkRowSchema = completedWorkRow("command", {
  command: z.string(),
  cwd: z.string().nullable(),
  source: z.string().nullable(),
  output: z.string(),
  outputPreview: timelineOutputPreviewSchema.optional(),
  exitCode: z.number().nullable(),
  approvalStatus: timelineApprovalStatusSchema,
  activityIntents: z.array(timelineActivityIntentSchema),
  ...timelineContentDeferredField,
});

export type TimelineCommandWorkRow = z.infer<
  typeof timelineCommandWorkRowSchema
>;

export const timelineToolWorkRowSchema = completedWorkRow("tool", {
  toolName: z.string(),
  toolArgs: z.record(z.string(), jsonValueSchema).nullable(),
  output: z.string(),
  outputPreview: timelineOutputPreviewSchema.optional(),
  approvalStatus: timelineApprovalStatusSchema,
  ...timelineContentDeferredField,
});

export type TimelineToolWorkRow = z.infer<typeof timelineToolWorkRowSchema>;

export const timelineFileChangeWorkRowSchema = workRowWithCallId(
  "file-change",
  {
    change: timelineFileChangeSchema,
    stdout: z.string().nullable(),
    stderr: z.string().nullable(),
    approvalStatus: timelineApprovalStatusSchema,
    ...timelineContentDeferredField,
  },
);

export type TimelineFileChangeWorkRow = z.infer<
  typeof timelineFileChangeWorkRowSchema
>;

export const timelineWebSearchWorkRowSchema = completedWorkRow("web-search", {
  queries: z.array(z.string()),
});

export type TimelineWebSearchWorkRow = z.infer<
  typeof timelineWebSearchWorkRowSchema
>;

export const timelineWebFetchWorkRowSchema = completedWorkRow("web-fetch", {
  url: z.string(),
  prompt: z.string().nullable(),
  pattern: z.string().nullable(),
});

export type TimelineWebFetchWorkRow = z.infer<
  typeof timelineWebFetchWorkRowSchema
>;

export const timelineImageViewWorkRowSchema = completedWorkRow("image-view", {
  path: z.string(),
});

export type TimelineImageViewWorkRow = z.infer<
  typeof timelineImageViewWorkRowSchema
>;

export const timelineImageGenerationWorkRowSchema = completedWorkRow(
  "image-generation",
  {
    prompt: z.string().nullable(),
    path: z.string().nullable(),
    error: z.string().nullable(),
    transparentBackground: z.boolean(),
  },
);

export type TimelineImageGenerationWorkRow = z.infer<
  typeof timelineImageGenerationWorkRowSchema
>;

export const timelineFileReadWorkRowSchema = completedWorkRow("file-read", {
  path: z.string(),
  cmd: z.string().nullable(),
});

export type TimelineFileReadWorkRow = z.infer<
  typeof timelineFileReadWorkRowSchema
>;

export const timelineSearchWorkRowSchema = completedWorkRow("search", {
  mode: threadEventSearchModeSchema,
  query: z.string(),
  path: z.string().nullable(),
  cmd: z.string().nullable(),
});

export type TimelineSearchWorkRow = z.infer<typeof timelineSearchWorkRowSchema>;

export const timelinePlanStepsWorkRowSchema = completedWorkRow("plan-steps", {
  steps: z.array(threadEventPlanStepSchema),
  explanation: z.string().nullable(),
});

export type TimelinePlanStepsWorkRow = z.infer<
  typeof timelinePlanStepsWorkRowSchema
>;

export const timelineExtensionWorkRowSchema = timelineWorkRowBaseSchema.extend({
  workKind: z.literal("extension"),
  callId: z.string(),
  extensionKind: extensionKindSchema,
  payload: jsonValueSchema,
  completedAt: z.number().nullable(),
  presentation: timelineRowPresentationSchema,
});

export type TimelineExtensionWorkRow = z.infer<
  typeof timelineExtensionWorkRowSchema
>;

export const timelineFileEditApprovalLifecycleValues = [
  "waiting",
  "denied",
] as const;

export const timelinePermissionGrantApprovalLifecycleValues = [
  "pending",
  "resolving",
  "granted",
  "denied",
  "interrupted",
] as const;

export const timelineQuestionLifecycleValues = [
  "pending",
  "resolving",
  "answered",
  "interrupted",
] as const;

export const timelinePermissionGrantApprovalGrantScopeValues = [
  "turn",
  "session",
] as const;

export const timelinePermissionGrantApprovalGrantScopeSchema = z.enum(
  timelinePermissionGrantApprovalGrantScopeValues,
);

export type TimelinePermissionGrantApprovalGrantScope = z.infer<
  typeof timelinePermissionGrantApprovalGrantScopeSchema
>;

const timelineApprovalTargetSchema = z.object({
  itemId: z.string(),
  toolName: z.string().nullable(),
});

const timelineApprovalWorkRowBaseSchema = timelineWorkRowBaseSchema.extend({
  workKind: z.literal("approval"),
  interactionId: z.string(),
  target: timelineApprovalTargetSchema,
});

export const timelineFileEditApprovalWorkRowSchema =
  timelineApprovalWorkRowBaseSchema.extend({
    approvalKind: z.literal("file-edit"),
    lifecycle: z.enum(timelineFileEditApprovalLifecycleValues),
  });

export const timelinePermissionGrantApprovalWorkRowSchema =
  timelineApprovalWorkRowBaseSchema.extend({
    approvalKind: z.literal("permission-grant"),
    lifecycle: z.enum(timelinePermissionGrantApprovalLifecycleValues),
    grantScope: timelinePermissionGrantApprovalGrantScopeSchema.nullable(),
    statusReason: z.string().nullable(),
  });

export const timelineApprovalWorkRowSchema = z.discriminatedUnion(
  "approvalKind",
  [
    timelineFileEditApprovalWorkRowSchema,
    timelinePermissionGrantApprovalWorkRowSchema,
  ],
);

export type TimelineApprovalWorkRow = z.infer<
  typeof timelineApprovalWorkRowSchema
>;

export const timelineFormLifecycleValues = [
  "pending",
  "submitted",
  "cancelled",
] as const;

export const timelineFormWorkRowSchema = timelineWorkRowBaseSchema.extend({
  workKind: z.literal("form"),
  interactionId: z.string(),
  pluginId: z.string(),
  rendererId: z.string(),
  title: z.string(),
  lifecycle: z.enum(timelineFormLifecycleValues),
  statusReason: z.string().nullable(),
  presentation: timelineRowPresentationSchema,
  payload: jsonValueSchema.nullable(),
});

export type TimelineFormWorkRow = z.infer<typeof timelineFormWorkRowSchema>;

export const timelineQuestionWorkRowSchema = timelineWorkRowBaseSchema.extend({
  workKind: z.literal("question"),
  interactionId: z.string(),
  lifecycle: z.enum(timelineQuestionLifecycleValues),
  questions: z.array(pendingInteractionUserQuestionQuestionSchema),
  answers: z.record(z.string(), pendingInteractionUserAnswerSchema).nullable(),
  statusReason: z.string().nullable(),
});

export type TimelineQuestionWorkRow = z.infer<
  typeof timelineQuestionWorkRowSchema
>;

export interface TimelineDelegationWorkRow extends TimelineWorkRowBase {
  workKind: "delegation";
  callId: string;
  toolName: string;
  childRef: string | null;
  background: boolean;
  subagentType: string | null;
  description: string | null;
  output: string;
  completedAt: number | null;
  childRows: TimelineRow[] | null;
  presentation?: TimelineRowPresentation;
}

export const timelineDelegationWorkRowSchema = timelineWorkRowBaseSchema.extend(
  {
    workKind: z.literal("delegation"),
    callId: z.string(),
    toolName: z.string(),
    childRef: z.string().nullable(),
    background: z.boolean(),
    subagentType: z.string().nullable(),
    description: z.string().nullable(),
    output: z.string(),
    completedAt: z.number().nullable(),
    childRows: z.array(z.lazy(() => timelineRowSchema)).nullable(),
    ...timelineRowPresentationField,
  },
) satisfies z.ZodType<TimelineDelegationWorkRow>;

export const timelineWorkflowWorkRowSchema = timelineWorkRowBaseSchema.extend({
  workKind: z.literal("workflow"),
  itemId: z.string(),
  taskType: z.string(),
  workflowName: z.string().nullable(),
  description: z.string(),
  model: z.string().nullable(),
  taskStatus: backgroundTaskStatusSchema,
  workflow: workflowProgressSnapshotSchema.nullable(),
  usage: backgroundTaskUsageSchema.nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  completedAt: z.number().nullable(),
  ...timelineRowPresentationField,
});

export type TimelineWorkflowWorkRow = z.infer<
  typeof timelineWorkflowWorkRowSchema
>;

export type TimelineWorkRow =
  | TimelineCommandWorkRow
  | TimelineToolWorkRow
  | TimelineFileChangeWorkRow
  | TimelineWebSearchWorkRow
  | TimelineWebFetchWorkRow
  | TimelineImageGenerationWorkRow
  | TimelineImageViewWorkRow
  | TimelineFileReadWorkRow
  | TimelineSearchWorkRow
  | TimelinePlanStepsWorkRow
  | TimelineExtensionWorkRow
  | TimelineApprovalWorkRow
  | TimelineQuestionWorkRow
  | TimelineFormWorkRow
  | TimelineDelegationWorkRow
  | TimelineWorkflowWorkRow;

export const timelineWorkRowSchema = z.discriminatedUnion("workKind", [
  timelineCommandWorkRowSchema,
  timelineToolWorkRowSchema,
  timelineFileChangeWorkRowSchema,
  timelineWebSearchWorkRowSchema,
  timelineWebFetchWorkRowSchema,
  timelineImageGenerationWorkRowSchema,
  timelineImageViewWorkRowSchema,
  timelineFileReadWorkRowSchema,
  timelineSearchWorkRowSchema,
  timelinePlanStepsWorkRowSchema,
  timelineExtensionWorkRowSchema,
  timelineApprovalWorkRowSchema,
  timelineQuestionWorkRowSchema,
  timelineFormWorkRowSchema,
  timelineDelegationWorkRowSchema,
  timelineWorkflowWorkRowSchema,
]) satisfies z.ZodType<TimelineWorkRow>;

export const timelineTurnActivitySchema = z.object({
  commands: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
  searches: z.number().int().nonnegative(),
  tools: z.number().int().nonnegative(),
  warnings: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
});

export type TimelineTurnActivity = z.infer<typeof timelineTurnActivitySchema>;

export interface TimelineTurnRow extends TimelineRowBase {
  kind: "turn";
  turnId: string;
  status: TimelineRowStatus;
  summaryCount: number;
  activity?: TimelineTurnActivity | undefined;
  completedAt: number | null;
  children: TimelineRow[] | null;
}

export const timelineTurnRowSchema = timelineRowBaseSchema.extend({
  kind: z.literal("turn"),
  turnId: z.string().min(1),
  status: timelineRowStatusSchema,
  summaryCount: z.number().int().nonnegative(),
  activity: timelineTurnActivitySchema.optional(),
  completedAt: z.number().nullable(),
  children: z.array(z.lazy(() => timelineRowSchema)).nullable(),
}) satisfies z.ZodType<TimelineTurnRow>;

export type TimelineSourceRow =
  | TimelineConversationRow
  | TimelineWorkRow
  | TimelineSystemRow;

export type TimelineRow = TimelineSourceRow | TimelineTurnRow;

export const timelineRowSchema: z.ZodType<TimelineRow> = z.discriminatedUnion(
  "kind",
  [
    timelineConversationRowSchema,
    timelineWorkRowSchema,
    timelineSystemRowSchema,
    timelineTurnRowSchema,
  ],
);

export type TimelineToolArgs = JsonObject | null;

export const timelineDeltaSchema = z.object({
  upsertRows: z.array(timelineRowSchema),
  rowOrder: z.array(z.string()).optional(),
  baseRevision: z.string().min(1).max(128).optional(),
  assistantTextAppends: z
    .array(
      z.object({
        rowId: z.string(),
        baseSourceSeqEnd: z.number().int(),
        sourceSeqEnd: z.number().int(),
        createdAt: z.number(),
        messageSeq: z.number().int(),
        appendText: z.string().min(1),
      }),
    )
    .optional(),
});

export type TimelineDelta = z.infer<typeof timelineDeltaSchema>;

const APPEND_MUTABLE_FIELDS = new Set([
  "text",
  "sourceSeqEnd",
  "createdAt",
  "messageSeq",
]);

function areJsonValuesEqual(
  left: unknown,
  right: unknown,
  ignoredKeys?: ReadonlySet<string>,
): boolean {
  if (Object.is(left, right)) return true;

  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }

  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;

    for (let i = 0; i < left.length; i += 1) {
      if (!areJsonValuesEqual(left[i], right[i])) return false;
    }

    return true;
  }

  if (Array.isArray(right)) return false;

  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  let leftDefinedCount = 0;

  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;

    if (ignoredKeys?.has(key)) continue;
    const leftVal = leftObj[key];

    if (leftVal === undefined) continue;
    leftDefinedCount += 1;

    if (!areJsonValuesEqual(leftVal, rightObj[key])) return false;
  }

  let rightDefinedCount = 0;

  for (let i = 0; i < rightKeys.length; i += 1) {
    const key = rightKeys[i]!;

    if (ignoredKeys?.has(key)) continue;

    if (rightObj[key] !== undefined) rightDefinedCount += 1;
  }

  return leftDefinedCount === rightDefinedCount;
}

export function computeTimelineRowDelta(
  prevRows: readonly TimelineRow[],
  currentRows: readonly TimelineRow[],
  options?: { baseRevision: string },
): TimelineDelta {
  if (prevRows === currentRows) {
    return options === undefined
      ? { upsertRows: [] }
      : { upsertRows: [], baseRevision: options.baseRevision };
  }

  const prevById = new Map<string, TimelineRow>();

  for (const row of prevRows) {
    prevById.set(row.id, row);
  }

  const upsertRows: TimelineRow[] = [];

  const assistantTextAppends: NonNullable<
    TimelineDelta["assistantTextAppends"]
  > = [];

  const rowOrder: string[] = [];
  let orderChanged = prevRows.length !== currentRows.length;

  for (const row of currentRows) {
    rowOrder.push(row.id);

    if (prevRows[rowOrder.length - 1]?.id !== row.id) {
      orderChanged = true;
    }

    const previous = prevById.get(row.id);

    if (previous === row) continue;

    if (
      options !== undefined &&
      previous?.kind === "conversation" &&
      previous.role === "assistant" &&
      row.kind === "conversation" &&
      row.role === "assistant" &&
      row.sourceSeqEnd > previous.sourceSeqEnd &&
      row.text.length > previous.text.length &&
      row.text.startsWith(previous.text) &&
      areJsonValuesEqual(previous, row, APPEND_MUTABLE_FIELDS)
    ) {
      assistantTextAppends.push({
        rowId: row.id,
        baseSourceSeqEnd: previous.sourceSeqEnd,
        sourceSeqEnd: row.sourceSeqEnd,
        createdAt: row.createdAt,
        messageSeq: row.messageSeq,
        appendText: row.text.slice(previous.text.length),
      });
    } else if (previous === undefined || !areJsonValuesEqual(previous, row)) {
      upsertRows.push(row);
    }
  }

  const delta: TimelineDelta = { upsertRows };

  if (orderChanged) delta.rowOrder = rowOrder;

  if (options !== undefined) delta.baseRevision = options.baseRevision;

  if (assistantTextAppends.length > 0)
    delta.assistantTextAppends = assistantTextAppends;

  return delta;
}

export function applyTimelineDelta(
  prevRows: readonly TimelineRow[],
  delta: TimelineDelta,
  baseRevision?: string,
): TimelineRow[] | null {
  if (delta.baseRevision !== undefined && delta.baseRevision !== baseRevision)
    return null;
  const byId = new Map<string, TimelineRow>();

  for (const row of prevRows) {
    byId.set(row.id, row);
  }

  for (const row of delta.upsertRows) {
    byId.set(row.id, row);
  }

  const replacedIds = new Set(delta.upsertRows.map((row) => row.id));

  for (const append of delta.assistantTextAppends ?? []) {
    const row = byId.get(append.rowId);

    if (
      delta.baseRevision === undefined ||
      replacedIds.has(append.rowId) ||
      row?.kind !== "conversation" ||
      row.role !== "assistant" ||
      row.sourceSeqEnd !== append.baseSourceSeqEnd ||
      append.sourceSeqEnd <= append.baseSourceSeqEnd
    )
      return null;
    byId.set(row.id, {
      ...row,
      text: row.text + append.appendText,
      sourceSeqEnd: append.sourceSeqEnd,
      createdAt: append.createdAt,
      messageSeq: append.messageSeq,
    });
    replacedIds.add(row.id);
  }

  const result: TimelineRow[] = [];
  const rowOrder = delta.rowOrder ?? prevRows.map((row) => row.id);

  for (const id of rowOrder) {
    const row = byId.get(id);

    if (row === undefined) {
      return null;
    }

    result.push(row);
  }

  return result;
}
