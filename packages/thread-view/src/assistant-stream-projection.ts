import type {
  EventProjectionAssistantTextMessage,
  EventProjectionMessage,
} from "./event-projection-types.js";
import {
  flushToolActivityBeforeNonToolMessage,
  type ToolActivityProjectionState,
} from "./tool-activity-projection.js";
import {
  flushVisibleTextBuffer,
  getVisibleTextBufferText,
  type VisibleTextBuffer,
} from "./visible-text-buffer.js";

export type OpenAssistantStreamState =
  | {
      kind: "open-hidden";
      message: EventProjectionAssistantTextMessage;
      buffer: VisibleTextBuffer;
    }
  | {
      kind: "open-visible";
      message: EventProjectionAssistantTextMessage;
      buffer: VisibleTextBuffer;
    };

export interface AssistantStreamProjectionState extends ToolActivityProjectionState {
  messages: EventProjectionMessage[];
  openAssistantStreamsByKey: Map<string, OpenAssistantStreamState>;
  finalizedAssistantMessageKeys: Set<string>;
}

export function createAssistantStreamProjectionState(): Pick<
  AssistantStreamProjectionState,
  "openAssistantStreamsByKey" | "finalizedAssistantMessageKeys"
> {
  return {
    openAssistantStreamsByKey: new Map(),
    finalizedAssistantMessageKeys: new Set(),
  };
}

interface SyncAssistantStreamMessageArgs {
  messageKey: string;
  state: AssistantStreamProjectionState;
  status: EventProjectionAssistantTextMessage["status"];
  stream: OpenAssistantStreamState;
}

export function syncAssistantStreamMessage(
  args: SyncAssistantStreamMessageArgs,
): void {
  const text = getVisibleTextBufferText(args.stream.buffer);

  if (!text) {
    if (args.status === "completed") {
      args.stream.message.status = "completed";
    }

    return;
  }

  args.stream.message.text = text;
  args.stream.message.status = args.status;

  if (args.stream.kind === "open-visible") {
    return;
  }

  flushToolActivityBeforeNonToolMessage(args.state);
  args.state.messages.push(args.stream.message);
  args.state.openAssistantStreamsByKey.set(args.messageKey, {
    kind: "open-visible",
    message: args.stream.message,
    buffer: args.stream.buffer,
  });
}

function flushAssistantStreams(
  state: AssistantStreamProjectionState,
  shouldFlush: (message: EventProjectionAssistantTextMessage) => boolean,
): void {
  const pendingStreams = Array.from(state.openAssistantStreamsByKey.entries())
    .filter(([, stream]) => shouldFlush(stream.message))
    .sort(
      (left, right) =>
        left[1].message.sourceSeqStart - right[1].message.sourceSeqStart ||
        left[1].message.sourceSeqEnd - right[1].message.sourceSeqEnd ||
        left[1].message.createdAt - right[1].message.createdAt,
    );

  for (const [messageKey, stream] of pendingStreams) {
    flushVisibleTextBuffer(stream.buffer);
    syncAssistantStreamMessage({
      messageKey,
      state,
      status: "completed",
      stream,
    });
    state.finalizedAssistantMessageKeys.add(messageKey);
    state.openAssistantStreamsByKey.delete(messageKey);
  }
}

export function flushBufferedAssistantMessages(
  state: AssistantStreamProjectionState,
): void {
  flushAssistantStreams(state, () => true);
}

export function flushBufferedAssistantMessagesForTurn(
  state: AssistantStreamProjectionState,
  turnId: string,
): void {
  flushAssistantStreams(
    state,
    (message) =>
      message.scope.kind === "turn" && message.scope.turnId === turnId,
  );
}
