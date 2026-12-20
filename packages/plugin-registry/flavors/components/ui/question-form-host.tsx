import type { ReactNode, ComponentType } from "react";
import {
  experimental_useQuestionFormHost,
  type ExperimentalQuestionFormHost,
  type ExperimentalQuestionShortcut,
} from "@omnyo/plugin-sdk/app";

export interface QuestionNoteEditorProps {
  threadId: string;
  label: string;
  placeholder: string;
  value: string;
  disabled: boolean;
  onChange(text: string): void;
  onSubmit(): void;
  onVoiceBusy(active: boolean): void;
  attachImages(files: File[]): Promise<void>;
  registerFocus(focus: () => void): () => void;
}

export interface QuestionFormHost extends ExperimentalQuestionFormHost {
  note?: {
    threadId: string;
    Editor: ComponentType<QuestionNoteEditorProps>;
    saveImage(file: File): Promise<string>;
  };

  submitHint?: ReactNode;
}

export type QuestionShortcut = ExperimentalQuestionShortcut;

export const useQuestionFormHost: () => QuestionFormHost =
  experimental_useQuestionFormHost;
