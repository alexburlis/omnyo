import { useId, useLayoutEffect } from "react";
import {
  QuestionFormActions,
  type QuestionFormController,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionPromptText,
  useQuestionFormController,
} from "@omnyo/shared-ui/question-form";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { useRegisterComposerStripItem } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripButton } from "@/components/promptbox/chrome/ComposerStripRow";
import { useLatestRef } from "@/hooks/useLatestRef";

const question = {
  id: "station-ranking",
  prompt: "Which stations should appear first when several match the search?",
  shortLabel: "Station ranking",
  optional: true,
  multiSelect: false,
  allowFreeText: true,
  options: [
    "Show exact name matches first, then sort by distance from the map center",
    "Prioritize stations in the visible area, even for partial matches",
    "Put recently visited stations first and sort the rest alphabetically",
  ].map((label, index) => ({ label, value: label, recommended: index === 0 })),
};

const questions = [question];

function QuestionDetails({
  controller,
  triggerId,
}: {
  controller: QuestionFormController;
  triggerId: string;
}) {
  const { formRef } = controller;

  useLayoutEffect(() => {
    const form = formRef.current;
    form?.focus({ preventScroll: true });

    return () => {
      if (form?.contains(document.activeElement)) {
        document.getElementById(triggerId)?.focus({ preventScroll: true });
      }
    };
  }, [formRef, triggerId]);

  return (
    <QuestionFormFrame controller={controller} className="@container gap-2">
      <QuestionPromptText question={question} size="compact" showOptional />
      <QuestionOptionCards controller={controller} size="compact" />
      <QuestionNoteField controller={controller} size="compact" />
      <QuestionFormActions
        controller={controller}
        size="compact"
        cancelLabel="Skip"
      />
    </QuestionFormFrame>
  );
}

export function SampleQuestion({
  onResolve,
}: {
  onResolve: (answer: string | null) => void;
}) {
  const triggerId = useId();
  const resolve = useLatestRef(onResolve);

  const controller = useQuestionFormController({
    questions,
    disabled: false,
    cancelDisabled: false,
    onSubmit: (answers) => {
      const answer = answers[question.id];
      const text = answer?.freeText ?? answer?.selected[0];

      resolve.current(text ?? null);
    },
    onCancel: () => resolve.current(null),
  });

  useRegisterComposerStripItem(
    controller
      ? {
          id: "needs-you",
          category: "action",
          priority: 0,
          drawerGroup: "notices",
          tone: "warning",
          version: JSON.stringify(controller.currentState),
          renderStrip: ({ drawerOpen, toggleDrawer }) => (
            <ComposerStripButton
              id={triggerId}
              title={question.prompt}
              drawerOpen={drawerOpen}
              onClick={() => toggleDrawer()}
            >
              <StatusDot tone="warning" />
              <span className="min-w-0 truncate text-muted-foreground">
                <span className="font-medium text-foreground">Needs you</span>
                {" · "}
                {question.prompt}
              </span>
            </ComposerStripButton>
          ),
          renderDrawerSection: () => (
            <QuestionDetails controller={controller} triggerId={triggerId} />
          ),
        }
      : null,
  );

  return null;
}
