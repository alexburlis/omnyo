import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  PendingInteractionApprovalDecision,
  PendingInteractionApprovalSubject,
} from "@omnyo/domain";
import { describePendingInteractionToolUse } from "@omnyo/domain/core-ui";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import {
  FIELD_FOCUS_RING_CLASS,
  FOCUS_RING_CLASS,
} from "@omnyo/shared-ui/focus-ring";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  QuestionFormActions,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionPromptText,
  QuestionStepper,
  type QuestionFormController,
} from "@omnyo/shared-ui/question-form";
import { VoiceInputTextarea } from "@omnyo/shared-ui/voice-input-textarea";
import {
  QuestionPendingStatus,
  useAppQuestionFormController,
} from "@/components/ui/question-form";
import { WindowTopRowControls } from "@/components/layout/WindowTopRowControls";
import { useOptionalIsSidebarShowing } from "@/components/ui/sidebar.js";
import { useDesktopIsFullScreen } from "@/hooks/useDesktopIsFullScreen";
import { useElementWidth } from "@/hooks/useElementWidth";
import {
  BROWSER_COLLAPSED_HEADER_RESERVE_CLASS,
  getOmnyoDesktopInfo,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { AnswerNotSentAlert } from "@/components/thread/user-questions/UserQuestionInteractionContent";
import {
  ApprovalContextPane,
  DecisionContextPane,
  PlanReviewContextPane,
  ProseAskContextPane,
  hasDecisionContext,
  type DecisionContextSource,
} from "./DecisionContextPane";
import { DecisionPanes } from "./DecisionPanes";
import {
  clearDecisionDraft,
  readApprovalDecisionDraft,
  readProseAskDraft,
  writeApprovalDecisionDraft,
  writeProseAskDraft,
} from "./decision-view-store";
import { modifierSubmitShortcutLabel } from "@/components/promptbox/modifier-submit-shortcut";
import type { NeedsYouTriageController } from "./needs-you-triage";
import { ThreadWaitingStatus } from "./ThreadWaitingStatus";
import { useDecisionContextSource } from "./useDecisionContextSource";
import type {
  ApprovalDecisionRequest,
  DecisionRequest,
  PlanReviewDecisionRequest,
  ProseAskDecisionRequest,
  QuestionDecisionRequest,
} from "./useThreadDecisionRequest";

export type DecisionBodyLayout = "columns" | "stacked" | "single";

const COLUMNS_MIN_WIDTH = 760;

const NO_CONTEXT_SOURCE: DecisionContextSource = {
  background: [],
  timeline: null,
};

export const DECISION_ARRIVAL_CLASS =
  "animate-in fade-in-0 slide-in-from-bottom-1.5 duration-(--motion-duration-base) ease-out";

const APPROVAL_OPTION_ORDER: Record<
  PendingInteractionApprovalDecision,
  number
> = {
  allow_once: 0,
  allow_for_session: 1,
  deny: 2,
};

function KeyHint({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-(--material-line) bg-surface-raised px-1.5 font-sans text-[11px] tabular-nums text-subtle-foreground pointer-coarse:hidden">
      {children}
    </kbd>
  );
}

function useDecisionFormController(
  request: QuestionDecisionRequest,
  threadId: string,
) {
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

function headerLabelFor(request: DecisionRequest): string {
  switch (request.kind) {
    case "plan_review":
      return "Plan review";
    case "proposal":
    case "approval":
      return "Approval";
    case "question":
      return request.questions.every(
        (question) => question.options.length === 0,
      )
        ? "Reply"
        : "Needs you";
    case "prose_ask":
      return "Reply";
  }
}

function approvalDecisionCopy(
  decision: PendingInteractionApprovalDecision,
  subjectKind: PendingInteractionApprovalSubject["kind"],
): { label: string; description: string; recommended?: boolean } {
  if (subjectKind === "plan") {
    switch (decision) {
      case "allow_once":
        return {
          label: "Approve plan",
          description: "Start implementing this plan now.",
          recommended: true,
        };
      case "allow_for_session":
        return {
          label: "Approve & auto-accept edits",
          description: "Approve plan and accept edits for this session.",
        };
      case "deny":
        return {
          label: "Keep planning",
          description: "Stay in plan mode and revise with your note below.",
        };
    }
  }

  switch (decision) {
    case "allow_once":
      return {
        label: "Allow once",
        description: "Run this exact action once.",
      };
    case "allow_for_session":
      return {
        label: "Allow for session",
        description: "Skip future prompts for this scope in this chat.",
      };
    case "deny":
      return {
        label: "Deny",
        description: "Block this action and optionally tell the agent why.",
      };
  }
}

function approvalPromptTitle(request: ApprovalDecisionRequest): string {
  if (request.payload.reason) return request.payload.reason;

  switch (request.subject.kind) {
    case "command":
      return "Run this command?";
    case "file_change":
      return "Apply these file changes?";
    case "permission_grant":
      return request.subject.toolName
        ? `Grant permission to ${request.subject.toolName}?`
        : "Grant this permission?";
    case "tool_use":
      return describePendingInteractionToolUse({
        ...request.payload,
        subject: request.subject,
      }).title;
  }
}

export function DecisionView({
  request,
  threadId,
  threadTitle,
  providerName,
  context = NO_CONTEXT_SOURCE,
  triage = null,
  onMinimize,
  arriving = false,
  className,
}: {
  request: DecisionRequest;
  threadId: string;
  threadTitle?: string;
  providerName: string;
  context?: DecisionContextSource;
  triage?: NeedsYouTriageController | null;
  onMinimize: () => void;
  arriving?: boolean;
  className?: string;
}) {
  switch (request.kind) {
    case "question":
      return (
        <QuestionDecisionScreen
          request={request}
          threadId={threadId}
          threadTitle={threadTitle}
          providerName={providerName}
          context={context}
          triage={triage}
          onMinimize={onMinimize}
          arriving={arriving}
          className={className}
        />
      );
    case "plan_review":
      return (
        <ApprovalOrPlanDecisionScreen
          request={request}
          threadId={threadId}
          threadTitle={threadTitle}
          providerName={providerName}
          context={context}
          triage={triage}
          onMinimize={onMinimize}
          arriving={arriving}
          className={className}
        />
      );
    case "approval":
      return (
        <ApprovalOrPlanDecisionScreen
          request={request}
          threadId={threadId}
          threadTitle={threadTitle}
          providerName={providerName}
          context={context}
          triage={triage}
          onMinimize={onMinimize}
          arriving={arriving}
          className={className}
        />
      );
    case "proposal":
      return (
        <ProposalScreen
          request={request}
          threadTitle={threadTitle}
          providerName={providerName}
          triage={triage}
          onMinimize={onMinimize}
          className={className}
        />
      );
    case "prose_ask":
      return (
        <ProseAskDecisionScreen
          request={request}
          threadId={threadId}
          threadTitle={threadTitle}
          providerName={providerName}
          context={context}
          triage={triage}
          onMinimize={onMinimize}
          arriving={arriving}
          className={className}
        />
      );
  }
}

function ProposalScreen({
  request,
  threadTitle,
  providerName,
  triage,
  onMinimize,
  className,
}: {
  request: Extract<DecisionRequest, { kind: "proposal" }>;
  threadTitle?: string;
  providerName: string;
  triage: NeedsYouTriageController | null;
  onMinimize: () => void;
  className?: string;
}) {
  const { proposal } = request;
  const narrow = useIsCompactViewport();

  return (
    <div
      role="region"
      aria-label="Approval"
      data-decision-view={request.key}
      data-decision-kind="proposal"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onMinimize();
        }
      }}
      className={cn(
        "absolute inset-0 flex min-h-0 min-w-0 flex-col bg-background text-foreground focus-visible:outline-none",
        className,
      )}
    >
      <DecisionHeader
        label="Approval"
        threadTitle={threadTitle}
        providerName={providerName}
        askedAt={request.askedAt}
        narrow={narrow}
        hasError={request.error !== null}
        triage={triage}
        onMinimize={onMinimize}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-4 px-5 py-8">
          <h2 className="text-xl font-semibold wrap-anywhere">
            {proposal.label}
          </h2>
          <p className="text-sm text-muted-foreground">
            {proposal.explanation}
          </p>
          {proposal.checks.map((check) => (
            <pre
              key={check}
              className="rounded-lg border border-border-hairline bg-surface-raised p-3 text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
            >
              {check}
            </pre>
          ))}
        </div>
      </div>
      <div className="mx-auto w-full max-w-2xl px-5 py-4">
        {request.error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {request.error}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <Button
            type="button"
            variant="soft"
            disabled={request.busy}
            onClick={() => void request.decide("deny")}
          >
            Deny
          </Button>
          <Button
            type="button"
            disabled={request.busy}
            onClick={() => void request.decide("approve")}
          >
            Approve
          </Button>
        </div>
      </div>
    </div>
  );
}

function DecisionHeader({
  label,
  threadTitle,
  providerName,
  askedAt,
  narrow,
  hasError,
  stepper,
  triage,
  onMinimize,
}: {
  label: string;
  threadTitle?: string;
  providerName: string;
  askedAt: number;
  narrow: boolean;
  hasError: boolean;
  stepper?: ReactNode;
  triage?: NeedsYouTriageController | null;
  onMinimize: () => void;
}) {
  const isSidebarShowing = useOptionalIsSidebarShowing() ?? true;
  const isCompactViewport = useIsCompactViewport();
  const pane = useOptionalPaneContext();
  const ownsWindowTopLeft = pane?.ownsWindowTopLeft ?? true;

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const desktopWindowState = { isFullScreen: useDesktopIsFullScreen() };
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  const reserveMacosTrafficLights = shouldReserveMacosTrafficLights({
    desktopInfo,
    windowState: desktopWindowState,
  });

  const showsPaneTopControls =
    ownsWindowTopLeft && !isCompactViewport && !isSidebarShowing;

  const windowTopLeftReserveClassName =
    ownsWindowTopLeft && (isCompactViewport || !isSidebarShowing)
      ? reserveMacosTrafficLights
        ? MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS
        : isCompactViewport && BROWSER_COLLAPSED_HEADER_RESERVE_CLASS
      : false;

  return (
    <header
      data-decision-header=""
      className={cn(
        "flex shrink-0 select-none flex-col border-b border-border-hairline bg-linear-to-b from-surface-attention/45 to-background px-4",
        isCompactViewport &&
          "pt-[var(--omnyo-safe-area-top,env(safe-area-inset-top))]",
        usesDesktopChrome && MACOS_WINDOW_DRAG_CLASS,
      )}
    >
      <div
        className={cn(
          "@container flex h-10 items-center gap-2.5",
          windowTopLeftReserveClassName,
          isCompactViewport &&
            ownsWindowTopLeft &&
            "[html[data-native-tab-leading=pair]_&]:pl-[88px]",
        )}
      >
        {showsPaneTopControls ? (
          <WindowTopRowControls placement="pane-header" />
        ) : null}
        <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-xs font-semibold text-foreground">
          <StatusDot tone={hasError ? "error" : "warning"} />
          {label}
        </span>
        {triage ? (
          <nav
            aria-label="Needs you triage"
            data-decision-triage-nav=""
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-full border border-(--material-line) bg-surface-raised px-1 py-0.5 text-[11px] tabular-nums text-foreground",
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
            )}
          >
            <button
              type="button"
              aria-label="Previous Needs you item"
              disabled={triage.prevTarget === null}
              onClick={() => triage.goToAdjacent(-1)}
              className={cn(
                "grid size-6 pointer-coarse:size-9 place-items-center rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-40",
                FOCUS_RING_CLASS,
              )}
            >
              <Icon name="ChevronLeft" className="size-3" />
            </button>
            <span className="px-1 font-medium">
              {triage.index + 1} of {triage.total}
            </span>
            <button
              type="button"
              aria-label="Next Needs you item"
              disabled={triage.nextTarget === null}
              onClick={() => triage.goToAdjacent(1)}
              className={cn(
                "grid size-6 pointer-coarse:size-9 place-items-center rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-40",
                FOCUS_RING_CLASS,
              )}
            >
              <Icon name="ChevronRight" className="size-3" />
            </button>
          </nav>
        ) : null}
        {stepper && !narrow ? (
          <>
            <span
              aria-hidden="true"
              className="h-3.5 w-px shrink-0 bg-border-hairline"
            />
            <div
              className={cn(
                "min-w-0 overflow-hidden",
                usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
              )}
            >
              {stepper}
            </div>
          </>
        ) : null}
        {threadTitle && !stepper ? (
          <>
            <span
              aria-hidden="true"
              className="h-3.5 w-px shrink-0 bg-border-hairline max-sm:hidden"
            />
            <span
              title={threadTitle}
              className="min-w-0 truncate text-xs text-muted-foreground max-sm:hidden"
            >
              {threadTitle}
            </span>
          </>
        ) : null}
        <ThreadWaitingStatus
          providerName={providerName}
          since={askedAt}
          className="ml-auto min-w-0 shrink"
          providerClassName={
            triage ? "@max-[30rem]:hidden" : "@max-[20rem]:hidden"
          }
        />
        <span
          aria-hidden="true"
          className="h-3.5 w-px shrink-0 bg-border-hairline"
        />
        <button
          type="button"
          aria-label="Back to chat"
          aria-keyshortcuts="Escape"
          onClick={onMinimize}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
        >
          {narrow ? (
            <Icon name="MessageSquare" className="size-3.5" />
          ) : (
            <>
              <span>Chat</span>
              <KeyHint>esc</KeyHint>
            </>
          )}
        </button>
      </div>
    </header>
  );
}

function RightColumnPrompt({
  controller,
  narrow,
}: {
  controller: QuestionFormController;
  narrow: boolean;
}) {
  const question = controller.currentQuestion;
  const multiple = controller.questions.length > 1;
  const eyebrow = eyebrowOf(question);

  return (
    <div className="mb-3 shrink-0">
      {multiple && narrow ? (
        <div className="mb-2 overflow-x-auto">
          <QuestionStepper controller={controller} variant="pills" />
        </div>
      ) : null}
      {eyebrow ? (
        <div
          data-decision-eyebrow=""
          className="mb-1 text-[11px] font-medium text-muted-foreground"
        >
          {eyebrow}
        </div>
      ) : null}
      <QuestionPromptText question={question} size="comfortable" showOptional />
    </div>
  );
}

function AnswerColumn({
  controller,
  request,
  narrow,
}: {
  controller: QuestionFormController;
  request: QuestionDecisionRequest;
  narrow: boolean;
}) {
  const question = controller.currentQuestion;
  const hasOptions = question.options.length > 0;

  return (
    <div className="flex flex-col">
      <RightColumnPrompt controller={controller} narrow={narrow} />
      <QuestionOptionCards
        controller={controller}
        size="comfortable"
        showShortcuts
      />
      <div className={hasOptions ? "mt-2.5" : undefined}>
        <QuestionNoteField controller={controller} size="comfortable" />
      </div>
      {request.error ? (
        <AnswerNotSentAlert message={request.error} className="mt-2.5" />
      ) : null}
    </div>
  );
}

function QuestionDecisionScreen({
  request,
  threadId,
  threadTitle,
  providerName,
  context,
  triage,
  onMinimize,
  arriving,
  className,
}: {
  request: QuestionDecisionRequest;
  threadId: string;
  threadTitle?: string;
  providerName: string;
  context: DecisionContextSource;
  triage: NeedsYouTriageController | null;
  onMinimize: () => void;
  arriving: boolean;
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
      data-decision-kind="question"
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
        label={headerLabelFor(request)}
        threadTitle={threadTitle}
        providerName={providerName}
        askedAt={request.askedAt}
        narrow={narrow}
        hasError={request.error !== null}
        stepper={
          controller.questions.length > 1 ? (
            <QuestionStepper controller={controller} variant="pills" />
          ) : undefined
        }
        triage={triage}
        onMinimize={onMinimize}
      />
      <DecisionBody
        controller={controller}
        request={request}
        threadId={threadId}
        providerName={providerName}
        context={context}
        layout={layout}
        narrow={narrow}
        status={pendingStatus(pendingAction)}
      />
    </div>
  );
}

function ApprovalOrPlanDecisionScreen({
  request,
  threadId,
  threadTitle,
  providerName,
  context,
  triage,
  onMinimize,
  arriving,
  className,
}: {
  request: PlanReviewDecisionRequest | ApprovalDecisionRequest;
  threadId: string;
  threadTitle?: string;
  providerName: string;
  context: DecisionContextSource;
  triage: NeedsYouTriageController | null;
  onMinimize: () => void;
  arriving: boolean;
  className?: string;
}) {
  const { ref: rootRef, width } = useElementWidth();
  const narrow = width > 0 && width < COLUMNS_MIN_WIDTH;
  const layout: "columns" | "stacked" = narrow ? "stacked" : "columns";

  const subjectKind: PendingInteractionApprovalSubject["kind"] =
    request.kind === "plan_review" ? "plan" : request.subject.kind;

  const orderedDecisions = [...request.availableDecisions].sort(
    (left, right) => APPROVAL_OPTION_ORDER[left] - APPROVAL_OPTION_ORDER[right],
  );

  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const initialDraft = readApprovalDecisionDraft(request.key);

  const [selected, setSelected] =
    useState<PendingInteractionApprovalDecision | null>(() =>
      initialDraft !== undefined
        ? initialDraft.selected
        : request.kind === "plan_review"
          ? (orderedDecisions[0] ?? "allow_once")
          : null,
    );

  const [note, setNote] = useState(() => initialDraft?.note ?? "");
  const [voiceBusy, setVoiceBusy] = useState(false);

  const updateSelected = (next: PendingInteractionApprovalDecision | null) => {
    setSelected(next);
    writeApprovalDecisionDraft(request.key, { selected: next, note });
  };

  const updateNote = (next: string) => {
    setNote(next);
    writeApprovalDecisionDraft(request.key, { selected, note: next });
  };

  const effectiveSelected: PendingInteractionApprovalDecision | null =
    selected !== null && orderedDecisions.includes(selected)
      ? selected
      : request.kind === "plan_review"
        ? (orderedDecisions[0] ?? "allow_once")
        : null;

  const title =
    request.kind === "plan_review"
      ? request.title
      : approvalPromptTitle(request);

  const denyDecision = orderedDecisions.includes("deny") ? "deny" : null;

  const submitDecision = (decision: PendingInteractionApprovalDecision) => {
    if (request.busy || voiceBusy) return;
    void request
      .decide(decision, note)
      .then(() => {
        clearDecisionDraft(request.key);
      })
      .catch(() => {});
  };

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
      if (effectiveSelected === null) return;
      event.preventDefault();
      submitDecision(effectiveSelected);

      return;
    }

    const target = event.target;

    if (
      target instanceof HTMLElement &&
      (target.tagName === "TEXTAREA" ||
        target.tagName === "INPUT" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      /^[1-9]$/u.test(event.key)
    ) {
      const choice = orderedDecisions[Number(event.key) - 1];

      if (choice !== undefined) {
        event.preventDefault();
        updateSelected(choice);
      }
    }
  };

  const handleRadioGroupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (orderedDecisions.length === 0) return;

    const currentIndex =
      effectiveSelected !== null
        ? orderedDecisions.indexOf(effectiveSelected)
        : 0;

    let nextIndex = -1;

    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        nextIndex = (currentIndex + 1) % orderedDecisions.length;
        break;
      case "ArrowUp":
      case "ArrowLeft":
        nextIndex =
          (currentIndex - 1 + orderedDecisions.length) %
          orderedDecisions.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = orderedDecisions.length - 1;
        break;
      default:
        return;
    }

    const nextDecision = orderedDecisions[nextIndex];

    if (nextDecision === undefined) return;
    event.preventDefault();
    updateSelected(nextDecision);
    radioRefs.current[nextIndex]?.focus();
  };

  const contextPane =
    request.kind === "plan_review" ? (
      <PlanReviewContextPane
        request={request}
        threadId={threadId}
        source={context}
        layout={layout}
      />
    ) : (
      <ApprovalContextPane
        request={request}
        threadId={threadId}
        providerName={providerName}
        source={context}
        layout={layout}
      />
    );

  const selectedCopy =
    effectiveSelected !== null
      ? approvalDecisionCopy(effectiveSelected, subjectKind)
      : null;

  const controls = (
    <div className="flex flex-col gap-2.5">
      <div className="text-[17px] font-semibold leading-[23px] tracking-[-0.012em] text-foreground text-pretty">
        {title}
      </div>
      <div
        role="radiogroup"
        aria-label={title}
        onKeyDown={handleRadioGroupKeyDown}
        className="flex flex-col gap-1.5"
      >
        {orderedDecisions.map((decision, index) => {
          const copy = approvalDecisionCopy(decision, subjectKind);
          const checked = effectiveSelected === decision;

          const isFocusable =
            checked || (effectiveSelected === null && index === 0);

          return (
            <button
              key={decision}
              ref={(element) => {
                radioRefs.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={isFocusable ? 0 : -1}
              disabled={request.busy || voiceBusy}
              onClick={() => updateSelected(decision)}
              className={cn(
                "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-xl border py-2 pl-3 pr-2.5 text-left disabled:cursor-default",
                CONTROL_HOVER_TRANSITION,
                FOCUS_RING_CLASS,
                checked
                  ? "border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]"
                  : "border-(--material-line) bg-surface-raised enabled:hover:bg-surface-recessed",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]",
                  checked ? "border-primary" : "border-input",
                )}
              >
                {checked ? (
                  <span className="size-1.5 rounded-full bg-primary" />
                ) : null}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium leading-5 text-foreground">
                <span>{copy.label}</span>
                {copy.recommended ? (
                  <span className="whitespace-nowrap rounded-full bg-timeline-accent/14 px-1.5 text-[11px] font-medium leading-4 text-timeline-accent">
                    Recommended
                  </span>
                ) : null}
              </span>
              <KeyHint>{index + 1}</KeyHint>
              <span className="col-start-2 text-xs leading-[17px] text-muted-foreground">
                {copy.description}
              </span>
            </button>
          );
        })}
      </div>
      <VoiceInputTextarea
        aria-label="Optional steering note"
        value={note}
        rows={1}
        disabled={request.busy}
        placeholder={
          subjectKind === "plan"
            ? "Optional steering note or requested changes…"
            : "Optional note if denying or amending…"
        }
        onValueChange={updateNote}
        onVoiceInputActiveChange={setVoiceBusy}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.key !== "Enter" ||
            (!event.metaKey && !event.ctrlKey)
          ) {
            return;
          }

          if (effectiveSelected === null) return;
          event.preventDefault();
          submitDecision(effectiveSelected);
        }}
        className={cn(
          "block min-h-[38px] max-h-[160px] w-full resize-none overflow-y-auto rounded-xl border border-(--material-line) bg-surface-recessed px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus-visible:bg-background",
          FIELD_FOCUS_RING_CLASS,
          CONTROL_HOVER_TRANSITION,
        )}
      />
      {request.error ? <AnswerNotSentAlert message={request.error} /> : null}
    </div>
  );

  const isCompactViewport = useIsCompactViewport();
  const submitShortcutLabel = modifierSubmitShortcutLabel();

  const footer = (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2 border-t border-border-hairline px-4",
        isCompactViewport
          ? "min-h-11 py-1.5 pb-[max(0.375rem,var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))))]"
          : "h-11",
      )}
    >
      {denyDecision !== null && effectiveSelected !== "deny" ? (
        <Button
          type="button"
          size="default"
          variant="ghost"
          disabled={request.busy || voiceBusy}
          onClick={() => submitDecision("deny")}
        >
          {approvalDecisionCopy("deny", subjectKind).label}
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        <span
          aria-hidden="true"
          className="text-xs text-subtle-foreground pointer-coarse:hidden"
        >
          {submitShortcutLabel}
        </span>
        <Button
          type="button"
          size="default"
          variant={effectiveSelected === "deny" ? "destructive" : "default"}
          disabled={effectiveSelected === null || request.busy || voiceBusy}
          onClick={() => {
            if (effectiveSelected !== null) submitDecision(effectiveSelected);
          }}
        >
          {request.busy ? (
            <Icon name="Spinner" className="size-3.5 animate-spin" />
          ) : null}
          {selectedCopy?.label ?? "Confirm decision"}
        </Button>
      </div>
    </div>
  );

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={headerLabelFor(request)}
      data-decision-view={request.key}
      data-decision-kind={request.kind}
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
        label={headerLabelFor(request)}
        threadTitle={threadTitle}
        providerName={providerName}
        askedAt={request.askedAt}
        narrow={narrow}
        hasError={request.error !== null}
        triage={triage}
        onMinimize={onMinimize}
      />
      <DecisionPanes
        layout={layout}
        contextPane={contextPane}
        controls={controls}
        footer={footer}
      />
    </div>
  );
}

function ProseAskDecisionScreen({
  request,
  threadId,
  threadTitle,
  providerName,
  context,
  triage,
  onMinimize,
  arriving,
  className,
}: {
  request: ProseAskDecisionRequest;
  threadId: string;
  threadTitle?: string;
  providerName: string;
  context: DecisionContextSource;
  triage: NeedsYouTriageController | null;
  onMinimize: () => void;
  arriving: boolean;
  className?: string;
}) {
  const { ref: rootRef, width } = useElementWidth();
  const narrow = width > 0 && width < COLUMNS_MIN_WIDTH;
  const hasBackground = context.background.length > 0;

  const layout: DecisionBodyLayout = !hasBackground
    ? "single"
    : narrow
      ? "stacked"
      : "columns";

  const { action } = request.needsYou;
  const hasQuickAction = action.kind === "approve" || action.kind === "manual";
  const initialDraft = readProseAskDraft(request.key);

  const [replyText, setReplyText] = useState(
    () => initialDraft?.replyText ?? "",
  );

  const [useQuickAction, setUseQuickAction] = useState(() =>
    initialDraft !== undefined ? initialDraft.useQuickAction : hasQuickAction,
  );

  const [voiceBusy, setVoiceBusy] = useState(false);

  const trimmedReply = replyText.trim();
  const isQuickActionSelected = hasQuickAction && useQuickAction;
  const canSend = trimmedReply.length > 0 || isQuickActionSelected;

  const effectivePayload = isQuickActionSelected
    ? action.exactReply
    : trimmedReply;

  const submitLabel = isQuickActionSelected ? action.label : "Send reply";

  const updateReplyText = (next: string) => {
    setReplyText(next);

    const nextUseQuickAction = next.trim().length > 0 ? false : useQuickAction;

    if (next.trim().length > 0 && useQuickAction) {
      setUseQuickAction(false);
    }

    writeProseAskDraft(request.key, {
      replyText: next,
      useQuickAction: nextUseQuickAction,
    });
  };

  const selectQuickAction = () => {
    if (!hasQuickAction) return;
    setUseQuickAction(true);
    writeProseAskDraft(request.key, { replyText, useQuickAction: true });
  };

  const handleSend = () => {
    if (!canSend || request.busy || voiceBusy) return;
    void request
      .sendReply(effectivePayload)
      .then(() => {
        clearDecisionDraft(request.key);
      })
      .catch(() => {});
  };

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
      handleSend();
    }
  };

  const submitShortcutLabel = modifierSubmitShortcutLabel();

  const controls = (
    <div className="flex flex-col gap-2.5">
      <div className="text-[17px] font-semibold leading-[23px] tracking-[-0.012em] text-foreground text-pretty">
        {request.needsYou.text}
      </div>
      {hasQuickAction ? (
        <button
          type="button"
          role="radio"
          aria-checked={isQuickActionSelected}
          disabled={request.busy || voiceBusy}
          onClick={selectQuickAction}
          className={cn(
            "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-xl border py-2 pl-3 pr-2.5 text-left",
            CONTROL_HOVER_TRANSITION,
            FOCUS_RING_CLASS,
            isQuickActionSelected
              ? "border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]"
              : "border-(--material-line) bg-surface-raised hover:bg-surface-recessed",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]",
              isQuickActionSelected ? "border-primary" : "border-input",
            )}
          >
            {isQuickActionSelected ? (
              <span className="size-1.5 rounded-full bg-primary" />
            ) : null}
          </span>
          <span className="text-sm font-medium leading-5 text-foreground">
            {action.label}
          </span>
          <KeyHint>{submitShortcutLabel}</KeyHint>
          <span className="col-start-2 text-xs leading-[17px] text-muted-foreground">
            Sends: “{action.exactReply}”
          </span>
        </button>
      ) : null}
      <VoiceInputTextarea
        aria-label="Reply"
        value={replyText}
        rows={hasQuickAction ? 2 : 3}
        disabled={request.busy}
        placeholder={
          hasQuickAction ? "Or write your own reply…" : "Write your reply…"
        }
        onValueChange={updateReplyText}
        onVoiceInputActiveChange={setVoiceBusy}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.key !== "Enter" ||
            (!event.metaKey && !event.ctrlKey)
          ) {
            return;
          }

          event.preventDefault();
          handleSend();
        }}
        className={cn(
          "block min-h-[54px] max-h-[200px] w-full resize-none overflow-y-auto rounded-xl border border-(--material-line) bg-surface-recessed px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus-visible:bg-background",
          FIELD_FOCUS_RING_CLASS,
          CONTROL_HOVER_TRANSITION,
        )}
      />
      {request.error ? <AnswerNotSentAlert message={request.error} /> : null}
    </div>
  );

  const isCompactViewport = useIsCompactViewport();

  const footer = (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2 border-t border-border-hairline px-4",
        isCompactViewport
          ? "min-h-11 py-1.5 pb-[max(0.375rem,var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))))]"
          : "h-11",
      )}
    >
      <Button
        type="button"
        size="default"
        variant="ghost"
        disabled={request.busy || voiceBusy}
        onClick={() => {
          clearDecisionDraft(request.key);
          request.dismiss();
          onMinimize();
        }}
      >
        Dismiss
      </Button>
      <div className="ml-auto flex items-center gap-2">
        <span
          aria-hidden="true"
          className="text-xs text-subtle-foreground pointer-coarse:hidden"
        >
          {submitShortcutLabel}
        </span>
        <Button
          type="button"
          size="default"
          disabled={!canSend || request.busy || voiceBusy}
          onClick={handleSend}
        >
          {request.busy ? (
            <Icon name="Spinner" className="size-3.5 animate-spin" />
          ) : null}
          {submitLabel}
        </Button>
      </div>
    </div>
  );

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Reply"
      data-decision-view={request.key}
      data-decision-kind="prose_ask"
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
        label={headerLabelFor(request)}
        threadTitle={threadTitle}
        providerName={providerName}
        askedAt={request.askedAt}
        narrow={narrow}
        hasError={request.error !== null}
        triage={triage}
        onMinimize={onMinimize}
      />
      {layout === "columns" ? (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(340px,36%,440px)]">
          <ProseAskContextPane
            threadId={threadId}
            providerName={providerName}
            source={context}
            layout="columns"
          />
          <div className="flex min-h-0 flex-col border-l border-border-hairline bg-surface-raised-solid">
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-3.5">
              {controls}
            </div>
            {footer}
          </div>
        </div>
      ) : layout === "single" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[640px] px-5 pb-5 pt-5">
              {controls}
            </div>
          </div>
          <div className="mx-auto w-full max-w-[640px]">{footer}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
            <ProseAskContextPane
              threadId={threadId}
              providerName={providerName}
              source={context}
              layout="stacked"
            />
            {controls}
          </div>
          {footer}
        </div>
      )}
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
  narrow = layout !== "columns",
  status,
  embedded = false,
}: {
  controller: QuestionFormController;
  request: QuestionDecisionRequest;
  threadId: string;
  providerName: string;
  context?: DecisionContextSource;
  layout: DecisionBodyLayout;
  narrow?: boolean;
  status?: ReactNode;
  embedded?: boolean;
}) {
  const isCompactViewport = useIsCompactViewport();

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
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(340px,36%,440px)]">
          <DecisionContextPane
            controller={controller}
            threadId={threadId}
            providerName={providerName}
            source={context}
            layout="columns"
          />
          <div className="flex min-h-0 flex-col border-l border-border-hairline bg-surface-raised-solid">
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-3.5">
              <AnswerColumn
                controller={controller}
                request={request}
                narrow={narrow}
              />
            </div>
            <div className="shrink-0 border-t border-border-hairline px-4 py-2">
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
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[640px] px-5 pb-5 pt-5">
            <AnswerColumn
              controller={controller}
              request={request}
              narrow={narrow}
            />
          </div>
        </div>
        <div className="shrink-0 border-t border-border-hairline">
          <div
            className={cn(
              "mx-auto w-full max-w-[640px]",
              isCompactViewport
                ? "px-5 pt-2 pb-[max(0.5rem,var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))))]"
                : "px-5 py-2",
            )}
          >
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
          embedded ? "pb-2" : "flex-1 overflow-y-auto px-4 pb-4 pt-3",
        )}
      >
        {hasContext ? (
          <DecisionContextPane
            controller={controller}
            threadId={threadId}
            providerName={providerName}
            source={context}
            layout="stacked"
          />
        ) : null}
        <AnswerColumn
          controller={controller}
          request={request}
          narrow={narrow}
        />
      </div>
      <div
        className={cn(
          "shrink-0 border-t border-border-hairline bg-background",
          embedded
            ? "sticky bottom-0 py-2"
            : isCompactViewport
              ? "px-4 pt-2 pb-[max(0.5rem,var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))))]"
              : "px-4 py-2",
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
  request: QuestionDecisionRequest;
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
      narrow
      status={pendingStatus(pendingAction)}
      embedded
    />
  );
}
