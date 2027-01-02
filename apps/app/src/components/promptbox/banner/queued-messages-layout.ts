import type { ThreadQueuedMessage } from "@omnyo/domain";
import { queuedMessageHasWaitLine } from "@/lib/queued-message-wait";

const TRAY_CHROME_HEIGHT = 1;

export const QUEUED_MESSAGES_ROW_HEIGHT = 33;

const TRAY_VISIBLE_ROWS = 4;

const TRAILING_BOUNDARY_HEIGHT = 12;

const SECOND_LINE_HEIGHT = 16;

const SENDER_PILL_LINE_HEIGHT = 22;

export const QUEUED_MESSAGES_COLLAPSED_HEIGHT =
  TRAY_CHROME_HEIGHT + QUEUED_MESSAGES_ROW_HEIGHT;

function getQueuedMessageRowHeight(
  queuedMessage: ThreadQueuedMessage,
  processingMessageId: string | null,
): number {
  const hasSecondLine =
    queuedMessage.senderThreadId !== null ||
    queuedMessage.initiator !== "user" ||
    queuedMessageHasWaitLine(queuedMessage) ||
    queuedMessage.id === processingMessageId;

  if (!hasSecondLine) return QUEUED_MESSAGES_ROW_HEIGHT;

  return (
    QUEUED_MESSAGES_ROW_HEIGHT +
    (queuedMessage.senderThreadId !== null
      ? SENDER_PILL_LINE_HEIGHT
      : SECOND_LINE_HEIGHT)
  );
}

export function queuedMessagesEndOnGroupBoundary(
  queuedMessages: readonly ThreadQueuedMessage[],
): boolean {
  if (queuedMessages.length < 2) return false;

  const firstUngroupedIndex = queuedMessages.findIndex(
    (queuedMessage) => !queuedMessage.groupWithNext,
  );

  return (
    firstUngroupedIndex === -1 ||
    firstUngroupedIndex === queuedMessages.length - 1
  );
}

export function getQueuedMessagesCollapsedHeight({
  queuedMessages,
  processingMessageId,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
}): number {
  const nextMessage = queuedMessages[0];

  return nextMessage === undefined
    ? QUEUED_MESSAGES_COLLAPSED_HEIGHT
    : TRAY_CHROME_HEIGHT +
        getQueuedMessageRowHeight(nextMessage, processingMessageId);
}

export function getQueuedMessagesDrawerHeight({
  queuedMessages,
  processingMessageId,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
}): number {
  if (!queuedMessages.length) return QUEUED_MESSAGES_COLLAPSED_HEIGHT;

  const visible = queuedMessages.slice(0, TRAY_VISIBLE_ROWS);

  const height = visible.reduce(
    (total, message) =>
      total + getQueuedMessageRowHeight(message, processingMessageId),
    TRAY_CHROME_HEIGHT,
  );

  return visible.length === queuedMessages.length &&
    queuedMessagesEndOnGroupBoundary(visible)
    ? height + TRAILING_BOUNDARY_HEIGHT
    : height;
}

export function getPendingQueuedMessagesDrawerHeight(
  queuedMessageCount: number,
): number {
  return (
    TRAY_CHROME_HEIGHT +
    Math.min(TRAY_VISIBLE_ROWS, Math.max(1, queuedMessageCount)) *
      QUEUED_MESSAGES_ROW_HEIGHT
  );
}
