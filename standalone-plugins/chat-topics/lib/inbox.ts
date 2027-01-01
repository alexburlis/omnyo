import { experimental_inboxClassification } from "@omnyo/plugin-sdk";
import type { experimental_PluginBrowserSdk } from "@omnyo/plugin-sdk/app";
import type { DotKind } from "../components/state-dot.tsx";
import { upcomingDay, upcomingLabel, type GlanceCard } from "./feed.ts";
import { familyRoots } from "./family-roots.ts";
import { cleanNeedsYouSubtitle, sidebarSubtitle } from "./subtitle.ts";
import { z } from "zod";

type InboxArea = experimental_PluginBrowserSdk["experimental_inbox"];

export type InboxSnapshot = Awaited<ReturnType<InboxArea["snapshot"]>>;

export type InboxEntry = InboxSnapshot["inbox"][number];

export type InboxCard = NonNullable<InboxEntry["card"]>;

export type InboxPrimary = InboxCard["primary"];

export type InboxFailure = NonNullable<InboxCard["failure"]> & {
  errorCode?: string | null;
};

/** What a waiting chat waits for; mirrors the host's `inboxWaitingKindSchema`. */
export type InboxWaitingKind = "check" | "scheduled" | "retry" | "chat" | "event";

/**
 * Newer hosts also send `kind`. The plugin updates independently of
 * the host, so an older host's row has no `kind` and `waitingKind` reads it
 * from the fields every host sends.
 */
export type InboxWaitingRow = Omit<NonNullable<InboxEntry["waiting"]>, "kind"> & {
  kind?: InboxWaitingKind;
};

export type InboxCounts = InboxSnapshot["counts"];

export type InboxView = InboxEntry["view"];

export type InboxActRequest = Parameters<InboxArea["act"]>[0]["request"];

export type InboxRun = NonNullable<InboxEntry["runs"]>[number];

type InboxAction = InboxCard["actions"][number];

export function proposalOf(entry: InboxEntry) {
  return experimental_inboxClassification.proposal?.(entry) ?? null;
}

export const DISPLAY_MAX = 3;

export const UNDO_TOAST_MS = 10_000;

export const CARD_LABEL: Readonly<Record<InboxCard["kind"], string>> = {
  question: "Question",
  result: "Result",
  returned: "Returned",
  problem: "Problem",
  runs: "Runs",
  chain: "Chain",
};

export const VIEW_LABEL: Readonly<Record<InboxView, string>> = {
  inbox: "Inbox",
  waiting: "Waiting",
  running: "Running",
  resting: "Resting",
  archive: "Archive",
};

export type InboxCommand =
  | "archive"
  | "wait"
  | "reply"
  | "shelf"
  | "happened"
  | "cancel-wait"
  | "open"
  | "retry";

export interface ChoiceItem {
  digit: number;
  label: string;
  command: InboxCommand;
}

export type CardIntent =
  | { kind: "act"; request: InboxActRequest }
  | { kind: "command"; command: InboxCommand }
  | { kind: "choose"; items: readonly ChoiceItem[] };

export type WaitChoice =
  | { digit: number; label: string; step: "date"; until: number }
  | { digit: number; label: string; step: "pick" | "report" };

export type KeyCommand =
  | "next"
  | "previous"
  | "primary"
  | "undo"
  | "bulk"
  | "escape"
  | Exclude<InboxCommand, "retry">;

export type KeyResult = { kind: "command"; command: KeyCommand } | { kind: "digit"; digit: number };

export interface KeyInput {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

export interface StatusThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  status: string;
}

export interface AskingThread {
  id: string;
  experimental_work?: {
    requiredInput: readonly { id: string }[];
    optionalInput: readonly { id: string }[];
  } | null;
}

export interface CardActionLine {
  primary: boolean;
  actions: readonly InboxAction[];
}

const YOUR_CALL: readonly ChoiceItem[] = [
  { digit: 1, label: "Archive", command: "archive" },
  { digit: 2, label: "Reply", command: "reply" },
  { digit: 3, label: "Wait", command: "wait" },
  { digit: 4, label: "Shelf", command: "shelf" },
];

const LETTER_KEYS: ReadonlyMap<string, KeyCommand> = new Map([
  ["j", "next"],
  ["k", "previous"],
  ["e", "archive"],
  ["w", "wait"],
  ["r", "reply"],
  ["s", "shelf"],
  ["h", "happened"],
  ["o", "open"],
  ["z", "undo"],
]);

const NAMED_KEYS: ReadonlyMap<string, KeyCommand> = new Map([
  ["ArrowDown", "next"],
  ["ArrowUp", "previous"],
  ["Enter", "primary"],
  ["Escape", "escape"],
]);

const PRIMARY_ACTION: ReadonlyMap<InboxPrimary["kind"], InboxAction> = new Map([
  ["archive", "archive"],
  ["reply", "reply"],
]);

const BUSY: ReadonlySet<string> = new Set(["active", "starting", "stopping"]);

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/;

function chatsWaitingPhrase(titles: readonly string[]): string {
  const last = titles.at(-1) ?? "A chat";

  const names = titles.length <= 1 ? last : `${titles.slice(0, -1).join(", ")} and ${last}`;

  return `${names} ${titles.length > 1 ? "are" : "is"} waiting`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function displayedReceiptIds(card: InboxCard, focused: boolean): string[] {
  const ids = card.causes.map((cause) => cause.receiptId);

  return focused ? ids : ids.slice(0, DISPLAY_MAX);
}

export function cardKind(card: InboxCard): string {
  return card.kind === "question" && card.questionFrom !== null
    ? `Question from ${card.questionFrom}`
    : CARD_LABEL[card.kind];
}

export function cardActionLine(card: InboxCard): CardActionLine {
  const direct = PRIMARY_ACTION.get(card.primary.kind);

  return {
    primary: card.primary.kind !== "your-call",
    actions: card.actions.filter((action) => action !== direct),
  };
}

export function primaryLabel(primary: InboxPrimary, now: number, touch: boolean): string {
  switch (primary.kind) {
    case "answer":
      return "Answer";
    case "accept-proposal":
      return "Review approval";
    case "ok":
      return "OK";
    case "reply":
      return "Reply";
    case "archive":
      return "Archive";
    case "your-call":
      return touch ? "Open" : "Your call";
    case "problem-chooser":
      return "Your call";
    case "resume":
      return primary.targetTitle === null ? "Resume" : `Resume ${primary.targetTitle}`;
    case "keep-waiting":
      return `Keep waiting until ${upcomingLabel(now, primary.until)}`;
    case "remind-later":
      return "Remind me in 14 days";
    case "continue-with-result":
      return "Continue with it";
    case "archive-runs":
      return primary.mode === "done"
        ? `Archive ${plural(primary.threadIds.length, "done run")}`
        : `Keep latest · archive ${primary.threadIds.length} older`;
    case "resume-all-at-reset":
      return `Resume all at reset · ${upcomingLabel(now, primary.resetAt)}`;
  }
}

function primaryLines(card: InboxCard): string[] {
  const primary = card.primary;

  if (primary.kind === "ok")
    return primary.thenWaits === null ? [] : [`Then waits: ${primary.thenWaits}`];

  if (primary.kind === "reply")
    return primary.waiterTitles.length === 0
      ? []
      : [`${chatsWaitingPhrase(primary.waiterTitles)} on this chat's result`];

  if (primary.kind !== "your-call" || card.kind === "problem") return [];

  return [card.notAssessed === null ? "Nothing next" : `Not assessed: ${card.notAssessed}`];
}

function formatFailureLine(reason: string, errorCode?: string | null): string {
  const code = errorCode?.trim();
  const line = `Failed: ${reason}`;

  if (!code || line.includes(`[${code}]`)) return line;

  return `${line} [${code}]`;
}

export function cardLines(card: InboxCard, now: number): string[] {
  const lines: string[] = [];
  const failure: InboxFailure | null = card.failure;

  if (failure !== null) {
    lines.push(formatFailureLine(failure.reason, failure.errorCode));

    if (failure.queuedCount > 0)
      lines.push(`${plural(failure.queuedCount, "queued message")} waiting`);

    if (failure.scheduledCount > 0)
      lines.push(`${plural(failure.scheduledCount, "scheduled message")} waiting`);
  }

  if (card.stillOnYou !== null) lines.push(`Still on you: ${card.stillOnYou}`);

  if (card.snoozedQuestionUntil !== null)
    lines.push(`Question waits until ${upcomingLabel(now, card.snoozedQuestionUntil)}`);

  return [...lines, ...primaryLines(card)];
}

export function cardSummary(card: InboxCard, now: number): string {
  const causes = new Map<string, number>();

  for (const cause of card.causes) {
    const line =
      cause.fromTitle === null ? cause.summary : `${cause.summary} · from ${cause.fromTitle}`;

    causes.set(line, (causes.get(line) ?? 0) + 1);
  }

  const lines = [...causes].map(([line, count]) => (count === 1 ? line : `${line} ×${count}`));

  return [cardKind(card), ...lines, ...cardLines(card, now)].join("\n");
}

function shownOf(entry: InboxEntry, card: InboxCard, focused: boolean) {
  return {
    threadId: entry.threadId,
    displayedReceiptIds: displayedReceiptIds(card, focused),
    latch: entry.latch,
  };
}

function problemChoices(retryAllowed: boolean): ChoiceItem[] {
  const rest: ChoiceItem[] = [
    { digit: 2, label: "Reply", command: "reply" },
    { digit: 3, label: "Archive", command: "archive" },
  ];

  return retryAllowed ? [{ digit: 1, label: "Retry", command: "retry" }, ...rest] : rest;
}

export function primaryIntent(
  entry: InboxEntry,
  card: InboxCard,
  focused: boolean,
  touch: boolean,
): CardIntent {
  const primary = card.primary;
  const shown = shownOf(entry, card, focused);

  if (entry.incident && primary.kind !== "resume-all-at-reset")
    return { kind: "command", command: "open" };

  switch (primary.kind) {
    case "answer":
    case "accept-proposal":
      // Enter and navigation open the review. Only an explicit decision can authorize a watch.
      return { kind: "command", command: "open" };
    case "ok":
      return { kind: "act", request: { action: "ok", ...shown } };
    case "reply":
      return { kind: "command", command: "reply" };
    case "archive":
      return { kind: "command", command: "archive" };
    case "your-call":
      return touch ? { kind: "command", command: "open" } : { kind: "choose", items: YOUR_CALL };
    case "problem-chooser":
      return { kind: "choose", items: problemChoices(primary.retryAllowed) };
    case "resume":
      return {
        kind: "act",
        request: { action: "resume", ...shown, targetThreadId: primary.targetThreadId },
      };
    case "keep-waiting":
      return {
        kind: "act",
        request: {
          action: "keep-waiting",
          ...shown,
          waitId: primary.waitId,
          until: primary.until,
        },
      };
    case "remind-later":
      return { kind: "act", request: { action: "remind-later", ...shown, waitId: primary.waitId } };
    case "continue-with-result":
      return {
        kind: "act",
        request: { action: "continue-with-result", ...shown, waitId: primary.waitId },
      };
    case "archive-runs":
      return {
        kind: "act",
        request: {
          action: "archive-runs",
          threadId: entry.threadId,
          threadIds: primary.threadIds,
          latch: entry.latch,
        },
      };
    case "resume-all-at-reset":
      return {
        kind: "act",
        request: {
          action: "resume-all-at-reset",
          threadId: entry.threadId,
          threadIds: primary.threadIds,
          latch: entry.latch,
        },
      };
  }
}

export function runEntry(entry: InboxEntry, run: InboxRun): InboxEntry {
  return {
    ...entry,
    threadId: run.threadId,
    title: run.title,
    card: {
      kind: "result",
      causes: run.causes,
      primary: run.primary,
      actions: [],
      questionIds: [],
      questionMode: null,
      questionFrom: null,
      snoozedQuestionUntil: null,
      stillOnYou: null,
      notAssessed: null,
      failure: null,
      since: run.since,
    },
    runs: null,
    incident: null,
    latch: run.latch,
  };
}

export function archiveRequest(
  entry: InboxEntry,
  focused: boolean,
  stopRunning: boolean,
): InboxActRequest {
  return {
    action: "archive",
    threadId: entry.threadId,
    displayedReceiptIds: entry.card === null ? [] : displayedReceiptIds(entry.card, focused),
    stopRunning,
    latch: entry.latch,
  };
}

function nineOn(now: number, days: number): number {
  const date = new Date(now);

  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);

  return date.getTime();
}

export function waitChoices(card: InboxCard, now: number): WaitChoice[] {
  const keep = card.primary.kind === "keep-waiting";
  const monday = nineOn(now, (8 - new Date(now).getDay()) % 7 || 7);

  const dated = (digit: number, label: string, until: number): WaitChoice => ({
    digit,
    label: keep ? `Keep waiting until ${upcomingLabel(now, until)}` : label,
    step: "date",
    until,
  });

  return [
    dated(1, "Tomorrow 09:00", nineOn(now, 1)),
    dated(2, "Monday 09:00", monday),
    { digit: 3, label: "Pick a date", step: "pick" },
    { digit: 4, label: "On you (When I report it)", step: "report" },
  ];
}

export function waitRequest(
  entry: InboxEntry,
  card: InboxCard,
  focused: boolean,
  until: number,
): InboxActRequest {
  const shown = shownOf(entry, card, focused);
  const primary = card.primary;

  return primary.kind === "keep-waiting"
    ? { action: "keep-waiting", ...shown, waitId: primary.waitId, until }
    : { action: "wait", ...shown, until };
}

export function reportRequest(
  entry: InboxEntry,
  card: InboxCard,
  focused: boolean,
  event: string,
): InboxActRequest {
  return { action: "wait-report", ...shownOf(entry, card, focused), event };
}

export function pickedDate(value: string): number | null {
  const match = DATE_INPUT.exec(value);

  if (match === null) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 9, 0, 0, 0);

  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

export function dateInputValue(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${day}`;
}

export function happenedWaitId(entry: InboxEntry): string | null {
  if (entry.waiting?.group === "on-you") return entry.waiting.waitId;

  return entry.card?.primary.kind === "remind-later" ? entry.card.primary.waitId : null;
}

export function cancelWaitId(entry: InboxEntry): string | null {
  if (entry.waiting === null || entry.waiting.group === "on-you") return null;

  return entry.waiting.waitId;
}

export function replyTarget(entry: InboxEntry, threads: readonly AskingThread[]): string {
  return entry.card?.failure?.threadId ?? openTarget(entry, threads);
}

export function bulkArchive(
  entries: readonly InboxEntry[],
  busy: ReadonlySet<string>,
): InboxEntry[] {
  return entries.filter(
    (entry) =>
      entry.card !== null &&
      entry.card.primary.kind === "archive" &&
      entry.card.kind !== "runs" &&
      !entry.shelved &&
      !busy.has(entry.threadId),
  );
}

export function moveLabel(request: InboxActRequest, now: number): string {
  switch (request.action) {
    case "ok":
      return "Cleared";
    case "archive":
      return "Archived";
    case "wait":
    case "keep-waiting":
      return `Waits until ${upcomingLabel(now, request.until)}`;
    case "wait-report":
      return `On you: ${request.event}`;
    case "deny-proposal":
      return "Denied";
    case "accept-proposal":
      return "Approved";
    case "remind-later":
      return "Reminds you in 14 days";
    case "shelf":
      return request.shelved ? "On the Shelf" : "Off the Shelf";
    case "snooze-question":
      return `Question waits until ${upcomingLabel(now, request.until)}`;
    case "cancel-wait":
      return "Stopped waiting";
    case "archive-runs":
      return `Archived ${plural(request.threadIds.length, "run")}`;
    case "resume-all-at-reset":
      return `${plural(request.threadIds.length, "chat")} resume at the reset`;
    case "happened":
    case "resume":
    case "continue-with-result":
      return "Sent";
  }
}

const WITHOUT_MOVE: ReadonlySet<InboxActRequest["action"]> = new Set([
  "happened",
  "resume",
  "continue-with-result",
  "resume-all-at-reset",
]);

export function offersUndo(request: InboxActRequest): boolean {
  return !WITHOUT_MOVE.has(request.action);
}

export function chainsBehindPending(request: InboxActRequest): boolean {
  return !("latch" in request);
}

export function keyCommand(input: KeyInput): KeyResult | null {
  if (input.metaKey || input.ctrlKey || input.altKey) return null;

  if (input.shiftKey) return input.key === "E" ? { kind: "command", command: "bulk" } : null;

  if (/^[1-9]$/.test(input.key)) return { kind: "digit", digit: Number(input.key) };
  const command = NAMED_KEYS.get(input.key) ?? LETTER_KEYS.get(input.key.toLowerCase());

  return command === undefined ? null : { kind: "command", command };
}

export function waitingDetail(row: InboxWaitingRow, now: number): string | null {
  if (row.checking) return "Checking…";
  const retry = row.retry;

  if (retry !== null) {
    const at = retry.at === null ? "" : ` ${upcomingLabel(now, retry.at)}`;

    const attempt =
      retry.attempt === null || retry.maxAttempts === null
        ? ""
        : ` · ${retry.attempt} of ${retry.maxAttempts}`;

    return `Retrying${at}${attempt}`;
  }

  if (row.checkAt !== null) {
    const check =
      row.checkCount > 0
        ? `checked ${row.checkCount}× · next ${upcomingLabel(now, row.checkAt)}`
        : `checks ${upcomingLabel(now, row.checkAt)}`;

    return row.returnAt === null || row.returnAt <= row.checkAt
      ? check
      : `${check} · back by ${upcomingDay(now, row.returnAt)}`;
  }

  return row.returnAt === null ? null : `back ${upcomingLabel(now, row.returnAt)}`;
}

/** The titled groups of the Waiting section, top to bottom. */
export type WaitingLane = "on-you" | InboxWaitingKind;

export function waitingKind(row: InboxWaitingRow): InboxWaitingKind {
  if (row.kind !== undefined) return row.kind;

  if (row.retry !== null) return "retry";

  if (row.behind !== null) return "chat";

  if (row.checkAt !== null) return "check";

  return row.returnAt === null ? "event" : "scheduled";
}

export const WAITING_LANES: readonly WaitingLane[] = [
  "on-you",
  "check",
  "scheduled",
  "retry",
  "chat",
  "event",
];

export const WAITING_LANE_LABEL: Readonly<Record<WaitingLane, string>> = {
  "on-you": "On you",
  check: "Checking",
  scheduled: "Scheduled",
  retry: "Retrying",
  chat: "On another chat",
  event: "When something happens",
};

export function waitingLane(row: InboxWaitingRow | null): WaitingLane {
  if (row === null) return "event";

  return row.group === "on-you" ? "on-you" : waitingKind(row);
}

/** When the chat next comes back or is next looked at; null when nothing is dated. */
export function waitingNextAt(row: InboxWaitingRow, now: number): number | null {
  if (row.checking) return now;

  return earliest([row.retry?.at ?? null, row.checkAt, row.returnAt]);
}

export function waitingIn(now: number, at: number): string {
  if (at - now < 60_000) return "now";
  const minutes = Math.round((at - now) / 60_000);

  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);

  if (hours < 48) return `in ${hours}h`;

  return `in ${Math.round(hours / 24)}d`;
}

export interface WaitingChip {
  icon: string;
  text: string;
  warning: boolean;
}

export function waitingChip(row: InboxWaitingRow): WaitingChip | null {
  if (row.checking) return { icon: "Spinner", text: "Checking", warning: false };
  const retry = row.retry;

  if (retry === null) return null;

  return {
    icon: "RotateCcw",
    text:
      retry.attempt !== null && retry.maxAttempts !== null
        ? `${retry.attempt}/${retry.maxAttempts}`
        : "Retry",
    warning: true,
  };
}

function fallbackWaitReason(entry: InboxEntry): string | null {
  return entry.reason.kind === "wait" ? entry.reason.text || null : null;
}

/**
 * What a waiting chat waits for, in full: its wait row, or the server's wait
 * reason when the chat waits without one. Shown when the row is hovered.
 */
export function waitingLabel(entry: InboxEntry, now: number): string | null {
  const row = entry.waiting;

  if (row === null) return fallbackWaitReason(entry);

  return [row.reason, row.behind === null ? null : `Behind ${row.behind}`, waitingDetail(row, now)]
    .filter((part) => part !== null)
    .join(" · ");
}

export function waitingSubtitle(entry: InboxEntry): string | null {
  const row = entry.waiting;

  if (row === null) return sidebarSubtitle(fallbackWaitReason(entry), entry.title);

  const reason = sidebarSubtitle(waitingCondition(row) ?? row.reason, entry.title);

  return reason === WAITING_LANE_LABEL[waitingLane(row)] ? null : reason;
}

export function waitingCondition(row: InboxWaitingRow): string | null {
  const kind = waitingKind(row);

  if (row.retry !== null || kind === "scheduled" || kind === "retry") return null;

  if (kind === "chat" && row.behind !== null) return `${row.reason} · from ${row.behind}`;

  if (kind === "check" && row.checkCount > 0) return `${row.reason} · checked ${row.checkCount}×`;

  return row.reason;
}

export interface WaitingWhisper {
  text: string | null;
  checking: boolean;
}

export function waitingWhisper(entries: readonly InboxEntry[], now: number): WaitingWhisper {
  if (entries.length === 0) return { text: null, checking: false };

  let nextAt: number | null = null;
  let hasChat = false;
  let allOnYou = true;

  for (const entry of entries) {
    const row = entry.waiting;

    if (row === null) {
      allOnYou = false;
      continue;
    }

    if (row.checking) return { text: "Checking now", checking: true };

    if (row.group !== "on-you") allOnYou = false;

    if (waitingLane(row) === "chat") hasChat = true;

    const at = waitingNextAt(row, now);

    if (at !== null && (nextAt === null || at < nextAt)) nextAt = at;
  }

  if (nextAt !== null) {
    if (nextAt <= now) return { text: "check due", checking: false };
    const rel = waitingIn(now, nextAt);

    return { text: rel === "now" ? "due soon" : `next ${rel}`, checking: false };
  }

  if (hasChat) return { text: "on another chat", checking: false };

  if (allOnYou) return { text: "on you", checking: false };

  return { text: "watching", checking: false };
}

export interface WaitingRowCopy {
  primary: string;
  secondary: string | null;
  peekDetail: string;
}

function meaningfulWaitText(text: string | null, title: string, category: string): string | null {
  const cleaned = cleanNeedsYouSubtitle(text, title);

  if (cleaned === null) return null;
  const lower = cleaned.toLocaleLowerCase();

  if (lower === "waiting" || lower === category.toLocaleLowerCase()) return null;

  return cleaned;
}

export function waitingRowCopy(entry: InboxEntry, now: number): WaitingRowCopy {
  const row = entry.waiting;
  const lane = waitingLane(row);
  const category = WAITING_LANE_LABEL[lane];
  const reason = row === null ? fallbackWaitReason(entry) : row.reason;
  const rawCondition = row === null ? reason : waitingCondition(row);
  const condition = meaningfulWaitText(rawCondition, entry.title, category);
  const detail = row === null ? null : waitingDetail(row, now);
  const parts: string[] = [category];

  const pushUnique = (value: string | null) => {
    if (value === null) return;
    const trimmed = value.trim();

    if (trimmed === "") return;
    const lower = trimmed.toLocaleLowerCase();

    if (lower === "waiting" || parts.some((part) => part.toLocaleLowerCase() === lower)) return;
    parts.push(trimmed);
  };

  pushUnique(reason);

  if (row !== null && row.behind !== null) pushUnique(`Behind ${row.behind}`);
  pushUnique(detail);

  if (lane === "event" && /^Waiting for /iu.test(reason ?? "")) parts.shift();

  const peekDetail = parts.some((part) => part !== category)
    ? parts.join(" · ")
    : entry.reason.text.trim() || "Waiting to resume automatically.";

  if (condition !== null) {
    return { primary: condition, secondary: entry.title, peekDetail };
  }

  return { primary: entry.title, secondary: detail ?? category, peekDetail };
}

function earliest(values: readonly (number | null)[]): number | null {
  let best: number | null = null;

  for (const value of values) if (value !== null && (best === null || value < best)) best = value;

  return best;
}

const runningProgressSchema = z.object({
  progress: z.object({
    done: z.number().int().nonnegative(),
    total: z.number().int().positive(),
  }),
});

export interface RunningProgress {
  done: number;
  total: number;
}

export function runningProgress(entry: InboxEntry): RunningProgress | null {
  const parsed = runningProgressSchema.safeParse(entry.running);

  if (!parsed.success) return null;
  const { done, total } = parsed.data.progress;

  return { done: Math.min(done, total), total };
}

export function runningStep(entry: InboxEntry, card: GlanceCard | null): string | null {
  if (entry.running?.queued) {
    const reason = cleanNeedsYouSubtitle(entry.running.label, entry.title);

    return reason ? `Queued · ${reason}` : "Queued";
  }

  if (card !== null && !card.stale && card.status === "working") {
    const step = cleanNeedsYouSubtitle(card.sidebarSummary ?? card.headline, entry.title);

    if (step !== null) return step;
  }

  return cleanNeedsYouSubtitle(entry.running?.label, entry.title);
}

const SHELF_ONLY_PRIMARIES: ReadonlySet<string> = new Set(["archive", "archive-runs", "ok"]);

function resultCard(entry: InboxEntry): InboxCard | null {
  const card = entry.card;

  return card === null || card.kind === "question" || card.kind === "problem" ? null : card;
}

export function readyToArchive(entry: InboxEntry): boolean {
  return entry.state === "finished" && entry.archiveReady;
}

export function inboxAssessment(entry: InboxEntry) {
  if (entry.state !== "finished" || entry.reason.kind === "ask" || entry.card?.kind === "question")
    return null;

  const label =
    entry.reason.kind === "unassessed"
      ? "Unassessed"
      : entry.archiveReady
        ? "Ready to archive"
        : "Open";

  const reason = entry.reason.text.trim();

  return {
    label,
    reason,
    text: reason ? `${label} · ${reason}` : label,
    subtitle: entry.archiveReady ? null : sidebarSubtitle(reason, entry.title),
  };
}

export type RowMark = "failed" | "need" | "blk" | "run" | "stop" | "wait" | "done" | "ready";

const AGE_REPLACING_MARKS: ReadonlySet<string> = new Set([
  "need",
  "failed",
  "blk",
  "run",
  "stop",
  "wait",
  "que",
]);

export function replacesAge(mark: string | null): mark is string {
  return mark !== null && AGE_REPLACING_MARKS.has(mark);
}

export function rowMark(
  dot: DotKind,
  entry: Pick<InboxEntry, "state" | "archiveReady">,
): RowMark | null {
  if (entry.state === "failed") return "failed";

  if (dot === "need" || dot === "blk" || dot === "run" || dot === "stop") return dot;

  if (dot === "que") return "wait";

  if (entry.state === "working") return "run";

  if (entry.state === "finished") return entry.archiveReady ? "ready" : "done";

  return null;
}

export function asksWhileWorking(entry: InboxEntry): boolean {
  return experimental_inboxClassification.asksWhileWorking(entry);
}

export function affectedChatChoices(incident: NonNullable<InboxEntry["incident"]>) {
  return {
    heading: incident.label,
    items: incident.members.map((member) => ({
      id: member.threadId,
      label: member.failure ? `${member.title} · ${member.failure.reason}` : member.title,
    })),
  };
}

export function failureSubtitle(entry: InboxEntry): string {
  const count = entry.incident?.members.length ?? 0;

  if (entry.incident && count > 1) return `${entry.incident.label} · ${count} chats`;

  return entry.card?.failure?.reason ?? entry.reason.text;
}

export function needsYouSubtitle(entry: InboxEntry): string | null {
  if (inboxSection(entry) !== "need" && entry.reason.kind !== "ask" && !entry.card?.textOnly)
    return null;

  if (asksWhileWorking(entry)) {
    const raw =
      entry.optionalQuestion?.label ??
      entry.card?.causes.find((cause) => cause.cause === "question")?.summary ??
      null;

    if (raw === null) return null;

    const from = entry.card?.questionFrom;

    const text =
      from !== null && from !== undefined && !raw.startsWith(`${from}:`) ? `${from}: ${raw}` : raw;

    return cleanNeedsYouSubtitle(text, entry.title);
  }

  return cleanNeedsYouSubtitle(entry.reason.text, entry.title);
}

export function inboxSection(
  entry: InboxEntry,
): "failed" | "need" | "finished" | "ready" | "run" | "waiting" | "shelf" {
  return experimental_inboxClassification.section(entry);
}

export function shelvedOnly(entry: InboxEntry): boolean {
  const primary = resultCard(entry)?.primary;

  return entry.shelved && primary !== undefined && SHELF_ONLY_PRIMARIES.has(primary.kind);
}

export function shelfRows(snapshot: InboxSnapshot): InboxEntry[] {
  const elsewhere = new Set(
    [
      ...snapshot.inbox.filter((entry) => !shelvedOnly(entry)),
      ...snapshot.waiting,
      ...snapshot.running,
    ].map((entry) => entry.threadId),
  );

  return snapshot.shelf.filter((entry) => !elsewhere.has(entry.threadId));
}

type InboxList = "inbox" | "waiting" | "running" | "shelf";

const INBOX_LISTS: readonly InboxList[] = ["inbox", "waiting", "running", "shelf"];

const ALL_LISTS = new Set<InboxList>(INBOX_LISTS);

const WORK_LISTS = new Set<InboxList>(["inbox", "waiting", "running"]);

const CARD_ONLY = new Set<InboxList>(["inbox"]);

const CARD_AND_WAIT = new Set<InboxList>(["inbox", "waiting"]);

function recount(snapshot: InboxSnapshot): InboxSnapshot {
  return experimental_inboxClassification.recount(snapshot);
}

function mapLists(
  snapshot: InboxSnapshot,
  lists: ReadonlySet<InboxList>,
  change: (entries: InboxEntry[], list: InboxList) => InboxEntry[],
): InboxSnapshot {
  const next = { ...snapshot };

  for (const list of INBOX_LISTS) if (lists.has(list)) next[list] = change(snapshot[list], list);

  return next;
}

function withoutThreads(
  snapshot: InboxSnapshot,
  threadIds: ReadonlySet<string>,
  lists: ReadonlySet<InboxList>,
): InboxSnapshot {
  return mapLists(snapshot, lists, (entries) =>
    entries.filter((entry) => !threadIds.has(entry.threadId)),
  );
}

const RESTS_WHEN_SHELVED: ReadonlySet<string> = new Set(["archive", "your-call"]);

function restsResultCardWhenShelved(card: InboxCard): boolean {
  return (
    RESTS_WHEN_SHELVED.has(card.primary.kind) ||
    (card.primary.kind === "reply" &&
      card.primary.waiterTitles.length === 0 &&
      !card.causes.some((cause) => cause.cause === "dead-wake"))
  );
}

function isWorkBlockerCard(entry: InboxEntry): boolean {
  return (
    entry.state === "blocked" &&
    entry.reason.kind === "ask" &&
    entry.card?.kind === "problem" &&
    entry.card.failure === null &&
    entry.card.primary.kind === "reply" &&
    entry.card.primary.waiterTitles.length === 0
  );
}

function shelvedEntry(entry: InboxEntry): InboxEntry {
  if (isWorkBlockerCard(entry)) {
    return { ...entry, view: "resting", shelved: true, archiveReady: false };
  }

  const card = resultCard(entry);
  const shelved = { ...entry, shelved: true, archiveReady: false };

  if (card === null || !restsResultCardWhenShelved(card)) return shelved;

  const state =
    entry.state === "needs-you" && entry.reason.kind === "ask" ? "finished" : entry.state;

  return {
    ...shelved,
    state,
    card: { ...card, primary: { kind: "ok", thenWaits: null } },
  };
}

function restingOnShelf(entry: InboxEntry): boolean {
  const primary = resultCard(entry)?.primary;

  return entry.shelved && primary?.kind === "ok" && primary.thenWaits === null;
}

function withShelf(snapshot: InboxSnapshot, threadId: string, shelved: boolean): InboxSnapshot {
  const source = INBOX_LISTS.flatMap((list) => snapshot[list]).find(
    (entry) => entry.threadId === threadId,
  );

  const moved = (entry: InboxEntry): InboxEntry[] => {
    if (entry.threadId !== threadId) return [entry];

    if (shelved) return isWorkBlockerCard(entry) ? [] : [shelvedEntry(entry)];

    return restingOnShelf(entry) ? [] : [{ ...entry, shelved: false }];
  };

  const marked = mapLists(snapshot, WORK_LISTS, (entries) => entries.flatMap(moved));
  const rest = snapshot.shelf.filter((entry) => entry.threadId !== threadId);

  if (!shelved || source === undefined) return { ...marked, shelf: rest };
  const entry = shelvedEntry(source);
  const at = rest.findIndex((item) => item.sortAt < entry.sortAt);

  return {
    ...marked,
    shelf: at < 0 ? [...rest, entry] : [...rest.slice(0, at), entry, ...rest.slice(at)],
  };
}

export function predictAct(snapshot: InboxSnapshot, request: InboxActRequest): InboxSnapshot {
  switch (request.action) {
    case "archive":
      return recount(withoutThreads(snapshot, new Set([request.threadId]), ALL_LISTS));
    case "archive-runs": {
      const archived = new Set(request.threadIds);
      const next = withoutThreads(snapshot, archived, ALL_LISTS);

      return recount({
        ...next,
        inbox: next.inbox.map((entry) =>
          entry.threadId === request.threadId && entry.runs !== null && entry.runs !== undefined
            ? { ...entry, runs: entry.runs.filter((run) => !archived.has(run.threadId)) }
            : entry,
        ),
      });
    }

    case "shelf":
      return recount(withShelf(snapshot, request.threadId, request.shelved));
    case "happened":
    case "cancel-wait":
      return recount(withoutThreads(snapshot, new Set([request.threadId]), CARD_AND_WAIT));
    case "ok":
    case "wait":
    case "wait-report":
    case "deny-proposal":
    case "accept-proposal":
    case "keep-waiting":
    case "remind-later":
    case "snooze-question":
    case "resume":
    case "continue-with-result":
    case "resume-all-at-reset":
      return recount(withoutThreads(snapshot, new Set([request.threadId]), CARD_ONLY));
  }
}

function workingEntry(entry: InboxEntry, at = Date.now()): InboxEntry {
  return {
    ...entry,
    state: "working",
    reason: { kind: "activity", text: "Working", threadId: entry.threadId },
    archiveReady: false,
    optionalQuestion: null,
    view: "running",
    card: null,
    waiting: null,
    running: { label: "Working", progress: null },
    sortAt: Math.max(entry.sortAt, at),
    latch: "running",
  };
}

export function predictRetry(snapshot: InboxSnapshot, threadId: string): InboxSnapshot {
  const source = [...snapshot.inbox, ...snapshot.waiting, ...snapshot.shelf].find(
    (entry) => entry.threadId === threadId || entry.card?.failure?.threadId === threadId,
  );

  if (source === undefined || source.view === "running") {
    return recount(withoutThreads(snapshot, new Set([threadId]), CARD_ONLY));
  }

  const removed = withoutThreads(
    snapshot,
    new Set([source.threadId]),
    new Set<InboxList>(["inbox", "waiting"]),
  );

  const moved = workingEntry(source);
  const running = [moved, ...removed.running.filter((entry) => entry.threadId !== moved.threadId)];

  return recount({ ...removed, running });
}

export function predictRetryAll(
  snapshot: InboxSnapshot,
  targetThreadIds: readonly string[],
): InboxSnapshot {
  return targetThreadIds.reduce(predictRetry, snapshot);
}

export function leavesInbox(
  snapshot: InboxSnapshot,
  predict: (snapshot: InboxSnapshot) => InboxSnapshot,
  threadId: string,
): boolean {
  const before = snapshot.inbox.find((entry) => entry.threadId === threadId);

  if (before === undefined || shelvedOnly(before)) return false;
  const after = predict(snapshot).inbox.find((entry) => entry.threadId === threadId);

  return after === undefined || shelvedOnly(after);
}

export function busyRoots(threads: readonly StatusThread[]): ReadonlySet<string> {
  const roots = familyRoots(threads.map((thread) => ({ ...thread, shelvedAt: null })));
  const busy = new Set<string>();

  for (const thread of threads)
    if (BUSY.has(thread.status)) busy.add(roots.get(thread.id) ?? thread.id);

  return busy;
}

export function questionThreadId(
  card: InboxCard,
  rootId: string,
  threads: readonly AskingThread[],
): string {
  const asked = new Set(card.questionIds);

  const required = threads.find(
    (thread) =>
      thread.experimental_work?.requiredInput.some((input) => asked.has(input.id)) ?? false,
  );

  const optional = threads.find(
    (thread) =>
      thread.experimental_work?.optionalInput.some((input) => asked.has(input.id)) ?? false,
  );

  return required?.id ?? optional?.id ?? rootId;
}

export function openTarget(entry: InboxEntry, threads: readonly AskingThread[]): string {
  const card = entry.card;

  return card?.kind === "question"
    ? questionThreadId(card, entry.threadId, threads)
    : entry.threadId;
}

export function restoreThreadRows(
  snapshot: InboxSnapshot,
  before: InboxSnapshot,
  threadIds: ReadonlySet<string>,
): InboxSnapshot {
  return recount(
    mapLists(snapshot, ALL_LISTS, (entries, list) => {
      const next = entries.filter((entry) => !threadIds.has(entry.threadId));

      for (const [index, entry] of before[list].entries())
        if (threadIds.has(entry.threadId)) next.splice(Math.min(index, next.length), 0, entry);

      return next;
    }),
  );
}
