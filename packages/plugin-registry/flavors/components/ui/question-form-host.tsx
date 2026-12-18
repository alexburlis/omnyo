import type { ReactNode } from "react";
import {
  experimental_useQuestionFormHost,
  type ExperimentalQuestionFormHost,
  type ExperimentalQuestionShortcut,
} from "@omnyo/plugin-sdk/app";

export interface QuestionFormHost extends ExperimentalQuestionFormHost {
  submitHint?: ReactNode;
}

export type QuestionShortcut = ExperimentalQuestionShortcut;

export const useQuestionFormHost: () => QuestionFormHost =
  experimental_useQuestionFormHost;
