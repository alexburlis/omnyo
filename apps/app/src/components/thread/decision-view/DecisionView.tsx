import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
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
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  QuestionFormActions,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionOptionCompare,
  hasOptionPreviews,
  QuestionPromptText,
  QuestionStepper,
  type QuestionFormController,
} from "@omnyo/shared-ui/question-form";
import { DecisionMessageComposer } from "./LazyReplyComposer";
import {
  emptyPromptDraftState,
  type PromptDraftState,
} from "@omnyo/client-core";
import { isPromptDraftInputEmpty } from "@/hooks/usePromptDraftStorage";
import {
  QuestionPendingStatus,
  QuestionPreview,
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
  type DecisionContextSource,
} from "./DecisionContextPane";
import { CompactMessagePreview } from "@/components/thread/timeline/CompactMessagePreview";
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

const COMPACT_HEADER_WIDTH = 760;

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
  const { ref: rootRef, width } = useElementWidth();
  const narrow = width > 0 && width < COMPACT_HEADER_WIDTH;

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Approval"
      data-decision-view={request.key}
      data-decision-kind="proposal"
      data-decision-layout="single"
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
      <DecisionFlow
        heading={<DecisionHeading text={proposal.label} />}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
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
        }
      >
        <p className="text-base whitespace-pre-wrap">{proposal.explanation}</p>
        {proposal.checks.map((check) => (
          <pre
            key={check}
            className="rounded-lg border border-border-hairline bg-surface-raised p-3 text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
          >
            {check}
          </pre>
        ))}
        {request.error && (
          <p role="alert" className="text-sm text-destructive">
            {request.error}
          </p>
        )}
      </DecisionFlow>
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

/** Keep the actions close on short decisions. On overflow only the reading area scrolls. */
function DecisionFlow({
  heading,
  context,
  children,
  footer,
}: {
  heading: ReactNode;
  context?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  const compact = useIsCompactViewport();
  const viewport = useRef<HTMLDivElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const [answerBelow, setAnswerBelow] = useState(false);

  useEffect(() => {
    const target = answer.current;
    const root = viewport.current;

    if (!target || !root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.rootBounds) {
          setAnswerBelow(
            !entry.isIntersecting &&
              entry.boundingClientRect.top >= entry.rootBounds.bottom,
          );
        }
      },
      { root },
    );

    observer.observe(target);

    return () => observer.disconnect();
  }, []);

  return (
    <div className="@container/decision flex min-h-0 min-w-0 flex-col text-foreground wrap-anywhere">
      <div ref={viewport} className="min-h-0 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-3 pt-5 @lg/decision:px-6 @lg/decision:pt-6">
          {heading}
          {context}
          <div
            ref={answer}
            tabIndex={-1}
            className="flex min-w-0 flex-col gap-3 focus:outline-none"
          >
            {children}
          </div>
        </div>
      </div>
      <div
        className={cn(
          "mx-auto w-full max-w-3xl shrink-0 px-4 pb-3 @lg/decision:px-6",
          compact &&
            "pb-[max(0.75rem,var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))))]",
        )}
      >
        {answerBelow ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mb-1 text-muted-foreground"
            onClick={() => {
              answer.current?.focus({ preventScroll: true });
              answer.current?.scrollIntoView({ block: "start" });
            }}
          >
            <Icon name="ArrowDown" className="size-3.5" aria-hidden="true" />
            Jump to answer
          </Button>
        ) : null}
        <div className="border-t border-border-hairline pt-3">{footer}</div>
      </div>
    </div>
  );
}

const DecisionText = memo(function DecisionText({ text }: { text: string }) {
  if (!/[`*_~]/u.test(text))
    return <span className="whitespace-pre-line">{text}</span>;

  return (
    <CompactMessagePreview
      text={text}
      className="whitespace-pre-line [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-[0.92em] [&_strong]:font-semibold"
    />
  );
});

function decisionText(text: string) {
  return <DecisionText text={text} />;
}

function DecisionHeading({ text }: { text: ReactNode }) {
  return (
    <h2 className="text-xl font-semibold tracking-tight text-pretty whitespace-pre-line">
      {text}
    </h2>
  );
}

function QuestionHeading({
  controller,
  narrow,
  embedded,
}: {
  controller: QuestionFormController;
  narrow: boolean;
  embedded: boolean;
}) {
  const question = controller.currentQuestion;
  const multiple = controller.questions.length > 1;
  const eyebrow = eyebrowOf(question);

  return (
    <div className="min-w-0">
      {multiple && narrow ? (
        <div className="mb-2 overflow-x-auto">
          <QuestionStepper controller={controller} variant="pills" />
        </div>
      ) : null}
      {eyebrow && (embedded || !multiple) ? (
        <div
          data-decision-eyebrow=""
          className="mb-1 text-xs font-medium text-muted-foreground wrap-anywhere"
        >
          {eyebrow}
        </div>
      ) : null}
      <QuestionPromptText
        question={question}
        as={embedded ? "div" : "h2"}
        size="comfortable"
        showOptional
        renderText={embedded ? undefined : decisionText}
      />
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

  const narrow = width > 0 && width < COMPACT_HEADER_WIDTH;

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
      data-decision-layout="single"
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
  const narrow = width > 0 && width < COMPACT_HEADER_WIDTH;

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

  const [note, setNote] = useState(
    () => initialDraft?.note ?? emptyPromptDraftState(),
  );

  const [voiceBusy, setVoiceBusy] = useState(false);

  const updateSelected = (next: PendingInteractionApprovalDecision | null) => {
    setSelected(next);
    writeApprovalDecisionDraft(request.key, { selected: next, note });
  };

  const updateNote = (next: PromptDraftState) => {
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
      />
    ) : (
      <ApprovalContextPane
        request={request}
        threadId={threadId}
        providerName={providerName}
        source={context}
      />
    );

  const selectedCopy =
    effectiveSelected !== null
      ? approvalDecisionCopy(effectiveSelected, subjectKind)
      : null;

  const controls = (
    <div className="flex flex-col gap-2.5">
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
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-base font-medium text-foreground">
                <span>{copy.label}</span>
                {copy.recommended ? (
                  <span className="whitespace-nowrap rounded-full bg-timeline-accent/14 px-1.5 text-[11px] font-medium leading-4 text-timeline-accent">
                    Recommended
                  </span>
                ) : null}
              </span>
              <KeyHint>{index + 1}</KeyHint>
              <span className="col-start-2 text-sm leading-5 text-muted-foreground">
                {copy.description}
              </span>
            </button>
          );
        })}
      </div>
      <DecisionMessageComposer
        threadId={threadId}
        draftKey={request.key}
        label="Optional steering note"
        draft={note}
        onChange={updateNote}
        disabled={request.busy}
        onVoiceBusy={setVoiceBusy}
        onSubmit={() => {
          if (effectiveSelected !== null) submitDecision(effectiveSelected);
        }}
        placeholder={
          subjectKind === "plan"
            ? "Optional steering note or requested changes…"
            : "Optional note if denying or amending…"
        }
      />
      {request.error ? <AnswerNotSentAlert message={request.error} /> : null}
    </div>
  );

  const submitShortcutLabel = modifierSubmitShortcutLabel();

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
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
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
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
      data-decision-layout="single"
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
      <DecisionFlow
        heading={<DecisionHeading text={title} />}
        context={contextPane}
        footer={footer}
      >
        {controls}
      </DecisionFlow>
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
  const narrow = width > 0 && width < COMPACT_HEADER_WIDTH;
  const hasBackground = context.background.length > 0;

  const { action } = request.needsYou;
  const hasQuickAction = action.kind === "approve" || action.kind === "manual";
  const initialDraft = readProseAskDraft(request.key);

  const [reply, setReply] = useState(
    () => initialDraft?.reply ?? emptyPromptDraftState(),
  );

  const [useQuickAction, setUseQuickAction] = useState(() =>
    initialDraft !== undefined ? initialDraft.useQuickAction : hasQuickAction,
  );

  const [voiceBusy, setVoiceBusy] = useState(false);

  const hasReply = !isPromptDraftInputEmpty(reply);
  const isQuickActionSelected = hasQuickAction && useQuickAction;
  const canSend = hasReply || isQuickActionSelected;

  const effectivePayload = isQuickActionSelected
    ? { ...emptyPromptDraftState(), text: action.exactReply }
    : reply;

  const submitLabel = isQuickActionSelected ? action.label : "Send reply";

  const updateReply = (next: PromptDraftState) => {
    setReply(next);
    const nextUseQuickAction = isPromptDraftInputEmpty(next) && useQuickAction;
    setUseQuickAction(nextUseQuickAction);
    writeProseAskDraft(request.key, {
      reply: next,
      useQuickAction: nextUseQuickAction,
    });
  };

  const selectQuickAction = () => {
    if (!hasQuickAction) return;
    setUseQuickAction(true);
    writeProseAskDraft(request.key, { reply, useQuickAction: true });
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
          <span className="text-base font-medium text-foreground">
            {action.label}
          </span>
          <KeyHint>{submitShortcutLabel}</KeyHint>
          <span className="col-start-2 text-sm leading-5 text-muted-foreground">
            Sends: “{action.exactReply}”
          </span>
        </button>
      ) : null}
      <DecisionMessageComposer
        threadId={threadId}
        draftKey={request.key}
        label="Reply"
        draft={reply}
        onChange={updateReply}
        disabled={request.busy}
        onVoiceBusy={setVoiceBusy}
        onSubmit={handleSend}
        placeholder={
          hasQuickAction ? "Or write your own reply…" : "Write your reply…"
        }
      />
      {request.error ? <AnswerNotSentAlert message={request.error} /> : null}
    </div>
  );

  const footer = (
    <div className="flex flex-wrap items-center gap-2">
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
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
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
      data-decision-layout="single"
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
      <DecisionFlow
        heading={<DecisionHeading text={decisionText(request.needsYou.text)} />}
        context={
          hasBackground ? (
            <DecisionContextPane
              threadId={threadId}
              providerName={providerName}
              source={context}
            />
          ) : null
        }
        footer={footer}
      >
        {controls}
      </DecisionFlow>
    </div>
  );
}

function DecisionBody({
  controller,
  request,
  threadId,
  providerName,
  context,
  narrow,
  status,
  embedded = false,
}: {
  controller: QuestionFormController;
  request: QuestionDecisionRequest;
  threadId: string;
  providerName: string;
  context: DecisionContextSource;
  narrow: boolean;
  status?: ReactNode;
  embedded?: boolean;
}) {
  const question = controller.currentQuestion;

  const heading = (
    <QuestionHeading
      controller={controller}
      narrow={narrow}
      embedded={embedded}
    />
  );

  const brief = (
    <DecisionContextPane
      controller={controller}
      threadId={threadId}
      providerName={providerName}
      source={context}
      embedded={embedded}
    />
  );

  const controls = (
    <div className="flex min-w-0 flex-col gap-2.5">
      {!embedded && hasOptionPreviews(question) ? (
        <QuestionOptionCompare
          controller={controller}
          variant="answer"
          renderText={decisionText}
          renderPreview={(preview) => (
            <QuestionPreview preview={preview} threadId={threadId} />
          )}
        />
      ) : (
        <QuestionOptionCards
          controller={controller}
          size={embedded ? "compact" : "comfortable"}
          renderText={embedded ? undefined : decisionText}
          showShortcuts
        />
      )}
      <QuestionNoteField controller={controller} size="comfortable" />
      {request.error ? <AnswerNotSentAlert message={request.error} /> : null}
    </div>
  );

  const actions = (
    <QuestionFormActions
      controller={controller}
      size={embedded ? "compact" : "comfortable"}
      cancelLabel={request.cancelLabel}
      status={status}
    />
  );

  return (
    <QuestionFormFrame
      controller={controller}
      className={embedded ? "min-w-0" : "min-w-0 flex-1"}
    >
      {embedded ? (
        <>
          <div className="min-h-0 pb-2">
            {brief}
            <div className="mb-3">{heading}</div>
            {controls}
          </div>
          <div className="sticky bottom-0 shrink-0 border-t border-border-hairline bg-background py-2">
            {actions}
          </div>
        </>
      ) : (
        <DecisionFlow
          key={question.id}
          heading={heading}
          context={brief}
          footer={actions}
        >
          {controls}
        </DecisionFlow>
      )}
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
      narrow
      status={pendingStatus(pendingAction)}
      embedded
    />
  );
}
