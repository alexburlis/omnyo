import {
  createContext,
  useContext,
  type ComponentType,
  type ReactNode,
} from "react";

export interface QuestionShortcut {
  label: string;
  ariaKeyshortcuts: string;
}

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

export interface QuestionFormHost {
  note?: {
    threadId: string;
    Editor: ComponentType<QuestionNoteEditorProps>;
    saveImage(file: File): Promise<string>;
  };
  shortcuts: ReadonlyMap<string, QuestionShortcut>;
  registerChoiceHandler: (handler: (index: number) => boolean) => () => void;
  submitHint?: ReactNode;
}

const QuestionFormHostContext = createContext<QuestionFormHost>({
  shortcuts: new Map(),
  registerChoiceHandler: () => () => {},
});

export const QuestionFormHostProvider = QuestionFormHostContext.Provider;

export function useQuestionFormHost(): QuestionFormHost {
  return useContext(QuestionFormHostContext);
}
