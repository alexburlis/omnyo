import { useRef, type ReactNode } from "react";
import { useMediaQuery } from "@omnyo/shared-ui/hooks/use-media-query";
import { Alert } from "@omnyo/shared-ui/alert";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  QuestionPromptText,
  QuestionFormFrame,
  QuestionOptionCards,
  useQuestionFormController,
  type QuestionFormController,
} from "@omnyo/shared-ui/question-form";
import { DecisionHighlightedCode } from "@/components/thread/decision-view/DecisionCodeAndDiff";
import { DecisionMinimizedBar } from "@/components/thread/decision-view/DecisionMinimizedBar";
import {
  settingsQuestions,
  recoveryPlan,
  checkCommand,
} from "./decision-examples";
import type { Chat, FlowEvent } from "./inbox";

// INVARIANT: One questionnaire in this workspace. Keep its draft in memory while switching threads.
export function useSettingsQuestions(
  chat: Chat | undefined,
  send: (text: string) => void,
) {
  return useQuestionFormController({
    questions: settingsQuestions,
    disabled: !chat || chat.archived || !!chat.flow?.folded,
    cancelDisabled: true,
    onCancel: () => {},
    onSubmit(answers) {
      send(
        settingsQuestions
          .map(
            (q) =>
              q.shortLabel +
              " — " +
              q.options
                .filter((o) => answers[q.id]?.selected.includes(o.value))
                .map((o) => o.label)
                .join(", "),
          )
          .join("\n"),
      );
    },
  });
}

export type DecisionProps = {
  chat: Chat;
  dispatch: (event: FlowEvent) => void;
  sidebar: ReactNode;
  questions: QuestionFormController | null;
};

const started = Date.now();

function LayoutQuestions({
  questions: q,
}: {
  questions: QuestionFormController;
}) {
  return (
    <QuestionFormFrame controller={q} className="op-layout-questions">
      <div key={q.currentIndex} className="op-question-body">
        <div className="op-question-text" aria-live="polite">
          <QuestionPromptText
            size="comfortable"
            as="h2"
            question={q.currentQuestion}
          />
        </div>
        <QuestionOptionCards
          controller={{
            ...q,
            toggleOption: (value) => q.toggleOption(value, false),
          }}
          size="compact"
          showShortcuts={false}
        />
      </div>
      <div className="op-question-submit">
        {q.isFirst ? (
          <span>Choose one</span>
        ) : (
          <Button
            variant="outline"
            type="button"
            onClick={() => q.goToQuestion(q.currentIndex - 1)}
          >
            Back
          </Button>
        )}
        {!q.isFirst && <span>Pick one or more</span>}
        <Button
          type="button"
          disabled={
            q.disabled ||
            (q.isLast ? !q.canSubmit : !q.answered[q.currentIndex])
          }
          onClick={q.advance}
        >
          {q.isLast ? "Send answers" : "Next"}
        </Button>
      </div>
    </QuestionFormFrame>
  );
}

function RecoveryPlan() {
  const concise = useMediaQuery("(max-height: 700px), (max-width: 470px)");

  return (
    <ol className="op-plan">
      {recoveryPlan.map(({ label, detail }, index) => (
        <li key={label}>
          <span aria-hidden="true">{index + 1}</span>
          {concise ? (
            <details
              name="recovery-steps"
              onToggle={(event) => {
                const step = event.currentTarget;
                const body = step.closest(".op-question-body");

                if (!step.open || !body) return;

                const bottom =
                  step.getBoundingClientRect().bottom -
                  body.getBoundingClientRect().bottom;

                if (bottom > 0) body.scrollTop += bottom + 4;
              }}
            >
              <summary>
                <strong>{label}</strong>
                <Icon name="ChevronDown" aria-hidden="true" />
              </summary>
              {detail}
            </details>
          ) : (
            <div>
              <strong>{label}</strong> {detail}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

export function WorkspaceDecision({
  chat,
  dispatch,
  sidebar,
  questions,
}: DecisionProps) {
  const flow = chat.flow!;
  const kind = flow.request;
  const container = useRef<HTMLDivElement>(null);

  const answer = (send: string, decline = false) =>
    dispatch({ send, decline, quickReply: true });

  if (kind === "optional")
    return (
      <div
        data-flow-actions=""
        className="op-optional"
        role="region"
        aria-label="Optional input"
      >
        {sidebar}
        <span className="op-request-hint">Optional</span>
        <span className="op-optional-prompt">{flow.summary}</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => answer("Include dark mode screenshots.")}
        >
          Include
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => answer("Skip dark mode.")}
        >
          Skip
        </Button>
      </div>
    );

  const choices = kind === "choices" ? questions : null;
  const plan = kind === "plan";
  const command = kind === "permission";

  const label = plan
    ? "Plan review"
    : command
      ? "Permission"
      : choices
        ? "Questions"
        : "Needs you";

  const prompt = choices?.currentQuestion.prompt ?? flow.summary;

  function fold() {
    dispatch("fold");
    requestAnimationFrame(() =>
      container.current
        ?.querySelector<HTMLButtonElement>(
          "[data-decision-minibar-answer], [data-fold-request]",
        )
        ?.focus({ preventScroll: true }),
    );
  }

  return (
    <div
      className="op-decision"
      ref={container}
      data-flow-actions=""
      data-request={kind ?? "quick"}
      onKeyDown={(event) => {
        if (
          !flow.folded &&
          event.key === "Escape" &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          event.preventDefault();
          fold();
        }
      }}
    >
      {flow.folded ? (
        <div className="flex items-center gap-1">
          {sidebar}
          <DecisionMinimizedBar
            threadId={String(chat.id)}
            label={label}
            prompt={prompt}
            providerName={flow.bot ? "Bot" : "Chat"}
            askedAt={started}
            onAnswer={fold}
            actionLabel="Review"
          />
        </div>
      ) : (
        <Alert
          data-blocking-question=""
          className="op-question"
          role="region"
          aria-label="Needs you"
          variant="warning"
        >
          <div className="op-question-heading">
            {sidebar}
            <Icon name="CircleQuestion" aria-hidden="true" />
            Needs you
            <span>
              {choices
                ? "Question " +
                  (choices.currentIndex + 1) +
                  " of " +
                  choices.questions.length
                : command
                  ? "Permission"
                  : plan
                    ? "Plan · 3 steps"
                    : flow.bot
                      ? "Bot paused"
                      : "Chat paused"}
            </span>
            <Button
              data-fold-request=""
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Minimize request"
              aria-keyshortcuts="Escape"
              onClick={fold}
            >
              <Icon name="ChevronDown" />
            </Button>
          </div>
          {choices ? (
            <LayoutQuestions questions={choices} />
          ) : (
            <>
              <div className="op-question-body">
                <div
                  className="op-question-text"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  <QuestionPromptText
                    size="comfortable"
                    as="h2"
                    question={{
                      id: String(chat.id),
                      prompt,
                      shortLabel: "Needs you",
                      multiSelect: false,
                      allowFreeText: true,
                      options: [],
                    }}
                  />
                </div>
                {command && (
                  <DecisionHighlightedCode
                    code={checkCommand}
                    language="shell"
                    showCopy={false}
                  />
                )}
                {plan && <RecoveryPlan />}
              </div>
              <div className="op-question-options">
                <Button
                  type="button"
                  onClick={() =>
                    answer(
                      command
                        ? "Allow once."
                        : plan
                          ? "Approve the recovery plan."
                          : "Yes, go ahead.",
                    )
                  }
                >
                  <Icon name="Check" aria-hidden="true" />
                  {command
                    ? "Allow once"
                    : plan
                      ? "Approve plan"
                      : "Yes, go ahead"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    answer(
                      command ? "Deny this command." : "No, leave it as is.",
                      true,
                    )
                  }
                >
                  {command
                    ? "Deny"
                    : plan
                      ? "Leave unchanged"
                      : "No, leave it as is"}
                </Button>
              </div>
            </>
          )}
        </Alert>
      )}
    </div>
  );
}
