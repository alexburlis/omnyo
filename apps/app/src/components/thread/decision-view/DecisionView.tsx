import type { KeyboardEvent, ReactNode } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  QuestionFormActions,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionPromptText,
  QuestionStepper,
  type QuestionFormController,
} from "@omnyo/shared-ui/question-form";
import {
  QuestionPendingStatus,
  useAppQuestionFormController,
} from "@/components/ui/question-form";
import { useElementWidth } from "@/hooks/useElementWidth";
import { AnswerNotSentAlert } from "@/components/thread/user-questions/UserQuestionInteractionContent";
import {
  DecisionContextPane,
  hasDecisionContext,
  type DecisionContextSource,
} from "./DecisionContextPane";
import { DecisionAttentionDot } from "./DecisionMinimizedBar";
import { ThreadWaitingStatus } from "./ThreadWaitingStatus";
import { useDecisionContextSource } from "./useDecisionContextSource";
import type { DecisionRequest } from "./useThreadDecisionRequest";

export type DecisionBodyLayout = "columns" | "stacked" | "single";

const COLUMNS_MIN_WIDTH = 760;

const NO_CONTEXT_SOURCE: DecisionContextSource = {
  background: [],
  timeline: null,
};

export const DECISION_ARRIVAL_CLASS =
  "animate-in fade-in-0 slide-in-from-bottom-1.5 duration-(--motion-duration-base) ease-out";

function KeyHint({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-(--material-line) bg-surface-raised px-1.5 font-sans text-[11px] tabular-nums text-subtle-foreground pointer-coarse:hidden">
      {children}
    </kbd>
  );
}

function useDecisionFormController(request: DecisionRequest, threadId: string) {
  return useAppQuestionFormController({
    threadId,
    draftKey: request.draftKey,
    questions: request.questions,
    disabled: request.busy,
    cancelDisabled: request.cancelDisabled,
    submissionPending: request.busy,
    onSubmit: request.submit,
    onCancel: request.cancel,
  });
}

function pendingStatus(pendingAction: "submit" | "cancel" | null): ReactNode {
  return pendingAction === null ? undefined : (
    <QuestionPendingStatus action={pendingAction} />
  );
}

function eyebrowOf(question: { prompt: string; shortLabel: string }) {
  const label = question.shortLabel.trim();

  return label === "" ||
    label === question.prompt ||
    /^Question \d+$/u.test(label)
    ? null
    : label;
}

export function DecisionView({
  request,
  threadId,
  providerName,
  context = NO_CONTEXT_SOURCE,
  onMinimize,
  arriving = false,
  className,
}: {
  request: DecisionRequest;
  threadId: string;
  providerName: string;
  context?: DecisionContextSource;
  onMinimize: () => void;
  arriving?: boolean;
  className?: string;
}) {
  const { controller, pendingAction } = useDecisionFormController(
    request,
    threadId,
  );

  const { ref: rootRef, width } = useElementWidth();

  if (controller === null) return null;

  const narrow = width > 0 && width < COLUMNS_MIN_WIDTH;

  const layout: DecisionBodyLayout = !hasDecisionContext(
    controller.currentQuestion,
    context.background,
  )
    ? "single"
    : narrow
      ? "stacked"
      : "columns";

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;

    if (event.key === "Escape") {
      event.preventDefault();
      onMinimize();

      return;
    }

    if (
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      controller.advance();
    }
  };

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Needs your answer"
      data-decision-view={request.key}
      data-decision-layout={layout}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className={cn(
        "absolute inset-0 flex min-h-0 min-w-0 flex-col bg-background text-foreground focus-visible:outline-none",
        arriving && DECISION_ARRIVAL_CLASS,
        className,
      )}
    >
      <DecisionHeader
        controller={controller}
        providerName={providerName}
        askedAt={request.askedAt}
        narrow={narrow}
        hasError={request.error !== null}
        onMinimize={onMinimize}
      />
      <DecisionBody
        controller={controller}
        request={request}
        threadId={threadId}
        providerName={providerName}
        context={context}
        layout={layout}
        status={pendingStatus(pendingAction)}
      />
    </div>
  );
}

function DecisionHeader({
  controller,
  providerName,
  askedAt,
  narrow,
  hasError,
  onMinimize,
}: {
  controller: QuestionFormController;
  providerName: string;
  askedAt: number;
  narrow: boolean;
  hasError: boolean;
  onMinimize: () => void;
}) {
  const multiple = controller.questions.length > 1;

  return (
    <div
      data-decision-header=""
      className={cn(
        "@container flex h-12 shrink-0 items-center gap-3 bg-linear-to-b from-surface-attention/40 to-transparent",
        narrow ? "pl-5 pr-2" : "pl-7 pr-3.5",
      )}
    >
      <span className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap text-sm font-semibold">
        <DecisionAttentionDot hasError={hasError} />
        Needs you
      </span>
      {multiple && !narrow ? (
        <>
          <span
            aria-hidden="true"
            className="h-4 w-px shrink-0 bg-border-hairline"
          />
          <div className="min-w-0 overflow-hidden">
            <QuestionStepper controller={controller} variant="pills" />
          </div>
        </>
      ) : null}
      <ThreadWaitingStatus
        providerName={providerName}
        since={askedAt}
        className="ml-auto min-w-0 shrink"
        providerClassName="@max-[20rem]:hidden"
      />
      {narrow ? (
        <button
          type="button"
          aria-label="Minimize"
          aria-keyshortcuts="Escape"
          onClick={onMinimize}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name="Minimize2" className="size-3.5" />
        </button>
      ) : (
        <>
          <span
            aria-hidden="true"
            className="h-4 w-px shrink-0 bg-border-hairline"
          />
          <button
            type="button"
            aria-keyshortcuts="Escape"
            onClick={onMinimize}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md pl-2.5 pr-1.5 text-sm text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            Minimize
            <KeyHint>esc</KeyHint>
          </button>
        </>
      )}
    </div>
  );
}

function PromptBand({
  controller,
  layout,
}: {
  controller: QuestionFormController;
  layout: DecisionBodyLayout;
}) {
  const question = controller.currentQuestion;
  const multiple = controller.questions.length > 1;
  const eyebrow = eyebrowOf(question);

  return (
    <div
      className={cn(
        "shrink-0",
        layout === "columns" && "px-7 pb-5.5 pt-1.5",
        layout === "stacked" && "pb-4 pt-1",
        layout === "single" && "pb-5.5",
      )}
    >
      {multiple && layout === "stacked" ? (
        <div className="mb-2 overflow-x-auto">
          <QuestionStepper controller={controller} variant="pills" />
        </div>
      ) : null}
      {eyebrow ? (
        <div
          data-decision-eyebrow=""
          className="mb-1.5 text-xs font-medium text-muted-foreground"
        >
          {eyebrow}
        </div>
      ) : null}
      <div
        className={cn(
          "max-w-[920px]",
          layout === "stacked" &&
            "[&_[data-question-form-prompt]]:text-[19px] [&_[data-question-form-prompt]]:leading-[26px]",
        )}
      >
        <QuestionPromptText
          question={question}
          size="comfortable"
          showOptional
        />
      </div>
    </div>
  );
}

function AnswerColumn({
  controller,
  request,
}: {
  controller: QuestionFormController;
  request: DecisionRequest;
}) {
  const question = controller.currentQuestion;
  const hasOptions = question.options.length > 0;

  return (
    <div className="flex flex-col">
      {hasOptions ? (
        <div className="mb-2.5 ml-0.5 flex flex-wrap justify-between gap-x-3 text-xs font-medium text-muted-foreground">
          <span className="whitespace-nowrap">
            {question.multiSelect ? "Choose any" : "Choose one"}
          </span>
          {question.allowFreeText ? (
            <span className="whitespace-nowrap font-normal text-subtle-foreground">
              {question.multiSelect || question.additiveNotes
                ? "or add a note"
                : "or type your own answer"}
            </span>
          ) : null}
        </div>
      ) : null}
      <QuestionOptionCards
        controller={controller}
        size="comfortable"
        showShortcuts
      />
      <div className={hasOptions ? "mt-3" : undefined}>
        <QuestionNoteField controller={controller} size="comfortable" />
      </div>
      {request.error ? (
        <AnswerNotSentAlert message={request.error} className="mt-3" />
      ) : null}
    </div>
  );
}

export function DecisionBody({
  controller,
  request,
  threadId,
  providerName,
  context = NO_CONTEXT_SOURCE,
  layout,
  status,
  embedded = false,
}: {
  controller: QuestionFormController;
  request: DecisionRequest;
  threadId: string;
  providerName: string;
  context?: DecisionContextSource;
  layout: DecisionBodyLayout;
  status?: ReactNode;
  embedded?: boolean;
}) {
  const actions = (
    <QuestionFormActions
      controller={controller}
      size={embedded ? "compact" : "comfortable"}
      cancelLabel={request.cancelLabel}
      status={status}
    />
  );

  if (layout === "columns")
    return (
      <QuestionFormFrame
        controller={controller}
        className="flex min-h-0 flex-1 flex-col"
      >
        <PromptBand controller={controller} layout={layout} />
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(380px,36%,480px)] border-t border-border-hairline">
          <DecisionContextPane
            controller={controller}
            threadId={threadId}
            providerName={providerName}
            source={context}
            layout="columns"
          />
          <div className="flex min-h-0 flex-col border-l border-border-hairline bg-surface-raised-solid">
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-4.5">
              <AnswerColumn controller={controller} request={request} />
            </div>
            <div className="shrink-0 border-t border-border-hairline px-5 py-3">
              {actions}
            </div>
          </div>
        </div>
      </QuestionFormFrame>
    );

  if (layout === "single")
    return (
      <QuestionFormFrame
        controller={controller}
        className="flex min-h-0 flex-1 flex-col border-t border-border-hairline"
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-7 pb-6 pt-7">
            <PromptBand controller={controller} layout={layout} />
            <AnswerColumn controller={controller} request={request} />
          </div>
        </div>
        <div className="shrink-0 border-t border-border-hairline">
          <div className="mx-auto w-full max-w-[720px] px-7 py-3">
            {actions}
          </div>
        </div>
      </QuestionFormFrame>
    );

  const hasContext = hasDecisionContext(
    controller.currentQuestion,
    context.background,
  );

  return (
    <QuestionFormFrame
      controller={controller}
      className={cn("flex min-h-0 flex-col", embedded ? "min-w-0" : "flex-1")}
    >
      <div
        className={cn(
          "min-h-0",
          embedded ? "pb-2" : "flex-1 overflow-y-auto px-5 pb-5",
        )}
      >
        <PromptBand controller={controller} layout="stacked" />
        {hasContext ? (
          <DecisionContextPane
            controller={controller}
            threadId={threadId}
            providerName={providerName}
            source={context}
            layout="stacked"
          />
        ) : null}
        <AnswerColumn controller={controller} request={request} />
      </div>
      <div
        className={cn(
          "shrink-0 border-t border-border-hairline bg-background",
          embedded ? "sticky bottom-0 py-2" : "px-4 py-2.5",
        )}
      >
        {actions}
      </div>
    </QuestionFormFrame>
  );
}

export const DEFAULT_PROVIDER_NAME = "The agent";

export function DecisionDrawerBody({
  request,
  threadId,
  providerName = DEFAULT_PROVIDER_NAME,
}: {
  request: DecisionRequest;
  threadId: string;
  providerName?: string;
}) {
  const { controller, pendingAction } = useDecisionFormController(
    request,
    threadId,
  );

  const context = useDecisionContextSource(request);

  if (controller === null) return null;

  return (
    <DecisionBody
      controller={controller}
      request={request}
      threadId={threadId}
      providerName={providerName}
      context={context}
      layout="stacked"
      status={pendingStatus(pendingAction)}
      embedded
    />
  );
}
