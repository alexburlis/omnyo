import {
  archiveRequest,
  inboxSection,
  primaryIntent,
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

export const DECISION_SECTIONS = ["need", "failed", "finished", "ready"] as const;

export function decisionGroups(snapshot: InboxSnapshot) {
  const groups: Record<(typeof DECISION_SECTIONS)[number], InboxEntry[]> = {
    need: [],
    failed: [],
    finished: [],
    ready: [],
  };

  for (const entry of snapshot.inbox) {
    const section = inboxSection(entry);

    if (entry.card?.kind === "question" && entry.card.textOnly) groups.finished.push(entry);
    else if (entry.card?.kind === "question") groups.need.push(entry);
    else if (section === "need" || section === "failed") groups[section].push(entry);
    else if ((section === "finished" || section === "ready") && !shelvedOnly(entry))
      groups[section].push(entry);
  }

  for (const entry of snapshot.waiting)
    if (entry.waiting?.group === "on-you") groups.need.push(entry);

  return groups;
}

export function deckEntries(snapshot: InboxSnapshot) {
  const groups = decisionGroups(snapshot);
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

export interface InboxOperation {
  label: string;
  request: InboxActRequest;
}

export function inboxOperation({ entry, section }: DecisionRow): InboxOperation | null {
  const { card } = entry;

  if (!card || card.kind === "runs" || entry.incident) return null;

  if (
    section === "ready" &&
    entry.archiveReady &&
    card.primary.kind === "archive" &&
    !entry.running
  )
    return { label: "Archive chat", request: archiveRequest(entry, true, false) };

  const primary = card.primary.kind;

  if (
    !(
      (section === "failed" && primary === "resume") ||
      (section === "finished" && primary === "ok")
    )
  )
    return null;

  const intent = primaryIntent(entry, card, true, false);

  return intent.kind === "act"
    ? { label: primary === "resume" ? "Resume chat" : "Mark reviewed", request: intent.request }
    : null;
}
