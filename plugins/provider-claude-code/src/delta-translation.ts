import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  type DeltaItemShape,
  type DeltaNoTurnFallback,
  type JsonRpcMessage,
  type ProviderRateLimitState,
  type ProviderRateLimitStatus,
  type ProviderRuntimeEvent,
  type ThreadDelta,
  type ThreadEventPlanStep,
  type ThreadEventTokenUsageBreakdown,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  errorEnvelopeSchema,
  experimental_createDeltaVisibilityHelpers,
  extractResultText,
  jsonRpcEnvelopeSchema,
  sdkMessageEnvelopeSchema,
  threadIdentityEnvelopeSchema,
  toOptionalRecord,
  type ClientTurnRequestId,
  experimental_COMPACTION_PRESENTATION as COMPACTION_PRESENTATION,
  experimental_planStepsPresentation as planStepsPresentation,
} from "@omnyo/plugin-sdk/provider-bridge";
import {
  claudeApiRetryMessageSchema,
  claudeAssistantMessageSchema,
  claudeBlockingInformationalSystemMessageSchema,
  claudeCompactBoundarySystemMessageSchema,
  claudeCommandLifecycleMessageSchema,
  claudeConversationResetMessageSchema,
  claudeModelFallbackSystemMessageSchema,
  claudeModelRefusalNoFallbackSystemMessageSchema,
  claudePermissionDeniedSystemMessageSchema,
  claudePromptBlockedByHookOutcomeSchema,
  claudeRateLimitEventSchema,
  claudeResultMessageSchema,
  claudeSdkMessageTypeSchema,
  claudeStatusSystemMessageSchema,
  claudeStreamEventMessageSchema,
  claudeSystemMessageSchema,
  claudeTaskStartedMessageSchema,
  claudeUserMessageSchema,
  toolResultContentBlocksSchema,
  type ClaudeApiRetryMessage,
  type ClaudeAssistantMessage,
  type ClaudeRateLimitEvent,
  type ClaudeResultMessage,
} from "./schemas.js";
import { buildClaudeProviderErrorInfo } from "./error-info.js";
import { forkedSkillPresentation } from "./presentation.js";
import {
  foldClaudeTaskToolResult,
  type ClaudeTaskPlanState,
} from "./plan-fold.js";
import {
  classifyClaudeToolResultFallback,
  classifyClaudeToolUse,
  stripClaudeAgentOutputMetadata,
  type ClaudeClassifiedTool,
  type ClaudeInjectedTool,
} from "./tool-classification.js";
import {
  hasCompletionBlockingClaudeTasks,
  buildInterruptedClaudeTaskDeltas,
  translateClaudeTaskMessage,
  type ClaudeTaskMap,
} from "./task-translation.js";
import {
  extractAssistantText,
  extractClaudeCommandExecutionOutput,
  extractClaudeContextWindowUsage,
  extractClaudeRequestContextTokens,
  extractClaudeRequestPromptCacheTtlMs,
  extractClaudeResultTokenUsage,
  extractStreamTextDelta,
  extractStreamThinkingDelta,
  extractThinkingBlocks,
  extractToolResults,
  extractToolUses,
  getNestedParentToolUseId,
  resolveClaudeModelContextWindowHint,
} from "./sdk-extraction.js";
import { claudeCodeVisibilityMetadata } from "./visibility.js";

export interface ClaudeDeltaTranslationContext {
  threadId?: string;
  parentToolCallId?: string;
}

const ASSISTANT_STREAM_KEY = "assistant";

const THINKING_STREAM_KEY = "thinking";

const PLAN_STEPS_CHANNEL = "planSteps";

const editResult = z.object({
  filePath: z.string(),
  structuredPatch: z
    .array(
      z.object({
        oldStart: z.int().nonnegative(),
        oldLines: z.int().nonnegative(),
        newStart: z.int().nonnegative(),
        newLines: z.int().nonnegative(),
        lines: z.array(z.string().regex(/^[ +\\-][^\r\n]*$/u)),
      }),
    )
    .min(1)
    .max(128),
});

function terminalToolShape(
  shape: DeltaItemShape,
  outputText: string | undefined,
  result: unknown,
): DeltaItemShape {
  if (
    shape.type === "fileChange" &&
    shape.changes.length === 1 &&
    shape.changes[0]?.kind === "update"
  ) {
    const change = shape.changes[0];
    const parsed = editResult.safeParse(result);

    if (parsed.success && parsed.data.filePath === change.path) {
      const lines: string[] = [];

      for (const patch of parsed.data.structuredPatch) {
        const { oldStart, oldLines, newStart, newLines } = patch;

        if (
          patch.lines.filter((l) => !l.startsWith("+")).length !== oldLines ||
          patch.lines.filter((l) => !l.startsWith("-")).length !== newLines
        )
          return shape;
        lines.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);

        for (const line of patch.lines) lines.push(line);
      }

      const diff = lines.join("\n") + "\n";

      if (diff.length <= 256 * 1024)
        return { ...shape, changes: [{ ...change, diff }] };
    }
  }

  if (shape.type === "delegation" && outputText !== undefined) {
    const summary = stripClaudeAgentOutputMetadata(outputText);

    return summary.length > 0 ? { ...shape, summary } : shape;
  }

  return shape;
}

const IMAGE_READ_PATH_PATTERN = /\.(?:png|jpe?g|gif|webp|bmp)$/i;

function imageReadPath(shape: DeltaItemShape): string | null {
  return shape.type === "fileRead" &&
    isAbsolute(shape.path) &&
    IMAGE_READ_PATH_PATTERN.test(shape.path)
    ? shape.path
    : null;
}

function hasImageContent(content: unknown): boolean {
  const parsed = toolResultContentBlocksSchema.safeParse(content);

  return parsed.success && parsed.data.some((block) => block.type === "image");
}

function parseCommandExitCode(
  outputText: string | undefined,
  isError: boolean,
): number {
  if (!isError) return 0;

  if (outputText !== undefined) {
    const match =
      /(?:^|\n)(?:Error:\s*)?(?:Exit code|Command exited with(?: non-zero status)? code)\s+(\d+)\b/i.exec(
        outputText,
      );

    if (match !== null) {
      const parsed = Number.parseInt(match[1]!, 10);

      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 255) {
        return parsed;
      }
    }
  }

  return 1;
}

function terminalCloseFields(
  shape: DeltaItemShape,
  outputText: string | undefined,
  isError: boolean,
): Pick<
  Extract<ThreadDelta, { kind: "item.close" }>,
  "exitCode" | "aggregatedOutput" | "resultText"
> {
  switch (shape.type) {
    case "command":
      return {
        exitCode: parseCommandExitCode(outputText, isError),
        ...(outputText === undefined ? {} : { aggregatedOutput: outputText }),
      };
    case "fileRead":
    case "search":
    case "delegation":
      return {};
    default:
      return outputText === undefined ? {} : { resultText: outputText };
  }
}

function planStepsSnapshotDelta(
  steps: ThreadEventPlanStep[],
  parentRefField: { parentRef?: string },
): ThreadDelta {
  return {
    kind: "item.close",
    key: { channel: PLAN_STEPS_CHANNEL, ...parentRefField },
    status: "completed",
    item: { type: "planSteps", steps },
    presentation: planStepsPresentation(steps),
  };
}

const claudeResultFallbackErrorDetails: Record<string, string> = {
  error_during_execution: "Claude Code failed during execution.",
  error_max_budget_usd: "Claude Code exceeded the configured budget.",
  error_max_structured_output_retries:
    "Claude Code exhausted structured output retries.",
  error_max_turns: "Claude Code reached the maximum number of turns.",
};

const CLAUDE_SYNTHETIC_MODEL = "<synthetic>";

const CLAUDE_NO_RESPONSE_REQUESTED_TEXT = "No response requested.";

const CLAUDE_SYNTHETIC_ZERO_USAGE_KEYS = [
  "input_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
  "output_tokens",
] as const;

function hasClaudeAssistantErrorMarker(
  message: ClaudeAssistantMessage,
): boolean {
  const messageRecord = toOptionalRecord(message);

  return (
    messageRecord?.error !== undefined ||
    messageRecord?.isApiErrorMessage === true ||
    messageRecord?.apiErrorStatus !== undefined
  );
}

function hasClaudeZeroUsage(usage: unknown): boolean {
  const usageRecord = toOptionalRecord(usage);

  return (
    usageRecord !== undefined &&
    CLAUDE_SYNTHETIC_ZERO_USAGE_KEYS.every((key) => usageRecord[key] === 0)
  );
}

function isClaudeNoResponseRequestedSyntheticMessage(
  message: ClaudeAssistantMessage,
): boolean {
  const nestedMessage = toOptionalRecord(message.message);

  return (
    nestedMessage?.model === CLAUDE_SYNTHETIC_MODEL &&
    nestedMessage.role === "assistant" &&
    nestedMessage.stop_reason === "stop_sequence" &&
    nestedMessage.stop_sequence === "" &&
    !hasClaudeAssistantErrorMarker(message) &&
    hasClaudeZeroUsage(nestedMessage.usage) &&
    extractAssistantText(message) === CLAUDE_NO_RESPONSE_REQUESTED_TEXT
  );
}

interface ClaudeModelFallbackTransition {
  fallbackModel: string;
  originalModel: string;
}

function extractClaudeFallbackOnlyAssistantMessage(
  message: ClaudeAssistantMessage,
): ClaudeModelFallbackTransition | null {
  const nestedMessage = toOptionalRecord(message.message);
  const content = nestedMessage?.content;

  if (
    !Array.isArray(content) ||
    content.length === 0 ||
    !content.every((block) => toOptionalRecord(block)?.type === "fallback")
  ) {
    return null;
  }

  const block = toOptionalRecord(content[0]);
  const from = toOptionalRecord(block?.from);
  const to = toOptionalRecord(block?.to);
  const originalModel = from?.model;
  const fallbackModel = to?.model;

  if (
    typeof originalModel !== "string" ||
    originalModel.length === 0 ||
    typeof fallbackModel !== "string" ||
    fallbackModel.length === 0
  ) {
    return null;
  }

  return { fallbackModel, originalModel };
}

function buildClaudeApiRetryDetail(message: ClaudeApiRetryMessage): string {
  const status =
    message.error_status !== null ? ` HTTP ${message.error_status}` : "";

  return `Claude Code API retry ${message.attempt}/${message.max_retries} after ${message.retry_delay_ms}ms:${status} ${message.error}`;
}

function buildClaudeRateLimitEventDetail(
  message: ClaudeRateLimitEvent,
): string {
  const info = message.rate_limit_info;
  const details: string[] = ["Claude Code rate limit rejected"];

  if (info.rateLimitType) {
    details.push(`type ${info.rateLimitType}`);
  }

  if (info.resetsAt !== undefined) {
    details.push(`resetsAt ${info.resetsAt}`);
  }

  if (info.overageStatus) {
    details.push(`overage ${info.overageStatus}`);
  }

  if (info.overageDisabledReason) {
    details.push(`overage disabled: ${info.overageDisabledReason}`);
  }

  return details.join("; ");
}

function normalizeClaudeRateLimitStatus(
  status: string,
): ProviderRateLimitStatus {
  switch (status) {
    case "allowed":
      return "allowed";
    case "allowed_warning":
      return "warning";
    case "rejected":
      return "blocked";
    default:
      return "unknown";
  }
}

function claudeRateLimitLabel(providerKey: string | undefined): string | null {
  switch (providerKey) {
    case "five_hour":
      return "Five-hour limit";
    case "seven_day":
      return "Weekly limit";
    case "seven_day_opus":
      return "Weekly Opus limit";
    case "seven_day_sonnet":
      return "Weekly Sonnet limit";
    case "seven_day_overage_included":
      return "Weekly included overage";
    case "overage":
      return "Overage";
    default:
      return null;
  }
}

function normalizeClaudeOverageStatus(
  status: string | undefined,
): ProviderRateLimitState["overageStatus"] {
  switch (status) {
    case undefined:
      return null;
    case "allowed":
      return "allowed";
    case "allowed_warning":
      return "warning";
    case "rejected":
      return "rejected";
    default:
      return "unavailable";
  }
}

function normalizeClaudeRateLimits(
  message: ClaudeRateLimitEvent,
): ProviderRateLimitState {
  const info = message.rate_limit_info;
  const windowStatus = normalizeClaudeRateLimitStatus(info.status);
  const overageStatus = normalizeClaudeOverageStatus(info.overageStatus);

  const status =
    windowStatus === "blocked" && overageStatus === "allowed"
      ? "allowed"
      : windowStatus === "blocked" && overageStatus === "warning"
        ? "warning"
        : windowStatus;

  const providerKey = info.rateLimitType ?? null;

  return {
    providerId: "claude-code",
    status,
    kind:
      providerKey === "overage"
        ? "credits"
        : providerKey === null
          ? "unknown"
          : "subscription-window",
    windows: [
      {
        providerKey,
        label: claudeRateLimitLabel(info.rateLimitType),
        status: windowStatus,
        resetsAtMs: info.resetsAt === undefined ? null : info.resetsAt * 1_000,
      },
    ],
    reachedReason:
      windowStatus === "blocked"
        ? (info.rateLimitType ?? "rate_limit_rejected")
        : null,
    overageStatus,
    overageReason: info.overageDisabledReason ?? null,
  };
}

function isHardClaudeRateLimitRejection(
  message: ClaudeRateLimitEvent,
): boolean {
  const info = message.rate_limit_info;

  if (info.status !== "rejected") {
    return false;
  }

  return (
    info.overageStatus !== "allowed" && info.overageStatus !== "allowed_warning"
  );
}

function isClaudeResultFailure(message: ClaudeResultMessage): boolean {
  return message.is_error === true || message.subtype.startsWith("error");
}

function getClaudeResultErrors(message: ClaudeResultMessage): string[] {
  return (message.errors ?? [])
    .map((error) => error.trim())
    .filter((error) => error.length > 0);
}

function getClaudeResultErrorDetail(message: ClaudeResultMessage): string {
  const errors = getClaudeResultErrors(message);

  if (errors.length > 0) {
    return errors.join("\n");
  }

  if (
    message.is_error &&
    typeof message.result === "string" &&
    message.result.trim().length > 0
  ) {
    return message.result;
  }

  return (
    claudeResultFallbackErrorDetails[message.subtype] ??
    `Claude Code result failed: ${message.subtype}`
  );
}

function hasNonEmptyString(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

type ClaudePermissionDenial = NonNullable<
  ClaudeResultMessage["permission_denials"]
>[number];

function hasAutoModeUncheckedDenial(denial: ClaudePermissionDenial): boolean {
  return (
    denial.auto_mode_unchecked === true ||
    (typeof denial.auto_mode_unchecked === "string" &&
      hasNonEmptyString(denial.auto_mode_unchecked))
  );
}

function isClaudeAutoModeUncheckedSuccessResult(
  message: ClaudeResultMessage,
): boolean {
  if (message.subtype !== "success" || message.is_error !== true) {
    return false;
  }

  if (
    message.api_error_status != null ||
    hasNonEmptyString(message.api_error_code) ||
    hasNonEmptyString(message.api_error_type) ||
    hasNonEmptyString(message.api_error)
  ) {
    return false;
  }

  const errors = getClaudeResultErrors(message);

  if (errors.length > 0) {
    return errors.every((entry) => entry.includes("[auto_mode_unchecked]"));
  }

  return message.permission_denials?.some(hasAutoModeUncheckedDenial) === true;
}

function getClaudeAutoModeUncheckedDetail(
  message: ClaudeResultMessage,
): string {
  const errors = getClaudeResultErrors(message);

  if (errors.length > 0) {
    return errors.join("\n");
  }

  const tools = [
    ...new Set(
      (message.permission_denials ?? [])
        .filter(hasAutoModeUncheckedDenial)
        .map((denial) => denial.tool_name.trim())
        .filter((name) => name.length > 0),
    ),
  ];

  return tools.length > 0
    ? `Auto mode could not check some actions: ${tools.join(", ")}.`
    : "Auto mode could not check some actions.";
}

interface ClaudeTurnMirror {
  turnOpen: boolean;
  responseStarted: boolean;
  segment: number;
}

type ClaudeSdkMessageType = z.infer<typeof claudeSdkMessageTypeSchema>["type"];

interface HeldSkillOpen {
  toolUseId: string;
  open: Extract<ThreadDelta, { kind: "item.open" }>;
}

interface ClaudeThreadDialectState {
  mirror: ClaudeTurnMirror;
  cumulativeTokens: ThreadEventTokenUsageBreakdown;
  promptCacheTtlMs: number | undefined;
  latestRequestPromptCacheTtlMs: number | undefined;
  latestRequestContextTokens: number | undefined;
  latestProviderCheckpointId: string | undefined;
  lastModelFallback:
    | (ClaudeModelFallbackTransition & { segment: number })
    | undefined;
  armedHardRateLimitRejection: { detail: string; segment: number } | undefined;
  mainRunIdle: boolean;
  selectedModelContextWindow: number | null;
  suppressUnacceptedTurnStart: boolean;
  continuationBlocked: boolean;
  queuedCommandIds: Set<string>;
  openCompaction: { segment: number } | undefined;
  startedTools: Map<string, ClaudeClassifiedTool>;
  deferredImageReads: Set<string>;
  heldSkillOpen: HeldSkillOpen | undefined;
  tasksById: ClaudeTaskMap;
  taskPlan: ClaudeTaskPlanState;
}

function createThreadState(): ClaudeThreadDialectState {
  return {
    mirror: { turnOpen: false, responseStarted: false, segment: 0 },
    cumulativeTokens: ZERO_TOKEN_USAGE,
    promptCacheTtlMs: undefined,
    latestRequestPromptCacheTtlMs: undefined,
    latestRequestContextTokens: undefined,
    latestProviderCheckpointId: undefined,
    lastModelFallback: undefined,
    armedHardRateLimitRejection: undefined,
    mainRunIdle: false,
    selectedModelContextWindow: null,
    suppressUnacceptedTurnStart: false,
    continuationBlocked: false,
    queuedCommandIds: new Set(),
    openCompaction: undefined,
    startedTools: new Map(),
    deferredImageReads: new Set(),
    heldSkillOpen: undefined,
    tasksById: new Map(),
    taskPlan: new Map(),
  };
}

export interface ClaudeDeltaTranslatorOptions {
  cwd?: string | undefined;
  sandboxEnabled: boolean;
}

export function createClaudeDeltaTranslator(
  options: ClaudeDeltaTranslatorOptions,
) {
  const sessionCwd = options.cwd;
  let sandboxEnabled = options.sandboxEnabled;
  const statesByThreadId = new Map<string, ClaudeThreadDialectState>();
  let injectedToolsByName = new Map<string, ClaudeInjectedTool>();

  function configureInjectedTools(tools: readonly ClaudeInjectedTool[]): void {
    injectedToolsByName = new Map(tools.map((tool) => [tool.name, tool]));
  }

  function stateFor(context: ClaudeDeltaTranslationContext | undefined) {
    const key = context?.threadId ?? "";
    const existing = statesByThreadId.get(key);

    if (existing) {
      return existing;
    }

    const created = createThreadState();
    statesByThreadId.set(key, created);

    return created;
  }

  function mirrorOpenTurn(state: ClaudeThreadDialectState): void {
    if (state.mirror.turnOpen) {
      return;
    }

    state.suppressUnacceptedTurnStart = false;
    state.mirror.turnOpen = true;
    state.mirror.segment += 1;
    state.mirror.responseStarted = false;
    state.continuationBlocked = false;
    state.latestRequestContextTokens = undefined;
    state.latestRequestPromptCacheTtlMs = undefined;
    state.latestProviderCheckpointId = undefined;
    state.armedHardRateLimitRejection = undefined;
    state.startedTools.clear();
    state.deferredImageReads.clear();
  }

  function mirrorCloseTurn(state: ClaudeThreadDialectState): void {
    state.mirror.turnOpen = false;
    state.armedHardRateLimitRejection = undefined;
    state.mainRunIdle = false;
    state.startedTools.clear();
    state.deferredImageReads.clear();
  }

  function holdTurnForBackgroundWork(
    state: ClaudeThreadDialectState,
  ): ThreadDelta[] {
    if (state.mainRunIdle) {
      return [];
    }

    state.mainRunIdle = true;

    return [{ kind: "turn.mainRun", state: "idle" }];
  }

  function resumeMainRun(
    state: ClaudeThreadDialectState,
    type: ClaudeSdkMessageType,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    if (
      !state.mainRunIdle ||
      !state.mirror.turnOpen ||
      context?.parentToolCallId !== undefined ||
      (type !== "assistant" && type !== "stream_event")
    ) {
      return [];
    }

    state.mainRunIdle = false;

    return [{ kind: "turn.mainRun", state: "running" }];
  }

  function withMirror(
    state: ClaudeThreadDialectState,
    deltas: ThreadDelta[],
  ): ThreadDelta[] {
    for (const delta of deltas) {
      switch (delta.kind) {
        case "turn.open":
          mirrorOpenTurn(state);
          state.mirror.responseStarted = true;
          break;
        case "turn.boundary":
          if (state.mirror.turnOpen) {
            mirrorCloseTurn(state);
          }

          break;
        case "provider.error":
          if (delta.threadScoped === true) {
            break;
          }

          if (delta.settlesTurn === true && state.mirror.turnOpen) {
            mirrorCloseTurn(state);
          }

          break;
        case "session.ended":
          if (state.mirror.turnOpen) {
            mirrorCloseTurn(state);
          }

          break;
        default:
          break;
      }
    }

    return deltas;
  }

  function releaseHeldSkillOpen(
    state: ClaudeThreadDialectState,
    nextEvent: unknown,
  ): ThreadDelta[] {
    const held = state.heldSkillOpen;

    if (held === undefined) {
      return [];
    }

    state.heldSkillOpen = undefined;
    const taskStarted = claudeTaskStartedMessageSchema.safeParse(nextEvent);
    const started = state.startedTools.get(held.toolUseId);

    if (
      !taskStarted.success ||
      taskStarted.data.tool_use_id !== held.toolUseId ||
      started === undefined
    ) {
      return [held.open];
    }

    const presentation = forkedSkillPresentation(started.presentation);
    state.startedTools.set(held.toolUseId, { ...started, presentation });

    return [{ ...held.open, presentation }];
  }

  function isTurnStartSuppressed(state: ClaudeThreadDialectState): boolean {
    return state.suppressUnacceptedTurnStart && !state.mirror.turnOpen;
  }

  const {
    toRawEvent,
    noTurnFallbackFor: baseNoTurnFallbackFor,
    unhandledDeltas: baseUnhandledDeltas,
    unexpectedSdkEventDeltas: baseUnexpectedSdkEventDeltas,
  } = experimental_createDeltaVisibilityHelpers(claudeCodeVisibilityMetadata, {
    vouchedTurnByDefault: true,
    alwaysFallbackForTurnless: true,
  });

  function noTurnFallbackFor(
    rawMessage: unknown,
    context: ClaudeDeltaTranslationContext | undefined,
  ): DeltaNoTurnFallback {
    const rawEvent: JsonRpcMessage = {
      jsonrpc: "2.0",
      method: "sdk/message",
      params: {
        ...(context?.threadId ? { threadId: context.threadId } : {}),
        message: rawMessage,
      },
    };

    return (
      baseNoTurnFallbackFor({ rawEvent }) ?? {
        raw: toRawEvent(rawEvent),
        rawType: claudeCodeVisibilityMetadata.describeRawEvent(rawEvent).kind,
      }
    );
  }

  function unexpectedSdkEventDeltas(
    rawMessage: unknown,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    return baseUnexpectedSdkEventDeltas({
      message: rawMessage,
      ...(context?.threadId ? { threadId: context.threadId } : {}),
      ...(context?.parentToolCallId
        ? { parentRef: context.parentToolCallId }
        : {}),
    });
  }

  function unhandledDeltas(
    rawEvent: JsonRpcMessage,
    parentRef: string | undefined,
  ): ThreadDelta[] {
    return baseUnhandledDeltas({
      rawEvent,
      ...(parentRef ? { parentRef } : {}),
    });
  }

  function translateSystemMessage(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const blockingInformationalMessage =
      claudeBlockingInformationalSystemMessageSchema.safeParse(event);

    if (blockingInformationalMessage.success) {
      if (isTurnStartSuppressed(state)) return [];

      const deltas = withMirror(state, [{ kind: "turn.open" }]);
      state.continuationBlocked = true;

      const hookBlock = claudePromptBlockedByHookOutcomeSchema.safeParse(
        blockingInformationalMessage.data.prompt_submit_outcome,
      );

      deltas.push({
        kind: "provider.error",
        message: "Provider error",
        detail: hookBlock.success
          ? `Prompt blocked by a UserPromptSubmit hook: ${hookBlock.data.reason}`
          : blockingInformationalMessage.data.content,
      });

      return deltas;
    }

    const apiRetryMessage = claudeApiRetryMessageSchema.safeParse(event);

    if (apiRetryMessage.success) {
      const errorInfo = buildClaudeProviderErrorInfo({
        code: apiRetryMessage.data.error,
        httpStatusCode: apiRetryMessage.data.error_status,
      });

      const retryError: ThreadDelta = {
        kind: "provider.error",
        message: "Provider error",
        detail: buildClaudeApiRetryDetail(apiRetryMessage.data),
        willRetry: true,
        ...(errorInfo === null ? {} : { errorInfo }),
      };

      if (isTurnStartSuppressed(state)) {
        return [{ ...retryError, threadScoped: true }];
      }

      return withMirror(state, [{ kind: "turn.open" }, retryError]);
    }

    const statusMessage = claudeStatusSystemMessageSchema.safeParse(event);

    if (statusMessage.success && statusMessage.data.status === "compacting") {
      if (isTurnStartSuppressed(state)) {
        return [];
      }

      const deltas = withMirror(state, [
        { kind: "turn.open" },
        {
          kind: "item.open",
          key: { channel: "compaction" },
          item: { type: "compaction" },
          presentation: COMPACTION_PRESENTATION,
        },
      ]);

      state.openCompaction = { segment: state.mirror.segment };

      return deltas;
    }

    if (statusMessage.success) {
      const openCompaction = state.openCompaction;
      state.openCompaction = undefined;

      if (
        openCompaction !== undefined &&
        state.mirror.turnOpen &&
        openCompaction.segment === state.mirror.segment
      ) {
        return [
          {
            kind: "item.close",
            key: { channel: "compaction" },
            status: "completed",
            item: { type: "compaction" },
            presentation: COMPACTION_PRESENTATION,
          },
        ];
      }

      return [];
    }

    const compactBoundaryMessage =
      claudeCompactBoundarySystemMessageSchema.safeParse(event);

    if (compactBoundaryMessage.success) {
      state.latestRequestContextTokens = undefined;

      return [
        {
          kind: "context.compacted",
          noTurnFallback: noTurnFallbackFor(event, context),
        },
      ];
    }

    const modelFallbackMessage =
      claudeModelFallbackSystemMessageSchema.safeParse(event);

    if (modelFallbackMessage.success) {
      const message = modelFallbackMessage.data;

      const transition = {
        originalModel: message.original_model,
        fallbackModel: message.fallback_model,
      };

      if (isDuplicateClaudeModelFallback(state, transition)) {
        return [];
      }

      rememberClaudeModelFallback(state, transition);

      return [
        {
          kind: "provider.modelFallback",
          originalModel: transition.originalModel,
          fallbackModel: transition.fallbackModel,
          reason:
            message.subtype === "model_refusal_fallback"
              ? "refusal"
              : "provider",
          message:
            message.content ??
            `Switched from ${message.original_model} to ${message.fallback_model}.`,
        },
      ];
    }

    const noFallbackMessage =
      claudeModelRefusalNoFallbackSystemMessageSchema.safeParse(event);

    if (noFallbackMessage.success) {
      return [
        {
          kind: "provider.warning",
          summary: "Model refused the request",
          details:
            noFallbackMessage.data.content ??
            "The selected model refused the request and no fallback model was available.",
          vouchedTurn: true,
        },
      ];
    }

    const permissionDeniedMessage =
      claudePermissionDeniedSystemMessageSchema.safeParse(event);

    if (permissionDeniedMessage.success) {
      const message = permissionDeniedMessage.data;
      const reason = message.decision_reason ?? message.message;

      return [
        {
          kind: "provider.warning",
          summary: `${message.tool_name} was denied automatically`,
          details: message.decision_reason_type
            ? `${reason} (${message.decision_reason_type})`
            : reason,
          vouchedTurn: true,
        },
      ];
    }

    const taskDeltas = translateClaudeTaskMessage({
      event,
      tasks: state.tasksById,
      turnStartSuppressed: isTurnStartSuppressed(state),
      hasForwardedToolUse: (toolUseId) => state.startedTools.has(toolUseId),
    });

    if (taskDeltas !== null) {
      return withMirror(state, taskDeltas);
    }

    return [];
  }

  function isDuplicateClaudeModelFallback(
    state: ClaudeThreadDialectState,
    transition: ClaudeModelFallbackTransition,
  ): boolean {
    return (
      state.lastModelFallback !== undefined &&
      state.lastModelFallback.segment === state.mirror.segment &&
      state.lastModelFallback.originalModel === transition.originalModel &&
      state.lastModelFallback.fallbackModel === transition.fallbackModel
    );
  }

  function rememberClaudeModelFallback(
    state: ClaudeThreadDialectState,
    transition: ClaudeModelFallbackTransition,
  ): void {
    if (state.mirror.segment === 0) {
      return;
    }

    state.lastModelFallback = { ...transition, segment: state.mirror.segment };
  }

  function translateAssistantMessage(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const parsedMessage = claudeAssistantMessageSchema.safeParse(event);

    if (!parsedMessage.success) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const message = parsedMessage.data;

    if (isTurnStartSuppressed(state)) {
      return [];
    }

    const parentToolCallId = context?.parentToolCallId;

    const parentRefField = parentToolCallId
      ? { parentRef: parentToolCallId }
      : {};

    const providerCheckpointId =
      parentToolCallId === undefined ? message.uuid : undefined;

    const fallbackTransition =
      extractClaudeFallbackOnlyAssistantMessage(message);

    if (fallbackTransition !== null) {
      const deltas = withMirror(state, [{ kind: "turn.open" }]);

      if (providerCheckpointId !== undefined) {
        state.latestProviderCheckpointId = providerCheckpointId;
      }

      if (!isDuplicateClaudeModelFallback(state, fallbackTransition)) {
        rememberClaudeModelFallback(state, fallbackTransition);
        deltas.push({
          kind: "provider.modelFallback",
          originalModel: fallbackTransition.originalModel,
          fallbackModel: fallbackTransition.fallbackModel,
          reason: "provider",
          message: `Switched from ${fallbackTransition.originalModel} to ${fallbackTransition.fallbackModel}.`,
        });
      }

      return deltas;
    }

    if (isClaudeNoResponseRequestedSyntheticMessage(message)) {
      if (!state.mirror.turnOpen) {
        return [];
      }

      const deltas = withMirror(state, [{ kind: "turn.open" }]);

      if (providerCheckpointId !== undefined) {
        state.latestProviderCheckpointId = providerCheckpointId;
      }

      if (hasCompletionBlockingClaudeTasks(state.tasksById)) {
        return [...deltas, ...holdTurnForBackgroundWork(state)];
      }

      deltas.push(
        ...withMirror(state, [
          {
            kind: "turn.boundary",
            status: "completed",
            ...(state.latestProviderCheckpointId !== undefined
              ? { providerCheckpointId: state.latestProviderCheckpointId }
              : {}),
          },
        ]),
      );

      return deltas;
    }

    const deltas = withMirror(state, [{ kind: "turn.open" }]);

    if (providerCheckpointId !== undefined) {
      state.latestProviderCheckpointId = providerCheckpointId;
    }

    if (parentToolCallId === undefined) {
      state.latestRequestPromptCacheTtlMs =
        extractClaudeRequestPromptCacheTtlMs(message) ??
        state.latestRequestPromptCacheTtlMs;

      const requestContextTokens = extractClaudeRequestContextTokens(message);

      if (requestContextTokens !== null) {
        state.latestRequestContextTokens = requestContextTokens;
        deltas.push({
          kind: "contextWindow",
          used: requestContextTokens,
          size: state.selectedModelContextWindow,
          estimated: true,
          attach: "open",
        });
      }
    }

    for (const thinking of extractThinkingBlocks(message)) {
      deltas.push({
        kind: "item.textClose",
        key: { channel: THINKING_STREAM_KEY, ...parentRefField },
        channel: "reasoningText",
        text: thinking,
      });
    }

    const text = extractAssistantText(message);

    if (text) {
      deltas.push({
        kind: "item.textClose",
        key: { channel: ASSISTANT_STREAM_KEY, ...parentRefField },
        channel: "agentMessage",
        text,
      });
    }

    for (const toolUse of extractToolUses(message)) {
      const classified = classifyClaudeToolUse({
        toolName: toolUse.name,
        toolUseId: toolUse.id,
        input: toolUse.input,
        injectedTools: injectedToolsByName,
        sandboxEnabled,
      });

      state.startedTools.set(toolUse.id, classified);
      deltas.push(...releaseHeldSkillOpen(state, undefined));

      if (imageReadPath(classified.shape) !== null) {
        state.deferredImageReads.add(toolUse.id);
        continue;
      }

      const open: Extract<ThreadDelta, { kind: "item.open" }> = {
        kind: "item.open",
        key: { providerItemId: toolUse.id, ...parentRefField },
        item: classified.shape,
        presentation: classified.presentation,
      };

      if (
        classified.shape.type === "tool" &&
        classified.shape.tool === "Skill"
      ) {
        state.heldSkillOpen = { toolUseId: toolUse.id, open };
      } else {
        deltas.push(open);
      }

      if (classified.planSteps !== undefined) {
        deltas.push(
          planStepsSnapshotDelta(classified.planSteps, parentRefField),
        );
      }
    }

    return deltas;
  }

  function translateStreamEvent(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const parsedMessage = claudeStreamEventMessageSchema.safeParse(event);

    if (!parsedMessage.success) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const message = parsedMessage.data;

    if (isTurnStartSuppressed(state)) {
      return [];
    }

    const parentToolCallId = context?.parentToolCallId;

    const parentRefField = parentToolCallId
      ? { parentRef: parentToolCallId }
      : {};

    const deltas: ThreadDelta[] = [];

    const reasoningDelta = extractStreamThinkingDelta(message);

    if (reasoningDelta) {
      deltas.push({ kind: "turn.open" });
      deltas.push({
        kind: "item.textDelta",
        key: { channel: THINKING_STREAM_KEY, ...parentRefField },
        channel: "reasoningText",
        text: reasoningDelta,
      });
    }

    const textDelta = extractStreamTextDelta(message);

    if (textDelta) {
      deltas.push({ kind: "turn.open" });
      deltas.push({
        kind: "item.textDelta",
        key: { channel: ASSISTANT_STREAM_KEY, ...parentRefField },
        channel: "agentMessage",
        text: textDelta,
      });
    }

    return withMirror(state, deltas);
  }

  function translateUserMessage(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const parsedMessage = claudeUserMessageSchema.safeParse(event);

    if (!parsedMessage.success) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const toolResults = extractToolResults(parsedMessage.data);

    if (toolResults.length === 0) {
      const message = parsedMessage.data;

      if (
        message.uuid === undefined ||
        message.isSynthetic === true ||
        message.parent_tool_use_id != null ||
        context?.parentToolCallId !== undefined ||
        !state.mirror.turnOpen
      ) {
        return [];
      }

      state.latestProviderCheckpointId ??= message.uuid;

      return [];
    }

    if (!state.mirror.turnOpen) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const parentToolCallId = context?.parentToolCallId;

    const parentRefField = parentToolCallId
      ? { parentRef: parentToolCallId }
      : {};

    const envelopeToolUseResult =
      toolResults.length === 1
        ? (toOptionalRecord(parsedMessage.data)?.tool_use_result ?? undefined)
        : undefined;

    const deltas: ThreadDelta[] = [];

    for (const result of toolResults) {
      const started = state.startedTools.get(result.toolUseId);
      state.startedTools.delete(result.toolUseId);
      const startedShape = started?.shape;

      const isCommandResult =
        result.toolName === "Bash" || startedShape?.type === "command";

      const outputText = isCommandResult
        ? extractClaudeCommandExecutionOutput({
            content: result.content,
            toolUseResult: result.toolUseResult,
          })
        : extractResultText(result.content);

      const resultToolName =
        startedShape?.type === "tool" ? startedShape.tool : result.toolName;

      const fallback =
        started ??
        classifyClaudeToolResultFallback(result.toolName, sessionCwd);

      const deferredImageRead = state.deferredImageReads.delete(
        result.toolUseId,
      );

      const viewedImagePath =
        deferredImageRead && !result.isError && hasImageContent(result.content)
          ? imageReadPath(fallback.shape)
          : null;

      const base =
        viewedImagePath === null
          ? fallback
          : {
              shape: { type: "imageView" as const, path: viewedImagePath },
              presentation: undefined,
            };

      const key = { providerItemId: result.toolUseId, ...parentRefField };

      if (deferredImageRead) {
        deltas.push({
          kind: "item.open",
          key,
          item: base.shape,
          presentation: base.presentation,
        });
      }

      const status = result.isError ? "failed" : "completed";
      deltas.push({
        kind: "item.close",
        key,
        status,
        ...terminalCloseFields(base.shape, outputText, result.isError),
        item: terminalToolShape(
          base.shape,
          outputText,
          result.isError
            ? undefined
            : (envelopeToolUseResult ?? result.toolUseResult),
        ),
        presentation: base.presentation,
      });

      if (resultToolName !== undefined) {
        const planSteps = foldClaudeTaskToolResult({
          state: state.taskPlan,
          toolName: resultToolName,
          input: startedShape?.type === "tool" ? startedShape.args : undefined,
          output: envelopeToolUseResult ?? result.toolUseResult ?? outputText,
          failed: result.isError,
        });

        if (planSteps !== null) {
          deltas.push(planStepsSnapshotDelta(planSteps, parentRefField));
        }
      }
    }

    return deltas;
  }

  function translateResultMessage(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const parsedMessage = claudeResultMessageSchema.safeParse(event);

    if (!parsedMessage.success) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const message = parsedMessage.data;

    const resultCanSettleBeforeResponse =
      message.origin === undefined || message.origin.kind === "human";

    if (
      !state.mirror.turnOpen ||
      (!state.mirror.responseStarted && !resultCanSettleBeforeResponse)
    ) {
      return [];
    }

    const deltas = withMirror(state, [{ kind: "turn.open" }]);

    const contextWindowUsage = extractClaudeContextWindowUsage({
      fallbackModelContextWindow: state.selectedModelContextWindow,
      latestRequestContextTokens: state.latestRequestContextTokens,
      message,
    });

    if (
      contextWindowUsage !== undefined &&
      contextWindowUsage.modelContextWindow !== null
    ) {
      state.selectedModelContextWindow = contextWindowUsage.modelContextWindow;
    }

    if (contextWindowUsage) {
      deltas.push({
        kind: "contextWindow",
        used: contextWindowUsage.usedTokens,
        size: contextWindowUsage.modelContextWindow,
        estimated: true,
        attach: "open",
      });
    }

    const tokenUsage = extractClaudeResultTokenUsage(message);

    if (tokenUsage !== undefined) {
      state.cumulativeTokens = addTokenUsage(
        state.cumulativeTokens,
        tokenUsage.last,
      );
      state.promptCacheTtlMs =
        state.latestRequestPromptCacheTtlMs ??
        tokenUsage.promptCacheTtlMs ??
        state.promptCacheTtlMs;
      deltas.push({
        kind: "usage",
        total: state.cumulativeTokens,
        last: tokenUsage.last,
        modelContextWindow: tokenUsage.modelContextWindow,
        ...(state.promptCacheTtlMs === undefined
          ? {}
          : { promptCacheTtlMs: state.promptCacheTtlMs }),
      });
    }

    const pendingHardRateLimitRejection =
      state.armedHardRateLimitRejection?.segment === state.mirror.segment &&
      state.mirror.turnOpen
        ? state.armedHardRateLimitRejection
        : undefined;

    const autoModeUncheckedOnly =
      isClaudeAutoModeUncheckedSuccessResult(message) &&
      pendingHardRateLimitRejection === undefined &&
      !state.continuationBlocked;

    if (autoModeUncheckedOnly) {
      deltas.push({
        kind: "provider.warning",
        summary: "Auto mode could not check some actions",
        details: getClaudeAutoModeUncheckedDetail(message),
        vouchedTurn: true,
      });
    }

    const resultFailed =
      !autoModeUncheckedOnly && isClaudeResultFailure(message);

    const resultHasError =
      resultFailed || pendingHardRateLimitRejection !== undefined;

    const failed = resultHasError || state.continuationBlocked;

    if (resultHasError) {
      const detail = resultFailed
        ? getClaudeResultErrorDetail(message)
        : (pendingHardRateLimitRejection?.detail ??
          getClaudeResultErrorDetail(message));

      const resultErrorInfo = buildClaudeProviderErrorInfo({
        httpStatusCode: message.api_error_status,
        resultSubtype: message.subtype,
        apiError: message.api_error,
        apiErrorType: message.api_error_type,
        apiErrorCode: message.api_error_code,
        detail,
      });

      const errorInfo =
        pendingHardRateLimitRejection === undefined
          ? resultErrorInfo
          : {
              category: "rate-limit" as const,
              providerCode: resultErrorInfo?.providerCode ?? "rate_limit_event",
              httpStatusCode: resultErrorInfo?.httpStatusCode ?? null,
            };

      deltas.push({
        kind: "provider.error",
        message: "Provider error",
        detail,
        ...(errorInfo === null ? {} : { errorInfo }),
      });
    }

    state.armedHardRateLimitRejection = undefined;

    if (!failed && state.queuedCommandIds.size > 0) {
      return deltas;
    }

    if (!failed && hasCompletionBlockingClaudeTasks(state.tasksById)) {
      return [...deltas, ...holdTurnForBackgroundWork(state)];
    }

    state.suppressUnacceptedTurnStart = failed;
    deltas.push(
      ...withMirror(state, [
        {
          kind: "turn.boundary",
          status: failed ? "failed" : "completed",
          ...(state.latestProviderCheckpointId !== undefined
            ? { providerCheckpointId: state.latestProviderCheckpointId }
            : {}),
        },
      ]),
    );

    return deltas;
  }

  function translateRateLimitEvent(
    event: unknown,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const parsedMessage = claudeRateLimitEventSchema.safeParse(event);

    if (!parsedMessage.success) {
      return unexpectedSdkEventDeltas(event, context);
    }

    const message = parsedMessage.data;
    const rateLimits = normalizeClaudeRateLimits(message);

    if (!isHardClaudeRateLimitRejection(message)) {
      if (
        rateLimits.status === "allowed" &&
        state.mirror.turnOpen &&
        state.armedHardRateLimitRejection?.segment === state.mirror.segment
      ) {
        state.armedHardRateLimitRejection = undefined;
      }

      return [{ kind: "provider.rateLimits", rateLimits }];
    }

    if (isTurnStartSuppressed(state)) {
      return [{ kind: "provider.rateLimits", rateLimits }];
    }

    const deltas = withMirror(state, [{ kind: "turn.open" }]);
    deltas.push({ kind: "provider.rateLimits", rateLimits });
    state.armedHardRateLimitRejection = {
      detail: buildClaudeRateLimitEventDetail(message),
      segment: state.mirror.segment,
    };

    return deltas;
  }

  function translateSdkMessage(
    event: unknown,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const messageType = claudeSdkMessageTypeSchema.safeParse(event);

    if (!messageType.success) {
      return [];
    }

    const state = stateFor(context);
    const resumed = resumeMainRun(state, messageType.data.type, context);

    if (messageType.data.type === "stream_event") {
      const deltas = translateStreamEvent(event, state, context);

      return deltas.length === 0
        ? resumed
        : [...resumed, ...releaseHeldSkillOpen(state, event), ...deltas];
    }

    return [
      ...resumed,
      ...releaseHeldSkillOpen(state, event),
      ...translateSdkMessageOfType(
        event,
        messageType.data.type,
        state,
        context,
      ),
    ];
  }

  function translateSdkMessageOfType(
    event: unknown,
    type: Exclude<ClaudeSdkMessageType, "stream_event">,
    state: ClaudeThreadDialectState,
    context: ClaudeDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    switch (type) {
      case "command_lifecycle": {
        const parsedMessage =
          claudeCommandLifecycleMessageSchema.safeParse(event);

        if (!parsedMessage.success) {
          return unexpectedSdkEventDeltas(event, context);
        }

        if (parsedMessage.data.state === "queued")
          state.queuedCommandIds.add(parsedMessage.data.command_uuid);
        else state.queuedCommandIds.delete(parsedMessage.data.command_uuid);

        return [];
      }

      case "conversation_reset": {
        const parsedMessage =
          claudeConversationResetMessageSchema.safeParse(event);

        if (!parsedMessage.success) {
          return unexpectedSdkEventDeltas(event, context);
        }

        if (isTurnStartSuppressed(state)) {
          return [];
        }

        return withMirror(state, [
          { kind: "turn.open" },
          { kind: "context.cleared" },
        ]);
      }

      case "system": {
        const parsedMessage = claudeSystemMessageSchema.safeParse(event);

        if (!parsedMessage.success) {
          return unexpectedSdkEventDeltas(event, context);
        }

        return translateSystemMessage(event, state, context);
      }

      case "assistant":
        return translateAssistantMessage(event, state, context);
      case "user":
        return translateUserMessage(event, state, context);
      case "result":
        return translateResultMessage(event, state, context);
      case "rate_limit_event":
        return translateRateLimitEvent(event, state, context);
    }
  }

  function translate(
    event: ProviderRuntimeEvent | unknown,
    context?: ClaudeDeltaTranslationContext,
  ): ThreadDelta[] {
    const sdkEnvelope = sdkMessageEnvelopeSchema.safeParse(event);

    if (sdkEnvelope.success) {
      const sdkMessage = sdkEnvelope.data.params.message;
      const nestedParentToolCallId = getNestedParentToolUseId(sdkMessage);

      const parentToolCallId = nestedParentToolCallId
        ? nestedParentToolCallId
        : (sdkEnvelope.data.params.parent_tool_use_id ??
          context?.parentToolCallId);

      const translated = translate(sdkMessage, {
        ...context,
        ...(parentToolCallId ? { parentToolCallId } : {}),
      });

      return translated.length > 0
        ? translated
        : unhandledDeltas(
            {
              jsonrpc: "2.0",
              method: sdkEnvelope.data.method,
              params: sdkEnvelope.data.params,
            },
            parentToolCallId,
          );
    }

    const identityEnvelope = threadIdentityEnvelopeSchema.safeParse(event);

    if (identityEnvelope.success) {
      const { providerThreadId } = identityEnvelope.data.params;

      return providerThreadId
        ? [{ kind: "thread.identity", providerThreadId }]
        : [];
    }

    const errorEnvelope = errorEnvelopeSchema.safeParse(event);

    if (errorEnvelope.success) {
      const detail = errorEnvelope.data.params?.message ?? "unknown error";
      const errorInfo = buildClaudeProviderErrorInfo({ detail });

      if (!context?.threadId) {
        return [
          {
            kind: "provider.error",
            message: "Provider error",
            detail,
            threadScoped: true,
            ...(errorInfo === null ? {} : { errorInfo }),
          },
        ];
      }

      const state = stateFor(context);

      if (isTurnStartSuppressed(state)) {
        return [];
      }

      const deltas = withMirror(state, [{ kind: "turn.open" }]);

      return [
        ...deltas,
        ...releaseHeldSkillOpen(state, undefined),
        ...withMirror(state, [
          {
            kind: "provider.error",
            message: "Provider error",
            detail,
            ...(errorInfo === null ? {} : { errorInfo }),
          },
          {
            kind: "turn.boundary",
            status: "failed",
            ...(state.latestProviderCheckpointId !== undefined
              ? { providerCheckpointId: state.latestProviderCheckpointId }
              : {}),
          },
        ]),
      ];
    }

    const envelope = jsonRpcEnvelopeSchema.safeParse(event);

    if (envelope.success) {
      return unhandledDeltas(
        {
          jsonrpc: "2.0",
          method: envelope.data.method,
          ...(envelope.data.params ? { params: envelope.data.params } : {}),
        },
        context?.parentToolCallId,
      );
    }

    return translateSdkMessage(event, context);
  }

  function acceptInput(
    threadId: string,
    clientRequestId: ClientTurnRequestId,
  ): ThreadDelta[] {
    const state = stateFor({ threadId });
    state.suppressUnacceptedTurnStart = false;
    mirrorOpenTurn(state);

    return [{ kind: "turn.open" }, { kind: "input.accepted", clientRequestId }];
  }

  function buildSessionSettlementDeltas(
    threadId: string,
    summary?: string,
  ): ThreadDelta[] {
    const state = stateFor({ threadId });
    const deltas = releaseHeldSkillOpen(state, undefined);

    if (state.mirror.turnOpen) {
      deltas.push(...withMirror(state, [{ kind: "session.ended" }]));
    }

    deltas.push(
      ...buildInterruptedClaudeTaskDeltas({ tasks: state.tasksById, summary }),
    );

    return deltas;
  }

  function buildBackgroundTaskCloseDeltas(
    threadId: string,
    summary?: string,
  ): ThreadDelta[] {
    return buildInterruptedClaudeTaskDeltas({
      tasks: stateFor({ threadId }).tasksById,
      summary,
    });
  }

  function hasOpenTurn(threadId: string): boolean {
    return statesByThreadId.get(threadId)?.mirror.turnOpen === true;
  }

  function setClaudeModelContextWindowHint(
    threadId: string,
    model: string,
  ): void {
    stateFor({ threadId }).selectedModelContextWindow =
      resolveClaudeModelContextWindowHint(model);
  }

  function setClaudeReportedContextWindow(
    threadId: string,
    size: number,
  ): ThreadDelta[] {
    const state = stateFor({ threadId });
    state.selectedModelContextWindow = size;

    if (state.latestRequestContextTokens === undefined) return [];

    return [
      {
        kind: "contextWindow",
        used: state.latestRequestContextTokens,
        size,
        estimated: true,
        attach: "currentOrLast",
      },
    ];
  }

  function addSupplementalTurnUsage(
    threadId: string,
    last: ThreadEventTokenUsageBreakdown,
  ): ThreadEventTokenUsageBreakdown {
    const state = stateFor({ threadId });
    state.cumulativeTokens = addTokenUsage(state.cumulativeTokens, last);

    return state.cumulativeTokens;
  }

  return {
    acceptInput,
    addSupplementalTurnUsage,
    buildBackgroundTaskCloseDeltas,
    buildSessionSettlementDeltas,
    configureInjectedTools,
    configureSandbox: (enabled: boolean) => {
      sandboxEnabled = enabled;
    },
    hasOpenTurn,
    setClaudeModelContextWindowHint,
    setClaudeReportedContextWindow,
    translate,
  };
}

export type ClaudeDeltaTranslator = ReturnType<
  typeof createClaudeDeltaTranslator
>;
