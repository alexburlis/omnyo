import type { ExperimentalQuestionFormHost } from "@omnyo/plugin-sdk";
import type { QuestionNoteEditorProps } from "@omnyo/shared-ui/question-form-host";
import type { MessageFieldProps } from "./ThreadNoteComposer";
import { defineSplit } from "@/lib/define-split";

const loading = () => (
  <div
    className="h-20 animate-pulse rounded-xl bg-surface-recessed"
    aria-busy="true"
  />
);

export const NoteEditor = defineSplit<QuestionNoteEditorProps>({
  id: "question-note-editor",
  load: () =>
    import("./ThreadNoteComposer").then((module) => module.ThreadNoteComposer),
  loading,
});

export const DecisionMessageComposer = defineSplit<MessageFieldProps>({
  id: "decision-message-editor",
  load: () =>
    import("./ThreadNoteComposer").then(
      (module) => module.DecisionMessageComposer,
    ),
  loading,
});

export const PluginAnswerEditor: NonNullable<
  ExperimentalQuestionFormHost["AnswerEditor"]
> = defineSplit({
  id: "plugin-answer-editor",
  load: () =>
    import("./ThreadNoteComposer").then((module) => module.PluginAnswerEditor),
  loading,
});
