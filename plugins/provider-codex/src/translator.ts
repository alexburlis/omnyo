import {
  type ClientTurnRequestId,
  type DeltaItemShape,
  type ThreadDelta,
  type ThreadEventItemStatus,
  extractResultText,
  type PreparedProviderCommandDispatch,
  type ProviderRuntimeEvent,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  applyCodexRateLimitUpdate,
  normalizeCodexRateLimits,
  clearCodexEventTranslationThreadState,
  createCodexEventTranslationState,
  setCodexInjectedTools,
  translateCodexEventToDeltas,
  type CodexInjectedTool,
} from "./delta-translation.js";
import {
  codexBridgeEnvelopeSchema,
  codexRateLimitReadResponseSchema,
  codexRawResponseItemCompletedParamsSchema,
  codexSubAgentActivityItemSchema,
  codexThreadClosedParamsSchema,
  type CodexBridgeEnvelope,
  type CodexSubAgentActivityItem,
  type CodexTurn,
} from "./schemas.js";
import {
  buildCodexConfig,
  gitWritableRootsForWorkspace,
  shouldCaptureWorkspaceWriteGitRoots,
  toCodexThreadPermissionSettings,
  type CodexSandboxControl,
  type CodexSessionOptions,
  type CodexThreadPermissionSettings,
} from "./session-params.js";
import type { JsonValue } from "./generated/codex-app-server/schema/serde_json/JsonValue.js";
import { subAgentPresentation } from "./presentation.js";

const codexTurnLifecyclePeekSchema = z
  .object({
    threadId: z.string(),
    turn: z.object({ id: z.string() }).passthrough(),
  })
  .passthrough();

const MAX_RESPONSE_HANDLED_TURNS_PER_THREAD = 256;

const MAX_PENDING_CHILD_NOTIFICATIONS = 64;

interface PendingChild {
  parentThreadId?: string;
  notifications: CodexBridgeEnvelope[];
}

const CODEX_SHELL_TOOL_NAMES = new Set(["exec_command", "Bash", "bash"]);

const CODEX_DELEGATION_TOOL_NAMES = new Set(["spawnAgent", "resumeAgent"]);

const TOOL_OUTPUT_MARKER_LINE = "Output:";

const TOOL_OUTPUT_METADATA_PREFIXES = [
  "Chunk ID:",
  "Wall time:",
  "Process exited with code ",
  "Original token count:",
];

interface CodexRecoveredCommandOutput {
  kind: "recovered";
  output: string;
}

interface CodexEmptyCommandOutput {
  kind: "empty";
}

interface CodexUnparseableCommandOutput {
  kind: "unparseable";
}

type CodexCapturedCommandOutput =
  | CodexRecoveredCommandOutput
  | CodexEmptyCommandOutput;

type CodexParsedCommandOutput =
  | CodexCapturedCommandOutput
  | CodexUnparseableCommandOutput;

type CommandCloseDelta = Extract<ThreadDelta, { kind: "item.close" }> & {
  item: Extract<DeltaItemShape, { type: "command" }>;
};

interface CodexRawCommandOutputState {
  capturedCommandOutputByCallId: Map<string, CodexCapturedCommandOutput>;
  pendingCloseDeltaByCallId: Map<string, CommandCloseDelta>;
  shellToolCallIds: Set<string>;
}

interface CodexDelegationToolCall {
  callId: string;
  receiverThreadIds: string[];
  senderThreadId?: string;
}

interface CodexPendingDelegationTurnLink {
  callId: string;
  parentTurnId: string;
}

type CodexInteractionKind = "followup" | "message";

const codexDelegationArgsSchema = z
  .object({
    receiverThreadIds: z.array(z.string()).optional(),
    senderThreadId: z.string().optional(),
  })
  .passthrough();

function collectStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (entry): entry is string => typeof entry === "string" && entry.length > 0,
  );
}

function getCodexDelegationToolCall(
  delta: ThreadDelta,
): CodexDelegationToolCall | null {
  if (
    (delta.kind !== "item.open" && delta.kind !== "item.close") ||
    delta.key.providerItemId === undefined
  ) {
    return null;
  }

  if (delta.item.type === "delegation") {
    return {
      callId: delta.key.providerItemId,
      receiverThreadIds: [delta.item.childRef],
    };
  }

  if (
    delta.item.type !== "tool" ||
    !CODEX_DELEGATION_TOOL_NAMES.has(delta.item.tool)
  ) {
    return null;
  }

  const args = codexDelegationArgsSchema.safeParse(delta.item.args);

  return {
    callId: delta.key.providerItemId,
    receiverThreadIds: collectStringArray(
      args.success ? args.data.receiverThreadIds : undefined,
    ),
    senderThreadId:
      args.success &&
      typeof args.data.senderThreadId === "string" &&
      args.data.senderThreadId.length > 0
        ? args.data.senderThreadId
        : undefined,
  };
}

function getDeltaProviderTurnId(delta: ThreadDelta): string | undefined {
  return "providerTurnId" in delta ? delta.providerTurnId : undefined;
}

function getDeltaParentRef(delta: ThreadDelta): string | undefined {
  switch (delta.kind) {
    case "turn.open":
      return delta.parentRef;
    case "item.open":
    case "item.close":
    case "item.progress":
    case "item.textDelta":
    case "item.outputDelta":
      return delta.key.parentRef;
    case "unhandled":
      return delta.parentRef;
    default:
      return undefined;
  }
}

function withDeltaParentRef(
  delta: ThreadDelta,
  parentRef: string,
): ThreadDelta {
  if (getDeltaParentRef(delta)) {
    return delta;
  }

  switch (delta.kind) {
    case "turn.open":
      return { ...delta, parentRef };
    case "item.open":
    case "item.close":
    case "item.progress":
    case "item.textDelta":
    case "item.outputDelta":
      return { ...delta, key: { ...delta.key, parentRef } };
    case "unhandled":
      return { ...delta, parentRef };
    default:
      return delta;
  }
}

const codexProviderThreadIdParamsSchema = z
  .object({
    threadId: z.string().min(1).optional(),
    thread: z
      .object({ id: z.string().min(1) })
      .passthrough()
      .optional(),
  })
  .passthrough();

function extractCodexProviderThreadId(
  event: CodexBridgeEnvelope,
): string | undefined {
  const params = codexProviderThreadIdParamsSchema.safeParse(event.params);

  return params.success
    ? (params.data.threadId ?? params.data.thread?.id)
    : undefined;
}

function normalizeCommandOutputNewlines(output: string): string {
  return output.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

interface ParsedCodexOutputLine {
  line: string;
  nextIndex: number;
}

function readCodexOutputLine(
  text: string,
  startIndex: number,
): ParsedCodexOutputLine {
  const nextNewlineIndex = text.indexOf("\n", startIndex);

  if (nextNewlineIndex === -1) {
    return {
      line: text.slice(startIndex),
      nextIndex: text.length,
    };
  }

  return {
    line: text.slice(startIndex, nextNewlineIndex),
    nextIndex: nextNewlineIndex + 1,
  };
}

function isCodexToolOutputMetadataLine(line: string): boolean {
  return TOOL_OUTPUT_METADATA_PREFIXES.some((prefix) =>
    line.startsWith(prefix),
  );
}

function toCapturedCodexCommandOutput(
  output: string,
): CodexCapturedCommandOutput {
  return output.length === 0
    ? { kind: "empty" }
    : { kind: "recovered", output };
}

function findCodexOutputMarkerNextIndex(
  text: string,
  startIndex: number,
): number | null {
  let cursor = startIndex;

  while (cursor <= text.length) {
    const { line, nextIndex } = readCodexOutputLine(text, cursor);

    if (line === TOOL_OUTPUT_MARKER_LINE) {
      return nextIndex;
    }

    if (nextIndex >= text.length) {
      return null;
    }

    cursor = nextIndex;
  }

  return null;
}

function extractRecoveredCommandOutput(
  rawToolOutput: unknown,
): CodexParsedCommandOutput {
  const text = normalizeCommandOutputNewlines(extractResultText(rawToolOutput));

  if (text.length === 0) {
    return { kind: "empty" };
  }

  const firstLine = readCodexOutputLine(text, 0);

  if (firstLine.line === TOOL_OUTPUT_MARKER_LINE) {
    return toCapturedCodexCommandOutput(text.slice(firstLine.nextIndex));
  }

  if (!isCodexToolOutputMetadataLine(firstLine.line)) {
    return toCapturedCodexCommandOutput(text);
  }

  let cursor = firstLine.nextIndex;
  let metadataLineCount = 1;

  while (cursor <= text.length) {
    const { line, nextIndex } = readCodexOutputLine(text, cursor);

    if (line === TOOL_OUTPUT_MARKER_LINE) {
      return toCapturedCodexCommandOutput(text.slice(nextIndex));
    }

    if (!isCodexToolOutputMetadataLine(line)) {
      return findCodexOutputMarkerNextIndex(text, cursor) === null
        ? toCapturedCodexCommandOutput(text)
        : { kind: "unparseable" };
    }

    metadataLineCount += 1;

    if (nextIndex >= text.length) {
      return metadataLineCount === 1
        ? toCapturedCodexCommandOutput(text)
        : { kind: "unparseable" };
    }

    cursor = nextIndex;
  }

  return { kind: "unparseable" };
}

interface CreateCodexEventTranslatorOptions {
  additionalWorkspaceWriteRoots: readonly string[];
}

interface CodexSessionConstructionInput {
  threadId: string;
  cwd?: string;
  options: CodexSessionOptions;
}

interface RecordThreadGitWritableRootsArgs {
  threadId: string;
  writableRoots: readonly string[];
}

interface ActivateThreadGitWritableRootsArgs {
  providerThreadId: string;
  threadId: string;
}

interface ClearGitWritableRootsByOmnyoThreadIdArgs {
  threadId: string;
}

interface ClearGitWritableRootsByProviderThreadIdArgs {
  providerThreadId: string;
}

interface PreparedWorkspaceWriteGitRoots {
  config: { [key in string]?: JsonValue } | undefined;
  permissionSettings: CodexThreadPermissionSettings;
}

interface PrepareWorkspaceWriteGitRootsArgs {
  supportsAgentsEnabled: boolean;
  sandboxControl: CodexSandboxControl;
  command: CodexSessionConstructionInput;
}

export type CodexEventTranslator = ReturnType<
  typeof createCodexEventTranslator
>;

export function createCodexEventTranslator(
  options: CreateCodexEventTranslatorOptions,
) {
  const additionalWorkspaceWriteRoots = options.additionalWorkspaceWriteRoots;
  const eventTranslationState = createCodexEventTranslationState();

  const nativeTurnStartClientRequestIdsByProviderThreadId = new Map<
    string,
    ClientTurnRequestId[]
  >();

  const responseHandledTurnsByThreadId = new Map<
    string,
    Map<string, { started: boolean; completed: boolean }>
  >();

  const pendingWorkspaceWriteGitWritableRootsByThreadId = new Map<
    string,
    string[]
  >();

  const workspaceWriteGitWritableRootsByThreadId = new Map<string, string[]>();
  const omnyoThreadIdByProviderThreadId = new Map<string, string>();

  const rawCommandOutputStateByProviderThreadId = new Map<
    string,
    CodexRawCommandOutputState
  >();

  const delegationParentToolCallIdsByProviderThreadId = new Map<
    string,
    string
  >();

  const childrenAwaitingDelegation = new Map<string, PendingChild>();
  const finishedChildTurns = new Set<string>();

  function observeChildThread(
    threadId: string,
    parentThreadId?: string,
    turnId?: string,
  ): void {
    if (turnId && finishedChildTurns.has(turnId)) return;
    const pending = childrenAwaitingDelegation.get(threadId);

    if (pending) {
      pending.parentThreadId ??= parentThreadId;

      return;
    }

    if (!delegationParentToolCallIdsByProviderThreadId.has(threadId)) {
      childrenAwaitingDelegation.set(threadId, {
        parentThreadId:
          parentThreadId ??
          findTrackedSubAgentByAgentThreadId(threadId)?.parentProviderThreadId,
        notifications: [],
      });
    }
  }

  const delegationParentToolCallIdsByTurnId = new Map<string, string>();

  const pendingDelegationTurnLinksByProviderThreadId = new Map<
    string,
    CodexPendingDelegationTurnLink[]
  >();

  const pendingDelegationCallIds = new Set<string>();
  const pendingDelegationProviderThreadIdByCallId = new Map<string, string>();
  const processedSubAgentInteractionIds = new Set<string>();

  const interactionKindsByProviderThreadId = new Map<
    string,
    Map<string, CodexInteractionKind>
  >();

  const unclassifiedInteractionsByProviderThreadId = new Map<
    string,
    CodexSubAgentActivityEvent[]
  >();

  const trackedSubAgentsByCallId = new Map<string, CodexTrackedSubAgent>();
  const trackedSubAgentCallIdsByAgentThreadId = new Map<string, string>();

  function stageThreadGitWritableRoots(
    args: RecordThreadGitWritableRootsArgs,
  ): void {
    pendingWorkspaceWriteGitWritableRootsByThreadId.set(args.threadId, [
      ...args.writableRoots,
    ]);
  }

  function activateThreadGitWritableRoots(
    args: ActivateThreadGitWritableRootsArgs,
  ): void {
    const writableRoots = pendingWorkspaceWriteGitWritableRootsByThreadId.get(
      args.threadId,
    );

    if (!writableRoots) {
      return;
    }

    pendingWorkspaceWriteGitWritableRootsByThreadId.delete(args.threadId);
    workspaceWriteGitWritableRootsByThreadId.set(args.threadId, [
      ...writableRoots,
    ]);
    omnyoThreadIdByProviderThreadId.set(args.providerThreadId, args.threadId);
  }

  function clearGitWritableRootsByOmnyoThreadId(
    args: ClearGitWritableRootsByOmnyoThreadIdArgs,
  ): void {
    pendingWorkspaceWriteGitWritableRootsByThreadId.delete(args.threadId);
    workspaceWriteGitWritableRootsByThreadId.delete(args.threadId);

    for (const [
      providerThreadId,
      threadId,
    ] of omnyoThreadIdByProviderThreadId) {
      if (threadId === args.threadId) {
        omnyoThreadIdByProviderThreadId.delete(providerThreadId);
      }
    }
  }

  function clearGitWritableRootsByProviderThreadId(
    args: ClearGitWritableRootsByProviderThreadIdArgs,
  ): void {
    const threadId = omnyoThreadIdByProviderThreadId.get(args.providerThreadId);
    omnyoThreadIdByProviderThreadId.delete(args.providerThreadId);

    if (!threadId) {
      return;
    }

    clearGitWritableRootsByOmnyoThreadId({ threadId });
  }

  function prepareWorkspaceWriteGitRoots(
    args: PrepareWorkspaceWriteGitRootsArgs,
  ): PreparedWorkspaceWriteGitRoots {
    const command = args.command;

    const captureWorkspaceWriteGitRoots = shouldCaptureWorkspaceWriteGitRoots(
      command.options,
    );

    const writableRoots = captureWorkspaceWriteGitRoots
      ? gitWritableRootsForWorkspace(command.cwd)
      : [];

    if (captureWorkspaceWriteGitRoots) {
      stageThreadGitWritableRoots({
        threadId: command.threadId,
        writableRoots,
      });
    } else {
      clearGitWritableRootsByOmnyoThreadId({ threadId: command.threadId });
    }

    return {
      config: buildCodexConfig({
        supportsAgentsEnabled: args.supportsAgentsEnabled,
        sandboxControl: args.sandboxControl,
        additionalWorkspaceWriteRoots,
        gitWritableRoots: writableRoots,
        options: command.options,
        threadId: command.threadId,
      }),
      permissionSettings: toCodexThreadPermissionSettings(
        command.options,
        args.sandboxControl,
      ),
    };
  }

  function getThreadGitWritableRoots(threadId: string): string[] {
    return workspaceWriteGitWritableRootsByThreadId.get(threadId) ?? [];
  }

  function getRawCommandOutputState(
    providerThreadId: string,
  ): CodexRawCommandOutputState {
    const existingState =
      rawCommandOutputStateByProviderThreadId.get(providerThreadId);

    if (existingState) {
      return existingState;
    }

    const nextState: CodexRawCommandOutputState = {
      capturedCommandOutputByCallId: new Map<
        string,
        CodexCapturedCommandOutput
      >(),
      pendingCloseDeltaByCallId: new Map<string, CommandCloseDelta>(),
      shellToolCallIds: new Set<string>(),
    };

    rawCommandOutputStateByProviderThreadId.set(providerThreadId, nextState);

    return nextState;
  }

  function pruneRawCommandOutputState(providerThreadId: string): void {
    const state = rawCommandOutputStateByProviderThreadId.get(providerThreadId);

    if (!state) {
      return;
    }

    if (
      state.capturedCommandOutputByCallId.size === 0 &&
      state.pendingCloseDeltaByCallId.size === 0 &&
      state.shellToolCallIds.size === 0
    ) {
      rawCommandOutputStateByProviderThreadId.delete(providerThreadId);
    }
  }

  function clearClosedThreadState(event: CodexBridgeEnvelope): ThreadDelta[] {
    if (event.method !== "thread/closed") return [];

    const paramsResult = codexThreadClosedParamsSchema.safeParse(event.params);

    if (!paramsResult.success) {
      return [];
    }

    const closed = clearExitedChildThreadState({
      providerThreadId: paramsResult.data.threadId,
    });

    clearGitWritableRootsByProviderThreadId({
      providerThreadId: paramsResult.data.threadId,
    });

    return closed;
  }

  function clearExitedChildThreadState({
    providerThreadId,
  }: {
    providerThreadId: string;
  }): ThreadDelta[] {
    const pending = releasePendingChildren(providerThreadId);
    rawCommandOutputStateByProviderThreadId.delete(providerThreadId);
    responseHandledTurnsByThreadId.delete(providerThreadId);
    clearCodexEventTranslationThreadState(
      eventTranslationState,
      providerThreadId,
    );

    return [...pending, ...clearCodexDelegationParentState(providerThreadId)];
  }

  function clearCodexDelegationParentState(
    providerThreadId: string,
  ): ThreadDelta[] {
    childrenAwaitingDelegation.delete(providerThreadId);
    interactionKindsByProviderThreadId.delete(providerThreadId);
    unclassifiedInteractionsByProviderThreadId.delete(providerThreadId);
    delegationParentToolCallIdsByProviderThreadId.delete(providerThreadId);
    pendingDelegationTurnLinksByProviderThreadId.delete(providerThreadId);
    const closes: ThreadDelta[] = [];

    for (const [callId, tracked] of trackedSubAgentsByCallId) {
      if (
        tracked.parentProviderThreadId !== providerThreadId &&
        tracked.agentThreadId !== providerThreadId
      ) {
        continue;
      }

      if (!isTrackedSubAgentOpen(tracked)) {
        continue;
      }

      closes.push(buildCodexSubAgentCloseDelta({ status: "failed", tracked }));
      tracked.terminal = true;
      tracked.pendingFollowups = 0;
      clearTrackedSubAgentLinks(tracked);

      if (
        trackedSubAgentCallIdsByAgentThreadId.get(tracked.agentThreadId) ===
        tracked.callId
      ) {
        trackedSubAgentCallIdsByAgentThreadId.delete(tracked.agentThreadId);
      }

      trackedSubAgentsByCallId.delete(callId);
    }

    return closes;
  }

  function queueNativeTurnStartClientRequestId(args: {
    clientRequestId: ClientTurnRequestId | undefined;
    providerThreadId: string | undefined;
  }): PreparedProviderCommandDispatch | null {
    if (
      args.clientRequestId === undefined ||
      args.providerThreadId === undefined
    ) {
      return null;
    }

    const clientRequestId = args.clientRequestId;
    const providerThreadId = args.providerThreadId;
    nativeTurnStartClientRequestIdsByProviderThreadId.set(providerThreadId, [
      ...(nativeTurnStartClientRequestIdsByProviderThreadId.get(
        providerThreadId,
      ) ?? []),
      clientRequestId,
    ]);

    return {
      rollback: () => {
        removeNativeTurnStartClientRequestId({
          clientRequestId,
          providerThreadId,
        });
      },
      claim: () => {
        const queued =
          nativeTurnStartClientRequestIdsByProviderThreadId.get(
            providerThreadId,
          ) ?? [];

        if (!queued.includes(clientRequestId)) {
          return false;
        }

        removeNativeTurnStartClientRequestId({
          clientRequestId,
          providerThreadId,
        });

        return true;
      },
    };
  }

  function removeNativeTurnStartClientRequestId(args: {
    clientRequestId: ClientTurnRequestId;
    providerThreadId: string;
  }): void {
    const sequences = nativeTurnStartClientRequestIdsByProviderThreadId.get(
      args.providerThreadId,
    );

    if (!sequences || sequences.length === 0) {
      return;
    }

    const nextSequences = [...sequences];
    const sequenceIndex = nextSequences.indexOf(args.clientRequestId);

    if (sequenceIndex === -1) {
      return;
    }

    nextSequences.splice(sequenceIndex, 1);

    if (nextSequences.length === 0) {
      nativeTurnStartClientRequestIdsByProviderThreadId.delete(
        args.providerThreadId,
      );

      return;
    }

    nativeTurnStartClientRequestIdsByProviderThreadId.set(
      args.providerThreadId,
      nextSequences,
    );
  }

  function openTurnFromStartResponse(args: {
    providerThreadId: string;
    turn: CodexTurn;
    clientRequestId: ClientTurnRequestId;
    turnAlreadyOpen: boolean;
  }): ThreadDelta[] {
    const { providerThreadId, turn, clientRequestId, turnAlreadyOpen } = args;

    const queued =
      nativeTurnStartClientRequestIdsByProviderThreadId.get(providerThreadId);

    if (queued?.[0] !== clientRequestId) {
      return [];
    }

    if (turnAlreadyOpen) {
      removeNativeTurnStartClientRequestId({
        clientRequestId,
        providerThreadId,
      });

      return [
        { kind: "input.accepted", clientRequestId, providerTurnId: turn.id },
      ];
    }

    const startedDeltas = translateEvent({
      jsonrpc: "2.0",
      method: "turn/started",
      params: { threadId: providerThreadId, turn },
    });

    if (turn.status === "inProgress") {
      recordResponseHandledTurn(providerThreadId, turn.id, false);

      return startedDeltas;
    }

    const settledDeltas = translateEvent({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: { threadId: providerThreadId, turn },
    });

    recordResponseHandledTurn(providerThreadId, turn.id, true);

    return [...startedDeltas, ...settledDeltas];
  }

  function recordResponseHandledTurn(
    providerThreadId: string,
    turnId: string,
    completed: boolean,
  ): void {
    const turns =
      responseHandledTurnsByThreadId.get(providerThreadId) ??
      new Map<string, { started: boolean; completed: boolean }>();

    turns.set(turnId, { started: true, completed });

    if (turns.size > MAX_RESPONSE_HANDLED_TURNS_PER_THREAD) {
      const oldest = turns.keys().next().value;

      if (oldest !== undefined) {
        turns.delete(oldest);
      }
    }

    responseHandledTurnsByThreadId.set(providerThreadId, turns);
  }

  function consumeResponseHandledTurnLifecycle(
    event: ProviderRuntimeEvent,
  ): boolean {
    const boundary =
      event.method === "turn/started"
        ? "started"
        : event.method === "turn/completed"
          ? "completed"
          : null;

    if (boundary === null) {
      return false;
    }

    const parsed = codexTurnLifecyclePeekSchema.safeParse(event.params);

    if (!parsed.success) {
      return false;
    }

    const turns = responseHandledTurnsByThreadId.get(parsed.data.threadId);
    const turn = turns?.get(parsed.data.turn.id);

    if (!turn?.[boundary]) {
      return false;
    }

    turn[boundary] = false;

    if (!turn.started && !turn.completed) {
      turns?.delete(parsed.data.turn.id);

      if (turns?.size === 0) {
        responseHandledTurnsByThreadId.delete(parsed.data.threadId);
      }
    }

    return true;
  }

  function shiftNativeTurnStartClientRequestId(
    providerThreadId: string,
  ): ClientTurnRequestId | undefined {
    const sequences =
      nativeTurnStartClientRequestIdsByProviderThreadId.get(providerThreadId);

    if (!sequences || sequences.length === 0) {
      return undefined;
    }

    const [clientRequestId, ...remainingSequences] = sequences;

    if (remainingSequences.length === 0) {
      nativeTurnStartClientRequestIdsByProviderThreadId.delete(
        providerThreadId,
      );
    } else {
      nativeTurnStartClientRequestIdsByProviderThreadId.set(
        providerThreadId,
        remainingSequences,
      );
    }

    return clientRequestId;
  }

  function attachAcceptedInputCorrelation(
    delta: ThreadDelta,
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    if (delta.kind === "turn.boundary") {
      if (providerThreadId !== undefined) {
        nativeTurnStartClientRequestIdsByProviderThreadId.delete(
          providerThreadId,
        );
      }

      return [delta];
    }

    if (
      delta.kind === "turn.open" &&
      delta.providerTurnId !== undefined &&
      providerThreadId !== undefined
    ) {
      const clientRequestId =
        shiftNativeTurnStartClientRequestId(providerThreadId);

      if (clientRequestId === undefined) {
        return [delta];
      }

      return [
        delta,
        {
          kind: "input.accepted",
          clientRequestId,
          providerTurnId: delta.providerTurnId,
        },
      ];
    }

    return [delta];
  }

  function enqueuePendingDelegationTurnLink(args: {
    callId: string;
    parentTurnId: string | undefined;
    providerThreadId: string | undefined;
  }): void {
    if (!args.providerThreadId || !args.parentTurnId) {
      return;
    }

    if (pendingDelegationCallIds.has(args.callId)) {
      return;
    }

    const pendingLinks =
      pendingDelegationTurnLinksByProviderThreadId.get(args.providerThreadId) ??
      [];

    pendingLinks.push({
      callId: args.callId,
      parentTurnId: args.parentTurnId,
    });
    pendingDelegationTurnLinksByProviderThreadId.set(
      args.providerThreadId,
      pendingLinks,
    );
    pendingDelegationCallIds.add(args.callId);
    pendingDelegationProviderThreadIdByCallId.set(
      args.callId,
      args.providerThreadId,
    );
  }

  function removePendingDelegationCall(callId: string): void {
    pendingDelegationCallIds.delete(callId);

    const providerThreadId =
      pendingDelegationProviderThreadIdByCallId.get(callId);

    pendingDelegationProviderThreadIdByCallId.delete(callId);

    if (!providerThreadId) {
      return;
    }

    const pendingLinks =
      pendingDelegationTurnLinksByProviderThreadId.get(providerThreadId);

    if (!pendingLinks) {
      return;
    }

    const remainingLinks = pendingLinks.filter(
      (pendingLink) => pendingLink.callId !== callId,
    );

    if (remainingLinks.length === 0) {
      pendingDelegationTurnLinksByProviderThreadId.delete(providerThreadId);
    } else if (remainingLinks.length !== pendingLinks.length) {
      pendingDelegationTurnLinksByProviderThreadId.set(
        providerThreadId,
        remainingLinks,
      );
    }
  }

  function hasPendingNativeTurnStart(providerThreadId: string): boolean {
    return (
      (nativeTurnStartClientRequestIdsByProviderThreadId.get(providerThreadId)
        ?.length ?? 0) > 0
    );
  }

  function clearTrackedSubAgentLinks(tracked: CodexTrackedSubAgent): void {
    removePendingDelegationCall(tracked.callId);

    if (
      delegationParentToolCallIdsByProviderThreadId.get(
        tracked.agentThreadId,
      ) === tracked.callId
    ) {
      delegationParentToolCallIdsByProviderThreadId.delete(
        tracked.agentThreadId,
      );
    }

    for (const [
      turnId,
      parentToolCallId,
    ] of delegationParentToolCallIdsByTurnId) {
      if (parentToolCallId === tracked.callId) {
        delegationParentToolCallIdsByTurnId.delete(turnId);
      }
    }
  }

  function consumePendingDelegationTurnLink(args: {
    providerThreadId: string | undefined;
    turnId: string;
  }): string | undefined {
    if (!args.providerThreadId) {
      return undefined;
    }

    if (delegationParentToolCallIdsByTurnId.has(args.turnId)) {
      return delegationParentToolCallIdsByTurnId.get(args.turnId);
    }

    const pendingLinks = pendingDelegationTurnLinksByProviderThreadId.get(
      args.providerThreadId,
    );

    if (!pendingLinks || pendingLinks.length === 0) {
      return undefined;
    }

    while (pendingLinks.length > 0) {
      const pendingLink = pendingLinks.shift();

      if (!pendingLink || pendingLink.parentTurnId === args.turnId) {
        continue;
      }

      if (pendingLinks.length === 0) {
        pendingDelegationTurnLinksByProviderThreadId.delete(
          args.providerThreadId,
        );
      }

      delegationParentToolCallIdsByTurnId.set(args.turnId, pendingLink.callId);

      return pendingLink.callId;
    }

    pendingDelegationTurnLinksByProviderThreadId.delete(args.providerThreadId);

    return undefined;
  }

  function attachCodexDelegationParentLink(
    delta: ThreadDelta,
    providerThreadId: string | undefined,
  ): ThreadDelta {
    const turnId = getDeltaProviderTurnId(delta);

    let parentToolCallId =
      getDeltaParentRef(delta) ??
      (turnId ? delegationParentToolCallIdsByTurnId.get(turnId) : undefined);

    if (
      !parentToolCallId &&
      delta.kind === "turn.open" &&
      delta.providerTurnId !== undefined
    ) {
      const startedTurnId = delta.providerTurnId;

      let mappedFromProviderThread = providerThreadId
        ? delegationParentToolCallIdsByProviderThreadId.get(providerThreadId)
        : undefined;

      if (!mappedFromProviderThread && providerThreadId) {
        const tracked = findTrackedSubAgentByAgentThreadId(providerThreadId);

        if (tracked && tracked.parentProviderThreadId !== providerThreadId) {
          mappedFromProviderThread = tracked.callId;
        }
      }

      if (mappedFromProviderThread) {
        parentToolCallId = mappedFromProviderThread;
        removePendingDelegationCall(mappedFromProviderThread);
      } else if (
        !providerThreadId ||
        !hasPendingNativeTurnStart(providerThreadId)
      ) {
        parentToolCallId = consumePendingDelegationTurnLink({
          providerThreadId,
          turnId: startedTurnId,
        });
      }
    }

    if (!parentToolCallId && providerThreadId) {
      parentToolCallId =
        delegationParentToolCallIdsByProviderThreadId.get(providerThreadId);
    }

    if (
      delta.kind === "turn.open" &&
      delta.providerTurnId !== undefined &&
      parentToolCallId
    ) {
      delegationParentToolCallIdsByTurnId.set(
        delta.providerTurnId,
        parentToolCallId,
      );
    }

    return parentToolCallId
      ? withDeltaParentRef(delta, parentToolCallId)
      : delta;
  }

  function observeCodexDelegationToolCall(
    delta: ThreadDelta,
    providerThreadId: string | undefined,
  ): void {
    const delegationToolCall = getCodexDelegationToolCall(delta);

    if (!delegationToolCall) {
      return;
    }

    for (const receiverThreadId of delegationToolCall.receiverThreadIds) {
      if (
        receiverThreadId === providerThreadId ||
        receiverThreadId === delegationToolCall.senderThreadId
      ) {
        enqueuePendingDelegationTurnLink({
          callId: delegationToolCall.callId,
          parentTurnId: getDeltaProviderTurnId(delta),
          providerThreadId,
        });
        continue;
      }

      delegationParentToolCallIdsByProviderThreadId.set(
        receiverThreadId,
        delegationToolCall.callId,
      );
    }

    if (delegationToolCall.receiverThreadIds.length === 0) {
      enqueuePendingDelegationTurnLink({
        callId: delegationToolCall.callId,
        parentTurnId: getDeltaProviderTurnId(delta),
        providerThreadId,
      });
    }
  }

  function attachCodexDelegationParentLinks(
    deltas: ThreadDelta[],
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    return deltas.map((delta) => {
      const parentLinkedDelta = attachCodexDelegationParentLink(
        delta,
        providerThreadId,
      );

      observeCodexDelegationToolCall(parentLinkedDelta, providerThreadId);

      return parentLinkedDelta;
    });
  }

  function findTrackedSubAgentByAgentThreadId(
    agentThreadId: string,
  ): CodexTrackedSubAgent | undefined {
    const callId = trackedSubAgentCallIdsByAgentThreadId.get(agentThreadId);

    if (!callId) {
      return undefined;
    }

    return trackedSubAgentsByCallId.get(callId);
  }

  function beginCodexTrackedSubAgent(
    activity: CodexSubAgentActivityEvent,
  ): ThreadDelta[] {
    const previous = findTrackedSubAgentByAgentThreadId(
      activity.item.agentThreadId,
    );

    const tracked: CodexTrackedSubAgent = {
      agentPath: activity.item.agentPath,
      agentThreadId: activity.item.agentThreadId,
      callId: activity.item.id,
      parentProviderThreadId: activity.providerThreadId,
      parentTurnId: activity.turnId,
      pendingFollowups: 0,
      terminal: false,
    };

    if (previous) {
      for (const [turnId, callId] of delegationParentToolCallIdsByTurnId) {
        if (callId === previous.callId) {
          delegationParentToolCallIdsByTurnId.set(turnId, tracked.callId);
        }
      }
    }

    trackedSubAgentsByCallId.set(tracked.callId, tracked);
    trackedSubAgentCallIdsByAgentThreadId.set(
      tracked.agentThreadId,
      tracked.callId,
    );

    const [openDelta] = attachCodexDelegationParentLinks(
      [buildCodexSubAgentOpenDelta(tracked)],
      activity.providerThreadId,
    );

    if (openDelta?.kind === "item.open") {
      tracked.parentToolCallId = openDelta.key.parentRef;
    }

    enqueuePendingDelegationTurnLink({
      callId: tracked.callId,
      parentTurnId: tracked.parentTurnId,
      providerThreadId: tracked.parentProviderThreadId,
    });

    return openDelta ? [openDelta] : [];
  }

  function consumeCodexInteractionKind(args: {
    callId: string;
    providerThreadId: string;
  }): CodexInteractionKind | undefined {
    const interactionKinds = interactionKindsByProviderThreadId.get(
      args.providerThreadId,
    );

    const kind = interactionKinds?.get(args.callId);

    if (!kind || !interactionKinds) {
      return undefined;
    }

    interactionKinds.delete(args.callId);

    if (interactionKinds.size === 0) {
      interactionKindsByProviderThreadId.delete(args.providerThreadId);
    }

    return kind;
  }

  function rearmTrackedSubAgent(tracked: CodexTrackedSubAgent): void {
    trackedSubAgentCallIdsByAgentThreadId.set(
      tracked.agentThreadId,
      tracked.callId,
    );

    if (tracked.agentThreadId !== tracked.parentProviderThreadId) {
      delegationParentToolCallIdsByProviderThreadId.set(
        tracked.agentThreadId,
        tracked.callId,
      );
    }

    enqueuePendingDelegationTurnLink({
      callId: tracked.callId,
      parentTurnId: tracked.parentTurnId,
      providerThreadId: tracked.parentProviderThreadId,
    });
  }

  function queueUnclassifiedCodexInteraction(
    activity: CodexSubAgentActivityEvent,
  ): void {
    const pending =
      unclassifiedInteractionsByProviderThreadId.get(
        activity.providerThreadId,
      ) ?? [];

    pending.push(activity);
    unclassifiedInteractionsByProviderThreadId.set(
      activity.providerThreadId,
      pending,
    );
  }

  function takeUnclassifiedCodexInteraction(args: {
    callId?: string;
    providerThreadId: string;
    startedTurnId?: string;
  }): CodexSubAgentActivityEvent | undefined {
    let interactionProviderThreadId = args.providerThreadId;

    let pending = unclassifiedInteractionsByProviderThreadId.get(
      interactionProviderThreadId,
    );

    if (!pending && args.callId === undefined) {
      for (const [
        candidateProviderThreadId,
        candidates,
      ] of unclassifiedInteractionsByProviderThreadId) {
        if (
          candidates.some(
            (activity) => activity.item.agentThreadId === args.providerThreadId,
          )
        ) {
          interactionProviderThreadId = candidateProviderThreadId;
          pending = candidates;
          break;
        }
      }
    }

    if (!pending) {
      return undefined;
    }

    let index =
      args.callId !== undefined
        ? pending.findIndex((activity) => activity.item.id === args.callId)
        : -1;

    if (args.callId === undefined) {
      for (
        let candidateIndex = pending.length - 1;
        candidateIndex >= 0;
        --candidateIndex
      ) {
        const activity = pending[candidateIndex];

        if (
          activity &&
          activity.turnId !== args.startedTurnId &&
          (interactionProviderThreadId === args.providerThreadId ||
            activity.item.agentThreadId === args.providerThreadId)
        ) {
          index = candidateIndex;
          break;
        }
      }
    }

    if (index === -1) {
      return undefined;
    }

    const [activity] = pending.splice(index, 1);

    if (pending.length === 0) {
      unclassifiedInteractionsByProviderThreadId.delete(
        interactionProviderThreadId,
      );
    }

    return activity;
  }

  function materializeCodexFollowup(
    activity: CodexSubAgentActivityEvent,
  ): ThreadDelta[] {
    const tracked = findTrackedSubAgentByAgentThreadId(
      activity.item.agentThreadId,
    );

    if (!tracked) {
      return beginCodexTrackedSubAgent(activity);
    }

    if (!tracked.terminal) {
      return [];
    }

    if (!isTrackedSubAgentOpen(tracked)) {
      return beginCodexTrackedSubAgent(activity);
    }

    tracked.pendingFollowups += 1;
    rearmTrackedSubAgent(tracked);

    return [];
  }

  function hasConsumablePendingDelegationLink(args: {
    providerThreadId: string;
    startedTurnId: string;
  }): boolean {
    return (
      pendingDelegationTurnLinksByProviderThreadId
        .get(args.providerThreadId)
        ?.some((link) => link.parentTurnId !== args.startedTurnId) ?? false
    );
  }

  function materializeUnclassifiedCodexInteractions(
    deltas: ThreadDelta[],
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    if (!providerThreadId) {
      return deltas;
    }

    const materialized: ThreadDelta[] = [];

    for (const delta of deltas) {
      if (
        delta.kind === "turn.open" &&
        delta.providerTurnId !== undefined &&
        !hasPendingNativeTurnStart(providerThreadId) &&
        !hasConsumablePendingDelegationLink({
          providerThreadId,
          startedTurnId: delta.providerTurnId,
        })
      ) {
        const activity = takeUnclassifiedCodexInteraction({
          providerThreadId,
          startedTurnId: delta.providerTurnId,
        });

        if (activity) {
          materialized.push(...materializeCodexFollowup(activity));
        }
      }

      materialized.push(
        ...attachCodexDelegationParentLinks([delta], providerThreadId),
      );

      if (
        delta.kind === "turn.boundary" &&
        delta.providerTurnId !== undefined
      ) {
        const pending =
          unclassifiedInteractionsByProviderThreadId.get(providerThreadId);

        if (pending) {
          const remaining = pending.filter(
            (activity) => activity.turnId !== delta.providerTurnId,
          );

          if (remaining.length === 0) {
            unclassifiedInteractionsByProviderThreadId.delete(providerThreadId);
          } else if (remaining.length !== pending.length) {
            unclassifiedInteractionsByProviderThreadId.set(
              providerThreadId,
              remaining,
            );
          }
        }
      }
    }

    return materialized;
  }

  function isTrackedSubAgentOpen(tracked: CodexTrackedSubAgent): boolean {
    return !tracked.terminal || tracked.pendingFollowups > 0;
  }

  function completeCodexTrackedSubAgent(args: {
    status: "completed" | "failed" | "interrupted";
    tracked: CodexTrackedSubAgent;
  }): ThreadDelta | null {
    const wasOpen = isTrackedSubAgentOpen(args.tracked);
    const alreadyTerminal = args.tracked.terminal;
    args.tracked.terminal = true;
    clearTrackedSubAgentLinks(args.tracked);

    if (alreadyTerminal && args.tracked.pendingFollowups > 0) {
      args.tracked.pendingFollowups -= 1;
    }

    if (args.tracked.pendingFollowups > 0) {
      rearmTrackedSubAgent(args.tracked);
    }

    if (!wasOpen || isTrackedSubAgentOpen(args.tracked)) {
      return null;
    }

    return buildCodexSubAgentCloseDelta(args);
  }

  function translateCodexSubAgentActivity(
    event: CodexBridgeEnvelope,
  ): ThreadDelta[] | null {
    const activity = parseCodexSubAgentActivityEvent(event);

    if (!activity) {
      return null;
    }

    switch (activity.item.kind) {
      case "completed":
        return [];
      case "started": {
        if (trackedSubAgentsByCallId.has(activity.item.id)) {
          return [];
        }

        const existing = findTrackedSubAgentByAgentThreadId(
          activity.item.agentThreadId,
        );

        if (
          existing?.parentTurnId === activity.turnId &&
          existing.callId.startsWith("codex-child:")
        ) {
          return [];
        }

        return beginCodexTrackedSubAgent(activity);
      }

      case "interacted": {
        if (processedSubAgentInteractionIds.has(activity.item.id)) {
          return [];
        }

        processedSubAgentInteractionIds.add(activity.item.id);

        const interactionKind = consumeCodexInteractionKind({
          callId: activity.item.id,
          providerThreadId: activity.providerThreadId,
        });

        if (interactionKind === "message") {
          return [];
        }

        const tracked = findTrackedSubAgentByAgentThreadId(
          activity.item.agentThreadId,
        );

        if (tracked && !tracked.terminal) {
          return [];
        }

        if (
          interactionKind === "followup" ||
          childrenAwaitingDelegation.get(activity.item.agentThreadId)
            ?.notifications.length
        ) {
          return materializeCodexFollowup(activity);
        }

        queueUnclassifiedCodexInteraction(activity);

        return [];
      }

      case "interrupted": {
        const callId = trackedSubAgentCallIdsByAgentThreadId.get(
          activity.item.agentThreadId,
        );

        const tracked = callId
          ? trackedSubAgentsByCallId.get(callId)
          : undefined;

        if (!tracked) {
          return [];
        }

        const completed = completeCodexTrackedSubAgent({
          tracked,
          status: "interrupted",
        });

        return completed ? [completed] : [];
      }
    }
  }

  function completeFinishedCodexSubAgentTurns(
    deltas: ThreadDelta[],
  ): ThreadDelta[] {
    const completedDeltas: ThreadDelta[] = [];

    for (const delta of deltas) {
      completedDeltas.push(delta);

      if (
        delta.kind !== "turn.boundary" ||
        delta.providerTurnId === undefined
      ) {
        continue;
      }

      const callId = delegationParentToolCallIdsByTurnId.get(
        delta.providerTurnId,
      );

      const tracked = callId ? trackedSubAgentsByCallId.get(callId) : undefined;

      if (!tracked) {
        continue;
      }

      const completed = completeCodexTrackedSubAgent({
        tracked,
        status: delta.status,
      });

      if (completed) {
        completedDeltas.push(completed);
      }
    }

    return completedDeltas;
  }

  function consumeCodexRawResponseItem(
    event: CodexBridgeEnvelope,
  ): ThreadDelta[] | null {
    if (event.method !== "rawResponseItem/completed") return null;

    const paramsResult = codexRawResponseItemCompletedParamsSchema.safeParse(
      event.params,
    );

    if (!paramsResult.success) {
      return [];
    }

    const { threadId: providerThreadId, item } = paramsResult.data;

    if (item.type === "function_call") {
      if (item.name === "followup_task" || item.name === "send_message") {
        const pendingActivity = takeUnclassifiedCodexInteraction({
          callId: item.call_id,
          providerThreadId,
        });

        if (pendingActivity) {
          return item.name === "followup_task"
            ? materializeCodexFollowup(pendingActivity)
            : [];
        }

        if (!processedSubAgentInteractionIds.has(item.call_id)) {
          const interactionKinds =
            interactionKindsByProviderThreadId.get(providerThreadId) ??
            new Map<string, CodexInteractionKind>();

          interactionKinds.set(
            item.call_id,
            item.name === "followup_task" ? "followup" : "message",
          );
          interactionKindsByProviderThreadId.set(
            providerThreadId,
            interactionKinds,
          );
        }

        return [];
      }

      if (!CODEX_SHELL_TOOL_NAMES.has(item.name)) {
        return [];
      }

      getRawCommandOutputState(providerThreadId).shellToolCallIds.add(
        item.call_id,
      );

      return [];
    }

    if (item.type === "function_call_output") {
      const rawCommandOutputState =
        rawCommandOutputStateByProviderThreadId.get(providerThreadId);

      if (!rawCommandOutputState) {
        return [];
      }

      if (!rawCommandOutputState.shellToolCallIds.has(item.call_id)) {
        pruneRawCommandOutputState(providerThreadId);

        return [];
      }

      const recoveredOutput = extractRecoveredCommandOutput(item.output);

      if (recoveredOutput.kind !== "unparseable") {
        rawCommandOutputState.capturedCommandOutputByCallId.set(
          item.call_id,
          recoveredOutput,
        );
      } else {
        rawCommandOutputState.shellToolCallIds.delete(item.call_id);
      }

      const pendingCloseDelta =
        rawCommandOutputState.pendingCloseDeltaByCallId.get(item.call_id);

      if (pendingCloseDelta) {
        rawCommandOutputState.pendingCloseDeltaByCallId.delete(item.call_id);

        const capturedOutput = consumeCapturedCommandOutput({
          commandExecutionId: item.call_id,
          providerThreadId,
        });

        return [repairCommandCloseDelta(pendingCloseDelta, capturedOutput)];
      }

      pruneRawCommandOutputState(providerThreadId);

      return [];
    }

    if (item.type === "local_shell_call") {
      return [];
    }

    if (
      item.type === "custom_tool_call" ||
      item.type === "custom_tool_call_output"
    ) {
      return [];
    }

    return [];
  }

  function reconcileRawCommandOutputLifecycle(
    deltas: ThreadDelta[],
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    const reconciledDeltas: ThreadDelta[] = [];

    for (const delta of deltas) {
      if (delta.kind === "turn.boundary" && providerThreadId !== undefined) {
        const state =
          rawCommandOutputStateByProviderThreadId.get(providerThreadId);

        if (state) {
          reconciledDeltas.push(...state.pendingCloseDeltaByCallId.values());
        }

        rawCommandOutputStateByProviderThreadId.delete(providerThreadId);
      }

      reconciledDeltas.push(delta);
    }

    return reconciledDeltas;
  }

  function consumeCapturedCommandOutput(args: {
    commandExecutionId: string;
    providerThreadId: string;
  }): CodexCapturedCommandOutput | undefined {
    const rawCommandOutputState = rawCommandOutputStateByProviderThreadId.get(
      args.providerThreadId,
    );

    if (!rawCommandOutputState) {
      return undefined;
    }

    const capturedOutput =
      rawCommandOutputState.capturedCommandOutputByCallId.get(
        args.commandExecutionId,
      );

    rawCommandOutputState.shellToolCallIds.delete(args.commandExecutionId);
    rawCommandOutputState.capturedCommandOutputByCallId.delete(
      args.commandExecutionId,
    );
    pruneRawCommandOutputState(args.providerThreadId);

    return capturedOutput;
  }

  function repairCommandCloseDelta(
    delta: CommandCloseDelta,
    capturedOutput: CodexCapturedCommandOutput | undefined,
  ): ThreadDelta {
    if (capturedOutput === undefined) {
      return delta;
    }

    if (
      capturedOutput.kind === "recovered" &&
      delta.item.aggregatedOutput === capturedOutput.output
    ) {
      return delta;
    }

    if (capturedOutput.kind === "empty") {
      if (delta.item.aggregatedOutput === undefined) {
        return delta;
      }

      const { aggregatedOutput: _aggregatedOutput, ...shapeWithoutOutput } =
        delta.item;

      return { ...delta, item: shapeWithoutOutput };
    }

    return {
      ...delta,
      item: { ...delta.item, aggregatedOutput: capturedOutput.output },
    };
  }

  function isCommandCloseDelta(delta: ThreadDelta): delta is CommandCloseDelta {
    return delta.kind === "item.close" && delta.item.type === "command";
  }

  function applyRecoveredCommandOutput(
    deltas: ThreadDelta[],
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    const repairedDeltas: ThreadDelta[] = [];

    for (const delta of deltas) {
      if (
        !isCommandCloseDelta(delta) ||
        delta.key.providerItemId === undefined ||
        providerThreadId === undefined
      ) {
        repairedDeltas.push(delta);
        continue;
      }

      const callId = delta.key.providerItemId;

      const rawCommandOutputState =
        rawCommandOutputStateByProviderThreadId.get(providerThreadId);

      if (!rawCommandOutputState?.capturedCommandOutputByCallId.has(callId)) {
        if (rawCommandOutputState?.shellToolCallIds.has(callId)) {
          rawCommandOutputState.pendingCloseDeltaByCallId.set(callId, delta);
          continue;
        }

        repairedDeltas.push(delta);
        continue;
      }

      const capturedOutput = consumeCapturedCommandOutput({
        commandExecutionId: callId,
        providerThreadId,
      });

      repairedDeltas.push(repairCommandCloseDelta(delta, capturedOutput));
    }

    return repairedDeltas;
  }

  function resetRateLimits(): void {
    eventTranslationState.rateLimitsByLimitId.clear();
    eventTranslationState.latestRateLimitId = "codex";
  }

  function recoverRateLimits(
    response: z.output<typeof codexRateLimitReadResponseSchema> | null,
  ): ThreadDelta[] {
    const preferredLimitId = eventTranslationState.latestRateLimitId;
    eventTranslationState.rateLimitsByLimitId.clear();
    const snapshots = response?.rateLimitsByLimitId ?? null;

    if (response === null) {
      applyCodexRateLimitUpdate(eventTranslationState, {
        limitId: preferredLimitId,
      });
    } else if (snapshots === null || Object.keys(snapshots).length === 0) {
      applyCodexRateLimitUpdate(eventTranslationState, response.rateLimits);
    } else {
      for (const [limitId, snapshot] of Object.entries(snapshots)) {
        applyCodexRateLimitUpdate(eventTranslationState, {
          ...snapshot,
          limitId: snapshot.limitId ?? limitId,
        });
      }
    }

    eventTranslationState.latestRateLimitId = preferredLimitId;

    return [
      {
        kind: "provider.rateLimits",
        rateLimits: normalizeCodexRateLimits(
          eventTranslationState,
          preferredLimitId,
        ),
      },
    ];
  }

  function translateEnvelope(
    envelope: CodexBridgeEnvelope,
    providerThreadId: string | undefined,
  ): ThreadDelta[] {
    const closedThreadDeltas = clearClosedThreadState(envelope);

    if (closedThreadDeltas.length > 0) {
      return closedThreadDeltas;
    }

    const rawResponseDeltas = consumeCodexRawResponseItem(envelope);

    if (rawResponseDeltas !== null) {
      return rawResponseDeltas;
    }

    const subAgentActivityDeltas = translateCodexSubAgentActivity(envelope);

    if (subAgentActivityDeltas !== null) {
      return reconcileRawCommandOutputLifecycle(
        applyRecoveredCommandOutput(subAgentActivityDeltas, providerThreadId),
        providerThreadId,
      );
    }

    const parentLinkedDeltas = materializeUnclassifiedCodexInteractions(
      translateCodexEventToDeltas(envelope, eventTranslationState),
      providerThreadId,
    );

    const translatedDeltas = parentLinkedDeltas.flatMap((delta) =>
      attachAcceptedInputCorrelation(delta, providerThreadId),
    );

    const completedSubAgentDeltas =
      completeFinishedCodexSubAgentTurns(translatedDeltas);

    return reconcileRawCommandOutputLifecycle(
      applyRecoveredCommandOutput(completedSubAgentDeltas, providerThreadId),
      providerThreadId,
    );
  }

  function compactAdjacentTextDeltas(
    deltas: readonly ThreadDelta[],
  ): ThreadDelta[] {
    if (deltas.length < 2) return [...deltas];

    const compacted: ThreadDelta[] = [];

    for (const delta of deltas) {
      const previous = compacted.at(-1);

      if (
        previous !== undefined &&
        (delta.kind === "item.textDelta" ||
          delta.kind === "item.outputDelta") &&
        previous.kind === delta.kind &&
        previous.channel === delta.channel &&
        previous.providerTurnId === delta.providerTurnId &&
        previous.noTurnFallback === delta.noTurnFallback &&
        previous.key.providerItemId === delta.key.providerItemId &&
        previous.key.channel === delta.key.channel &&
        previous.key.parentRef === delta.key.parentRef
      ) {
        compacted[compacted.length - 1] = {
          ...previous,
          text: `${previous.text}${delta.text}`,
        };
        continue;
      }

      compacted.push(delta);
    }

    return compacted;
  }

  function releaseChild(
    threadId: string,
    pending: PendingChild,
  ): ThreadDelta[] {
    childrenAwaitingDelegation.delete(threadId);

    if (pending.notifications.length === 0) return [];

    const deltas: ThreadDelta[] = [];

    if (!delegationParentToolCallIdsByProviderThreadId.has(threadId)) {
      const { parentThreadId } = pending;

      const turnId = parentThreadId
        ? eventTranslationState.openTurnsByThreadId.get(parentThreadId)?.turnId
        : undefined;

      const id = `codex-child:${threadId}:${turnId ?? "unlinked"}`;

      if (parentThreadId && turnId) {
        deltas.push(
          ...beginCodexTrackedSubAgent({
            providerThreadId: parentThreadId,
            turnId,
            item: {
              type: "subAgentActivity",
              id,
              kind: "started",
              agentThreadId: threadId,
              agentPath: "Codex agent",
            },
          }),
        );
      } else {
        delegationParentToolCallIdsByProviderThreadId.set(threadId, id);
      }
    }

    for (const notification of pending.notifications) {
      deltas.push(...routeNotification(notification, threadId));
    }

    return compactAdjacentTextDeltas(deltas);
  }

  function releasePendingChildren(
    parentId: string,
    closing = true,
  ): ThreadDelta[] {
    const deltas: ThreadDelta[] = [];

    for (const [threadId, pending] of childrenAwaitingDelegation) {
      if (
        pending.parentThreadId === parentId ||
        (closing && threadId === parentId)
      ) {
        deltas.push(...releaseChild(threadId, pending));

        const open = eventTranslationState.openTurnsByThreadId.get(threadId);

        if (closing && open) {
          deltas.push(
            ...routeNotification(
              {
                method: "turn/completed",
                params: {
                  threadId,
                  turn: { id: open.turnId, status: "failed" },
                },
              },
              threadId,
            ),
          );
        }
      }
    }

    return deltas;
  }

  function routeNotification(
    envelope: CodexBridgeEnvelope,
    threadId: string | undefined,
  ): ThreadDelta[] {
    if (!threadId) return translateEnvelope(envelope, threadId);
    const opens = envelope.method === "turn/started";
    const closes = envelope.method === "turn/completed";
    const pending = childrenAwaitingDelegation.get(threadId);

    const isChild =
      pending !== undefined ||
      delegationParentToolCallIdsByProviderThreadId.has(threadId) ||
      trackedSubAgentCallIdsByAgentThreadId.has(threadId);

    const turnId =
      isChild && (opens || closes)
        ? codexTurnLifecyclePeekSchema.safeParse(envelope.params).data?.turn.id
        : envelope.params?.turnId;

    const earlier: ThreadDelta[] = [];

    if (isChild && typeof turnId === "string") {
      if (finishedChildTurns.has(turnId)) return [];

      const alreadyOpen =
        eventTranslationState.openTurnsByThreadId.get(threadId)?.turnId ===
        turnId;

      if (opens && alreadyOpen) return [];

      const item = envelope.method.startsWith("item/");

      if (pending) {
        pending.notifications.push(envelope);

        if (opens || item) {
          const activity = takeUnclassifiedCodexInteraction({
            providerThreadId: threadId,
            startedTurnId: turnId,
          });

          if (activity)
            return [
              ...materializeCodexFollowup(activity),
              ...releaseChild(threadId, pending),
            ];
        }

        return pending.notifications.length < MAX_PENDING_CHILD_NOTIFICATIONS
          ? []
          : releaseChild(threadId, pending);
      }

      if (!alreadyOpen && (closes || item)) {
        earlier.push(
          ...translateEnvelope(
            {
              method: "turn/started",
              params: { threadId, turn: { id: turnId, status: "inProgress" } },
            },
            threadId,
          ),
        );
      }

      if (closes) {
        finishedChildTurns.add(turnId);

        if (finishedChildTurns.size > MAX_RESPONSE_HANDLED_TURNS_PER_THREAD) {
          const oldest = finishedChildTurns.values().next().value;

          if (oldest !== undefined) finishedChildTurns.delete(oldest);
        }
      }
    }

    if (closes) earlier.push(...releasePendingChildren(threadId, false));
    const deltas = translateEnvelope(envelope, threadId);

    if (childrenAwaitingDelegation.size !== 0) {
      for (const delta of deltas) {
        if (
          (delta.kind !== "item.open" && delta.kind !== "item.close") ||
          delta.item.type !== "delegation"
        )
          continue;
        const childId = delta.item.childRef;
        const child = childrenAwaitingDelegation.get(childId);

        if (child) deltas.push(...releaseChild(childId, child));
      }
    }

    return earlier.length ? [...earlier, ...deltas] : deltas;
  }

  function translateEvent(event: ProviderRuntimeEvent): ThreadDelta[] {
    if (consumeResponseHandledTurnLifecycle(event)) return [];
    const parsed = codexBridgeEnvelopeSchema.safeParse(event);

    if (!parsed.success) return [];

    return routeNotification(
      parsed.data,
      extractCodexProviderThreadId(parsed.data),
    );
  }

  function configureInjectedTools(tools: readonly CodexInjectedTool[]): void {
    setCodexInjectedTools(eventTranslationState, tools);
  }

  function isSubAgentOpen(agentThreadId: string): boolean {
    const tracked = findTrackedSubAgentByAgentThreadId(agentThreadId);

    return tracked !== undefined && isTrackedSubAgentOpen(tracked);
  }

  return {
    activateThreadGitWritableRoots,
    recoverRateLimits,
    resetRateLimits,
    clearExitedChildThreadState,
    configureInjectedTools,
    getThreadGitWritableRoots,
    isSubAgentOpen,
    observeChildThread,
    openTurnFromStartResponse,
    prepareTurnStart: queueNativeTurnStartClientRequestId,
    prepareWorkspaceWriteGitRoots,
    translateEvent,
  };
}

interface CodexSubAgentActivityEvent {
  item: CodexSubAgentActivityItem;
  providerThreadId: string;
  turnId: string;
}

interface CodexTrackedSubAgent {
  agentPath: string;
  agentThreadId: string;
  callId: string;
  parentProviderThreadId: string;
  parentToolCallId?: string;
  parentTurnId: string;
  pendingFollowups: number;
  terminal: boolean;
}

function parseCodexSubAgentActivityEvent(
  event: CodexBridgeEnvelope,
): CodexSubAgentActivityEvent | null {
  const { params } = event;

  if (event.method !== "item/completed" || !params) return null;

  const candidate = params.item;

  if (
    !candidate ||
    typeof candidate !== "object" ||
    !("type" in candidate) ||
    candidate.type !== "subAgentActivity"
  )
    return null;

  const item = codexSubAgentActivityItemSchema.safeParse(candidate);

  if (
    !item.success ||
    typeof params.threadId !== "string" ||
    typeof params.turnId !== "string"
  ) {
    return null;
  }

  return {
    item: item.data,
    providerThreadId: params.threadId,
    turnId: params.turnId,
  };
}

function buildSubAgentDelegationShape(
  tracked: CodexTrackedSubAgent,
): DeltaItemShape {
  return {
    type: "delegation",
    childRef: tracked.agentThreadId,
    label: tracked.agentPath,
    background: false,
  };
}

function buildCodexSubAgentOpenDelta(
  tracked: CodexTrackedSubAgent,
): ThreadDelta {
  return {
    kind: "item.open",
    key: {
      providerItemId: tracked.callId,
      ...(tracked.parentToolCallId
        ? { parentRef: tracked.parentToolCallId }
        : {}),
    },
    item: buildSubAgentDelegationShape(tracked),
    presentation: subAgentPresentation(tracked.agentPath),
    providerTurnId: tracked.parentTurnId,
  };
}

function buildCodexSubAgentCloseDelta(args: {
  status: Exclude<ThreadEventItemStatus, "pending">;
  tracked: CodexTrackedSubAgent;
}): ThreadDelta {
  return {
    kind: "item.close",
    key: {
      providerItemId: args.tracked.callId,
      ...(args.tracked.parentToolCallId
        ? { parentRef: args.tracked.parentToolCallId }
        : {}),
    },
    status: args.status,
    item: buildSubAgentDelegationShape(args.tracked),
    presentation: subAgentPresentation(args.tracked.agentPath),
    providerTurnId: args.tracked.parentTurnId,
  };
}
