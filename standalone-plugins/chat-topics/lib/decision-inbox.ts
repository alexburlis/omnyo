import type { GlanceCard, GlanceFact } from "./feed.ts";
import {
  archiveRequest,
  inboxSection,
  primaryIntent,
  primaryLabel,
  proposalOf,
  shelvedOnly,
  type InboxActRequest,
  type InboxEntry,
  type InboxSnapshot,
} from "./inbox.ts";
import {
  ANSWER_TEXT_MAX,
  answerText,
  type QuestionCommand,
  type ThreadQuestion,
} from "./questions.ts";
import { cleanNeedsYouSubtitle } from "./subtitle.ts";

export const DECISION_SECTIONS = ["need", "failed", "finished", "ready"] as const;

export type DecisionSection = (typeof DECISION_SECTIONS)[number];

export type DecisionBadgeTone = "need" | "failed" | "unread" | "ready";

export interface DecisionFilterOptions {
  unreadByThread?: ReadonlyMap<string, boolean>;
  projectId?: string | null;
}

const INTERNAL_BOILERPLATE = [
  /^No current completion report verifies the requested outcome\.?$/iu,
  /^No completion assessment is available\.?$/iu,
  /^The agent did not suggest a reply during this turn\.?$/iu,
  /^Finished, not assessed(?::.*)?$/iu,
];

const GOAL_STOPPED_UNAVAILABLE = /^Goal stopped:\s*judge unavailable(?::.*)?$/iu;

export function cleanDecisionText(
  raw: string | null | undefined,
  title?: string,
  options?: { preserveFailureReason?: boolean },
): string | null {
  const cleaned = cleanNeedsYouSubtitle(raw, title);

  if (cleaned === null) return null;

  if (INTERNAL_BOILERPLATE.some((pattern) => pattern.test(cleaned))) return null;

  if (!options?.preserveFailureReason && GOAL_STOPPED_UNAVAILABLE.test(cleaned)) return null;

  return cleaned;
}

function matchesProject(entry: InboxEntry, projectId: string | null | undefined): boolean {
  return !projectId || entry.projectId === projectId;
}

function isActionableFinished(
  entry: InboxEntry,
  unreadByThread: ReadonlyMap<string, boolean> | undefined,
): boolean {
  if (entry.card?.kind === "question" && entry.card.textOnly) return true;

  if (proposalOf(entry) !== null) return true;

  if (entry.reason.kind === "ask") return true;

  if (entry.card?.kind === "returned" || entry.card?.kind === "chain") return true;

  return unreadByThread?.get(entry.threadId) === true;
}

export function decisionGroups(snapshot: InboxSnapshot, options?: DecisionFilterOptions) {
  const projectId = options?.projectId;
  const unreadByThread = options?.unreadByThread;

  const groups: Record<DecisionSection, InboxEntry[]> = {
    need: [],
    failed: [],
    finished: [],
    ready: [],
  };

  for (const entry of snapshot.inbox) {
    if (!matchesProject(entry, projectId)) continue;
    const section = inboxSection(entry);

    if (entry.card?.kind === "question" && entry.card.textOnly) {
      if (!shelvedOnly(entry)) groups.finished.push(entry);
    } else if (entry.card?.kind === "question" || proposalOf(entry) !== null) {
      groups.need.push(entry);
    } else if (section === "need" || section === "failed") {
      groups[section].push(entry);
    } else if (section === "finished") {
      if (!shelvedOnly(entry) && isActionableFinished(entry, unreadByThread)) {
        groups.finished.push(entry);
      }
    } else if (section === "ready" && entry.archiveReady && !shelvedOnly(entry)) {
      groups.ready.push(entry);
    }
  }

  for (const entry of snapshot.waiting) {
    if (!matchesProject(entry, projectId)) continue;

    if (entry.waiting?.group === "on-you") groups.need.push(entry);
  }

  return groups;
}

export function deckEntries(snapshot: InboxSnapshot, options?: DecisionFilterOptions) {
  const groups = decisionGroups(snapshot, options);
  const seen = new Set<string>();

  return DECISION_SECTIONS.flatMap((section) =>
    groups[section].flatMap((entry) => {
      if (seen.has(entry.threadId)) return [];

      seen.add(entry.threadId);

      return [{ section, entry }];
    }),
  );
}

export type DecisionRow = ReturnType<typeof deckEntries>[number];

export interface DecisionCardContent {
  badgeLabel: string;
  badgeTone: DecisionBadgeTone;
  eyebrow: string | null;
  headline: string;
  detail: string | null;
  codeDetail: string | null;
  facts: readonly GlanceFact[];
  sidebarSubtitle: string;
  extraCauses: readonly string[];
}

function sameText(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return false;

  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

function uniqueCauses(entry: InboxEntry, exclude: readonly (string | null)[], limit = 2): string[] {
  const seen = new Set<string>();

  for (const value of exclude) {
    if (value !== null) seen.add(value.toLocaleLowerCase());
  }

  const out: string[] = [];

  for (const cause of entry.card?.causes ?? []) {
    const text = cleanDecisionText(cause.summary, entry.title);

    if (text === null) continue;
    const key = text.toLocaleLowerCase();

    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);

    if (out.length >= limit) break;
  }

  return out;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function decisionCardContent(
  row: DecisionRow,
  glance?: GlanceCard | null,
): DecisionCardContent {
  const { entry, section } = row;
  const { card } = entry;
  const freshGlance = glance && !glance.stale ? glance : null;
  const facts = (freshGlance?.facts ?? []).slice(0, 3);
  const title = entry.title;

  if (entry.waiting?.group === "on-you") {
    const reason = entry.waiting.reason.trim() || "Waiting on you";

    return {
      badgeLabel: "On you",
      badgeTone: "need",
      eyebrow: sameText(reason, title) ? null : title,
      headline: reason,
      detail: null,
      codeDetail: null,
      facts: [],
      sidebarSubtitle: reason,
      extraCauses: [],
    };
  }

  const proposal = proposalOf(entry);

  if (proposal !== null) {
    return {
      badgeLabel: "Approval",
      badgeTone: "need",
      eyebrow: title,
      headline: proposal.label,
      detail: proposal.explanation,
      codeDetail: null,
      facts: [],
      sidebarSubtitle: proposal.label,
      extraCauses: [],
    };
  }

  if (card?.kind === "question") {
    const headline = card.questionFrom ?? title;
    const detail = cleanDecisionText(entry.reason.text, title);

    return {
      badgeLabel: card.textOnly
        ? "Reply"
        : card.questionMode === "optional"
          ? "Optional input"
          : "Needs you",
      badgeTone: card.textOnly ? "unread" : "need",
      eyebrow: card.questionFrom && !sameText(card.questionFrom, title) ? title : null,
      headline,
      detail: sameText(detail, headline) ? null : detail,
      codeDetail: null,
      facts: [],
      sidebarSubtitle: detail ?? (card.textOnly ? "Reply needed" : "Question"),
      extraCauses: [],
    };
  }

  if (section === "failed") {
    const rawReason = card?.failure?.reason ?? entry.reason.text;
    const stripped = rawReason.replace(/^Failed:\s*/iu, "").trim();

    const cleanedFailure =
      cleanDecisionText(stripped, title, { preserveFailureReason: true }) ??
      "The turn failed before finishing.";

    const codeParts: string[] = [];
    const errorCode = card?.failure?.errorCode?.trim();

    if (errorCode) codeParts.push(errorCode);

    if (card?.failure && card.failure.queuedCount > 0) {
      codeParts.push(`${plural(card.failure.queuedCount, "queued message")} waiting`);
    }

    if (card?.failure && card.failure.scheduledCount > 0) {
      codeParts.push(`${plural(card.failure.scheduledCount, "scheduled message")} waiting`);
    }

    return {
      badgeLabel: "Failed",
      badgeTone: "failed",
      eyebrow: sameText(cleanedFailure, title) ? null : title,
      headline: cleanedFailure,
      detail: null,
      codeDetail: codeParts.length > 0 ? codeParts.join(" · ") : null,
      facts: [],
      sidebarSubtitle: cleanedFailure,
      extraCauses: [],
    };
  }

  const glanceHeadline = freshGlance ? cleanDecisionText(freshGlance.headline, title) : null;
  const glanceSummary = freshGlance ? cleanDecisionText(freshGlance.sidebarSummary, title) : null;
  const cleanRecap = cleanDecisionText(entry.recap, title);
  const cleanReason = cleanDecisionText(entry.reason.text, title);

  if (section === "ready") {
    const headline = glanceHeadline ?? cleanRecap ?? cleanReason ?? title;

    const detail =
      cleanReason && !sameText(cleanReason, headline)
        ? cleanReason
        : cleanRecap && !sameText(cleanRecap, headline)
          ? cleanRecap
          : "Verified complete · no open waits or follow-ups.";

    return {
      badgeLabel: "Ready to archive",
      badgeTone: "ready",
      eyebrow: sameText(headline, title) ? null : title,
      headline,
      detail,
      codeDetail: null,
      facts,
      sidebarSubtitle: glanceSummary ?? glanceHeadline ?? cleanRecap ?? "Ready to archive",
      extraCauses: [],
    };
  }

  if (card?.kind === "returned" || card?.kind === "chain") {
    const headline = cleanReason ?? glanceHeadline ?? cleanRecap ?? title;

    const detail =
      glanceHeadline && !sameText(glanceHeadline, headline)
        ? glanceHeadline
        : cleanRecap && !sameText(cleanRecap, headline)
          ? cleanRecap
          : null;

    return {
      badgeLabel: card.kind === "chain" ? "Blocked" : "Returned",
      badgeTone: "need",
      eyebrow: sameText(headline, title) ? null : title,
      headline,
      detail,
      codeDetail: null,
      facts,
      sidebarSubtitle:
        cleanReason ?? glanceSummary ?? (card.kind === "chain" ? "Blocked" : "Returned"),
      extraCauses: uniqueCauses(entry, [headline, detail]),
    };
  }

  if (section === "finished") {
    const headline = glanceHeadline ?? cleanRecap ?? cleanReason ?? title;

    const detail =
      glanceHeadline && cleanRecap && !sameText(cleanRecap, headline)
        ? cleanRecap
        : cleanReason && !sameText(cleanReason, headline)
          ? cleanReason
          : null;

    const isAsk = entry.reason.kind === "ask";

    return {
      badgeLabel: isAsk ? "Needs reply" : "Unread result",
      badgeTone: "unread",
      eyebrow: sameText(headline, title) ? null : title,
      headline,
      detail,
      codeDetail: null,
      facts,
      sidebarSubtitle:
        glanceSummary ??
        glanceHeadline ??
        cleanRecap ??
        cleanReason ??
        (isAsk ? "Needs reply" : "Unread result"),
      extraCauses: [],
    };
  }

  const headline = card?.primary.kind === "resume" ? (card.primary.targetTitle ?? title) : title;
  const detail = cleanReason && !sameText(cleanReason, headline) ? cleanReason : null;

  return {
    badgeLabel: "Needs you",
    badgeTone: "need",
    eyebrow: sameText(headline, title) ? null : title,
    headline,
    detail,
    codeDetail: null,
    facts: [],
    sidebarSubtitle: detail ?? "Needs you",
    extraCauses: uniqueCauses(entry, [headline, detail]),
  };
}

export function decisionTarget(entry: InboxEntry) {
  const primary = entry.card?.primary;

  if (primary?.kind === "resume" || primary?.kind === "problem-chooser")
    return primary.targetThreadId;

  return (
    entry.card?.failure?.threadId ??
    entry.waiting?.waitThreadId ??
    (entry.reason.kind === "question" ? entry.reason.threadId : entry.optionalQuestion?.threadId) ??
    entry.reason.threadId
  );
}

export function questionKey(item: ThreadQuestion) {
  return JSON.stringify([item.threadId, item.id, item.revision]);
}

export function exactQuestions(entry: InboxEntry, all: readonly ThreadQuestion[]) {
  const card = entry.card;

  if (card?.kind !== "question") return [];

  const target = decisionTarget(entry);
  const byId = new Map<string, ThreadQuestion>();

  for (const item of all)
    if (item.state === "open" && item.threadId === target) byId.set(item.id, item);

  return card.questionIds.flatMap((id) => {
    const item = byId.get(id);

    return item ? [item] : [];
  });
}

export function decisionKey(entry: InboxEntry, items: readonly ThreadQuestion[]) {
  if (entry.card?.kind === "question")
    return JSON.stringify([entry.threadId, decisionTarget(entry), items.map(questionKey)]);

  return JSON.stringify([
    entry.threadId,
    decisionTarget(entry),
    entry.latch,
    entry.card?.since,
    entry.card?.failure?.reason,
    entry.waiting?.waitId,
  ]);
}

export interface Draft {
  selected: string[];
  text: string;
}

export const EMPTY_DRAFT: Draft = { selected: [], text: "" };

export function chooseOption(item: ThreadQuestion, draft: Draft, value: string): Draft {
  const { multiSelect } = item.question;

  const selected = draft.selected.includes(value)
    ? draft.selected.filter((v) => v !== value)
    : multiSelect
      ? [...draft.selected, value]
      : [value];

  return { selected, text: draft.text };
}

export function questionCommand(
  items: readonly ThreadQuestion[],
  drafts: ReadonlyMap<string, Draft>,
): QuestionCommand | null {
  const first = items[0];

  if (!first) return null;

  const answers: QuestionCommand["answers"] = [];

  for (const item of items) {
    if (item.state !== "open" || item.threadId !== first.threadId) return null;

    const draft = drafts.get(questionKey(item)) ?? EMPTY_DRAFT;
    const { options, allowFreeText, additiveNotes, multiSelect } = item.question;

    const selected = draft.selected.filter((value) =>
      options.some((option) => option.value === value),
    );

    if (draft.text.length > ANSWER_TEXT_MAX) return null;

    const text =
      allowFreeText && (additiveNotes || !selected.length) ? answerText(draft.text) : null;

    if (!multiSelect && selected.length > 1) return null;

    if (!selected.length && !text) {
      if (item.question.mode === "optional") continue;

      return null;
    }

    answers.push({
      id: item.id,
      revision: item.revision,
      answer: text ? { selected, freeText: text } : { selected },
    });
  }

  return answers.length ? { threadId: first.threadId, answers } : null;
}

export type InboxOperation =
  | { kind: "act"; label: string; request: InboxActRequest; undoLabel?: string }
  | { kind: "retry"; label: string; targetThreadId: string }
  | { kind: "mark-read"; label: string; threadId: string };

export interface InboxOperationOptions {
  now?: number;
  isUnread?: boolean;
}

export function inboxOperation(
  { entry, section }: DecisionRow,
  options?: InboxOperationOptions,
): InboxOperation | null {
  if (entry.waiting?.group === "on-you" && entry.waiting.waitId !== null) {
    return {
      kind: "act",
      label: "It happened",
      request: {
        action: "happened",
        threadId: entry.threadId,
        waitId: entry.waiting.waitId,
        note: null,
      },
    };
  }

  const { card } = entry;

  if (!card || entry.incident) return null;

  const now = options?.now ?? Date.now();

  if (card.kind === "runs" && card.primary.kind === "archive-runs") {
    const intent = primaryIntent(entry, card, true, false);

    return intent.kind === "act"
      ? { kind: "act", label: primaryLabel(card.primary, now, false), request: intent.request }
      : null;
  }

  if (card.kind === "runs") return null;

  if (
    section === "ready" &&
    entry.archiveReady &&
    card.primary.kind === "archive" &&
    !entry.running
  ) {
    return { kind: "act", label: "Archive", request: archiveRequest(entry, true, false) };
  }

  if (section === "failed" && card.primary.kind === "resume") {
    const intent = primaryIntent(entry, card, true, false);

    return intent.kind === "act"
      ? { kind: "act", label: "Retry turn", request: intent.request }
      : null;
  }

  if (
    section === "failed" &&
    card.primary.kind === "problem-chooser" &&
    card.primary.retryAllowed
  ) {
    return { kind: "retry", label: "Retry turn", targetThreadId: card.primary.targetThreadId };
  }

  if (
    card.primary.kind === "keep-waiting" ||
    card.primary.kind === "remind-later" ||
    card.primary.kind === "continue-with-result"
  ) {
    const intent = primaryIntent(entry, card, true, false);

    return intent.kind === "act"
      ? { kind: "act", label: primaryLabel(card.primary, now, false), request: intent.request }
      : null;
  }

  if (section === "finished" && card.primary.kind === "ok") {
    const intent = primaryIntent(entry, card, true, false);

    return intent.kind === "act"
      ? { kind: "act", label: "Mark reviewed", request: intent.request }
      : null;
  }

  if (
    section === "finished" &&
    card.kind !== "question" &&
    proposalOf(entry) === null &&
    options?.isUnread === true
  ) {
    return { kind: "mark-read", label: "Mark read", threadId: entry.threadId };
  }

  return null;
}

export function canArchiveRow({ entry }: DecisionRow): boolean {
  return (
    entry.card !== null &&
    entry.card.kind !== "question" &&
    entry.card.kind !== "runs" &&
    !entry.running &&
    !entry.incident
  );
}

export function canSnoozeRow({ entry }: DecisionRow): boolean {
  return (
    entry.card !== null &&
    entry.card.kind !== "question" &&
    entry.card.kind !== "problem" &&
    entry.card.kind !== "runs" &&
    !entry.incident
  );
}

export function canShelveRow({ entry }: DecisionRow): boolean {
  return (
    entry.card !== null &&
    !entry.shelved &&
    entry.card.kind !== "question" &&
    entry.card.kind !== "runs" &&
    !entry.incident
  );
}
