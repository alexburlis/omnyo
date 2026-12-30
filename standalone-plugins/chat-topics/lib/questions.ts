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

export const ANSWER_TEXT_MAX = 4096;

export function answerText(raw: string): string | null {
  const text = raw.trim().slice(0, ANSWER_TEXT_MAX);

  return text === "" ? null : text;
}
