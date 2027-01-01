import { queuedOnly, rootAttention, type ChatNode, type ChatState } from "./grouping.ts";
import { sidebarSubtitle } from "./subtitle.ts";

type FeedState = "failed" | "need" | "blk" | "run" | "wait";

type CardState = FeedState | "idle" | "ext" | "done";

export const CARD_LABEL: Readonly<Record<CardState, string>> = {
  need: "Needs you",
  failed: "Failed",
  blk: "Blocked",
  run: "Working",
  wait: "Waiting",
  idle: "Open",
  ext: "Awaiting",
  done: "Ready to archive",
};

export const PHASES = ["investigate", "build", "test", "ship", "done"] as const;

export type Phase = (typeof PHASES)[number];

export const PHASE_LABEL: Readonly<Record<Phase, string>> = {
  investigate: "Investigate",
  build: "Build",
  test: "Test",
  ship: "Ship",
  done: "Done",
};

export interface GlanceFact {
  label: string;
  value: string;
  tone: "neutral" | "positive" | "warning" | "negative" | "info" | "muted";
}

export interface GlanceCard {
  threadId: string;
  status: "working" | "needs-you" | "blocked" | "done";
  phase: Phase;
  goal?: string | null;
  headline: string;
  sidebarSummary: string | null;
  blocker: string | null;
  next: string | null;
  facts?: readonly GlanceFact[];
  stale: boolean;
  unseen: boolean;
  updatedAt: number;
}

const MINUTE = 60_000;

function feedStateOf(state: ChatState): FeedState | null {
  switch (state) {
    case "failed":
      return "failed";
    case "need":
      return "need";
    case "blk":
      return "blk";
    case "run":
      return "run";
    case "que":
      return "wait";
    default:
      return null;
  }
}

export function cardStateOf(state: ChatState): CardState {
  if (state === "done" || state === "ext") return state;

  return feedStateOf(state) ?? "idle";
}

export interface RowLine {
  verb: string;
  reason: string | null;
}

function reconnectReason(node: ChatNode): string | null {
  if (node.state !== "que") return null;

  if (node.thread.runtimeStatus !== "waiting-for-host") return null;
  const host = node.thread.host;
  const machine = host && host.name !== host.id ? host.name.trim() : null;

  return `Waiting for ${machine || "the execution machine"} to reconnect.`;
}

export function rowLine(node: ChatNode): RowLine {
  const work = node.thread.work;

  const verb =
    node.state === "run" && queuedOnly(node.thread)
      ? "Queued"
      : CARD_LABEL[cardStateOf(node.state)];

  if (work === null)
    return {
      verb: node.state === "idle" ? "Unassessed" : verb,
      reason: "Work summary unavailable",
    };

  const optionalDecision =
    node.state !== "need" && node.state !== "failed" && work.optionalInput.length > 0;

  const { code } = work.primary.reason;

  const unassessed =
    work.primary.label === "open" && (code.startsWith("assessment-") || code === "unverified-work");

  const label = optionalDecision ? "Open decision" : unassessed ? "Unassessed" : verb;

  const detail = [
    ...work.optionalInput.map((input) => input.label),
    reconnectReason(node) ??
      (work.primary.label === "external"
        ? (work.assessment.waitingOn ?? work.primary.reason.text)
        : work.primary.reason.text),
    ...(node.state === "need" || optionalDecision
      ? work.activity.map((activity) => activity.label)
      : []),
    ...work.failures.map((failure) => failure.text),
  ];

  return {
    verb: label,
    reason: [...new Set(detail)].join(" · "),
  };
}

export function rowSummary(node: ChatNode, subtitle: string | null): string | null {
  if (node.state === "done") return null;
  const asking = rootAttention(node).asking;

  if (node.thread.work?.primary.reason.code.startsWith("delegated-"))
    return node.thread.work.primary.reason.text;

  if (node.state === "run" && !asking) return null;

  const { work, displayTitle } = node.thread;
  const clean = (text: string | null | undefined) => sidebarSubtitle(text, displayTitle);

  if (work && (asking || node.state === "idle")) {
    for (const input of [...work.requiredInput, ...work.optionalInput]) {
      const question = clean(input.label);

      if (question) return question;
    }
  }

  if (asking || node.state === "need" || node.state === "blk" || node.state === "idle")
    return clean(work?.primary.reason.text);

  const reconnect = reconnectReason(node);

  if (reconnect !== null) return clean(reconnect);

  if (node.state !== "failed" && subtitle && !/^needs you:/iu.test(subtitle.trim())) {
    const current = clean(subtitle);

    if (current) return current;
  }

  return clean(rowLine(node).reason);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const DAY = 24 * 60 * MINUTE;

function localDay(at: number): number {
  const date = new Date(at);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function clockOf(date: Date): string {
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

function calendarDate(now: number, date: Date): string {
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;

  return date.getFullYear() === new Date(now).getFullYear() ? day : `${day} ${date.getFullYear()}`;
}

export function createdLabel(now: number, at: number): string {
  const date = new Date(at);
  const days = Math.round((localDay(now) - localDay(at)) / DAY);

  if (days <= 0) return clockOf(date);

  if (days < 7) return `${WEEKDAYS[date.getDay()]} ${clockOf(date)}`;

  return calendarDate(now, date);
}

export function upcomingDay(now: number, at: number): string {
  const date = new Date(at);
  const days = Math.round((localDay(at) - localDay(now)) / DAY);

  if (days <= 0) return "today";

  if (days === 1) return "tomorrow";

  if (days < 7) return WEEKDAYS[date.getDay()];

  return calendarDate(now, date);
}

export function upcomingLabel(now: number, at: number): string {
  const date = new Date(at);
  const days = Math.round((localDay(at) - localDay(now)) / DAY);

  if (days <= 0) return clockOf(date);

  if (days < 7) return `${upcomingDay(now, at)} ${clockOf(date)}`;

  return calendarDate(now, date);
}

export function cardPhase(card: GlanceCard | null): Phase | null {
  if (card === null || card.stale || card.status === "done") return null;

  return card.phase;
}

export function age(now: number, at: number): string {
  const minutes = Math.max(1, Math.round((now - at) / MINUTE));

  if (minutes < 60) return `${minutes}m`;

  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;

  return `${Math.floor(minutes / (24 * 60))}d`;
}
