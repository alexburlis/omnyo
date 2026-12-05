import { createContext, useContext, type ReactNode } from "react";

export interface QuestionShortcut {
  label: string;
  ariaKeyshortcuts: string;
}

export interface QuestionFormHost {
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
