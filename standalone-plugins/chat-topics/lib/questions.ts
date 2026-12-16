import type { experimental_PluginBrowserSdk } from "@omnyo/plugin-sdk/app";

type AttentionArea = experimental_PluginBrowserSdk["experimental_attention"];

export type AttentionSnapshot = Awaited<ReturnType<AttentionArea["snapshot"]>>;

export type ThreadQuestion = AttentionSnapshot["questions"][number];

export type QuestionAnswer = NonNullable<ThreadQuestion["answer"]>;

export interface QuestionResolution {
  id: string;
  revision: number;
  answer: QuestionAnswer | null;
}

export interface QuestionCommand {
  threadId: string;
  answers: QuestionResolution[];
}

export interface AnswerOption {
  digit: number;
  value: string;
  label: string;
  description: string | null;
  recommended: boolean;
}

export type AnswerModel =
  | {
      kind: "quick";
      threadId: string;
      question: ThreadQuestion;
      prompt: string;
      options: readonly AnswerOption[];
      freeText: boolean;
      notes: boolean;
    }
  | { kind: "open"; prompt: string; questions: readonly ThreadQuestion[] };

export interface QuestionSource {
  questionIds: readonly string[];
}

export interface AttentionThread {
  id: string;
  experimental_attention?: { requiredCount: number; optionalCount: number };
}

export const ANSWER_TEXT_MAX = 4096;

export function attentionSignature(threads: readonly AttentionThread[]): string {
  const asking: string[] = [];

  for (const thread of threads) {
    const attention = thread.experimental_attention;

    if (attention === undefined) continue;

    if (attention.requiredCount + attention.optionalCount > 0)
      asking.push(`${thread.id}:${attention.requiredCount}:${attention.optionalCount}`);
  }

  return asking.sort().join(",");
}

export function openQuestions(
  card: QuestionSource,
  targetThreadId: string,
  questions: readonly ThreadQuestion[],
): ThreadQuestion[] {
  const asked = new Set(card.questionIds);
  const open = questions.filter((question) => question.state === "open");
  const named = open.filter((question) => asked.has(question.id));

  return (
    named.length > 0 ? named : open.filter((question) => question.threadId === targetThreadId)
  ).sort((left, right) => left.createdAt - right.createdAt);
}

export function answerModel(
  card: QuestionSource,
  targetThreadId: string,
  questions: readonly ThreadQuestion[],
): AnswerModel | null {
  const open = openQuestions(card, targetThreadId, questions);
  const first = open[0];

  if (first === undefined) return null;

  if (open.length > 1 || first.question.multiSelect)
    return { kind: "open", prompt: first.question.prompt, questions: open };

  return {
    kind: "quick",
    threadId: first.threadId,
    question: first,
    prompt: first.question.prompt,
    options: first.question.options.map((option, index) => ({
      digit: index + 1,
      value: option.value,
      label: option.label,
      description: option.description,
      recommended: option.recommended,
    })),
    freeText: first.question.allowFreeText,
    notes: first.question.additiveNotes,
  };
}

export function modelQuestions(model: AnswerModel): readonly ThreadQuestion[] {
  return model.kind === "quick" ? [model.question] : model.questions;
}

export function skipCommands(model: AnswerModel): QuestionCommand[] {
  const byThread = new Map<string, QuestionResolution[]>();

  for (const { id, revision, threadId } of modelQuestions(model)) {
    const answers = byThread.get(threadId) ?? [];

    answers.push({ id, revision, answer: null });
    byThread.set(threadId, answers);
  }

  return Array.from(byThread, ([threadId, answers]) => ({ threadId, answers }));
}

export function answerText(raw: string): string | null {
  const text = raw.trim().slice(0, ANSWER_TEXT_MAX);

  return text === "" ? null : text;
}

export function resolveAnswer(
  model: Extract<AnswerModel, { kind: "quick" }>,
  value: string | null,
  rawText: string,
): QuestionResolution | null {
  const option = value === null ? null : model.options.find((entry) => entry.value === value);
  const text = answerText(rawText);

  if (value !== null && option === undefined) return null;

  const note = model.freeText && (option === null || model.notes) ? text : null;

  if (option === null && note === null) return null;

  const answer: QuestionAnswer =
    note === null
      ? { selected: option === null || option === undefined ? [] : [option.value] }
      : {
          selected: option === null || option === undefined ? [] : [option.value],
          freeText: note,
        };

  return { id: model.question.id, revision: model.question.revision, answer };
}
