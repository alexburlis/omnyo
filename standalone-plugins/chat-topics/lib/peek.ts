import type { GlanceCard } from "./feed.ts";
import {
  cardLines,
  finishedNotReady,
  happenedWaitId,
  inboxSection,
  needsYouSubtitle,
  runningProgress,
  waitingCondition,
  waitingLabel,
  type InboxCommand,
  type InboxEntry,
  type RunningProgress,
} from "./inbox.ts";
import { INBOX_SECTION_LABEL } from "./inbox-order.ts";
import { cleanNeedsYouSubtitle } from "./subtitle.ts";

export interface PeekAction {
  command: InboxCommand;
  label: string;
  icon: string;
}

export interface PeekLine {
  label: string | null;
  text: string;
}

export interface PeekModel {
  state: string;
  meta: readonly string[];
  lines: readonly PeekLine[];
  progress: RunningProgress | null;
  actions: readonly PeekAction[];
}

export interface PeekPlace {
  project: string | null;
  host: string | null;
  branch: string | null;
}

export type PeekSection = "inbox" | "waiting" | "shelf" | "running";

export function runningStep(entry: InboxEntry, card: GlanceCard | null): string | null {
  if (card !== null && !card.stale && card.status === "working") {
    const step = cleanNeedsYouSubtitle(card.sidebarSummary ?? card.headline, entry.title);

    if (step !== null) return step;
  }

  return cleanNeedsYouSubtitle(entry.running?.label, entry.title);
}

function stateLabel(entry: InboxEntry, section: PeekSection): string {
  if (section === "shelf") return INBOX_SECTION_LABEL.shelf;

  if (entry.state === "blocked") return "Blocked";

  return INBOX_SECTION_LABEL[inboxSection(entry)];
}

function bodyLines(
  entry: InboxEntry,
  section: PeekSection,
  card: GlanceCard | null,
  now: number,
): PeekLine[] {
  const lines: PeekLine[] = [];
  const kind = section === "shelf" ? "shelf" : inboxSection(entry);

  if (kind === "run") {
    const step = runningStep(entry, card);

    if (step !== null) lines.push({ label: "Now", text: step });

    if (card !== null && !card.stale && card.next !== null && card.next.trim() !== "")
      lines.push({ label: "Next", text: card.next.trim() });
  } else if (kind === "need") {
    const question = needsYouSubtitle(entry);

    if (question !== null) lines.push({ label: "Asks", text: question });
  } else if (kind === "waiting") {
    const label = waitingLabel(entry, now);
    const condition = entry.waiting === null ? null : waitingCondition(entry.waiting);

    if (label !== null) lines.push({ label: "Waits", text: label });

    if (condition !== null && condition !== label) lines.push({ label: null, text: condition });
  } else if (finishedNotReady(entry) || kind === "ready" || kind === "shelf") {
    const result = cleanNeedsYouSubtitle(entry.reason.text, entry.title);

    if (result !== null) lines.push({ label: "Result", text: result });
  }

  if (entry.card !== null && kind !== "need")
    for (const text of cardLines(entry.card, now)) lines.push({ label: null, text });

  return lines;
}

function actionsOf(entry: InboxEntry, section: PeekSection): PeekAction[] {
  const actions: PeekAction[] = [{ command: "open", label: "Open", icon: "ArrowUpRight" }];
  const card = entry.card;

  if (happenedWaitId(entry) !== null)
    actions.push({ command: "happened", label: "It happened", icon: "Check" });

  if (card === null || card.actions.includes("reply"))
    actions.push({ command: "reply", label: "Reply", icon: "MessageSquare" });

  if (card === null) return actions;

  if (card.kind !== "runs" && card.actions.includes("archive"))
    actions.push({ command: "archive", label: "Archive", icon: "Archive" });

  if (card.kind !== "runs" && card.actions.includes("shelf"))
    actions.push({
      command: "shelf",
      label: section === "shelf" || entry.shelved ? "Unshelve" : "Shelve",
      icon: "Bookshelf",
    });

  return actions;
}

export function peekModel(
  entry: InboxEntry,
  section: PeekSection,
  place: PeekPlace,
  card: GlanceCard | null,
  now: number,
): PeekModel {
  const meta: string[] = [];

  for (const part of [place.project, place.host, place.branch])
    if (part !== null && part.trim() !== "") meta.push(part.trim());

  return {
    state: stateLabel(entry, section),
    meta,
    lines: bodyLines(entry, section, card, now),
    progress: section === "running" ? runningProgress(entry) : null,
    actions: actionsOf(entry, section),
  };
}

export function peekable(entry: InboxEntry, section: PeekSection): boolean {
  if (section === "shelf") return false;

  return inboxSection(entry) !== "need";
}
