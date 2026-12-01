import type { ActiveThinking } from "@omnyo/domain";
import type { EventMeta } from "./event-decode.js";
import type {
  BuildEventProjectionMessagesOptions,
  EventProjectionMessage,
  EventProjectionOperationMessage,
} from "./event-projection-types.js";
import { durationToCompactString, messageId } from "./format-helpers.js";
import { eventProjectionMessageTurnScopeFields } from "./message-scope.js";
import {
  createVisibleTextBuffer,
  getVisibleTextBufferFullText,
  getVisibleTextBufferText,
  setVisibleTextBuffer,
  appendVisibleTextBuffer,
  type VisibleTextBuffer,
} from "./visible-text-buffer.js";
import {
  createBufferedTextInstanceKey,
  type BufferedTextInstanceIdentity,
} from "./buffered-text-identity.js";

interface ActiveThinkingLifecycle {
  messageKey: string;
  parentToolCallId: string | null;
  sourceSeqStart: number;
  startedAt: number;
  threadId: string;
  turnId: string;
  updatedAt: number;
  updatedSeq: number;
}

export interface OpenReasoningEntry {
  lifecycle: ActiveThinkingLifecycle;
  textBuffer: VisibleTextBuffer;
  deltaText: { content: string; summary: string };
}

export type SettledReasoningState =
  | {
      kind: "awaiting-completion";
      message: EventProjectionOperationMessage;
    }
  | { kind: "finalized" };

interface ReasoningTurnLifecycleState {
  closedTurnIds: Set<string>;
  openTurnIds: Set<string>;
}

export interface ReasoningProjectionState {
  openReasoningByKey: Map<string, OpenReasoningEntry>;
  settledReasoningByKey: Map<string, SettledReasoningState>;
}

interface ReasoningLifecycleHostState
  extends ReasoningProjectionState, ReasoningTurnLifecycleState {
  messages: EventProjectionMessage[];
}

interface UpsertReasoningLifecycleArgs {
  identity: BufferedTextInstanceIdentity | null;
  meta: EventMeta;
  parentToolCallId: string | undefined;
  state: ReasoningLifecycleHostState;
  threadId: string;
}

type ReasoningCompletionStatus = Extract<
  EventProjectionOperationMessage["status"],
  "completed" | "interrupted"
>;

const MAX_REASONING_DETAIL_CHARS = 32_000;

const REASONING_DETAIL_TRUNCATION_SUFFIX_TAIL = " more characters truncated]";

function normalizeReasoningDetail(detail: string): string {
  const trimmed = detail.trim();

  if (trimmed.length <= MAX_REASONING_DETAIL_CHARS) {
    return trimmed;
  }

  const dropped = trimmed.length - MAX_REASONING_DETAIL_CHARS;

  return `${trimmed.slice(0, MAX_REASONING_DETAIL_CHARS)}\n…[${dropped.toLocaleString("en-US")}${REASONING_DETAIL_TRUNCATION_SUFFIX_TAIL}`;
}

interface FinalizeReasoningLifecycleArgs {
  identity: BufferedTextInstanceIdentity | null;
  meta: EventMeta;
  state: ReasoningLifecycleHostState;
  status: ReasoningCompletionStatus;
  text: string | null;
}

interface FinalizeOpenReasoningLifecyclesArgs {
  meta: EventMeta;
  state: ReasoningLifecycleHostState;
  status: ReasoningCompletionStatus;
}

interface FinalizeOpenReasoningLifecyclesForTurnArgs extends FinalizeOpenReasoningLifecyclesArgs {
  turnId: string;
}

export function createReasoningProjectionState(): ReasoningProjectionState {
  return {
    openReasoningByKey: new Map(),
    settledReasoningByKey: new Map(),
  };
}

function isNewerActiveThinkingLifecycle(
  candidate: ActiveThinkingLifecycle,
  current: ActiveThinkingLifecycle,
): boolean {
  if (candidate.updatedSeq !== current.updatedSeq) {
    return candidate.updatedSeq > current.updatedSeq;
  }

  return candidate.updatedAt > current.updatedAt;
}

function findLatestOpenReasoningEntry(
  openReasoningByKey: ReadonlyMap<string, OpenReasoningEntry>,
): OpenReasoningEntry | null {
  let latestEntry: OpenReasoningEntry | null = null;

  for (const entry of openReasoningByKey.values()) {
    if (
      latestEntry === null ||
      isNewerActiveThinkingLifecycle(entry.lifecycle, latestEntry.lifecycle)
    ) {
      latestEntry = entry;
    }
  }

  return latestEntry;
}

function getOpenEntryActiveThinkingText(entry: OpenReasoningEntry): string {
  return getVisibleTextBufferText(entry.textBuffer)?.trim() ?? "";
}

export function buildProjectionActiveThinking(
  state: ReasoningProjectionState,
  threadStatus: BuildEventProjectionMessagesOptions["threadStatus"],
): ActiveThinking | null {
  if (threadStatus !== "active") {
    return null;
  }

  const latestEntry = findLatestOpenReasoningEntry(state.openReasoningByKey);

  if (!latestEntry) {
    return null;
  }

  return {
    id: messageId(
      latestEntry.lifecycle.threadId,
      "op",
      `reasoning:${latestEntry.lifecycle.messageKey}`,
    ),
    text: getOpenEntryActiveThinkingText(latestEntry),
    startedAt: latestEntry.lifecycle.startedAt,
    updatedAt: latestEntry.lifecycle.updatedAt,
  };
}

export function upsertReasoningLifecycle(
  args: UpsertReasoningLifecycleArgs,
): void {
  if (!args.identity) {
    return;
  }

  const messageKey = createBufferedTextInstanceKey(args.identity);

  if (args.state.closedTurnIds.has(args.identity.turnId)) {
    return;
  }

  if (args.state.settledReasoningByKey.has(messageKey)) {
    return;
  }

  args.state.openTurnIds.add(args.identity.turnId);

  const existingEntry = args.state.openReasoningByKey.get(messageKey);

  if (existingEntry) {
    existingEntry.lifecycle.updatedAt = args.meta.createdAt;
    existingEntry.lifecycle.updatedSeq = args.meta.seq;

    return;
  }

  args.state.openReasoningByKey.set(messageKey, {
    lifecycle: {
      messageKey,
      parentToolCallId: args.parentToolCallId ?? null,
      sourceSeqStart: args.meta.seq,
      startedAt: args.meta.createdAt,
      threadId: args.threadId,
      turnId: args.identity.turnId,
      updatedAt: args.meta.createdAt,
      updatedSeq: args.meta.seq,
    },
    textBuffer: createVisibleTextBuffer(),
    deltaText: { content: "", summary: "" },
  });
}

function takeAndSettleReasoningEntry(
  args: FinalizeOpenReasoningLifecyclesArgs & {
    messageKey: string;
    awaitingCompletion: boolean;
  },
): EventProjectionOperationMessage | null {
  const entry = args.state.openReasoningByKey.get(args.messageKey);
  args.state.openReasoningByKey.delete(args.messageKey);

  if (!entry) {
    if (!args.state.settledReasoningByKey.has(args.messageKey)) {
      args.state.settledReasoningByKey.set(args.messageKey, {
        kind: "finalized",
      });
    }

    return null;
  }

  const detail = getVisibleTextBufferFullText(entry.textBuffer);

  if (detail.trim().length === 0) {
    args.state.settledReasoningByKey.set(args.messageKey, {
      kind: "finalized",
    });

    return null;
  }

  const durationMs = args.meta.createdAt - entry.lifecycle.startedAt;

  const message: EventProjectionOperationMessage = {
    kind: "operation",
    id: messageId(
      entry.lifecycle.threadId,
      "op",
      `reasoning:${entry.lifecycle.messageKey}`,
    ),
    threadId: entry.lifecycle.threadId,
    sourceEvent: { seq: entry.lifecycle.sourceSeqStart, part: 0 },
    sourceSeqStart: entry.lifecycle.sourceSeqStart,
    sourceSeqEnd: args.meta.seq,
    createdAt: args.meta.createdAt,
    startedAt: entry.lifecycle.startedAt,
    completedAt: args.meta.createdAt,
    ...eventProjectionMessageTurnScopeFields(entry.lifecycle.turnId),
    ...(entry.lifecycle.parentToolCallId
      ? { parentToolCallId: entry.lifecycle.parentToolCallId }
      : {}),
    opType: "reasoning",
    title:
      durationMs > 0
        ? `Thought for ${durationToCompactString(durationMs)}`
        : "Thought",
    detail: normalizeReasoningDetail(detail),
    status: args.status,
  };

  args.state.messages.push(message);
  args.state.settledReasoningByKey.set(
    args.messageKey,
    args.awaitingCompletion
      ? { kind: "awaiting-completion", message }
      : { kind: "finalized" },
  );

  return message;
}

export function finalizeReasoningLifecycle(
  args: FinalizeReasoningLifecycleArgs,
): void {
  if (!args.identity) {
    return;
  }

  const messageKey = createBufferedTextInstanceKey(args.identity);
  const settled = args.state.settledReasoningByKey.get(messageKey);

  if (settled) {
    if (settled.kind === "awaiting-completion") {
      settled.message.sourceSeqEnd = args.meta.seq;

      if (args.text?.trim()) {
        settled.message.detail = normalizeReasoningDetail(args.text);
      }

      args.state.settledReasoningByKey.set(messageKey, { kind: "finalized" });
    }

    return;
  }

  takeAndSettleReasoningEntry({
    meta: args.meta,
    state: args.state,
    status: args.status,
    messageKey,
    awaitingCompletion: false,
  });
}

export function finalizeOpenReasoningLifecycles(
  args: FinalizeOpenReasoningLifecyclesArgs,
): void {
  for (const messageKey of Array.from(args.state.openReasoningByKey.keys())) {
    takeAndSettleReasoningEntry({
      ...args,
      messageKey,
      awaitingCompletion: true,
    });
  }
}

export function finalizeOpenReasoningLifecyclesForTurn(
  args: FinalizeOpenReasoningLifecyclesForTurnArgs,
): void {
  for (const [messageKey, entry] of Array.from(args.state.openReasoningByKey)) {
    if (entry.lifecycle.turnId !== args.turnId) {
      continue;
    }

    takeAndSettleReasoningEntry({
      ...args,
      messageKey,
      awaitingCompletion: true,
    });
  }
}

export function appendOpenReasoningDelta(
  state: ReasoningProjectionState,
  messageKey: string,
  deltaKind: "content" | "summary",
  text: string,
): void {
  const entry = state.openReasoningByKey.get(messageKey);

  if (!entry) {
    return;
  }

  entry.deltaText[deltaKind] += text;
  appendVisibleTextBuffer(entry.textBuffer, text);
}

export function setOpenReasoningFinalText(
  state: ReasoningProjectionState,
  messageKey: string,
  text: string,
): void {
  const entry = state.openReasoningByKey.get(messageKey);

  if (!entry) {
    return;
  }

  setVisibleTextBuffer(entry.textBuffer, text, true);
}

export function getOpenReasoningDeltaText(
  state: ReasoningProjectionState,
  messageKey: string,
): { content: string; summary: string } | undefined {
  return state.openReasoningByKey.get(messageKey)?.deltaText;
}

export function isReasoningProjectionKeyFinalized(
  state: ReasoningProjectionState,
  messageKey: string,
): boolean {
  return state.settledReasoningByKey.has(messageKey);
}
