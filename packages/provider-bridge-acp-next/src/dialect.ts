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
  /^(?:⚠\uFE0F?[ \t]*)?Our servers are experiencing high traffic right now,\s*please try again in a minute\.(?:\s*\(UNAVAILABLE\s*\(code 503\):\s*[^\r\n)]+\))?$/u;

export function isAntigravityCapacityBanner(text: string): boolean {
  return ANTIGRAVITY_CAPACITY_BANNER_PATTERN.test(text.trim());
}

export interface AntigravityErrorClassifyOptions {
  readonly requireWarningPrefix?: boolean;
}

const ANTIGRAVITY_ERROR_MAX_CHARS = 1024;

const ANTIGRAVITY_QUOTA_MAX_CHARS = 300;

const ANTIGRAVITY_QUOTA_HEAD_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?(?:[.,:;!(]|\s*[-\u2013\u2014]|\s+resets?\s+in\b|$)/i;

const ANTIGRAVITY_QUOTA_BARE_PATTERN =
  /^individual quota reached(?:\s+for\s+[^\n]+?)?[.!]?$/i;

const ANTIGRAVITY_RESETS_IN_PATTERN =
  /\bresets?\s+in\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)(?=\d|[\s,.;:!?)]|$)[\s,]*)+)/i;

const DURATION_TOKEN_PATTERN =
  /(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:utes?|s)?)?|s(?:ec(?:onds?|s)?)?)/gi;

const KNOWN_GOOGLE_GRPC_STATUS_CODES = new Set([
  "INVALID_ARGUMENT",
  "FAILED_PRECONDITION",
  "OUT_OF_RANGE",
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "NOT_FOUND",
  "ABORTED",
  "ALREADY_EXISTS",
  "RESOURCE_EXHAUSTED",
  "CANCELLED",
  "DATA_LOSS",
  "UNKNOWN",
  "INTERNAL",
  "UNIMPLEMENTED",
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
]);

const PASCAL_GRPC_STATUS_TO_CODE: Readonly<Record<string, string>> = {
  invalidargument: "INVALID_ARGUMENT",
  failedprecondition: "FAILED_PRECONDITION",
  outofrange: "OUT_OF_RANGE",
  unauthenticated: "UNAUTHENTICATED",
  permissiondenied: "PERMISSION_DENIED",
  notfound: "NOT_FOUND",
  aborted: "ABORTED",
  alreadyexists: "ALREADY_EXISTS",
  resourceexhausted: "RESOURCE_EXHAUSTED",
  cancelled: "CANCELLED",
  dataloss: "DATA_LOSS",
  unknown: "UNKNOWN",
  internal: "INTERNAL",
  unimplemented: "UNIMPLEMENTED",
  unavailable: "UNAVAILABLE",
  deadlineexceeded: "DEADLINE_EXCEEDED",
};

const CONTEXT_WINDOW_EXCEEDED_BODY_PATTERN =
  /\b(?:context\s+(?:length|window)|too many tokens|exceeds?\s+the\s+maximum\s+(?:number\s+of\s+)?tokens|input\s+token\s+count\s+exceeds)\b/i;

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

function unwrapAntigravityExecutorWrapper(text: string): string {
  const stripped = text
    .replace(
      /^(?:agent executor error:\s*)?(?:generating and executing:\s*)?/i,
      "",
    )
    .trim();

  const transportMatch =
    /^transport error\s*\([A-Za-z]+,\s*HTTP\s+\d{3}\):\s*([\s\S]+)$/i.exec(
      stripped,
    );

  if (transportMatch === null) {
    return stripped;
  }

  const transportBody = transportMatch[1] ?? "";

  const embeddedCanonical =
    /:\s*(([A-Z][A-Z0-9_]+)\s*\(code\s+\d{3}\):\s*[\s\S]+)$/.exec(
      transportBody,
    );

  if (
    embeddedCanonical !== null &&
    KNOWN_GOOGLE_GRPC_STATUS_CODES.has(embeddedCanonical[2] ?? "")
  ) {
    return embeddedCanonical[1] ?? stripped;
  }

  return stripped;
}

function classifyGoogleStatusError(
  grpcCode: string,
  httpStatusCode: number,
  body: string,
): { category: ProviderErrorInfo["category"]; message: string } {
  if (grpcCode === "RESOURCE_EXHAUSTED" || httpStatusCode === 429) {
    return { category: "rate-limit", message: "Provider rate limit reached" };
  }

  if (grpcCode === "UNAVAILABLE" || httpStatusCode === 503) {
    return { category: "overloaded", message: "Provider overloaded" };
  }

  if (
    grpcCode === "DEADLINE_EXCEEDED" ||
    httpStatusCode === 408 ||
    httpStatusCode === 504
  ) {
    return {
      category: "connection-failed",
      message: "Provider connection failed",
    };
  }

  if (
    grpcCode === "UNAUTHENTICATED" ||
    grpcCode === "PERMISSION_DENIED" ||
    httpStatusCode === 401 ||
    httpStatusCode === 403
  ) {
    return {
      category: "unauthorized",
      message: "Provider authorization failed",
    };
  }

  if (
    grpcCode === "INVALID_ARGUMENT" ||
    grpcCode === "FAILED_PRECONDITION" ||
    grpcCode === "OUT_OF_RANGE" ||
    httpStatusCode === 400
  ) {
    return CONTEXT_WINDOW_EXCEEDED_BODY_PATTERN.test(body)
      ? {
          category: "context-window-exceeded",
          message: "Context window exceeded",
        }
      : { category: "bad-request", message: "Provider rejected request" };
  }

  if (grpcCode === "CANCELLED" || httpStatusCode === 499) {
    return {
      category: "stream-disconnected",
      message: "Provider stream disconnected",
    };
  }

  if (grpcCode === "NOT_FOUND" || httpStatusCode === 404) {
    return { category: "unknown", message: "Provider entity not found" };
  }

  if (
    grpcCode === "INTERNAL" ||
    grpcCode === "DATA_LOSS" ||
    grpcCode === "UNIMPLEMENTED" ||
    httpStatusCode >= 500
  ) {
    return { category: "internal", message: "Provider internal error" };
  }

  return { category: "unknown", message: "Provider error" };
}

function parseGoogleStatusBanner(
  candidate: string,
): { grpcCode: string; httpStatusCode: number; body: string } | undefined {
  const grpcStatusMatch =
    /^([A-Z][A-Z0-9_]+)\s*\(code\s+(\d{3})\):\s*([^\r\n]+)$/.exec(candidate);

  const transportStatusMatch =
    grpcStatusMatch === null
      ? /^transport error\s*\(([A-Za-z]+),\s*HTTP\s+(\d{3})\):\s*([^\r\n]+)$/i.exec(
          candidate,
        )
      : null;

  const rawCode =
    grpcStatusMatch !== null
      ? grpcStatusMatch[1]
      : transportStatusMatch !== null
        ? PASCAL_GRPC_STATUS_TO_CODE[
            (transportStatusMatch[1] ?? "").toLowerCase()
          ]
        : undefined;

  const match = grpcStatusMatch ?? transportStatusMatch;

  if (match === null || rawCode === undefined) {
    return undefined;
  }

  const httpStatusCode = Number(match[2]);
  const body = (match[3] ?? "").trim();

  if (
    !KNOWN_GOOGLE_GRPC_STATUS_CODES.has(rawCode) ||
    !Number.isInteger(httpStatusCode) ||
    httpStatusCode < 100 ||
    httpStatusCode > 599 ||
    body.length === 0
  ) {
    return undefined;
  }

  return { grpcCode: rawCode, httpStatusCode, body };
}

export function classifyAntigravityErrorText(
  text: string,
  nowMs: number,
  options?: AntigravityErrorClassifyOptions,
): AcpTurnReplyClassification | undefined {
  const detail = text.trim();
  const hasWarningPrefix = /^⚠\uFE0F?/u.test(detail);
  const trimmed = detail.replace(/^⚠\uFE0F?[ \t]*/u, "");
  const requireWarningPrefix = options?.requireWarningPrefix === true;

  if (
    trimmed.length === 0 ||
    trimmed.length > ANTIGRAVITY_ERROR_MAX_CHARS ||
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

  if (ANTIGRAVITY_CAPACITY_BANNER_PATTERN.test(detail)) {
    return {
      message: "Provider overloaded",
      detail,
      errorInfo: {
        category: "overloaded",
        providerCode: "UNAVAILABLE",
        httpStatusCode: 503,
      },
    };
  }

  if (requireWarningPrefix && !hasWarningPrefix) {
    return undefined;
  }

  const candidate = unwrapAntigravityExecutorWrapper(trimmed);

  const explicit429Match =
    /^(?:RESOURCE_EXHAUSTED\s*\(code\s+429\)|transport error\s*\(ResourceExhausted,\s*HTTP\s+429\)):\s*([\s\S]+)$/i.exec(
      candidate,
    );

  const hasExplicit429 = explicit429Match !== null;
  const quotaBody = (explicit429Match?.[1] ?? candidate).trim();

  if (
    quotaBody.length <= ANTIGRAVITY_QUOTA_MAX_CHARS &&
    ANTIGRAVITY_QUOTA_HEAD_PATTERN.test(quotaBody)
  ) {
    const resetsAtMs = parseAntigravityResetAtMs(quotaBody, nowMs);

    if (resetsAtMs !== null || ANTIGRAVITY_QUOTA_BARE_PATTERN.test(quotaBody)) {
      return {
        message: "Individual quota reached",
        detail,
        errorInfo: {
          category: "rate-limit",
          providerCode: "individual_quota_reached",
          httpStatusCode: hasExplicit429 ? 429 : null,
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
  }

  if (lines.length !== 1) {
    return undefined;
  }

  if (
    /^There was a network issue connecting to the server,\s*please try again\.$/i.test(
      candidate,
    ) ||
    /^request failed:\s*[^\r\n]+$/i.test(candidate)
  ) {
    return {
      message: "Provider connection failed",
      detail,
      errorInfo: {
        category: "connection-failed",
        providerCode: "network_error",
        httpStatusCode: null,
      },
    };
  }

  if (
    /^(?:error getting token source:\s*)?You are not logged into Antigravity\.?$/i.test(
      candidate,
    ) ||
    /^Error:\s*authentication required\.[^\r\n]*$/i.test(candidate)
  ) {
    return {
      message: "Provider authorization failed",
      detail,
      errorInfo: {
        category: "unauthorized",
        providerCode: "unauthenticated",
        httpStatusCode: 401,
      },
    };
  }

  if (/^A response attempt was discarded due to [^\r\n]+$/i.test(candidate)) {
    return {
      message: "Provider internal error",
      detail,
      errorInfo: {
        category: "internal",
        providerCode: "response_discarded",
        httpStatusCode: null,
      },
    };
  }

  const parsedStatus = parseGoogleStatusBanner(candidate);

  if (parsedStatus !== undefined) {
    const mapped = classifyGoogleStatusError(
      parsedStatus.grpcCode,
      parsedStatus.httpStatusCode,
      parsedStatus.body,
    );

    return {
      message: mapped.message,
      detail,
      errorInfo: {
        category: mapped.category,
        providerCode: parsedStatus.grpcCode,
        httpStatusCode: parsedStatus.httpStatusCode,
      },
    };
  }

  return undefined;
}

export const ANTIGRAVITY_ACP_DIALECT: AcpDialect = {
  id: "antigravity",
  classifyStandaloneReply: (text, nowMs) =>
    classifyAntigravityErrorText(text, nowMs),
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
