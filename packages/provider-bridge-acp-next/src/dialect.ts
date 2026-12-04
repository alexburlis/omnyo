import type { ProviderErrorInfo, ProviderRateLimitState } from "@omnyo/domain";
import type { DeltaItemShape } from "@omnyo/provider-bridge-protocol";
import { basename } from "node:path";
import { z } from "zod";
import {
  CURSOR_ACP_MAINTENANCE,
  type AcpMaintenanceDialect,
} from "./acp/provider-maintenance.js";
import { delegationPresentation } from "./acp/presentation.js";
import {
  commandRawOutputSchema,
  type AcpClassifiedToolCall,
  type AcpCommandResult,
} from "./acp/tool-classification.js";
import {
  acpToolKindSchema,
  type AcpToolCallUpdateEvent,
  type AcpToolKind,
} from "./wire.js";

export interface AcpToolIdentity {
  name?: string;
  kind?: AcpToolKind;
}

export interface AcpDelegationReport {
  toolCallId: string;
  childRef: string;
  label: string;
  detail?: string;
}

type AcpCompactionOutcome =
  | { status: "completed" }
  | { status: "skipped"; detail: string }
  | { status: "failed"; error: string };

export interface AcpDialect {
  readonly id: string;
  toolIdentity?(event: AcpToolCallUpdateEvent): AcpToolIdentity | undefined;
  classifyToolCall?(
    event: AcpToolCallUpdateEvent,
  ): AcpClassifiedToolCall | undefined;
  commandResult?(event: AcpToolCallUpdateEvent): AcpCommandResult | undefined;
  normalizeCommandEvent?(event: AcpToolCallUpdateEvent): AcpToolCallUpdateEvent;
  readonly clientRequestMethods?: readonly string[];
  handleClientRequest?(
    method: string,
    params: unknown,
  ): AcpClientRequestOutcome | undefined;
  maintenance?: AcpMaintenanceDialect;
  readonly modelCatalogSettle?: AcpModelCatalogSettle;
  readonly elicitationDescriptionIsHeading?: boolean;
  classifyStandaloneReply?(
    text: string,
    nowMs: number,
  ): AcpTurnReplyClassification | undefined;
}

export interface AcpTurnReplyClassification {
  readonly message: string;
  readonly detail: string;
  readonly errorInfo: ProviderErrorInfo;
  readonly rateLimits?: ProviderRateLimitState;
}

export interface AcpModelCatalogSettle {
  readonly quietMs: number;
  readonly maxMs: number;
}

export interface AcpClientRequestOutcome {
  result: Record<string, unknown>;
  delegation?: AcpDelegationReport;
}

export const GENERIC_ACP_DIALECT: AcpDialect = { id: "acp" };

const grokToolMetaSchema = z
  .object({
    "x.ai/tool": z
      .object({
        name: z.string().optional(),
        kind: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

function grokToolIdentity(
  event: AcpToolCallUpdateEvent,
): AcpToolIdentity | undefined {
  const meta = grokToolMetaSchema.safeParse(event["_meta"]);

  if (!meta.success) {
    return undefined;
  }

  const tool = meta.data["x.ai/tool"];
  const kind = acpToolKindSchema.safeParse(tool.kind);

  return {
    ...(tool.name !== undefined && tool.name.length > 0
      ? { name: tool.name }
      : {}),
    ...(kind.success ? { kind: kind.data } : {}),
  };
}

const GROK_SPAWN_SUBAGENT_TOOL = "spawn_subagent";

const grokSpawnSubagentInputSchema = z
  .object({
    description: z.string().optional(),
    prompt: z.string().optional(),
    subagent_type: z.string().optional(),
  })
  .passthrough();

function grokClassifyToolCall(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | undefined {
  if (grokToolIdentity(event)?.name !== GROK_SPAWN_SUBAGENT_TOOL) {
    return undefined;
  }

  const parsed = grokSpawnSubagentInputSchema.safeParse(event.rawInput);
  const input = parsed.success ? parsed.data : undefined;

  const label =
    input?.description ?? input?.prompt ?? event.title ?? "Subagent";

  const shape: DeltaItemShape = {
    type: "delegation",
    childRef: event.toolCallId,
    label,
    background: false,
  };

  return {
    item: shape,
    presentation: delegationPresentation({
      label,
      ...(input?.subagent_type === undefined
        ? {}
        : { detail: input.subagent_type }),
    }),
  };
}

export const GROK_ACP_DIALECT: AcpDialect = {
  id: "grok",
  toolIdentity: grokToolIdentity,
  classifyToolCall: grokClassifyToolCall,
};

const grokModelMetaSchema = z
  .object({
    totalContextTokens: z.number().int().positive(),
  })
  .passthrough();

const grokPromptMetaSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative().optional(),
    usage: z
      .object({
        inputTokens: z.number().int().nonnegative().optional(),
        totalTokens: z.number().int().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const grokPromptResultSchema = z
  .object({
    _meta: grokPromptMetaSchema.optional(),
  })
  .passthrough();

const grokSessionModelSchema = z
  .object({
    modelId: z.string(),
    _meta: grokModelMetaSchema.optional(),
  })
  .passthrough();

const grokSessionModelsSchema = z
  .object({
    currentModelId: z.string().optional(),
    availableModels: z.array(grokSessionModelSchema).optional(),
  })
  .passthrough();

export function grokContextWindowSizeFromSessionModels(
  models: unknown,
): number | undefined {
  const parsed = grokSessionModelsSchema.safeParse(models);

  if (!parsed.success) {
    return undefined;
  }

  const available = parsed.data.availableModels ?? [];
  const currentId = parsed.data.currentModelId;

  const ordered = [
    ...(currentId === undefined
      ? []
      : available.filter((model) => model.modelId === currentId)),
    ...available,
  ];

  for (const model of ordered) {
    if (model._meta !== undefined) {
      return model._meta.totalContextTokens;
    }
  }

  return undefined;
}

export function grokContextUsageFromPromptResult(
  result: unknown,
): { used: number } | undefined {
  const parsed = grokPromptResultSchema.safeParse(result);

  if (!parsed.success) {
    return undefined;
  }

  const meta = parsed.data._meta;

  const used =
    meta?.usage?.inputTokens ??
    meta?.inputTokens ??
    meta?.usage?.totalTokens ??
    meta?.totalTokens;

  return used === undefined ? undefined : { used };
}

const CURSOR_TASK_TOOL = "task";

const cursorTaskRawInputSchema = z
  .object({ _toolName: z.string().optional() })
  .passthrough();

const CURSOR_TASK_METHOD = "cursor/task";

const cursorTaskParamsSchema = z
  .object({
    toolCallId: z.string(),
    description: z.string().optional(),
    prompt: z.string().optional(),
    agentId: z.string().optional(),
    model: z.string().optional(),
  })
  .passthrough();

function cursorClassifyToolCall(
  event: AcpToolCallUpdateEvent,
): AcpClassifiedToolCall | undefined {
  const parsed = cursorTaskRawInputSchema.safeParse(event.rawInput);

  if (!parsed.success || parsed.data._toolName !== CURSOR_TASK_TOOL) {
    return undefined;
  }

  const label = event.title ?? "Subagent task";

  const shape: DeltaItemShape = {
    type: "delegation",
    childRef: event.toolCallId,
    label,
    background: false,
  };

  return {
    item: shape,
    presentation: delegationPresentation({ label }),
  };
}

function cursorHandleClientRequest(
  method: string,
  params: unknown,
): AcpClientRequestOutcome | undefined {
  if (method !== CURSOR_TASK_METHOD) {
    return undefined;
  }

  const parsed = cursorTaskParamsSchema.safeParse(params);

  if (!parsed.success) {
    return { result: {} };
  }

  const task = parsed.data;
  const label = task.description ?? task.prompt;

  if (label === undefined) {
    return { result: {} };
  }

  return {
    result: {},
    delegation: {
      toolCallId: task.toolCallId,
      childRef: task.agentId ?? task.toolCallId,
      label,
      ...(task.model === undefined ? {} : { detail: `model ${task.model}` }),
    },
  };
}

export const CURSOR_ACP_DIALECT: AcpDialect = {
  id: "cursor",
  classifyToolCall: cursorClassifyToolCall,
  clientRequestMethods: [CURSOR_TASK_METHOD],
  handleClientRequest: cursorHandleClientRequest,
  maintenance: CURSOR_ACP_MAINTENANCE,
};

const ompBashRawInputSchema = z
  .object({
    command: z.string(),
    async: z.boolean().optional(),
  })
  .passthrough();

const ompBashRawOutputSchema = commandRawOutputSchema.extend({
  content: z.array(
    z
      .object({
        type: z.literal("text"),
        text: z.string(),
      })
      .passthrough(),
  ),
  details: z
    .object({
      exitCode: z.number().int().optional(),
      wallTimeMs: z.number().nonnegative().optional(),
      timedOut: z.boolean().optional(),
      signal: z.unknown().optional(),
      async: z.unknown().optional(),
    })
    .passthrough(),
});

function stripOmpTrailingNotice(text: string, notice: string): string {
  const suffix = `\n\n${notice}`;

  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

function ompCommandResult(
  event: AcpToolCallUpdateEvent,
): AcpCommandResult | undefined {
  if (event.kind !== "execute") {
    return undefined;
  }

  const parsedInput = ompBashRawInputSchema.safeParse(event.rawInput);
  const parsedOutput = ompBashRawOutputSchema.safeParse(event.rawOutput);

  if (
    !parsedInput.success ||
    parsedInput.data.command.trim().length === 0 ||
    !parsedOutput.success
  ) {
    return undefined;
  }

  const rawOutput = parsedOutput.data;
  const details = rawOutput.details;

  const hasGenericCommandResult =
    rawOutput.exitCode !== undefined ||
    rawOutput.exit_code !== undefined ||
    rawOutput.stdout !== undefined ||
    rawOutput.stderr !== undefined ||
    rawOutput.output_for_prompt !== undefined ||
    (rawOutput.signal !== undefined && rawOutput.signal !== null) ||
    rawOutput.timed_out === true;

  if (
    parsedInput.data.async === true ||
    details.async !== undefined ||
    hasGenericCommandResult
  ) {
    return undefined;
  }

  if (details.exitCode === undefined && details.wallTimeMs === undefined) {
    return undefined;
  }

  let output = rawOutput.content.map((block) => block.text).join("\n");

  if (details.exitCode !== undefined) {
    output = stripOmpTrailingNotice(
      output,
      `Command exited with code ${String(details.exitCode)}`,
    );
  }

  if (details.wallTimeMs !== undefined) {
    output = stripOmpTrailingNotice(
      output,
      `Wall time: ${(details.wallTimeMs / 1_000).toFixed(2)} seconds`,
    );
  }

  const isCompletedForegroundBash =
    event.status === "completed" &&
    details.timedOut !== true &&
    (details.signal === undefined || details.signal === null);

  const exitCode =
    details.exitCode ?? (isCompletedForegroundBash ? 0 : undefined);

  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(output.length === 0 ? {} : { output }),
  };
}

const OMP_COMPACTION_FAILURE_PATTERN = /\bcompaction failed\b/i;

const OMP_COMPACTION_NOOP_PATTERN =
  /\b(?:nothing to compact|already compacted)\b/i;

export function compactionOutcomeForEndTurn(
  dialect: AcpDialect,
  agentMessage: string,
): AcpCompactionOutcome {
  if (dialect.id !== "omp") {
    return { status: "completed" };
  }

  const text = agentMessage.trim();

  if (!OMP_COMPACTION_FAILURE_PATTERN.test(text)) {
    return { status: "completed" };
  }

  return OMP_COMPACTION_NOOP_PATTERN.test(text)
    ? { status: "skipped", detail: text }
    : { status: "failed", error: text };
}

export const OMP_ACP_DIALECT: AcpDialect = {
  id: "omp",
  commandResult: ompCommandResult,
  elicitationDescriptionIsHeading: true,
};

const openCodeCommandRawOutputSchema = z
  .object({
    output: z.unknown().optional(),
    metadata: z
      .object({
        exit: z.number().int().nullable().optional(),
        output: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

function normalizeOpenCodeCommandEvent(
  event: AcpToolCallUpdateEvent,
): AcpToolCallUpdateEvent {
  const parsed = openCodeCommandRawOutputSchema.safeParse(event.rawOutput);

  if (!parsed.success) {
    return event;
  }

  const rawOutput = parsed.data;

  const output =
    typeof rawOutput.output === "string"
      ? rawOutput.output
      : rawOutput.metadata?.output;

  const hasSharedOutput =
    rawOutput["stdout"] !== undefined ||
    rawOutput["stderr"] !== undefined ||
    rawOutput["output_for_prompt"] !== undefined;

  const hasSharedExitCode =
    rawOutput["exitCode"] !== undefined || rawOutput["exit_code"] !== undefined;

  const exitCode = rawOutput.metadata?.exit ?? undefined;

  if (
    (output === undefined || hasSharedOutput) &&
    (exitCode === undefined || hasSharedExitCode)
  ) {
    return event;
  }

  return {
    ...event,
    rawOutput: {
      ...rawOutput,
      ...(output === undefined || hasSharedOutput ? {} : { stdout: output }),
      ...(exitCode === undefined || hasSharedExitCode ? {} : { exitCode }),
    },
  };
}

export const OPENCODE_ACP_DIALECT: AcpDialect = {
  id: "opencode",
  normalizeCommandEvent: normalizeOpenCodeCommandEvent,
  modelCatalogSettle: { quietMs: 2_000, maxMs: 10_000 },
};

const ANTIGRAVITY_CAPACITY_BANNER_PATTERN =
  /^(?:⚠\s*)?Our servers are experiencing high traffic right now,\s*please try again in a minute\.\s*\(UNAVAILABLE\s*\(code 503\):\s*No capacity available for model [^\r\n)]+\)$/u;

export function isAntigravityCapacityBanner(text: string): boolean {
  return ANTIGRAVITY_CAPACITY_BANNER_PATTERN.test(text.trim());
}

const ANTIGRAVITY_QUOTA_MAX_CHARS = 300;

const ANTIGRAVITY_QUOTA_HEAD_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?(?:[.,:;!(]|\s*[-\u2013\u2014]|\s+resets?\s+in\b|$)/i;

const ANTIGRAVITY_QUOTA_BARE_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?[.!]?$/i;

const ANTIGRAVITY_RESETS_IN_PATTERN =
  /\bresets?\s+in\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)(?=\d|[\s,.;:!?)]|$)[\s,]*)+)/i;

const DURATION_TOKEN_PATTERN =
  /(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)/gi;

function durationUnitMs(unit: string): number {
  switch (unit[0]?.toLowerCase()) {
    case "d":
      return 86_400_000;
    case "h":
      return 3_600_000;
    case "m":
      return 60_000;
    case "s":
      return 1_000;
    default:
      return 0;
  }
}

function parseAntigravityResetAtMs(text: string, nowMs: number): number | null {
  const match = ANTIGRAVITY_RESETS_IN_PATTERN.exec(text);
  const clause = match?.[1];

  if (clause === undefined) {
    return null;
  }

  let totalMs = 0;

  for (const token of clause.matchAll(DURATION_TOKEN_PATTERN)) {
    const amount = Number(token[1]);
    const unit = token[2];

    if (!Number.isFinite(amount) || unit === undefined) {
      continue;
    }

    totalMs += amount * durationUnitMs(unit);
  }

  return Number.isFinite(totalMs) && totalMs > 0
    ? Math.round(nowMs + totalMs)
    : null;
}

function classifyAntigravityStandaloneReply(
  text: string,
  nowMs: number,
): AcpTurnReplyClassification | undefined {
  const detail = text.trim();
  const trimmed = detail.replace(/^⚠\uFE0F?[ \t]*/u, "");

  if (
    trimmed.length === 0 ||
    trimmed.length > ANTIGRAVITY_QUOTA_MAX_CHARS ||
    trimmed.startsWith(">") ||
    trimmed.includes("```") ||
    /\r?\n\s*\r?\n/.test(trimmed)
  ) {
    return undefined;
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0 || lines.length > 2) {
    return undefined;
  }

  if (lines.length === 2 && !/^resets?\s+in\b/i.test(lines[1] ?? "")) {
    return undefined;
  }

  if (!ANTIGRAVITY_QUOTA_HEAD_PATTERN.test(trimmed)) {
    return undefined;
  }

  const resetsAtMs = parseAntigravityResetAtMs(trimmed, nowMs);

  if (resetsAtMs === null && !ANTIGRAVITY_QUOTA_BARE_PATTERN.test(trimmed)) {
    return undefined;
  }

  return {
    message: "Individual quota reached",
    detail,
    errorInfo: {
      category: "rate-limit",
      providerCode: "individual_quota_reached",
      httpStatusCode: null,
    },
    rateLimits: {
      providerId: "antigravity",
      status: "blocked",
      kind: "subscription-window",
      windows: [
        {
          providerKey: "individual_quota",
          label: "Individual quota",
          status: "blocked",
          resetsAtMs,
        },
      ],
      reachedReason: "rate_limit_reached",
      overageStatus: null,
      overageReason: null,
    },
  };
}

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  id: "antigravity",
  classifyStandaloneReply: classifyAntigravityStandaloneReply,
};

const BUILT_IN_DIALECTS: readonly AcpDialect[] = [
  GENERIC_ACP_DIALECT,
  CURSOR_ACP_DIALECT,
  GROK_ACP_DIALECT,
  OMP_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
  ANTIGRAVITY_ACP_DIALECT,
];

const DIALECTS_BY_ID = new Map<string, AcpDialect>(
  BUILT_IN_DIALECTS.map((dialect) => [dialect.id, dialect]),
);

export function registerAcpDialect(dialect: AcpDialect): void {
  if (dialect.id.trim() === "") {
    throw new Error("An ACP dialect needs a non-empty id.");
  }

  if (BUILT_IN_DIALECTS.some((builtIn) => builtIn.id === dialect.id)) {
    throw new Error(
      `ACP dialect id "${dialect.id}" is reserved by a built-in dialect.`,
    );
  }

  DIALECTS_BY_ID.set(dialect.id, dialect);
}

const DIALECT_IDS_BY_COMMAND: Readonly<Record<string, string>> = {
  agy: ANTIGRAVITY_ACP_DIALECT.id,
  "agy.exe": ANTIGRAVITY_ACP_DIALECT.id,
  "cursor-agent": CURSOR_ACP_DIALECT.id,
  grok: GROK_ACP_DIALECT.id,
  omp: OMP_ACP_DIALECT.id,
  opencode: OPENCODE_ACP_DIALECT.id,
};

export function resolveAcpDialect(launch: {
  dialectId?: string | undefined;
  command: string;
}): AcpDialect {
  if (launch.dialectId !== undefined) {
    return DIALECTS_BY_ID.get(launch.dialectId) ?? GENERIC_ACP_DIALECT;
  }

  const byCommand = DIALECT_IDS_BY_COMMAND[basename(launch.command)];

  return byCommand === undefined
    ? GENERIC_ACP_DIALECT
    : (DIALECTS_BY_ID.get(byCommand) ?? GENERIC_ACP_DIALECT);
}
