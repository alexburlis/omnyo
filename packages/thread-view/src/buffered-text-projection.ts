import type { EventMeta } from "./event-decode.js";
import type { EventProjectionAssistantTextMessage } from "./event-projection-types.js";
import {
  syncAssistantStreamMessage,
  type OpenAssistantStreamState,
} from "./assistant-stream-projection.js";
import type { ProjectionState } from "./event-projection-state.js";
import {
  appendOpenReasoningDelta,
  isReasoningProjectionKeyFinalized,
  setOpenReasoningFinalText,
} from "./reasoning-lifecycle-projection.js";
import {
  appendVisibleTextBuffer,
  createVisibleTextBuffer,
  setVisibleTextBuffer,
} from "./visible-text-buffer.js";
import {
  createBufferedTextInstanceKey,
  type BufferedTextInstanceIdentity,
} from "./buffered-text-identity.js";

interface ProjectAssistantTextEventArgs {
  createMessage: (messageKey: string) => EventProjectionAssistantTextMessage;
  identity: BufferedTextInstanceIdentity | null;
  meta: EventMeta;
  mode: "delta" | "final";
  phase?: EventProjectionAssistantTextMessage["phase"];
  state: ProjectionState;
  text: string | null;
}

interface ProjectReasoningTextEventArgs {
  identity: BufferedTextInstanceIdentity | null;
  mode: "content-delta" | "final" | "summary-delta";
  state: ProjectionState;
  text: string | null;
}

function resolveAssistantStreamKey(
  args: Pick<ProjectAssistantTextEventArgs, "identity" | "mode" | "state">,
): string | null {
  if (!args.identity) {
    return null;
  }

  const messageKey = createBufferedTextInstanceKey(args.identity);

  const turnClosed = args.state.closedTurnIds.has(args.identity.turnId);

  if (turnClosed && args.mode !== "final") {
    return null;
  }

  if (args.state.finalizedAssistantMessageKeys.has(messageKey)) {
    return null;
  }

  if (!turnClosed) {
    args.state.openTurnIds.add(args.identity.turnId);
  }

  return messageKey;
}

function upsertOpenAssistantStream(args: {
  createMessage: (messageKey: string) => EventProjectionAssistantTextMessage;
  messageKey: string;
  meta: EventMeta;
  state: ProjectionState;
}): OpenAssistantStreamState {
  const existing = args.state.openAssistantStreamsByKey.get(args.messageKey);

  if (!existing) {
    const created: OpenAssistantStreamState = {
      kind: "open-hidden",
      message: args.createMessage(args.messageKey),
      buffer: createVisibleTextBuffer(),
    };

    args.state.openAssistantStreamsByKey.set(args.messageKey, created);

    return created;
  }

  existing.message.sourceSeqEnd = args.meta.seq;
  existing.message.createdAt = args.meta.createdAt;

  return existing;
}

export function projectAssistantTextEvent(
  args: ProjectAssistantTextEventArgs,
): boolean {
  if (!args.text) {
    return false;
  }

  const messageKey = resolveAssistantStreamKey(args);

  if (!messageKey) {
    return true;
  }

  const stream = upsertOpenAssistantStream({
    createMessage: args.createMessage,
    messageKey,
    meta: args.meta,
    state: args.state,
  });

  if (args.mode === "delta") {
    appendVisibleTextBuffer(stream.buffer, args.text);
    syncAssistantStreamMessage({
      messageKey,
      state: args.state,
      status: "streaming",
      stream,
    });

    return true;
  }

  if (args.phase) stream.message.phase = args.phase;
  setVisibleTextBuffer(stream.buffer, args.text, true);
  syncAssistantStreamMessage({
    messageKey,
    state: args.state,
    status: "completed",
    stream,
  });
  args.state.openAssistantStreamsByKey.delete(messageKey);
  args.state.finalizedAssistantMessageKeys.add(messageKey);

  return true;
}

export function projectReasoningTextEvent(
  args: ProjectReasoningTextEventArgs,
): boolean {
  if (!args.text) {
    return false;
  }

  if (!args.identity) {
    return true;
  }

  const messageKey = createBufferedTextInstanceKey(args.identity);

  if (args.state.closedTurnIds.has(args.identity.turnId)) {
    return true;
  }

  if (isReasoningProjectionKeyFinalized(args.state, messageKey)) {
    return true;
  }

  args.state.openTurnIds.add(args.identity.turnId);

  if (args.mode !== "final") {
    appendOpenReasoningDelta(
      args.state,
      messageKey,
      args.mode === "summary-delta" ? "summary" : "content",
      args.text,
    );

    return true;
  }

  setOpenReasoningFinalText(args.state, messageKey, args.text);

  return true;
}
