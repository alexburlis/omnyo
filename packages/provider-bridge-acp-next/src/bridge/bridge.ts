import { canonicalAcpConfigOptionIdV1 } from "../session/legacy-config-option-id-v1.js";
import { checkAcpLaunch } from "../acp/antigravity-context.js";
import {
  isStandaloneBuiltinCompactCommand,
  pendingInteractionResolutionSchema,
  THREAD_PROVIDER_COMMANDS_STATE_KIND,
  THREAD_SESSION_OPTIONS_STATE_KIND,
  userQuestionPendingInteractionResolutionSchema,
} from "@omnyo/domain";
import type {
  AvailableModel,
  ExtensionKind,
  JsonValue,
  PermissionMode,
  PromptInput,
  PromptMode,
  SessionOptionSelections,
  ThreadSessionOption,
} from "@omnyo/domain";
import { acpLaunchSpecSchema, type AcpLaunchSpec } from "../acp/launch-spec.js";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
} from "@omnyo/provider-bridge-protocol";
import type {
  BridgeExecutionOptions,
  InitializeResult,
  ThreadDelta,
} from "@omnyo/provider-bridge-protocol";
import {
  PROVIDER_TOOL_CALL_CANCELLED_METHOD,
  createBridgeRuntime,
  decodeToolCallResponsePayload,
  mimeTypeFromExtension,
  type BridgeToolCallContent,
  type BridgeToolCallImage,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { AcpMaintenanceDialect } from "../acp/provider-maintenance.js";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  ACP_COMPACTION_COMPLETED_METHOD,
  ACP_COMPACTION_STARTED_METHOD,
  ACP_TURN_COMPLETED_METHOD,
  ACP_TURN_STARTED_METHOD,
  ACP_UPDATE_METHOD,
  ACP_WARNING_METHOD,
  acpBridgeCommandSchema,
  type AcpBridgeCommand,
} from "../bridge-protocol.js";
import {
  createAcpDeltaTranslator,
  type AcpDeltaTranslator,
} from "../delta-translation.js";
import {
  classifyAntigravityErrorText,
  compactionOutcomeForEndTurn,
  grokContextUsageFromPromptResult,
  grokContextWindowSizeFromSessionModels,
  isAntigravityCapacityBanner,
  resolveAcpDialect,
  type AcpDialect,
} from "../dialect.js";
import {
  antigravityAutoTools,
  ensureAntigravityApprovals,
} from "../acp/antigravity-approvals.js";
import { isOmnyoBridgeToolPermission } from "./omnyo-bridge-permission.js";
import { planAcpElicitation } from "../elicitation.js";
import {
  buildAcpPermissionInteractionPayload,
  resolveAcpPermissionDecision,
} from "../interactions.js";
import {
  buildAcpModelListParams,
  buildAcpModelSelectionParams,
  buildAcpSessionParams,
  type AcpModelListParams,
  type AcpSessionParams,
  type AcpSkillRoot,
} from "../session-params.js";
import { buildCursorParameterizedModelCatalog } from "../cursor-model-selection.js";
import {
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
  getAcpProviderUsage,
} from "../acp/provider-maintenance.js";
import {
  acpCompactionUpdateSchema,
  acpConfigStateResultSchema,
  acpPromptResultSchema,
  acpRequestPermissionParamsSchema,
  acpSessionForkResultSchema,
  acpSessionNewResultSchema,
  acpSessionNotificationParamsSchema,
  acpAgentMessageChunkUpdateSchema,
  extractAcpContentText,
  acpUsageUpdateSchema,
  readAcpExtensionCompactionNotification,
  readAcpMetaCompaction,
  readAcpParentToolUseId,
  type AcpCompactionUpdate,
  type AcpConfigOption,
  type AcpExtensionCompaction,
  type AcpSessionModels,
  type AcpSessionUpdate,
  type AcpUsageUpdate,
  acpStopReasonSchema,
  type AcpContentBlock,
  type AcpPermissionOption,
} from "../wire.js";
import {
  AcpAgentResponseError,
  createAcpAgentConnection,
  requestAcpInitialize,
  type AcpAgentConnection,
  type AcpAgentRequestResponder,
} from "./agent-connection.js";
import { buildBridgeChildEnv } from "@omnyo/provider-bridge-protocol/bridge-kit";
import { buildAcpAgentChildEnv } from "./agent-env.js";
import {
  supportsAntigravitySystemPromptAppend,
  type AcpAgentCapabilities,
} from "../client/capabilities.js";
import {
  createAcpSessionModel,
  type AcpSessionModel,
} from "../session/session-model.js";
import { isJsonObject } from "../session/decode.js";
import {
  consumeDetachedUpdate,
  type DetachedExecutions,
  shouldDetachExecution,
} from "./background-execution.js";
import {
  isUserSelectableSessionOption,
  toThreadProviderCommandsState,
  toThreadSessionOptionsState,
} from "../session/thread-state.js";
import type { AcpSessionEvent } from "../session/session-types.js";
import {
  approveCursorSessionMcpServer,
  revokeCursorSessionMcpServer,
  type CursorMcpApproval,
} from "../acp/cursor-mcp-approval.js";
import { splitPrimaryModels } from "./model-catalog.js";
import {
  ACP_BRIDGE_MCP_SERVER_NAME,
  runAcpDynamicToolMcpServer,
  type AcpMcpServerConfig,
} from "../acp/tool-proxy-mcp.js";
import {
  readWorkspaceMcpServers,
  type AcpSessionMcpServer,
} from "./workspace-mcp-servers.js";
import {
  authenticateAcpAgent,
  isAcpAuthRequiredResponse,
  withAcpAuthRequiredRecovery,
  withAcpSignInGuidance,
} from "./auth-recovery.js";
import {
  ACP_FS_WRITE_METHOD,
  handleFsReadTextFile,
  handleFsWriteTextFile,
} from "./client-fs.js";
import { createDynamicToolBridgeManager } from "./dynamic-tool-bridge.js";
import {
  ACP_DEFAULT_MODEL,
  applyConfiguredReasoningToModel,
  applyConfiguredReasoningToModels,
  assertSupportedAcpAgentVersion,
  loadAgentModelCatalog,
  loadDeclaredSessionOptions,
  loadSessionDiscoveredModels,
  permissionCliArgsForMode,
  resolveAgentLaunchArgs,
} from "./model-discovery.js";
import {
  ACP_SESSION_CONFIG_TIMEOUT_MS,
  acpNativeModelDrifted,
  antigravityNativeModeDrifted,
  isLostSessionError,
  scheduleRebuildIfSessionLost,
  selectAcpNativeModel,
  syncAntigravityNativeMode,
  type AcpNativeConfigState,
  type AcpSessionRebuildCause,
} from "./native-config.js";

interface AcpSessionPolicy {
  permissionMode: PermissionMode;
  promptMode?: PromptMode | undefined;
  workspaceWriteRoots: string[];
}

interface PendingAcpPermission {
  responder: AcpAgentRequestResponder;
  options: AcpPermissionOption[];
}

interface AcpPendingTurnInput {
  clientRequestId: string;
  input: PromptInput[];
  requestId: AcpBridgeRequestId | null;
  options: BridgeExecutionOptions;
  preserveActiveEnv?: boolean;
}

interface AcpThreadSession {
  appThreadId: string;
  construction: AcpSessionParams;
  nativeConfig: AcpNativeConfigState;
  providerThreadId: string;
  cwd: string;
  dialect: AcpDialect;
  translator: AcpDeltaTranslator;
  connection: AcpAgentConnection;
  model: AcpSessionModel;
  detachedExecutions: DetachedExecutions;
  promptWorkOpen: boolean;
  agentTurnQuietTimer: ReturnType<typeof setTimeout> | undefined;
  agentUpdateCount: number;
  publishedThreadState: Map<string, string>;
  capabilities: AcpAgentCapabilities | undefined;
  supportsImageInput: boolean;
  supportsLoadSession: boolean;
  policy: AcpSessionPolicy;
  pendingInstructions: string | undefined;
  catalogRevision: string | undefined;
  lastInjectedCatalogRevision: string | undefined;
  activePromptKind: "starting" | "turn" | "compaction" | "agent" | null;
  compactionAgentMessage: string;
  compactionUpdateOutcome: AcpCompactionUpdateOutcome | undefined;
  openAgentCompactionIds: Set<string>;
  finishedAgentCompactionIds: Set<string>;
  openExtensionCompactionIds: Map<string, string>;
  awaitingLateCompactionReport: boolean;
  queuedInputs: AcpPendingTurnInput[];
  promptRequestPending: boolean;
  cancelRequested: boolean;
  rebuildBeforeNextPrompt: AcpSessionRebuildCause | null;
  loading: boolean;
  loadingSessionId: string | undefined;
  pendingLoadUsageUpdate: AcpUsageUpdate | undefined;
  grokContextWindowSize: number | undefined;
  stopping: boolean;
  turnSettled: Promise<void> | undefined;
  pendingPermissions: Set<PendingAcpPermission>;
  pendingElicitations: Set<AcpAgentRequestResponder>;
  pendingToolCalls: Set<AbortController>;
  cursorMcpApproval: CursorMcpApproval | undefined;
  deferStartEmit: AcpDeferredStartEmitter | undefined;
  awaitingFirstPrompt: boolean;
  turnOutputCount: number;
}

type AcpDeferredStartEmitter = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
  rawUpdate?: unknown,
) => void;

const sessionsByOmnyoThreadId = new Map<string, AcpThreadSession>();

const omnyoThreadIdByProviderThreadId = new Map<string, string>();

const THREAD_STOP_CANCEL_TIMEOUT_MS = 4_000;

const SHUTDOWN_STOP_CANCEL_TIMEOUT_MS = 1_500;

const SHUTDOWN_WAIT_TIMEOUT_MS = 4_000;

const AGENT_TURN_QUIET_MS = 5_000;

const SESSION_BUSY_INITIAL_WAIT_MS = 500;

const SESSION_BUSY_MAX_DELAY_MS = 15_000;

const SESSION_BUSY_MAX_TOTAL_WAIT_MS = 60_000;

const SESSION_BUSY_MAX_RETRIES = 3;

const ACP_SESSION_BUSY_ERROR_CODE = -32003;

const ACP_SESSION_SETUP_TIMEOUT_MS = 300_000;

const ACP_CORE_CLIENT_REQUEST_METHODS = [
  "session/request_permission",
  "fs/read_text_file",
  "fs/write_text_file",
  "elicitation/create",
] as const;

const bridgeRuntime = createBridgeRuntime({
  commandSchema: acpBridgeCommandSchema,
  handleRequest: (request) =>
    handleRequest(request).catch((error: unknown) => {
      throw withAcpAuthRequiredRecovery(error);
    }),
  onShutdown: (reason) => {
    if (reason !== "close" && reason !== "sigterm" && reason !== "sigint") {
      return;
    }

    void Promise.race([
      stopAllSessions(),
      delay(SHUTDOWN_WAIT_TIMEOUT_MS),
    ]).finally(() => {
      for (const session of sessionsByOmnyoThreadId.values()) {
        if (!session.connection.exited) {
          session.connection.forceKill?.();
        }
      }

      void bridgeRuntime.finishShutdown(0);
    });
  },
});

const { sendResult, sendError, sendNotification } = bridgeRuntime;

type AcpBridgeRequestId = Parameters<typeof sendResult>[0];

function sendRuntimeRequest(
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  return bridgeRuntime.runtimeRequestBroker.sendRequest(method, params, {
    signal,
    onAbort: (requestId) => {
      sendNotification(PROVIDER_TOOL_CALL_CANCELLED_METHOD, { requestId });
    },
  });
}

let configuredSkillRoots: AcpSkillRoot[] | null = null;

function sendThreadDeltas(
  threadId: string,
  deltas: readonly ThreadDelta[],
): void {
  bridgeRuntime.sendThreadDeltas(threadId, deltas);
}

function rememberGrokContextWindow(
  session: AcpThreadSession,
  models: unknown,
): void {
  if (session.dialect.id !== "grok") {
    return;
  }

  const size = grokContextWindowSizeFromSessionModels(models);

  if (size !== undefined) {
    session.grokContextWindowSize = size;
  }
}

function emitGrokContextWindow(session: AcpThreadSession, used: number): void {
  if (
    session.dialect.id !== "grok" ||
    session.grokContextWindowSize === undefined
  ) {
    return;
  }

  const cost = session.model.snapshot().usage?.cost ?? undefined;
  sendThreadDeltas(session.appThreadId, [
    {
      kind: "contextWindow",
      used,
      size: session.grokContextWindowSize,
      estimated: false,
      attach: "open",
      ...(cost === undefined ? {} : { cost }),
    },
  ]);
}

function emitForSession(
  session: AcpThreadSession,
  method: string,
  params: Record<string, unknown>,
): void {
  const deltas = session.translator.translateAcpEvent(
    { jsonrpc: "2.0", method, params },
    { threadId: session.appThreadId },
  );

  if (
    (method === ACP_TURN_COMPLETED_METHOD || method === "error") &&
    session.supportsLoadSession &&
    session.dialect.id === "antigravity"
  ) {
    const failure = deltas.find(
      (delta) => delta.kind === "provider.error",
    )?.errorInfo;

    if (
      method === ACP_TURN_COMPLETED_METHOD &&
      failure?.providerCode === "individual_quota_reached"
    ) {
      session.rebuildBeforeNextPrompt = "individual-quota";
      void session.connection.kill().catch((error: unknown) => {
        emitSessionError(
          session,
          `Failed to release the quota-limited Antigravity process: ${String(error)}`,
        );
      });
    } else if (
      failure?.category === "unknown" &&
      failure.providerCode === "NOT_FOUND" &&
      failure.httpStatusCode === 404
    ) {
      session.rebuildBeforeNextPrompt = "antigravity-not-found";
    }
  }

  sendThreadDeltas(session.appThreadId, deltas);
}

function emitSessionError(session: AcpThreadSession, message: string): void {
  for (const controller of session.pendingToolCalls) controller.abort();

  if (session.activePromptKind !== null) {
    emitForSession(session, "error", {
      threadId: session.appThreadId,
      message,
    });
  }

  sendNotification(BRIDGE_NOTIFICATION_METHODS.error, {
    threadId: session.appThreadId,
    ...(session.providerThreadId !== ""
      ? { providerThreadId: session.providerThreadId }
      : {}),
    message,
  });
}

function resolveBridgeProcessArgsForMcpServer(): string[] {
  return [...process.execArgv, fileURLToPath(import.meta.url), "--mcp-stdio"];
}

function resolveBridgeProcessEnvForMcpServer(): AcpMcpServerConfig["env"] {
  const electronRunAsNode = process.env.ELECTRON_RUN_AS_NODE;

  if (electronRunAsNode === undefined) {
    return [];
  }

  return [{ name: "ELECTRON_RUN_AS_NODE", value: electronRunAsNode }];
}

async function forwardDynamicToolCall(
  args: {
    arguments: Record<string, unknown>;
    callId: string;
    threadId: string;
    tool: string;
  },
  signal: AbortSignal,
): Promise<
  | {
      ok: true;
      content: string;
      contentBlocks: BridgeToolCallContent[];
      images: BridgeToolCallImage[];
      isError?: boolean;
    }
  | { ok: false; error: string }
> {
  const session = sessionsByOmnyoThreadId.get(args.threadId);

  if (
    !session ||
    !session.providerThreadId ||
    session.stopping ||
    session.connection.exited
  ) {
    return { ok: false, error: "No active ACP session for dynamic tool call." };
  }

  const controller = new AbortController();
  session.pendingToolCalls.add(controller);
  session.translator.noteInjectedToolCall(session.appThreadId, args.tool);
  const combinedSignal = AbortSignal.any([signal, controller.signal]);

  try {
    const result = await sendRuntimeRequest(
      "item/tool/call",
      {
        ...(session.catalogRevision !== undefined
          ? { catalogRevision: session.catalogRevision }
          : {}),
        providerThreadId: session.providerThreadId,
        threadId: session.appThreadId,
        turnId: null,
        callId: args.callId,
        tool: args.tool,
        arguments: args.arguments,
      },
      combinedSignal,
    );

    return { ok: true, ...decodeToolCallResponsePayload(result) };
  } catch (error) {
    if (combinedSignal.aborted) {
      return { ok: false, error: "ACP dynamic tool call cancelled" };
    }

    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    session.pendingToolCalls.delete(controller);
  }
}

const dynamicToolBridge = createDynamicToolBridgeManager({
  forwardDynamicToolCall,
  resolveBridgeProcessArgsForMcpServer,
  resolveBridgeProcessEnvForMcpServer,
});

async function buildSessionMcpServers(args: {
  params: AcpSessionParams;
  env: NodeJS.ProcessEnv;
  capabilities: AcpAgentCapabilities;
  dialect: AcpDialect;
  warn: (summary: string) => void;
}): Promise<{
  mcpServers: AcpSessionMcpServer[];
  bridgeServer: AcpSessionMcpServer | undefined;
}> {
  const workspaceServers = await readWorkspaceMcpServers({
    cwd: args.params.cwd,
    env: args.env,
    capabilities: args.capabilities.mcp,
    reservedNames: new Set([ACP_BRIDGE_MCP_SERVER_NAME]),
    warn: args.warn,
  });

  if (workspaceServers.length > 0) {
    process.stderr.write(
      `acp bridge: passing ${workspaceServers.length} workspace MCP servers for thread "${args.params.threadId}" (${workspaceServers.map((server) => server.name).join(", ")})\n`,
    );
  }

  const [bridgeServer] = await dynamicToolBridge.buildSessionMcpServers(
    args.params,
    {
      preferHttp: args.capabilities.mcp.http && args.dialect.id !== "cursor",
    },
  );

  return {
    mcpServers:
      bridgeServer === undefined
        ? workspaceServers
        : [bridgeServer, ...workspaceServers],
    bridgeServer,
  };
}

function textWithoutUnknownLeadingSkillCommand(
  session: AcpThreadSession,
  item: Extract<PromptInput, { type: "text" }>,
): string {
  const advertised = session.model.snapshot().commands;

  if (advertised.length === 0) {
    return item.text;
  }

  const firstCharacter = item.text.search(/\S/u);

  const leading = item.mentions.find(
    (mention) =>
      mention.start === firstCharacter &&
      mention.resource.kind === "command" &&
      mention.resource.source === "skill" &&
      mention.resource.trigger === "/",
  );

  if (!leading || leading.resource.kind !== "command") {
    return item.text;
  }

  const name = leading.resource.name;

  if (advertised.some((command) => command.name === name)) {
    return item.text;
  }

  return `${item.text.slice(0, leading.start)}Use the Omnyo skill "${name}":${item.text.slice(leading.end)}`;
}

async function buildPromptContentBlocks(
  session: AcpThreadSession,
  input: PromptInput[],
): Promise<AcpContentBlock[]> {
  const blocks: AcpContentBlock[] = [];

  const first = input[0];

  if (
    first?.type === "text" &&
    /^\/goal(?:\s|$)/u.test(first.text.trimStart())
  ) {
    if (
      !session.model
        .snapshot()
        .commands.some((command) => command.name === "goal")
    ) {
      throw new Error("This ACP session does not advertise /goal.");
    }

    if (session.pendingInstructions) {
      throw new Error(
        "Send a regular message first so this ACP session receives its instructions before /goal.",
      );
    }

    return [{ type: "text", text: first.text.trim() }];
  }

  const instructions = session.pendingInstructions;

  if (instructions) {
    session.pendingInstructions = undefined;

    if (session.catalogRevision !== undefined) {
      session.lastInjectedCatalogRevision = session.catalogRevision;
    }

    blocks.push({
      type: "text",
      text: `<system_instructions>\n${instructions}\n</system_instructions>`,
    });
  }

  for (const [index, item] of input.entries()) {
    switch (item.type) {
      case "text":
        blocks.push({
          type: "text",
          text:
            index === 0
              ? textWithoutUnknownLeadingSkillCommand(session, item)
              : item.text,
        });
        break;
      case "image":
        blocks.push({ type: "text", text: `[image attachment: ${item.url}]` });
        break;
      case "localImage": {
        if (!session.supportsImageInput) {
          blocks.push({
            type: "text",
            text: `[image attachment on disk: ${item.path}]`,
          });
          break;
        }

        try {
          const data = (await fs.readFile(item.path)).toString("base64");
          blocks.push({
            type: "image",
            data,
            mimeType: mimeTypeFromExtension(item.path),
          });
        } catch {
          blocks.push({
            type: "text",
            text: `[unreadable image attachment: ${item.path}]`,
          });
        }

        break;
      }

      case "localFile":
        blocks.push({
          type: "resource_link",
          uri: `file://${item.path}`,
          name: item.name ?? basename(item.path),
        });
        break;
    }
  }

  return blocks;
}

function findOptionIdByKinds(
  options: AcpPermissionOption[],
  kinds: AcpPermissionOption["kind"][],
): string | undefined {
  for (const kind of kinds) {
    const option = options.find((candidate) => candidate.kind === kind);

    if (option) {
      return option.optionId;
    }
  }

  return undefined;
}

function pickPermissionOptionId(
  options: AcpPermissionOption[],
  decision: "allow_once" | "allow_for_session" | "deny",
): string | undefined {
  switch (decision) {
    case "allow_once":
      return findOptionIdByKinds(options, ["allow_once", "allow_always"]);
    case "allow_for_session":
      return findOptionIdByKinds(options, ["allow_always", "allow_once"]);
    case "deny":
      return findOptionIdByKinds(options, ["reject_once", "reject_always"]);
  }
}

function respondPermission(
  pending: PendingAcpPermission,
  decision: "allow_once" | "allow_for_session" | "deny" | null,
): void {
  if (decision === null) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });

    return;
  }

  const optionId = pickPermissionOptionId(pending.options, decision);

  if (optionId === undefined) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });

    return;
  }

  pending.responder.result({ outcome: { outcome: "selected", optionId } });
}

function cancelPendingPermissions(session: AcpThreadSession): void {
  for (const pending of session.pendingPermissions) {
    pending.responder.result({ outcome: { outcome: "cancelled" } });
  }

  session.pendingPermissions.clear();

  for (const responder of session.pendingElicitations) {
    responder.result({ action: "cancel" });
  }

  session.pendingElicitations.clear();
}

function handleElicitationRequest(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  if (
    session.stopping ||
    session.cancelRequested ||
    session.activePromptKind === "compaction"
  ) {
    responder.result({ action: "cancel" });

    return;
  }

  const plan = planAcpElicitation(params, {
    descriptionIsHeading:
      session.dialect.elicitationDescriptionIsHeading === true,
  });

  if (plan.kind === "unsupported") {
    emitForSession(session, ACP_WARNING_METHOD, {
      threadId: session.appThreadId,
      summary: "The agent asked a question Omnyo could not show",
      details: `The request was declined because ${plan.reason}.`,
    });
    responder.result({ action: "decline" });

    return;
  }

  if (session.activePromptKind === null) {
    openAgentTurn(session);
  }

  session.pendingElicitations.add(responder);
  void sendRuntimeRequest(BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest, {
    providerThreadId: session.providerThreadId,
    threadId: session.appThreadId,
    turnId: null,
    payload: plan.payload,
  })
    .then((result) => {
      if (!session.pendingElicitations.delete(responder)) {
        return;
      }

      const resolution =
        userQuestionPendingInteractionResolutionSchema.safeParse(result);

      responder.result(
        resolution.success
          ? plan.toResponse(resolution.data)
          : { action: "cancel" },
      );
    })
    .catch(() => {
      if (!session.pendingElicitations.delete(responder)) {
        return;
      }

      responder.result({ action: "cancel" });
    });
}

function handlePermissionRequest(
  session: AcpThreadSession,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const parsed = acpRequestPermissionParamsSchema.safeParse(params);

  if (!parsed.success) {
    responder.error(-32602, "Invalid session/request_permission params");

    return;
  }

  if (
    session.stopping ||
    session.cancelRequested ||
    session.activePromptKind === "compaction"
  ) {
    responder.result({ outcome: { outcome: "cancelled" } });

    return;
  }

  const toolCall = parsed.data.toolCall;

  const bound =
    toolCall?.toolCallId !== undefined
      ? session.translator.notePermissionToolCall(session.appThreadId, {
          toolCallId: toolCall.toolCallId,
          ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
          ...(toolCall.kind !== undefined ? { kind: toolCall.kind } : {}),
          ...(toolCall.rawKind !== undefined
            ? { rawKind: toolCall.rawKind }
            : {}),
          ...(toolCall.locations !== undefined
            ? { locations: toolCall.locations }
            : {}),
          ...(toolCall.rawInput !== undefined
            ? { rawInput: toolCall.rawInput }
            : {}),
          ...(toolCall.rawOutput !== undefined
            ? { rawOutput: toolCall.rawOutput }
            : {}),
        })
      : undefined;

  const pending: PendingAcpPermission = {
    responder,
    options: parsed.data.options,
  };

  if (
    session.policy.permissionMode === "full" &&
    session.policy.promptMode !== "plan"
  ) {
    respondPermission(pending, "allow_once");

    return;
  }

  const dynamicToolNames = (session.construction.dynamicTools ?? []).map(
    (tool) => tool.name,
  );

  if (
    session.dialect.id !== "antigravity" &&
    isOmnyoBridgeToolPermission({
      toolCall,
      toolNames: dynamicToolNames,
    })
  ) {
    respondPermission(pending, "allow_once");

    return;
  }

  if (session.activePromptKind === null) {
    openAgentTurn(session);
  }

  session.pendingPermissions.add(pending);

  const normalizedToolCall =
    toolCall?.toolCallId !== undefined && bound !== undefined
      ? {
          toolCallId: bound.toolCallId,
          ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
          ...(toolCall.kind !== undefined ? { kind: toolCall.kind } : {}),
          ...(toolCall.rawKind !== undefined
            ? { rawKind: toolCall.rawKind }
            : {}),
          ...(toolCall.content !== undefined
            ? { content: toolCall.content }
            : {}),
          ...(toolCall.rawInput !== undefined
            ? { rawInput: toolCall.rawInput }
            : {}),
          ...(toolCall.locations !== undefined
            ? { locations: toolCall.locations }
            : {}),
          startedToolCall: bound.event,
          injectedTool: session.translator.getInjectedToolBinding(
            session.appThreadId,
            bound.toolCallId,
          ),
        }
      : undefined;

  const payload = buildAcpPermissionInteractionPayload({
    toolCall: normalizedToolCall,
    options: parsed.data.options,
    cwd: session.cwd,
    classifyToolCall: session.dialect.classifyToolCall,
  });

  void sendRuntimeRequest(BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest, {
    providerThreadId: session.providerThreadId,
    threadId: session.appThreadId,
    turnId: null,
    payload,
  })
    .then((result) => {
      if (!session.pendingPermissions.delete(pending)) {
        return;
      }

      const resolution = pendingInteractionResolutionSchema.safeParse(result);

      const response = resolution.success
        ? resolveAcpPermissionDecision({
            payload,
            resolution: resolution.data,
          })
        : null;

      respondPermission(pending, response?.decision ?? null);
    })
    .catch(() => {
      if (!session.pendingPermissions.delete(pending)) {
        return;
      }

      respondPermission(pending, null);
    });
}

function liveSessionForThread(
  appThreadId: string,
): AcpThreadSession | undefined {
  const session = sessionsByOmnyoThreadId.get(appThreadId);

  if (!session || session.stopping || session.providerThreadId === "") {
    return undefined;
  }

  return session;
}

function removeSession(session: AcpThreadSession): void {
  for (const controller of session.pendingToolCalls) controller.abort();
  dynamicToolBridge.releaseSession(session.appThreadId);

  if (sessionsByOmnyoThreadId.get(session.appThreadId) === session) {
    sessionsByOmnyoThreadId.delete(session.appThreadId);
  }

  if (
    omnyoThreadIdByProviderThreadId.get(session.providerThreadId) ===
    session.appThreadId
  ) {
    omnyoThreadIdByProviderThreadId.delete(session.providerThreadId);
  }
}

async function releaseCursorMcpApproval(
  session: AcpThreadSession,
): Promise<void> {
  const approval = session.cursorMcpApproval;
  session.cursorMcpApproval = undefined;

  if (!approval) {
    return;
  }

  try {
    await revokeCursorSessionMcpServer(approval);
  } catch (error) {
    process.stderr.write(
      `acp bridge: failed to remove Cursor session MCP approval for thread "${session.appThreadId}": ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

function getSessionByProviderThreadId(
  providerThreadId: string,
): AcpThreadSession | undefined {
  const appThreadId = omnyoThreadIdByProviderThreadId.get(providerThreadId);

  return appThreadId ? sessionsByOmnyoThreadId.get(appThreadId) : undefined;
}

type AcpSessionStartRequest =
  | { kind: "start"; params: AcpSessionParams }
  | {
      kind: "resume";
      params: AcpSessionParams;
      resumeProviderThreadId: string;
      requireRestore?: boolean;
    }
  | {
      kind: "fork";
      params: AcpSessionParams;
      sourceProviderThreadId: string;
    };

interface PendingSessionStart {
  stopRequested: boolean;
}

const pendingSessionStartsByOmnyoThreadId = new Map<
  string,
  Set<PendingSessionStart>
>();

function requestStopOfPendingSessionStarts(appThreadId: string): void {
  for (const pending of pendingSessionStartsByOmnyoThreadId.get(appThreadId) ??
    []) {
    pending.stopRequested = true;
  }
}

function dialectLaunchEnv(
  dialectId: string,
  permissionMode: AcpSessionParams["permissionMode"],
): Record<string, string> {
  if (dialectId !== "opencode") {
    return {};
  }

  const outsideEdits = permissionMode === "full" ? "allow" : "ask";

  return {
    OPENCODE_CLIENT: "acp",
    OPENCODE_ENABLE_QUESTION_TOOL: "false",
    OPENCODE_PERMISSION: JSON.stringify({
      edit: "allow",
      bash: outsideEdits,
      webfetch: outsideEdits,
      external_directory: outsideEdits,
    }),
  };
}

async function startAgentSession(
  request: AcpSessionStartRequest,
): Promise<AcpThreadSession> {
  const appThreadId = request.params.threadId;
  const pending: PendingSessionStart = { stopRequested: false };
  let pendingForThread = pendingSessionStartsByOmnyoThreadId.get(appThreadId);

  if (pendingForThread === undefined) {
    pendingForThread = new Set();
    pendingSessionStartsByOmnyoThreadId.set(appThreadId, pendingForThread);
  }

  pendingForThread.add(pending);

  try {
    return await startAgentSessionWhilePending(request, pending);
  } finally {
    pendingForThread.delete(pending);

    if (
      pendingForThread.size === 0 &&
      pendingSessionStartsByOmnyoThreadId.get(appThreadId) === pendingForThread
    ) {
      pendingSessionStartsByOmnyoThreadId.delete(appThreadId);
    }
  }
}

function buildSessionSetupMeta(
  instructions: string | undefined,
  capabilities: AcpAgentCapabilities,
): Record<string, unknown> | undefined {
  const trimmed = instructions?.trim();

  if (!trimmed || !supportsAntigravitySystemPromptAppend(capabilities)) {
    return undefined;
  }

  return {
    antigravity: {
      systemPrompt: {
        append: trimmed,
      },
    },
  };
}

function sessionReleasedDuringConstruction(appThreadId: string): Error {
  return new Error(
    `ACP session for thread "${appThreadId}" was released during construction`,
  );
}

async function startAgentSessionWhilePending(
  request: AcpSessionStartRequest,
  pending: PendingSessionStart,
): Promise<AcpThreadSession> {
  const params = request.params;
  const appThreadId = params.threadId;

  // SAFETY: Check before approval writes, model CLI calls and replacing an existing session.
  await checkAcpLaunch(
    params.agent.command,
    params.dialectId,
    params.providerId,
  );

  const existing = sessionsByOmnyoThreadId.get(appThreadId);

  if (existing) {
    await stopSession(existing);
  }

  if (pending.stopRequested) {
    throw sessionReleasedDuringConstruction(appThreadId);
  }

  const dialect = resolveAcpDialect({
    ...(params.dialectId === undefined ? {} : { dialectId: params.dialectId }),
    command: params.agent.command,
  });

  const translator = createAcpDeltaTranslator({
    cwd: params.cwd,
    dialect,
  });

  translator.configureInjectedTools(
    (params.dynamicTools ?? []).map((tool) => ({
      name: tool.name,
      ...(tool.presentation === undefined
        ? {}
        : { presentation: tool.presentation }),
    })),
  );

  const deferredEmits: {
    method: string;
    params: Record<string, unknown>;
    sessionId: string | undefined;
    rawUpdate: unknown;
  }[] = [];

  const emitStartNotification: AcpDeferredStartEmitter = (
    method,
    notificationParams,
    sessionId,
    rawUpdate,
  ) => {
    deferredEmits.push({
      method,
      params: notificationParams,
      sessionId,
      rawUpdate,
    });
  };

  const [launch, approvalWarning] = await Promise.all([
    resolveAgentLaunchArgs(params),
    ensureAntigravityApprovals(antigravityAutoTools(params)),
  ]);

  if (pending.stopRequested) {
    throw sessionReleasedDuringConstruction(appThreadId);
  }

  for (const summary of [launch.warning, approvalWarning]) {
    if (summary)
      emitStartNotification(ACP_WARNING_METHOD, {
        threadId: appThreadId,
        summary,
      });
  }

  const agentLabel = [params.agent.command, ...params.agent.args].join(" ");
  let session: AcpThreadSession;

  const childEnv = buildAcpAgentChildEnv({
    appThreadId,
    envVars: params.envVars,
    trustedOverrides: dialectLaunchEnv(dialect.id, params.permissionMode),
  });

  const connection = createAcpAgentConnection({
    command: params.agent.command,
    args: launch.args,
    cwd: params.cwd,
    env: childEnv,
    recordThreadId: appThreadId,
    requestMethods: [
      ...ACP_CORE_CLIENT_REQUEST_METHODS,
      ...(dialect.clientRequestMethods ?? []),
    ],
    onResponse: (method, result) => noteAgentResponse(session, method, result),
    onNotification: (method, notificationParams) =>
      handleAgentNotification(session, method, notificationParams),
    onRequest: (method, requestParams, responder) =>
      handleAgentRequest(session, method, requestParams, responder),
    onExit: (info) => {
      const wasCurrent = sessionsByOmnyoThreadId.get(appThreadId) === session;

      cancelPendingPermissions(session);

      if (!wasCurrent || session.stopping || session.providerThreadId === "") {
        removeSession(session);

        return;
      }

      if (session.rebuildBeforeNextPrompt === "individual-quota") return;

      void releaseCursorMcpApproval(session);
      emitSessionError(
        session,
        `ACP agent "${agentLabel}" exited unexpectedly` +
          `${info.code !== null ? ` (code ${info.code})` : ""}` +
          `${info.stderrTail ? `: ${info.stderrTail}` : ""}`,
      );
      setActivePromptKind(session, null);
    },
  });

  session = {
    appThreadId: appThreadId,
    construction: params,
    nativeConfig: { configOptions: undefined, models: undefined },
    providerThreadId: "",
    cwd: params.cwd,
    dialect,
    translator,
    connection,
    model: createAcpSessionModel({ generation: 1 }),
    detachedExecutions: new Map(),
    promptWorkOpen: false,
    agentTurnQuietTimer: undefined,
    agentUpdateCount: 0,
    turnOutputCount: 0,
    publishedThreadState: new Map(),
    capabilities: undefined,
    supportsImageInput: false,
    supportsLoadSession: false,
    policy: {
      permissionMode: params.permissionMode,
      ...(params.promptMode !== undefined
        ? { promptMode: params.promptMode }
        : {}),
      workspaceWriteRoots: params.workspaceWriteRoots,
    },
    pendingInstructions: params.instructions,
    catalogRevision: params.catalogRevision,
    lastInjectedCatalogRevision: undefined,
    activePromptKind: null,
    compactionAgentMessage: "",
    compactionUpdateOutcome: undefined,
    openAgentCompactionIds: new Set(),
    finishedAgentCompactionIds: new Set(),
    openExtensionCompactionIds: new Map(),
    awaitingLateCompactionReport: false,
    queuedInputs: [],
    promptRequestPending: false,
    cancelRequested: false,
    rebuildBeforeNextPrompt: null,
    loading: false,
    loadingSessionId: undefined,
    pendingLoadUsageUpdate: undefined,
    grokContextWindowSize: undefined,
    stopping: false,
    turnSettled: undefined,
    pendingPermissions: new Set(),
    pendingElicitations: new Set(),
    pendingToolCalls: new Set(),
    cursorMcpApproval: undefined,
    deferStartEmit: emitStartNotification,
    awaitingFirstPrompt: true,
  };
  sessionsByOmnyoThreadId.set(appThreadId, session);

  try {
    const capabilities = await requestAcpInitialize(connection, {
      parameterizedModelPicker: params.parameterizedModelPicker,
      fsAccess: true,
      fsWriteAccess: dialect.id !== "antigravity",
      elicitation: true,
    });

    session.capabilities = capabilities;
    assertSupportedAcpAgentVersion(dialect.id, capabilities);
    await authenticateAcpAgent({
      dialectId: dialect.id,
      connection,
      env: childEnv,
      capabilities,
    });

    const sessionSetupMeta = buildSessionSetupMeta(
      params.instructions,
      capabilities,
    );

    if (sessionSetupMeta !== undefined) {
      session.pendingInstructions = undefined;

      if (params.catalogRevision !== undefined) {
        session.lastInjectedCatalogRevision = params.catalogRevision;
      }
    }

    session.supportsImageInput = capabilities.prompt.image;
    const supportsLoadSession = capabilities.session.load;
    const supportsFork = capabilities.session.fork;

    if (request.kind === "fork" && !supportsFork) {
      throw new Error(
        `ACP agent "${agentLabel}" does not advertise session/fork support.`,
      );
    }

    session.supportsLoadSession =
      supportsLoadSession || capabilities.session.resume;

    const { mcpServers, bridgeServer } = await buildSessionMcpServers({
      params,
      env: childEnv,
      capabilities,
      dialect,
      warn: (summary) =>
        emitStartNotification(ACP_WARNING_METHOD, {
          threadId: appThreadId,
          summary,
        }),
    });

    if (bridgeServer && "command" in bridgeServer) {
      session.cursorMcpApproval = await approveCursorSessionMcpServer({
        agentCommand: params.agent.command,
        config: bridgeServer,
        cwd: params.cwd,
        env: childEnv,
      });

      if (session.cursorMcpApproval?.installedByOmnyo) {
        process.stderr.write(
          `acp bridge: installed Cursor session MCP approval for thread "${appThreadId}"\n`,
        );
      }
    }

    let sessionId: string | undefined;
    let loadedConfigOptions: readonly AcpConfigOption[] | undefined;
    let loadedModels: AcpSessionModels | undefined;
    let createdFreshSession = false;

    if (request.kind === "fork") {
      const forkedSession = await connection.request({
        method: "session/fork",
        params: {
          sessionId: request.sourceProviderThreadId,
          cwd: params.cwd,
          mcpServers,
          ...(sessionSetupMeta === undefined
            ? {}
            : { _meta: sessionSetupMeta }),
        },
        resultSchema: acpSessionForkResultSchema,
        timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
      });

      if (
        forkedSession.sessionId === request.sourceProviderThreadId ||
        getSessionByProviderThreadId(forkedSession.sessionId) !== undefined
      ) {
        throw new Error(
          `ACP agent "${agentLabel}" returned an active session ID for session/fork.`,
        );
      }

      sessionId = forkedSession.sessionId;
      loadedConfigOptions = forkedSession.configOptions;
      loadedModels = forkedSession.models;
      rememberGrokContextWindow(session, forkedSession.models);
    } else if (
      request.kind === "resume" &&
      (capabilities.session.resume || supportsLoadSession)
    ) {
      const restoreMethod = capabilities.session.resume
        ? "session/resume"
        : "session/load";

      session.loading = true;
      session.loadingSessionId = request.resumeProviderThreadId;
      session.pendingLoadUsageUpdate = undefined;
      session.model.beginReplay();

      try {
        const restoreSession = (method: "session/resume" | "session/load") =>
          connection.request({
            method,
            params: {
              sessionId: request.resumeProviderThreadId,
              cwd: params.cwd,
              mcpServers,
              ...(sessionSetupMeta === undefined
                ? {}
                : { _meta: sessionSetupMeta }),
            },
            resultSchema: z.union([acpConfigStateResultSchema, z.null()]),
            timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
          });

        const configState = await restoreSession(restoreMethod).catch(
          (error: unknown) => {
            if (
              restoreMethod === "session/resume" &&
              supportsLoadSession &&
              error instanceof AcpAgentResponseError &&
              error.code === BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND
            ) {
              return restoreSession("session/load");
            }

            throw error;
          },
        );

        loadedConfigOptions = configState?.configOptions;
        loadedModels = configState?.models;
        rememberGrokContextWindow(session, configState?.models);
        sessionId = request.resumeProviderThreadId;
      } catch (error) {
        if (request.requireRestore || isAcpAuthRequiredResponse(error)) {
          throw error;
        }

        sessionId = undefined;
        session.loading = false;
        session.loadingSessionId = undefined;
        session.pendingLoadUsageUpdate = undefined;
      } finally {
        session.model.endReplay();
      }
    }

    if (sessionId === undefined) {
      if (request.kind === "resume" && request.requireRestore) {
        throw new Error(
          `${agentLabel} cannot restore the previous conversation.`,
        );
      }

      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;

      const newSession = await connection.request({
        method: "session/new",
        params: {
          cwd: params.cwd,
          mcpServers,
          ...(sessionSetupMeta === undefined
            ? {}
            : { _meta: sessionSetupMeta }),
        },
        resultSchema: acpSessionNewResultSchema,
        timeoutMs: ACP_SESSION_SETUP_TIMEOUT_MS,
      });

      sessionId = newSession.sessionId;
      createdFreshSession = true;
      rememberGrokContextWindow(session, newSession.models);
      session.nativeConfig = {
        configOptions: newSession.configOptions,
        models: newSession.models,
      };

      await selectAcpNativeModel({
        session,
        sessionId,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      await syncAntigravityNativeMode({
        session,
        sessionId,
        permissionMode: params.permissionMode,
        promptMode: params.promptMode,
        emitForSession,
        publishSessionStateEvents,
      });

      if (request.kind === "resume") {
        emitStartNotification(ACP_WARNING_METHOD, {
          threadId: appThreadId,
          summary: `${agentLabel} could not restore the previous session; continuing in a fresh session without in-agent history.`,
        });
      }
    } else {
      session.nativeConfig = {
        configOptions: loadedConfigOptions,
        models: loadedModels,
      };

      if (
        params.catalogRevision === undefined ||
        sessionSetupMeta !== undefined ||
        session.lastInjectedCatalogRevision === params.catalogRevision
      ) {
        session.pendingInstructions = undefined;
      }

      await selectAcpNativeModel({
        session,
        sessionId,
        modelSelection: params.modelSelection,
        nativeReasoning: params.nativeReasoning,
      });
      await syncAntigravityNativeMode({
        session,
        sessionId,
        permissionMode: params.permissionMode,
        promptMode: params.promptMode,
        emitForSession,
        publishSessionStateEvents,
      });

      const loadUsageUpdate = session.pendingLoadUsageUpdate;
      session.loading = false;
      session.loadingSessionId = undefined;
      session.pendingLoadUsageUpdate = undefined;

      if (loadUsageUpdate) {
        emitStartNotification(ACP_UPDATE_METHOD, {
          threadId: session.appThreadId,
          update: loadUsageUpdate,
        });
      }
    }

    if (session.stopping) {
      throw sessionReleasedDuringConstruction(appThreadId);
    }

    session.providerThreadId = sessionId;
    omnyoThreadIdByProviderThreadId.set(sessionId, appThreadId);
    sendNotification(BRIDGE_NOTIFICATION_METHODS.threadIdentity, {
      threadId: appThreadId,
      providerThreadId: sessionId,
      sessionRestorable: session.supportsLoadSession,
    });
    sendThreadDeltas(appThreadId, [{ kind: "session.reset" }]);
    publishSessionSnapshot(session);

    if (createdFreshSession) {
      emitGrokContextWindow(session, 0);
    }

    session.deferStartEmit = undefined;

    for (const deferred of deferredEmits) {
      if (
        deferred.sessionId !== undefined &&
        deferred.sessionId !== sessionId
      ) {
        continue;
      }

      if (deferred.method === ACP_UPDATE_METHOD) {
        emitSessionUpdate(
          session,
          deferred.params["update"],
          deferred.rawUpdate ?? deferred.params["update"],
        );
      } else {
        emitForSession(session, deferred.method, deferred.params);
      }
    }

    deferredEmits.length = 0;

    return session;
  } catch (error) {
    session.stopping = true;
    session.deferStartEmit = undefined;
    await connection.kill();
    removeSession(session);
    await releaseCursorMcpApproval(session);
    throw withAcpSignInGuidance(error, {
      command: params.agent.command,
      args: params.agent.args,
      capabilities: session.capabilities,
    });
  }
}

async function stopSession(
  session: AcpThreadSession,
  options?: { cancelTimeoutMs?: number },
): Promise<void> {
  if (session.stopping) {
    return;
  }

  const cancelTimeoutMs =
    options?.cancelTimeoutMs ?? THREAD_STOP_CANCEL_TIMEOUT_MS;

  session.stopping = true;
  dropQueuedTurnInputs(
    session,
    "ACP session stopped before the steer was sent",
  );
  cancelPendingPermissions(session);

  if (
    session.activePromptKind !== null &&
    session.activePromptKind !== "starting" &&
    !session.connection.exited
  ) {
    session.connection.notify("session/cancel", {
      sessionId: session.providerThreadId,
    });

    if (session.turnSettled) {
      await Promise.race([
        session.turnSettled,
        new Promise<void>((resolveTimeout) =>
          setTimeout(resolveTimeout, cancelTimeoutMs),
        ),
      ]);
    }
  }

  settleInterruptedPrompt(session);

  await session.connection.kill();
  removeSession(session);
  await releaseCursorMcpApproval(session);
}

function settleInterruptedPrompt(session: AcpThreadSession): void {
  switch (session.activePromptKind) {
    case "turn":
      finishTurn(session, "cancelled");

      return;
    case "agent":
      finishAgentTurn(session, "cancelled");

      return;
    case "compaction":
      finishCompaction(session, { status: "interrupted" });

      return;
    case "starting":
      session.activePromptKind = null;

      return;
    case null:
      return;
  }
}

function setActivePromptKind(
  session: AcpThreadSession,
  kind: AcpThreadSession["activePromptKind"],
): void {
  session.activePromptKind = kind;

  if (kind === "turn" || kind === "compaction") {
    clearAgentTurnQuietTimer(session);

    if (!session.promptWorkOpen) {
      session.promptWorkOpen = true;
      session.model.promptSubmitted();
    }

    return;
  }

  if (kind === null) {
    clearAgentTurnQuietTimer(session);

    if (session.promptWorkOpen) {
      session.promptWorkOpen = false;
      session.model.promptSettled({ stopReason: "end_turn" });
    }

    session.model.agentWorkSettled("end_turn");
    session.model.closeUnfinishedToolCalls("cancelled");
  }
}

function clearAgentTurnQuietTimer(session: AcpThreadSession): void {
  if (session.agentTurnQuietTimer !== undefined) {
    clearTimeout(session.agentTurnQuietTimer);
    session.agentTurnQuietTimer = undefined;
  }
}

function agentTurnHasOpenWork(session: AcpThreadSession): boolean {
  return (
    session.pendingPermissions.size > 0 ||
    session.pendingElicitations.size > 0 ||
    session.openAgentCompactionIds.size > 0 ||
    session.model.hasUnfinishedToolCalls()
  );
}

function armAgentTurnQuietTimer(session: AcpThreadSession): void {
  clearAgentTurnQuietTimer(session);

  const timer = setTimeout(() => {
    if (session.agentTurnQuietTimer !== timer) {
      return;
    }

    session.agentTurnQuietTimer = undefined;

    if (session.activePromptKind !== "agent" || session.stopping) {
      return;
    }

    if (agentTurnHasOpenWork(session)) {
      armAgentTurnQuietTimer(session);

      return;
    }

    finishAgentTurn(session, "end_turn");
  }, AGENT_TURN_QUIET_MS);

  timer.unref?.();
  session.agentTurnQuietTimer = timer;
}

function openAgentTurn(session: AcpThreadSession): void {
  session.awaitingFirstPrompt = false;
  setActivePromptKind(session, "agent");
  emitForSession(session, ACP_TURN_STARTED_METHOD, {
    threadId: session.appThreadId,
  });
  armAgentTurnQuietTimer(session);
}

function finishAgentTurn(
  session: AcpThreadSession,
  stopReason: "end_turn" | "cancelled",
): void {
  if (session.activePromptKind !== "agent") {
    return;
  }

  for (const controller of session.pendingToolCalls) controller.abort();
  setActivePromptKind(session, null);
  emitForSession(session, ACP_TURN_COMPLETED_METHOD, {
    threadId: session.appThreadId,
    stopReason,
  });
}

function startsAgentWork(events: readonly AcpSessionEvent[]): boolean {
  return events.some(
    (event) =>
      event.type === "work" &&
      event.work.state !== "idle" &&
      event.work.initiator === "agent",
  );
}

function publishThreadState(
  session: AcpThreadSession,
  kind: ExtensionKind,
  payload: JsonValue,
  isEmpty: boolean,
): void {
  if (session.providerThreadId === "" || session.stopping) {
    return;
  }

  const serialized = JSON.stringify(payload);
  const published = session.publishedThreadState.get(kind);

  if (published === serialized || (published === undefined && isEmpty)) {
    return;
  }

  session.publishedThreadState.set(kind, serialized);
  sendThreadDeltas(session.appThreadId, [
    { kind: "extension.state", extensionKind: kind, payload },
  ]);
}

async function applySessionOptionSelections(
  session: AcpThreadSession,
  selections: SessionOptionSelections,
): Promise<void> {
  const excludeMode = session.dialect.id === "antigravity";

  for (const [selectedOptionId, value] of Object.entries(selections)) {
    const optionId = canonicalAcpConfigOptionIdV1(selectedOptionId);

    const option = session.model
      .snapshot()
      .configOptions.find((candidate) => candidate.id === optionId);

    if (
      option === undefined ||
      !isUserSelectableSessionOption(option, { excludeMode }) ||
      option.currentValue === value
    ) {
      continue;
    }

    const offered =
      option.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string" &&
          option.values.some((candidate) => candidate.value === value);

    if (!offered) {
      continue;
    }

    let result: unknown;

    try {
      if (option.setMethod === "session/set_mode") {
        await session.connection.request({
          method: "session/set_mode",
          params: { sessionId: session.providerThreadId, modeId: value },
          resultSchema: z.unknown(),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
      } else {
        result = await session.connection.request({
          method: "session/set_config_option",
          params: {
            sessionId: session.providerThreadId,
            configId: option.id,
            ...(option.type === "boolean" ? { type: "boolean" } : {}),
            value,
          },
          resultSchema: z.unknown(),
          timeoutMs: ACP_SESSION_CONFIG_TIMEOUT_MS,
        });
      }
    } catch (error) {
      if (isLostSessionError(error)) {
        scheduleRebuildIfSessionLost(session, error);
        throw error;
      }

      emitForSession(session, ACP_WARNING_METHOD, {
        threadId: session.appThreadId,
        summary: `The agent did not apply ${option.name.trim() === "" ? option.id : option.name}`,
        details: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (!isJsonObject(result) || !("configOptions" in result)) {
      publishSessionStateEvents(
        session,
        session.model.applyConfigOptionValue(optionId, value),
      );
    }
  }
}

function publishSessionSnapshot(session: AcpThreadSession): void {
  const snapshot = session.model.snapshot();
  const commands = toThreadProviderCommandsState(snapshot.commands);
  publishThreadState(
    session,
    THREAD_PROVIDER_COMMANDS_STATE_KIND,
    commands,
    commands.commands.length === 0,
  );
  const excludeMode = session.dialect.id === "antigravity";

  const options = toThreadSessionOptionsState(snapshot.configOptions, {
    excludeMode,
  });

  publishThreadState(
    session,
    THREAD_SESSION_OPTIONS_STATE_KIND,
    options,
    options.options.length === 0,
  );
}

function publishSessionStateEvents(
  session: AcpThreadSession,
  events: readonly AcpSessionEvent[],
): void {
  if (
    events.some(
      (event) => event.type === "commands" || event.type === "configOptions",
    )
  ) {
    publishSessionSnapshot(session);
  }
}

function noteAgentResponse(
  session: AcpThreadSession,
  method: string,
  result: unknown,
): void {
  if (!isJsonObject(result)) {
    return;
  }

  switch (method) {
    case "session/new":
    case "session/load":
    case "session/resume":
    case "session/fork":
      publishSessionStateEvents(
        session,
        session.model.applySessionSetup(result),
      );

      return;
    case "session/set_config_option":
    case "session/set_model":
      if ("configOptions" in result) {
        publishSessionStateEvents(
          session,
          session.model.applyConfigOptions(result["configOptions"]),
        );
      }

      return;
  }
}

function emitSessionUpdate(
  session: AcpThreadSession,
  update: unknown,
  rawUpdate: unknown,
): void {
  const updateKind = isJsonObject(update) ? update["sessionUpdate"] : undefined;
  const turnOutput = isTurnOutputUpdate(update);

  if (
    turnOutput &&
    session.awaitingFirstPrompt &&
    session.activePromptKind === null
  ) {
    return;
  }

  const detached = consumeDetachedUpdate(session.detachedExecutions, rawUpdate);

  if (detached === "failed") {
    sendThreadDeltas(session.appThreadId, [
      {
        kind: "provider.warning",
        summary: "A background command failed after launch",
      },
    ]);
  }

  if (detached !== "foreground") return;

  const events = session.model.applySessionUpdate(rawUpdate);
  publishSessionStateEvents(session, events);
  session.agentUpdateCount += 1;

  if (
    updateKind === "user_message_chunk" &&
    (session.activePromptKind === "turn" ||
      session.activePromptKind === "compaction")
  ) {
    return;
  }

  if (turnOutput) {
    session.turnOutputCount += 1;
  }

  if (session.activePromptKind === null && startsAgentWork(events)) {
    openAgentTurn(session);
  } else if (session.activePromptKind === "agent") {
    armAgentTurnQuietTimer(session);
  }

  emitForSession(session, ACP_UPDATE_METHOD, {
    threadId: session.appThreadId,
    update,
  });
}

async function releaseSession(session: AcpThreadSession): Promise<void> {
  if (session.stopping) {
    return;
  }

  session.stopping = true;
  clearAgentTurnQuietTimer(session);
  dropQueuedTurnInputs(
    session,
    "ACP session released before the steer was sent",
  );
  cancelPendingPermissions(session);
  await session.connection.kill();
  removeSession(session);
  await releaseCursorMcpApproval(session);
}

function requestSteerCancel(session: AcpThreadSession): void {
  if (
    session.stopping ||
    session.cancelRequested ||
    !session.promptRequestPending ||
    session.connection.exited
  ) {
    return;
  }

  session.cancelRequested = true;

  cancelPendingPermissions(session);
  session.connection.notify("session/cancel", {
    sessionId: session.providerThreadId,
  });
}

function acceptTurnInput(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): void {
  sendThreadDeltas(session.appThreadId, [
    { kind: "input.accepted", clientRequestId: pending.clientRequestId },
  ]);
  const requestId = takeTurnInputRequestId(pending);

  if (requestId !== null) {
    sendResult(requestId, { threadId: session.appThreadId });
  }
}

function dropTurnInput(pending: AcpPendingTurnInput, reason: string): void {
  const requestId = takeTurnInputRequestId(pending);

  if (requestId !== null) {
    sendError(requestId, -32000, reason);
  }
}

function takeTurnInputRequestId(
  pending: AcpPendingTurnInput,
): AcpBridgeRequestId | null {
  const requestId = pending.requestId;
  pending.requestId = null;

  return requestId;
}

function dropQueuedTurnInputs(session: AcpThreadSession, reason: string): void {
  for (const pending of session.queuedInputs.splice(0)) {
    dropTurnInput(pending, reason);
  }
}

function finishTurn(
  session: AcpThreadSession,
  stopReason: z.infer<typeof acpStopReasonSchema>,
): void {
  if (session.activePromptKind !== "turn") {
    return;
  }

  for (const controller of session.pendingToolCalls) controller.abort();
  setActivePromptKind(session, null);
  dropQueuedTurnInputs(session, "ACP turn ended before the steer was sent");
  session.promptRequestPending = false;
  session.cancelRequested = false;
  emitForSession(session, ACP_TURN_COMPLETED_METHOD, {
    threadId: session.appThreadId,
    stopReason,
  });
}

function isSessionBusyError(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    error.code === ACP_SESSION_BUSY_ERROR_CODE &&
    isJsonObject(error.data) &&
    error.data["reason"] === "session_busy"
  );
}

async function waitForAgentQuiet(
  session: AcpThreadSession,
  retryAttempt = 1,
): Promise<boolean> {
  let delayMs = Math.min(
    SESSION_BUSY_INITIAL_WAIT_MS * 2 ** Math.max(0, retryAttempt - 1),
    SESSION_BUSY_MAX_DELAY_MS,
  );

  let elapsedMs = 0;

  while (elapsedMs < SESSION_BUSY_MAX_TOTAL_WAIT_MS) {
    const waitMs = Math.min(
      delayMs,
      SESSION_BUSY_MAX_TOTAL_WAIT_MS - elapsedMs,
    );

    const updatesBefore = session.agentUpdateCount;
    await new Promise<void>((resolveWait) => {
      const timer = setTimeout(resolveWait, waitMs);
      timer.unref?.();
    });
    elapsedMs += waitMs;

    if (
      session.stopping ||
      session.connection.exited ||
      session.cancelRequested
    ) {
      return false;
    }

    if (
      session.agentUpdateCount === updatesBefore &&
      !session.model.hasUnfinishedToolCalls()
    ) {
      return true;
    }

    delayMs = Math.min(delayMs * 2, SESSION_BUSY_MAX_DELAY_MS);
  }

  return false;
}

const TURN_OUTPUT_UPDATE_KINDS = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "compaction_update",
]);

function isTurnOutputUpdate(update: unknown): boolean {
  const kind = isJsonObject(update) ? update["sessionUpdate"] : undefined;

  return typeof kind === "string" && TURN_OUTPUT_UPDATE_KINDS.has(kind);
}

function runTurn(
  session: AcpThreadSession,
  firstInput: AcpPendingTurnInput,
  turnAlreadyOpen = false,
): void {
  setActivePromptKind(session, "turn");
  session.awaitingLateCompactionReport = false;

  if (!turnAlreadyOpen) {
    emitForSession(session, ACP_TURN_STARTED_METHOD, {
      threadId: session.appThreadId,
    });
  }

  session.awaitingFirstPrompt = false;
  const outputBeforeTurn = session.turnOutputCount;

  session.turnSettled = (async () => {
    let pending = firstInput;

    for (;;) {
      if (session.stopping) {
        dropTurnInput(pending, "ACP session is stopping");
        finishTurn(session, "cancelled");

        return;
      }

      let stopReason: z.infer<typeof acpStopReasonSchema>;
      session.cancelRequested = false;

      try {
        const previousSession = session;

        const reconciled = reconcileExecutionSettings(
          session,
          pending.options,
          pending.preserveActiveEnv,
        );

        session = reconciled instanceof Promise ? await reconciled : reconciled;

        if (session.stopping) {
          dropTurnInput(pending, "ACP session is stopping");
          finishTurn(session, "cancelled");

          return;
        }

        setActivePromptKind(session, "turn");
        session.turnSettled = previousSession.turnSettled;

        if (session !== previousSession) {
          emitForSession(session, ACP_TURN_STARTED_METHOD, {
            threadId: session.appThreadId,
          });
          session.awaitingFirstPrompt = false;
        }

        const prompt = await buildPromptContentBlocks(session, pending.input);
        let inputAccepted = false;
        let busyRetries = 0;

        for (;;) {
          session.promptRequestPending = true;

          const promptResult = session.connection.request({
            method: "session/prompt",
            params: { sessionId: session.providerThreadId, prompt },
            resultSchema: acpPromptResultSchema,
          });

          if (!inputAccepted) {
            inputAccepted = true;
            acceptTurnInput(session, pending);
          }

          if (session.queuedInputs.length > 0) {
            requestSteerCancel(session);
          }

          try {
            const result = await promptResult;
            stopReason = result.stopReason;
            const grokUsage = grokContextUsageFromPromptResult(result);

            if (grokUsage !== undefined) {
              emitGrokContextWindow(session, grokUsage.used);
            }

            break;
          } catch (error) {
            if (
              !isSessionBusyError(error) ||
              busyRetries >= SESSION_BUSY_MAX_RETRIES ||
              session.stopping ||
              session.cancelRequested
            ) {
              throw error;
            }

            busyRetries += 1;
            session.promptRequestPending = false;

            if (!(await waitForAgentQuiet(session, busyRetries))) {
              throw error;
            }
          }
        }
      } catch (error) {
        session.rebuildBeforeNextPrompt = session.cancelRequested
          ? "cancel-error"
          : null;
        scheduleRebuildIfSessionLost(session, error);
        session.promptRequestPending = false;
        dropTurnInput(pending, "ACP turn failed before the prompt was sent");
        dropQueuedTurnInputs(
          session,
          "ACP turn failed before the steer was sent",
        );
        session.cancelRequested = false;

        if (!session.stopping) {
          const message =
            error instanceof Error ? error.message : String(error);

          if (!session.connection.exited) {
            emitSessionError(session, message);
          } else if (session.activePromptKind === "turn") {
            emitForSession(session, "error", {
              threadId: session.appThreadId,
              message,
            });
          }
        }

        setActivePromptKind(session, null);

        return;
      }

      session.promptRequestPending = false;

      if (!session.stopping) {
        const next = session.queuedInputs.shift();

        if (next) {
          pending = next;
          continue;
        }
      }

      if (
        stopReason === "end_turn" &&
        !session.stopping &&
        session.turnOutputCount === outputBeforeTurn
      ) {
        emitForSession(session, ACP_WARNING_METHOD, {
          threadId: session.appThreadId,
          summary: "The agent ended the turn without replying",
          details:
            "The agent reported no error and sent nothing back. If this keeps happening, check that the agent runs and is signed in on the machine that hosts the thread.",
        });
      }

      if (
        stopReason === "end_turn" &&
        !session.stopping &&
        !session.cancelRequested &&
        session.dialect.id === "antigravity" &&
        session.model.hasUnfinishedToolCalls("execute")
      ) {
        const trailingText = session.model.currentAgentText(2048);

        const isAntigravityTerminalError =
          trailingText !== undefined &&
          (isAntigravityCapacityBanner(trailingText) ||
            classifyAntigravityErrorText(trailingText, Date.now(), {
              requireWarningPrefix: true,
            }) !== undefined);

        if (!isAntigravityTerminalError) {
          if (
            session.pendingPermissions.size === 0 &&
            session.pendingElicitations.size === 0
          ) {
            for (const id of session.model.detachUnfinishedToolCalls(
              shouldDetachExecution,
            )) {
              session.detachedExecutions.set(id, "running");
            }
          }

          if (!agentTurnHasOpenWork(session)) {
            finishTurn(session, stopReason);

            return;
          }

          session.promptWorkOpen = false;
          session.model.promptSettled({ stopReason });
          setActivePromptKind(session, "agent");
          armAgentTurnQuietTimer(session);

          return;
        }
      }

      finishTurn(session, stopReason);

      return;
    }
  })();
}

function reconcileExecutionSettings(
  session: AcpThreadSession,
  options: BridgeExecutionOptions,
  preserveActiveEnv = false,
): AcpThreadSession | Promise<AcpThreadSession> {
  if (
    options.permissionMode === "auto" &&
    session.dialect.id !== "antigravity"
  ) {
    throw new Error('ACP does not support permission mode "auto".');
  }

  const launchSpec = decodeLaunchSpec(options.providerOptions);

  const envVars =
    !preserveActiveEnv && Object.keys(options.envVars ?? {}).length > 0
      ? {
          ...(launchSpec?.env ?? {}),
          ...options.envVars,
        }
      : session.construction.envVars;

  const workspaceWriteRoots =
    options.providerOptions?.additionalWorkspaceWriteRoots !== undefined
      ? [
          session.cwd,
          ...decodeAdditionalWorkspaceWriteRoots(options.providerOptions),
        ]
      : session.policy.workspaceWriteRoots;

  const modelParams =
    launchSpec === null
      ? session.construction
      : buildAcpModelSelectionParams(
          launchSpec,
          options,
          decodeAcpModelPickerOptions(options.providerOptions)
            .parameterizedModelPicker,
          decodeDialectId(options.providerOptions),
        );

  const mergedSessionOptions = {
    ...session.construction.sessionOptions,
    ...options.sessionOptions,
  };

  const { promptMode: _previousPromptMode, ...baseConstruction } =
    session.construction;

  const construction: AcpSessionParams = {
    ...baseConstruction,
    modelSelection: modelParams.modelSelection,
    launchReasoningLevel: modelParams.launchReasoningLevel,
    ...(Object.keys(mergedSessionOptions).length > 0
      ? { sessionOptions: mergedSessionOptions }
      : {}),
    envVars,
    permissionMode: options.permissionMode,
    ...(options.promptMode !== undefined
      ? { promptMode: options.promptMode }
      : {}),
    workspaceWriteRoots,
  };

  const launchArgsChanged =
    (antigravityAutoTools(construction).length > 0 &&
      antigravityAutoTools(session.construction).length === 0) ||
    !isDeepStrictEqual(
      permissionCliArgsForMode(
        session.construction.permissionCli,
        session.construction.permissionMode,
        session.construction.promptMode,
      ),
      permissionCliArgsForMode(
        construction.permissionCli,
        construction.permissionMode,
        construction.promptMode,
      ),
    ) ||
    !isDeepStrictEqual(
      dialectLaunchEnv(session.dialect.id, session.construction.permissionMode),
      dialectLaunchEnv(session.dialect.id, construction.permissionMode),
    ) ||
    !isDeepStrictEqual(
      launchModelSelection(session.construction),
      launchModelSelection(construction),
    );

  const restart =
    session.connection.exited ||
    session.rebuildBeforeNextPrompt !== null ||
    launchArgsChanged ||
    !isDeepStrictEqual(envVars ?? {}, session.construction.envVars ?? {});

  cancelPendingPermissions(session);
  session.policy = {
    permissionMode: options.permissionMode,
    ...(options.promptMode !== undefined
      ? { promptMode: options.promptMode }
      : {}),
    workspaceWriteRoots,
  };

  if (restart) {
    return rebuildAgentSession(session, construction);
  }

  const needsModelSync =
    !isDeepStrictEqual(
      construction.modelSelection,
      session.construction.modelSelection,
    ) ||
    acpNativeModelDrifted(session.nativeConfig, construction.modelSelection);

  const needsAntigravityModeSync = antigravityNativeModeDrifted(session, {
    permissionMode: construction.permissionMode,
    promptMode: construction.promptMode,
  });

  if (!needsModelSync && !needsAntigravityModeSync) {
    session.construction = construction;

    return session;
  }

  return applyNativeExecutionSelection(session, construction, needsModelSync);
}

function launchModelSelection(params: AcpSessionParams): {
  modelSelection: AcpSessionParams["modelSelection"];
  launchReasoningLevel: AcpSessionParams["launchReasoningLevel"];
} {
  return {
    modelSelection:
      params.modelSelection && "selectFlag" in params.modelSelection
        ? params.modelSelection
        : undefined,
    launchReasoningLevel: params.launchReasoningLevel,
  };
}

async function applyNativeExecutionSelection(
  session: AcpThreadSession,
  construction: AcpSessionParams,
  needsModelSync: boolean,
): Promise<AcpThreadSession> {
  if (needsModelSync) {
    await selectAcpNativeModel({
      session,
      sessionId: session.providerThreadId,
      modelSelection: construction.modelSelection,
      nativeReasoning: construction.nativeReasoning,
    });
  }

  await syncAntigravityNativeMode({
    session,
    sessionId: session.providerThreadId,
    permissionMode: construction.permissionMode,
    promptMode: construction.promptMode,
    emitForSession,
    publishSessionStateEvents,
  });

  session.construction = construction;

  return session;
}

async function rebuildAgentSession(
  session: AcpThreadSession,
  construction: AcpSessionParams,
): Promise<AcpThreadSession> {
  const previousProviderThreadId = session.providerThreadId;

  const requireRestore =
    session.rebuildBeforeNextPrompt === "antigravity-not-found";

  const reason = requireRestore
    ? "Antigravity returned a 404. Omnyo reconnected to the same conversation."
    : session.rebuildBeforeNextPrompt === "individual-quota"
      ? "Antigravity reached its individual quota. This chat reconnected using the current Antigravity sign-in."
      : session.connection.exited
        ? "The ACP agent exited unexpectedly; its session was rebuilt before continuing."
        : session.rebuildBeforeNextPrompt === "cancel-error"
          ? "The ACP agent failed during cancellation; its session was rebuilt before continuing."
          : session.rebuildBeforeNextPrompt === "lost-session"
            ? "The ACP agent lost its session; the session was rebuilt before continuing."
            : "Execution settings changed; the ACP session was rebuilt to apply them.";

  const queuedInputs = session.queuedInputs.splice(0);
  const continuingTurn = session.activePromptKind === "turn";
  finishTurn(session, "cancelled");
  let replacement: AcpThreadSession;

  try {
    replacement = await startAgentSession({
      kind: "resume",
      params: construction,
      resumeProviderThreadId: previousProviderThreadId,
      requireRestore,
    });
  } catch (error) {
    if (continuingTurn) {
      emitSessionError(
        session,
        error instanceof Error ? error.message : String(error),
      );
    }

    throw error;
  }

  replacement.queuedInputs.push(...queuedInputs);
  sendNotification(BRIDGE_NOTIFICATION_METHODS.sessionReplaced, {
    threadId: session.appThreadId,
    providerThreadId: replacement.providerThreadId,
    reason,
    contextLost: replacement.providerThreadId !== previousProviderThreadId,
  });

  return replacement;
}

function startCompaction(
  session: AcpThreadSession,
  pending: AcpPendingTurnInput,
): void {
  setActivePromptKind(session, "compaction");
  session.awaitingFirstPrompt = false;
  session.compactionAgentMessage = "";
  session.compactionUpdateOutcome = undefined;
  session.awaitingLateCompactionReport = true;
  emitForSession(session, ACP_COMPACTION_STARTED_METHOD, {
    threadId: session.appThreadId,
  });

  const finish = (outcome: Record<string, unknown>): void => {
    finishCompaction(session, outcome);
  };

  const promptResult = session.connection.request({
    method: "session/prompt",
    params: {
      sessionId: session.providerThreadId,
      prompt: [{ type: "text", text: "/compact" }],
    },
    resultSchema: acpPromptResultSchema,
  });

  acceptTurnInput(session, pending);

  session.turnSettled = promptResult
    .then((result) => {
      const grokUsage = grokContextUsageFromPromptResult(result);

      if (grokUsage !== undefined) {
        emitGrokContextWindow(session, grokUsage.used);
      }

      finish(
        result.stopReason === "end_turn"
          ? (session.compactionUpdateOutcome ??
              compactionOutcomeForEndTurn(
                session.dialect,
                session.compactionAgentMessage,
              ))
          : result.stopReason === "cancelled"
            ? { status: "interrupted" }
            : {
                status: "failed",
                error: `Agent stopped compaction: ${result.stopReason}`,
              },
      );
    })
    .catch((error: unknown) => {
      scheduleRebuildIfSessionLost(session, error);
      finish({
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

function finishCompaction(
  session: AcpThreadSession,
  outcome: Record<string, unknown>,
): void {
  if (session.activePromptKind !== "compaction") {
    return;
  }

  emitForSession(session, ACP_COMPACTION_COMPLETED_METHOD, {
    threadId: session.appThreadId,
    ...outcome,
  });
  setActivePromptKind(session, null);
  session.turnSettled = undefined;
}

function handleAgentRequest(
  session: AcpThreadSession,
  method: string,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  switch (method) {
    case "session/request_permission":
      handlePermissionRequest(session, params, responder);

      return;
    case "fs/read_text_file":
      void handleFsReadTextFile(params, responder);

      return;
    case "fs/write_text_file":
      void handleFsWriteTextFile({
        policy: session.policy,
        params,
        responder,
        emitFsWrite: (fsWriteParams) =>
          emitForSession(session, ACP_FS_WRITE_METHOD, {
            threadId: session.appThreadId,
            ...fsWriteParams,
          }),
      });

      return;
    case "elicitation/create":
      handleElicitationRequest(session, params, responder);

      return;
    default:
      handleDialectRequest(session, method, params, responder);
  }
}

function handleDialectRequest(
  session: AcpThreadSession,
  method: string,
  params: unknown,
  responder: AcpAgentRequestResponder,
): void {
  const outcome = session.dialect.handleClientRequest?.(method, params);

  if (outcome === undefined) {
    responder.error(-32601, `Unsupported ACP client method "${method}"`);

    return;
  }

  if (outcome.delegation !== undefined) {
    sendThreadDeltas(
      session.appThreadId,
      session.translator.noteDelegationReport(
        session.appThreadId,
        outcome.delegation,
      ),
    );
  }

  responder.result(outcome.result);
}

function handleAgentNotification(
  session: AcpThreadSession,
  method: string,
  params: unknown,
): void {
  if (session.stopping) {
    return;
  }

  if (method === "session/update") {
    handleSessionUpdateNotification(session, params);

    return;
  }

  const extension = readAcpExtensionCompactionNotification(method, params);

  if (
    extension === undefined ||
    session.loading ||
    session.providerThreadId === "" ||
    extension.sessionId !== session.providerThreadId
  ) {
    return;
  }

  const update = compactionUpdateFromExtension(session, extension.compaction);
  applyLiveSessionUpdate(session, update, update);
}

function handleSessionUpdateNotification(
  session: AcpThreadSession,
  params: unknown,
): void {
  const parsed = acpSessionNotificationParamsSchema.safeParse(params);

  if (!parsed.success) {
    return;
  }

  const rawUpdate = isJsonObject(params) ? params["update"] : undefined;

  if (session.loading) {
    if (parsed.data.sessionId === session.loadingSessionId) {
      session.model.applySessionUpdate(rawUpdate);

      if (parsed.data.update.sessionUpdate === "usage_update") {
        const usageUpdate = acpUsageUpdateSchema.safeParse(parsed.data.update);

        if (
          usageUpdate.success &&
          readAcpParentToolUseId(parsed.data.update) === undefined
        ) {
          session.pendingLoadUsageUpdate = usageUpdate.data;
        }
      }
    }

    return;
  }

  if (session.providerThreadId === "") {
    session.deferStartEmit?.(
      ACP_UPDATE_METHOD,
      { threadId: session.appThreadId, update: parsed.data.update },
      parsed.data.sessionId,
      rawUpdate,
    );

    return;
  }

  if (parsed.data.sessionId !== session.providerThreadId) {
    return;
  }

  if (parsed.data.update.sessionUpdate === "config_option_update") {
    const configState = acpConfigStateResultSchema.safeParse(
      parsed.data.update,
    );

    if (configState.success && configState.data.configOptions) {
      session.nativeConfig = {
        ...session.nativeConfig,
        configOptions: configState.data.configOptions,
      };
    }
  }

  const metaCompaction = readAcpMetaCompaction(parsed.data.update);
  applyLiveSessionUpdate(
    session,
    metaCompaction === undefined
      ? parsed.data.update
      : compactionUpdateFromExtension(session, metaCompaction),
    rawUpdate,
  );
}

function compactionUpdateFromExtension(
  session: AcpThreadSession,
  compaction: AcpExtensionCompaction,
): AcpCompactionUpdate {
  const compactionId =
    compaction.compactionId ??
    session.openExtensionCompactionIds.get(compaction.extension) ??
    `${compaction.extension}:${randomUUID()}`;

  if (TERMINAL_COMPACTION_STATUSES.has(compaction.status)) {
    session.openExtensionCompactionIds.delete(compaction.extension);
  } else if (compaction.compactionId === undefined) {
    session.openExtensionCompactionIds.set(compaction.extension, compactionId);
  }

  return {
    sessionUpdate: "compaction_update",
    compactionId,
    status: compaction.status,
    ...(compaction.error === undefined ? {} : { error: compaction.error }),
  };
}

function applyLiveSessionUpdate(
  session: AcpThreadSession,
  update: AcpSessionUpdate | AcpCompactionUpdate,
  rawUpdate: unknown,
): void {
  const parsedCompaction = acpCompactionUpdateSchema.safeParse(update);

  if (session.activePromptKind === "compaction") {
    if (parsedCompaction.success) {
      session.awaitingLateCompactionReport = false;
      recordCompactionUpdateOutcome(session, parsedCompaction.data);

      return;
    }

    const chunk = acpAgentMessageChunkUpdateSchema.safeParse(update);

    if (chunk.success) {
      session.compactionAgentMessage +=
        extractAcpContentText(chunk.data.content) ?? "";
    }
  } else if (parsedCompaction.success) {
    if (session.awaitingLateCompactionReport) {
      if (TERMINAL_COMPACTION_STATUSES.has(parsedCompaction.data.status)) {
        session.awaitingLateCompactionReport = false;
      }

      return;
    }

    trackAgentCompaction(session, parsedCompaction.data);
  }

  emitSessionUpdate(session, update, rawUpdate);
}

type AcpCompactionUpdateOutcome =
  | { status: "failed"; error: string }
  | { status: "interrupted" };

const TERMINAL_COMPACTION_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
]);

function recordCompactionUpdateOutcome(
  session: AcpThreadSession,
  update: AcpCompactionUpdate,
): void {
  if (update.status === "failed") {
    session.compactionUpdateOutcome = {
      status: "failed",
      error: update.error || "The agent reported that compaction failed",
    };
  } else if (update.status === "cancelled") {
    session.compactionUpdateOutcome = { status: "interrupted" };
  }
}

function trackAgentCompaction(
  session: AcpThreadSession,
  update: AcpCompactionUpdate,
): void {
  if (session.awaitingFirstPrompt && session.activePromptKind === null) {
    return;
  }

  if (session.finishedAgentCompactionIds.has(update.compactionId)) {
    return;
  }

  if (TERMINAL_COMPACTION_STATUSES.has(update.status)) {
    session.finishedAgentCompactionIds.add(update.compactionId);
    session.openAgentCompactionIds.delete(update.compactionId);
  } else {
    session.openAgentCompactionIds.add(update.compactionId);
  }

  if (session.activePromptKind === null) {
    openAgentTurn(session);
  }
}

async function handleModelList(
  id: string | number,
  params: AcpModelListParams,
  dialectId: string | undefined,
): Promise<void> {
  const declaredOptions = (): Promise<ThreadSessionOption[]> =>
    params.optionsAgent
      ? loadDeclaredSessionOptions(
          params.optionsAgent,
          params.parameterizedModelPicker,
          dialectId,
        )
      : Promise.resolve([]);

  function withDeclaredOptions(
    models: readonly AvailableModel[],
    options: readonly ThreadSessionOption[],
  ): AvailableModel[] {
    if (options.length === 0) {
      return [...models];
    }

    return models.map((model) => {
      const existing = model.sessionOptions ?? [];
      const seen = new Set(existing.map((option) => option.id));

      const merged = [
        ...existing,
        ...options.filter((option) => !seen.has(option.id)),
      ];

      return { ...model, sessionOptions: merged };
    });
  }

  async function sendModels(
    models: readonly AvailableModel[],
    extraSelectedOnlyModels: readonly AvailableModel[] = [],
  ): Promise<void> {
    const declared = await declaredOptions();

    const split = splitPrimaryModels(
      withDeclaredOptions(
        applyConfiguredReasoningToModels(models, {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        }),
        declared,
      ),
      params.primaryModels,
    );

    const seenIds = new Set([
      ...split.models.map((model) => model.id),
      ...split.selectedOnlyModels.map((model) => model.id),
    ]);

    const extra = withDeclaredOptions(
      applyConfiguredReasoningToModels(
        extraSelectedOnlyModels.filter((model) => !seenIds.has(model.id)),
        {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        },
      ),
      declared,
    );

    sendResult(id, {
      models: split.models,
      selectedOnlyModels: [...split.selectedOnlyModels, ...extra],
    });
  }

  const catalog = params.listCommand
    ? await loadAgentModelCatalog(params.listCommand)
    : null;

  if (catalog) {
    await sendModels(
      params.parameterizedModelPicker && dialectId === "cursor"
        ? buildCursorParameterizedModelCatalog(catalog.models)
        : catalog.models,
    );

    return;
  }

  if (params.listCommand) {
    throw new Error(
      "ACP model list command failed to provide a model catalog.",
    );
  }

  const sessionDiscoveredModels = params.agent
    ? await loadSessionDiscoveredModels(
        params.agent,
        params.parameterizedModelPicker,
        params.selectedModel,
        dialectId,
      )
    : null;

  if (sessionDiscoveredModels) {
    await sendModels(
      sessionDiscoveredModels.models,
      sessionDiscoveredModels.selectedOnlyModels,
    );

    return;
  }

  sendResult(id, {
    models: withDeclaredOptions(
      [
        applyConfiguredReasoningToModel(ACP_DEFAULT_MODEL, {
          reasoningCli: params.reasoningCli,
          nativeReasoning: params.nativeReasoning,
        }),
      ],
      await declaredOptions(),
    ),
    selectedOnlyModels: [],
  });
}

function decodeLaunchSpec(
  providerOptions: Record<string, unknown> | undefined,
): AcpLaunchSpec | null {
  const launchSpec = acpLaunchSpecSchema.safeParse(
    providerOptions?.["acpLaunchSpec"],
  );

  return launchSpec.success ? launchSpec.data : null;
}

const acpProviderOptionsSchema = z
  .object({
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
    acpProviderId: z.string().optional(),
    acpDialect: z.string().min(1).optional(),
    parameterizedModelPicker: z.boolean().optional(),
    primaryModels: z.array(z.string().min(1)).optional(),
  })
  .passthrough();

interface AcpModelPickerOptions {
  parameterizedModelPicker: boolean;
  primaryModels?: string[];
}

function decodeAcpModelPickerOptions(
  providerOptions: Record<string, unknown> | undefined,
): AcpModelPickerOptions {
  const parsed = acpProviderOptionsSchema.parse(providerOptions ?? {});

  return {
    parameterizedModelPicker: parsed.parameterizedModelPicker === true,
    ...(parsed.primaryModels === undefined
      ? {}
      : { primaryModels: [...parsed.primaryModels] }),
  };
}

function decodeAdditionalWorkspaceWriteRoots(
  providerOptions: Record<string, unknown> | undefined,
): string[] {
  return (
    acpProviderOptionsSchema.parse(providerOptions ?? {})
      .additionalWorkspaceWriteRoots ?? []
  );
}

function decodeDialectId(
  providerOptions: Record<string, unknown> | undefined,
): string | undefined {
  return acpProviderOptionsSchema.parse(providerOptions ?? {}).acpDialect;
}

function maintenanceTarget({
  providerId,
  providerOptions,
}: {
  providerId: string;
  providerOptions?: Record<string, unknown>;
}): {
  providerId: string;
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId: string;
  env: NodeJS.ProcessEnv;
} {
  const launchSpec = decodeLaunchSpec(providerOptions);

  const dialect = resolveAcpDialect({
    dialectId: decodeDialectId(providerOptions),
    command: launchSpec?.command ?? "",
  });

  return {
    providerId,
    maintenance: dialect.maintenance,
    command: launchSpec?.command ?? null,
    dialectId: dialect.id,
    env: buildBridgeChildEnv({
      envVars: launchSpec?.env,
      blockProcessControl: true,
    }),
  };
}

async function handleRequest(
  request: AcpBridgeCommand & { id: string | number },
): Promise<void> {
  switch (request.method) {
    case "initialize":
      const result: InitializeResult = {
        ok: true,
        protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
        capabilities: {
          sessionRestore: false,
          threadArchive: false,
          threadRename: false,
          threadGoalClear: false,
          fork: "tip",
          approvalEnforcedBy: "runtime",
          grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
          steerMode: "queue",
          skills: { configure: true, reconfigure: true },
        },
      };

      sendResult(request.id, result);

      return;

    case "model/list": {
      const launch = decodeLaunchSpec(request.params.providerOptions);

      const { acpDialect: dialect, acpProviderId } =
        acpProviderOptionsSchema.parse(request.params.providerOptions ?? {});

      if (launch) await checkAcpLaunch(launch.command, dialect, acpProviderId);

      const modelPicker = decodeAcpModelPickerOptions(
        request.params.providerOptions,
      );

      await handleModelList(
        request.id,
        buildAcpModelListParams(launch, {
          ...modelPicker,
          selectedModel: request.params.selectedModel,
        }),
        dialect,
      );

      return;
    }

    case "provider/health":
      sendResult(
        request.id,
        await getAcpProviderHealth(maintenanceTarget(request.params)),
      );

      return;

    case "provider/usage":
      sendResult(
        request.id,
        await getAcpProviderUsage(maintenanceTarget(request.params)),
      );

      return;

    case "provider/installation/status":
      sendResult(
        request.id,
        await getAcpProviderInstallationStatus(
          maintenanceTarget(request.params),
        ),
      );

      return;

    case "provider/installation/run":
      sendResult(
        request.id,
        await getAcpProviderInstallationRun({
          ...maintenanceTarget(request.params),
          action: request.params.action,
        }),
      );

      return;

    case "thread/start":
    case "thread/resume":
    case "thread/fork": {
      if (
        request.method === "thread/fork" &&
        request.params.sourceProviderCheckpointId !== undefined
      ) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.FORK_CHECKPOINT_UNSUPPORTED,
          "ACP session/fork cannot fork at a checkpoint; only tip forks are supported",
        );

        return;
      }

      const params = request.params;
      const launchSpec = decodeLaunchSpec(params.options.providerOptions);

      if (launchSpec === null) {
        sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
          `Invalid params for "${request.method}": options.providerOptions.acpLaunchSpec is required by the ACP bridge`,
        );

        return;
      }

      const modelPicker = decodeAcpModelPickerOptions(
        params.options.providerOptions,
      );

      const options = acpProviderOptionsSchema.parse(
        params.options.providerOptions,
      );

      const sessionParams = buildAcpSessionParams({
        providerId: options.acpProviderId,
        additionalWorkspaceWriteRoots:
          options.additionalWorkspaceWriteRoots ?? [],
        dialectId: options.acpDialect,
        cwd: params.cwd,
        dynamicTools: params.dynamicTools,
        catalogRevision: params.catalogRevision,
        options: {
          ...params.options,
          skillRoots: configuredSkillRoots ?? undefined,
        },
        parameterizedModelPicker: modelPicker.parameterizedModelPicker,
        launchSpec,
        providerLabel: launchSpec.displayName,
        threadId: params.threadId,
      });

      const session = await startAgentSession(
        request.method === "thread/resume"
          ? {
              kind: "resume",
              params: sessionParams,
              resumeProviderThreadId: request.params.providerThreadId,
            }
          : request.method === "thread/fork"
            ? {
                kind: "fork",
                params: sessionParams,
                sourceProviderThreadId: request.params.sourceProviderThreadId,
              }
            : { kind: "start", params: sessionParams },
      );

      sendResult(request.id, {
        providerThreadId: session.providerThreadId,
        sessionRestorable: session.supportsLoadSession,
      });

      return;
    }

    case "turn/start": {
      const params = request.params;
      let session = liveSessionForThread(params.threadId);

      if (session === undefined) {
        sendError(request.id, -32000, "No active ACP session");

        return;
      }

      if (params.catalogRevision !== undefined) {
        session.catalogRevision = params.catalogRevision;
      }

      if (session.activePromptKind === "agent") {
        finishAgentTurn(
          session,
          agentTurnHasOpenWork(session) ? "cancelled" : "end_turn",
        );
      }

      if (session.activePromptKind !== null) {
        sendError(request.id, -32000, "A turn is already active");

        return;
      }

      let claimedSession = session;
      claimedSession.activePromptKind = "starting";

      try {
        const reconciled = reconcileExecutionSettings(session, params.options);
        session = reconciled instanceof Promise ? await reconciled : reconciled;

        if (session !== claimedSession) {
          if (claimedSession.activePromptKind === "starting") {
            claimedSession.activePromptKind = null;
          }

          if (session.activePromptKind !== null) {
            sendError(request.id, -32000, "A turn is already active");

            return;
          }

          claimedSession = session;
          claimedSession.activePromptKind = "starting";
        }

        if (params.options.sessionOptions !== undefined) {
          await applySessionOptionSelections(
            session,
            params.options.sessionOptions,
          );
        }
      } catch (error) {
        if (claimedSession.activePromptKind === "starting") {
          claimedSession.activePromptKind = null;
        }

        scheduleRebuildIfSessionLost(session, error);
        throw error;
      }

      if (session.stopping || session.connection.exited) {
        if (claimedSession.activePromptKind === "starting") {
          claimedSession.activePromptKind = null;
        }

        sendError(request.id, -32000, "No active ACP session");

        return;
      }

      if (claimedSession.activePromptKind === "starting") {
        claimedSession.activePromptKind = null;
      }

      if (params.catalogRevision !== undefined) {
        session.catalogRevision = params.catalogRevision;
      }

      dynamicToolBridge.resetTransientTools(session.appThreadId);

      const pending: AcpPendingTurnInput = {
        clientRequestId: params.clientRequestId,
        input: params.input,
        requestId: request.id,
        options: params.options,
      };

      if (isStandaloneBuiltinCompactCommand(params.input)) {
        startCompaction(session, pending);
      } else {
        runTurn(session, pending);
      }

      return;
    }

    case "turn/steer": {
      const params = request.params;
      const session = liveSessionForThread(params.threadId);

      if (session === undefined) {
        sendError(request.id, -32000, "No active ACP session");

        return;
      }

      if (params.catalogRevision !== undefined) {
        session.catalogRevision = params.catalogRevision;
      }

      if (session.activePromptKind === "agent") {
        sendResult(request.id, { threadId: params.threadId });
        runTurn(
          session,
          {
            clientRequestId: params.clientRequestId,
            input: params.input,
            requestId: null,
            options: params.options,
            preserveActiveEnv: true,
          },
          true,
        );

        return;
      }

      if (session.activePromptKind !== "turn") {
        const message = "No active turn to steer";
        sendError(request.id, BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN, message, {
          recovery: { kind: "staleTurn", message, retryable: false },
        });

        return;
      }

      session.queuedInputs.push({
        clientRequestId: params.clientRequestId,
        input: params.input,
        requestId: null,
        options: params.options,
        preserveActiveEnv: true,
      });
      requestSteerCancel(session);
      sendResult(request.id, { threadId: params.threadId });

      return;
    }

    case "thread/stop": {
      requestStopOfPendingSessionStarts(request.params.threadId);
      const session = sessionsByOmnyoThreadId.get(request.params.threadId);

      if (session) {
        if (request.params.intent === "release") {
          await releaseSession(session);
        } else {
          await stopSession(session);
        }
      }

      sendResult(request.id, { ok: true });

      return;
    }

    case "thread/discard":
      sendResult(request.id, { ok: true });

      return;

    case "skills/configure":
      configuredSkillRoots = request.params.roots.map((root) => ({
        id: root.id,
        skillDirectoryRootPath: root.path,
        skills: root.skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
        })),
      }));
      sendResult(request.id, { ok: true });

      return;
  }
}

export const handleLine = bridgeRuntime.handleLine;

async function stopAllSessions(): Promise<void> {
  await Promise.all(
    Array.from(sessionsByOmnyoThreadId.values()).map((session) =>
      stopSession(session, {
        cancelTimeoutMs: SHUTDOWN_STOP_CANCEL_TIMEOUT_MS,
      }),
    ),
  );

  await dynamicToolBridge.close();
}

if (process.argv.includes("--mcp-stdio")) {
  runAcpDynamicToolMcpServer();
}

export const experimental_providerBridge = bridgeRuntime.providerBridge;
