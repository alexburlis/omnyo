import type {
  TimelineConversationRow,
  TimelineRow,
} from "@omnyo/server-contract";

export type DecisionBackgroundMessage = Extract<
  TimelineConversationRow,
  { role: "assistant" }
>;

const MAX_BACKGROUND_MESSAGES = 10;

export function flattenThreadRows(rows: readonly TimelineRow[]): TimelineRow[] {
  const flat: TimelineRow[] = [];

  const visit = (source: readonly TimelineRow[]) => {
    for (const row of source) {
      flat.push(row);

      if (row.kind === "turn" && row.children !== null) visit(row.children);
    }
  };

  visit(rows);

  return flat;
}

export function isBackgroundMessage(
  row: TimelineRow,
): row is DecisionBackgroundMessage {
  return (
    row.kind === "conversation" &&
    row.role === "assistant" &&
    row.status !== "streaming" &&
    row.text.trim() !== ""
  );
}

export function selectDecisionBackgroundMessages(
  rows: readonly TimelineRow[],
  options: { askedAt: number; interactionId?: string },
): DecisionBackgroundMessage[] {
  const flat = flattenThreadRows(rows);

  const anchorIndex =
    options.interactionId === undefined
      ? -1
      : flat.findIndex(
          (row) =>
            row.kind === "work" &&
            row.workKind === "question" &&
            row.interactionId === options.interactionId,
        );

  const messages: DecisionBackgroundMessage[] = [];

  for (let i = (anchorIndex < 0 ? flat.length : anchorIndex) - 1; i >= 0; i--) {
    const row = flat[i]!;

    if (!isBackgroundMessage(row)) continue;

    if (anchorIndex < 0 && row.createdAt > options.askedAt) continue;
    messages.push(row);

    if (messages.length === MAX_BACKGROUND_MESSAGES) break;
  }

  return messages;
}
