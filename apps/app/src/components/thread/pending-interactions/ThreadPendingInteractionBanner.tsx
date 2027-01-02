import {
  PendingInteractionShell,
  type PendingInteractionSourceThread,
} from "./PendingInteractionShell";
import { useMemo, useState, type ReactNode } from "react";
import {
  assertNever,
  buildPendingInteractionApprovalResolution,
  describePendingInteractionToolUse,
  formatPendingInteractionSubjectDetailLines,
  type PendingInteractionToolUseAsk,
} from "@omnyo/domain/core-ui";
import { extractShellCommandFromString } from "@omnyo/thread-view";
import {
  isPluginPendingInteraction,
  type ApprovalPendingInteractionPayload,
  type PendingInteraction,
  type PendingInteractionApprovalDecision,
  type PendingInteractionApprovalSubject,
  type PendingInteractionResolution,
  type PendingInteractionUserQuestionQuestion,
} from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { highlightCommand } from "@/components/thread/timeline/TimelineCodeBlock";
import "@/components/ui/markdown-code-highlight.css";
import { MarkdownPreview } from "@/components/ui/markdown-preview.js";
import { getDetailScrollMaxHeightClass } from "@/components/ui/detail-scroll-size.js";
import { UserQuestionAnswerForm } from "@/components/thread/user-questions/UserQuestionInteractionContent.js";
import { useProviderQuestionAnswering } from "@/components/thread/user-questions/provider-question-answering";
import { DecisionDrawerBody } from "@/components/thread/decision-view/DecisionView";
import {
  PendingInteractionStopButton,
  ThreadWaitingStatus,
} from "@/components/thread/decision-view/ThreadWaitingStatus";
import { providerDecisionRequest } from "@/components/thread/decision-view/useThreadDecisionRequest";
import { isBlockingBannerInteraction } from "@/components/thread/timeline/single-ask";
import { useResolveThreadPendingInteraction } from "@/hooks/mutations/thread-interaction-mutations";
import { PluginPendingInteractionComposer } from "@/components/plugin/PluginPendingInteractionComposer";
import {
  blocksTurn,
  classifyInteractionRequest,
  type InteractionRequestView,
} from "./interaction-request";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import {
  presentationIconName,
  presentationTintStyle,
} from "@/components/thread/timeline/presentation-display";
import { PluginCompactIconMask } from "@/components/plugin/PluginIcon";
import { usePluginIconUrl } from "@/lib/plugin-logos";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";

interface ThreadPendingInteractionBannersProps {
  expandFirstOnMobile?: boolean;
  interactions: readonly PendingInteraction[];
  sourceThread?: PendingInteractionSourceThread;
  threadId: string;
  /** Shows "<provider> is waiting · 4m" once, in the first blocking banner. */
  providerName?: string;
  /** Stops the active thread turn even while a pending interaction hides the composer. */
  onStop?: () => void;
  stopPending?: boolean;
}

interface PendingInteractionBannerProps {
  interaction: PendingInteraction;
  sourceThread?: PendingInteractionSourceThread;
  threadId: string;
  collapsedByDefault: boolean;
  providerName?: string;
  status?: ReactNode;
  headerBadge?: ReactNode;
  headerActions?: ReactNode;
}

type ApprovalBannerSubject = Extract<
  InteractionRequestView,
  { family: "approval" }
>["subject"];

interface ApprovalPendingInteractionBannerProps {
  interaction: PendingInteraction;
  payload: ApprovalPendingInteractionPayload;
  subject: ApprovalBannerSubject;
  sourceThread?: PendingInteractionSourceThread;
  threadId: string;
  collapsedByDefault: boolean;
  status?: ReactNode;
  headerBadge?: ReactNode;
  headerActions?: ReactNode;
}

interface UserQuestionPendingInteractionBannerProps {
  interaction: PendingInteraction;
  questions: readonly PendingInteractionUserQuestionQuestion[];
  sourceThread?: PendingInteractionSourceThread;
  threadId: string;
  collapsedByDefault: boolean;
  providerName?: string;
  status?: ReactNode;
  headerBadge?: ReactNode;
  headerActions?: ReactNode;
}

interface ApprovalSubject {
  title: string;
  body: ReactNode;
}

const COMMAND_PREVIEW_LINE_COUNT = 4;

const APPROVAL_DECISION_ORDER: Record<
  PendingInteractionApprovalDecision,
  number
> = { deny: 0, allow_for_session: 1, allow_once: 2 };

interface BuildApprovalSubjectInput {
  interaction: PendingInteraction;
  payload: ApprovalPendingInteractionPayload;
  subject: ApprovalBannerSubject;
}

interface UseApprovalDecisionSubmissionArgs {
  fallbackMessage: string;
  interaction: PendingInteraction;
  threadId: string;
}

interface ApprovalDecisionSubmission {
  errorMessage: string | null;
  loadingDecision: PendingInteractionApprovalDecision | null;
  submitDecision: (decision: PendingInteractionApprovalDecision) => void;
  submitDisabled: boolean;
}

export function ThreadPendingInteractionBanners({
  interactions,
  sourceThread,
  threadId,
  providerName,
  onStop,
  stopPending = false,
  expandFirstOnMobile = false,
}: ThreadPendingInteractionBannersProps) {
  const isCompactViewport = useIsCompactViewport();

  const statusInteraction =
    providerName === undefined
      ? undefined
      : interactions.find(
          (interaction) =>
            isBlockingBannerInteraction(interaction) &&
            interaction.payload.kind !== "plugin",
        );

  const stopInteraction =
    onStop === undefined
      ? undefined
      : interactions.find((interaction) =>
          isBlockingBannerInteraction(interaction),
        );

  return interactions.map((interaction, index) => (
    <PendingInteractionBanner
      key={`${threadId}:${interaction.id}`}
      interaction={interaction}
      sourceThread={sourceThread}
      threadId={threadId}
      providerName={providerName}
      status={
        providerName !== undefined && interaction === statusInteraction ? (
          <ThreadWaitingStatus
            providerName={providerName}
            since={interaction.createdAt}
          />
        ) : undefined
      }
      headerBadge={
        interactions.length > 1 ? (
          <span className="shrink-0 whitespace-nowrap text-xs font-normal tabular-nums text-subtle-foreground">
            {`${index + 1} of ${interactions.length}`}
          </span>
        ) : undefined
      }
      headerActions={
        onStop !== undefined && interaction === stopInteraction ? (
          <PendingInteractionStopButton
            onStop={onStop}
            stopPending={stopPending}
            labelClassName="@max-[16rem]:sr-only"
          />
        ) : undefined
      }
      collapsedByDefault={
        index > 0 ||
        (isCompactViewport && !blocksTurn(interaction) && !expandFirstOnMobile)
      }
    />
  ));
}

function PendingInteractionBanner({
  interaction,
  sourceThread,
  threadId,
  collapsedByDefault,
  providerName,
  status,
  headerBadge,
  headerActions,
}: PendingInteractionBannerProps) {
  const request = classifyInteractionRequest(interaction);

  if (request.family === "approval") {
    return (
      <ApprovalPendingInteractionBanner
        interaction={interaction}
        payload={request.payload}
        subject={request.subject}
        sourceThread={sourceThread}
        threadId={threadId}
        collapsedByDefault={collapsedByDefault}
        status={status}
        headerBadge={headerBadge}
        headerActions={headerActions}
      />
    );
  }

  switch (request.kind) {
    case "user_question":
      return (
        <ThreadUserQuestionPendingInteractionBanner
          interaction={interaction}
          questions={request.questions}
          sourceThread={sourceThread}
          threadId={threadId}
          collapsedByDefault={collapsedByDefault}
          providerName={providerName}
          status={status}
          headerBadge={headerBadge}
          headerActions={headerActions}
        />
      );
    case "plan_review":
      return (
        <PlanReviewRequestBanner
          interaction={interaction}
          request={request}
          sourceThread={sourceThread}
          threadId={threadId}
          collapsedByDefault={collapsedByDefault}
          status={status}
          headerBadge={headerBadge}
          headerActions={headerActions}
        />
      );
    default:
      return (
        <div
          data-testid="plugin-request-banner"
          data-request-kind={request.kind}
        >
          <PluginPendingInteractionComposer
            sourceThread={sourceThread}
            collapsedByDefault={collapsedByDefault}
            interaction={interaction}
            status={status}
            headerBadge={headerBadge}
            headerActions={headerActions}
            request={{
              pluginId: request.pluginId,
              rendererId: request.name,
              title: request.title,
              data: request.data,
            }}
            origin={
              isPluginPendingInteraction(interaction) ? "plugin" : "provider"
            }
          />
        </div>
      );
  }
}

interface PlanReviewRequestBannerProps {
  interaction: PendingInteraction;
  request: Extract<InteractionRequestView, { kind: "plan_review" }>;
  sourceThread?: PendingInteractionSourceThread;
  threadId: string;
  collapsedByDefault: boolean;
  status?: ReactNode;
  headerBadge?: ReactNode;
  headerActions?: ReactNode;
}

function useApprovalDecisionSubmission({
  fallbackMessage,
  interaction,
  threadId,
}: UseApprovalDecisionSubmissionArgs): ApprovalDecisionSubmission {
  const resolvePendingInteraction = useResolveThreadPendingInteraction(
    threadId,
    interaction.id,
  );

  const isResolving = interaction.status === "resolving";

  const errorMessage = resolvePendingInteraction.error
    ? getMutationErrorMessage({
        error: resolvePendingInteraction.error,
        fallbackMessage,
        lifecycleOperation: "resolve_interaction",
      })
    : null;

  const submitDecision = (
    decision: PendingInteractionApprovalDecision,
  ): void => {
    const resolution = buildPendingInteractionApprovalResolution(
      interaction,
      decision,
    );

    shellHaptic("impact-medium");
    void resolvePendingInteraction
      .mutateAsync({ threadId, interactionId: interaction.id, resolution })
      .catch(() => shellHaptic("error"));
  };

  return {
    errorMessage,
    loadingDecision: isResolving
      ? approvalResolutionDecision(interaction.resolution)
      : null,
    submitDecision,
    submitDisabled: resolvePendingInteraction.isPending || isResolving,
  };
}

function PlanReviewRequestBanner({
  interaction,
  request,
  sourceThread,
  threadId,
  collapsedByDefault,
  status,
  headerBadge,
  headerActions,
}: PlanReviewRequestBannerProps) {
  const { errorMessage, loadingDecision, submitDecision, submitDisabled } =
    useApprovalDecisionSubmission({
      fallbackMessage: "Failed to resolve plan review",
      interaction,
      threadId,
    });

  const { approval } = request;
  const { plan, planFilePath } = request.review;

  return (
    <PendingInteractionShell
      label="Plan review"
      title={approval.reason ?? "Ready to code?"}
      expandedByDefault={!collapsedByDefault}
      errorMessage={errorMessage}
      sourceThread={sourceThread}
      status={status}
      headerBadge={headerBadge}
      headerActions={headerActions}
      testId="plan-review-banner"
      footer={
        <ApprovalDecisionButtons
          decisions={approval.availableDecisions}
          disabled={submitDisabled}
          loadingDecision={loadingDecision}
          onDecide={submitDecision}
          subjectKind="plan"
        />
      }
    >
      {() => (
        <div
          className="overflow-hidden rounded-lg border border-border bg-card"
          data-testid="plan-review-request"
        >
          <div
            className={cn(
              getDetailScrollMaxHeightClass("base"),
              "overflow-auto px-3 py-2",
            )}
          >
            <MarkdownPreview content={plan} className="text-xs" />
          </div>
          {planFilePath ? (
            <p className="truncate border-t border-border px-3 py-2 font-mono text-xs text-muted-foreground">
              {planFilePath}
            </p>
          ) : null}
        </div>
      )}
    </PendingInteractionShell>
  );
}

function unwrapBacktickedCommand(command: string): string {
  const trimmed = command.trim();

  return trimmed.length > 2 &&
    trimmed.startsWith("`") &&
    trimmed.endsWith("`") &&
    !trimmed.slice(1, -1).includes("`")
    ? trimmed.slice(1, -1)
    : command;
}

function ApprovalPendingInteractionBanner({
  interaction,
  payload,
  subject,
  sourceThread,
  threadId,
  collapsedByDefault,
  status,
  headerBadge,
  headerActions,
}: ApprovalPendingInteractionBannerProps) {
  const { errorMessage, loadingDecision, submitDecision, submitDisabled } =
    useApprovalDecisionSubmission({
      fallbackMessage: "Failed to resolve pending interaction",
      interaction,
      threadId,
    });

  const view = useMemo(
    () => buildApprovalSubject({ interaction, payload, subject }),
    [interaction, payload, subject],
  );

  return (
    <PendingInteractionShell
      label="Approval needed"
      title={view.title}
      expandedByDefault={!collapsedByDefault}
      errorMessage={errorMessage}
      sourceThread={sourceThread}
      status={status}
      headerBadge={headerBadge}
      headerActions={headerActions}
      testId="approval-banner"
      footer={
        <ApprovalDecisionButtons
          decisions={payload.availableDecisions}
          disabled={submitDisabled}
          loadingDecision={loadingDecision}
          onDecide={submitDecision}
          subjectKind={subject.kind}
        />
      }
    >
      {() => view.body}
    </PendingInteractionShell>
  );
}

function ThreadUserQuestionPendingInteractionBanner({
  interaction,
  questions,
  sourceThread,
  threadId,
  collapsedByDefault,
  providerName,
  status,
  headerBadge,
  headerActions,
}: UserQuestionPendingInteractionBannerProps) {
  const isResolving = interaction.status === "resolving";
  const isCompactViewport = useIsCompactViewport();

  return (
    <PendingInteractionShell
      label={
        questions.length === 1 ? "Question" : `${questions.length} questions`
      }
      title={questions[0]?.prompt}
      questionForm
      threadId={threadId}
      expandedByDefault={!collapsedByDefault}
      sourceThread={sourceThread}
      status={status}
      headerBadge={headerBadge}
      headerActions={headerActions}
      testId="user-question-banner"
    >
      {(_expanded, minimize) =>
        isCompactViewport && sourceThread === undefined ? (
          <ProviderQuestionDrawerBody
            interaction={interaction}
            questions={questions}
            threadId={threadId}
            providerName={providerName}
            onLater={minimize}
          />
        ) : (
          <UserQuestionAnswerForm
            interactionId={interaction.id}
            isResolving={isResolving}
            onLater={minimize}
            questions={questions}
            threadId={threadId}
          />
        )
      }
    </PendingInteractionShell>
  );
}

function ProviderQuestionDrawerBody({
  interaction,
  questions,
  threadId,
  providerName,
  onLater,
}: {
  interaction: PendingInteraction;
  questions: readonly PendingInteractionUserQuestionQuestion[];
  threadId: string;
  providerName?: string;
  onLater: () => void;
}) {
  const answering = useProviderQuestionAnswering({
    threadId,
    interactionId: interaction.id,
    questions,
    isResolving: interaction.status === "resolving",
  });

  return (
    <DecisionDrawerBody
      key={interaction.id}
      request={providerDecisionRequest(interaction, answering)}
      onLater={onLater}
      threadId={threadId}
      providerName={providerName}
    />
  );
}

interface ApprovalDecisionButtonsProps {
  decisions: readonly PendingInteractionApprovalDecision[];
  disabled: boolean;
  loadingDecision: PendingInteractionApprovalDecision | null;
  onDecide: (decision: PendingInteractionApprovalDecision) => void;
  subjectKind: PendingInteractionApprovalSubject["kind"];
}

function ApprovalDecisionButtons({
  decisions,
  disabled,
  loadingDecision,
  onDecide,
  subjectKind,
}: ApprovalDecisionButtonsProps) {
  const denyFirst = [...decisions].sort(
    (left, right) =>
      APPROVAL_DECISION_ORDER[left] - APPROVAL_DECISION_ORDER[right],
  );

  return denyFirst.map((decision, index) => (
    <ApprovalDecisionButton
      key={decision}
      decision={decision}
      disabled={disabled}
      isLoading={loadingDecision === decision}
      onClick={() => onDecide(decision)}
      subjectKind={subjectKind}
      className={index === 0 && decision === "deny" ? "mr-auto" : undefined}
    />
  ));
}

interface ApprovalDecisionButtonProps {
  className?: string;
  decision: PendingInteractionApprovalDecision;
  disabled: boolean;
  isLoading: boolean;
  onClick: () => void;
  subjectKind: PendingInteractionApprovalSubject["kind"];
}

function ApprovalDecisionButton({
  className,
  decision,
  disabled,
  isLoading,
  onClick,
  subjectKind,
}: ApprovalDecisionButtonProps) {
  const label = labelForApprovalDecision(decision, subjectKind);

  const spinner = isLoading ? (
    <Icon name="Spinner" className="size-3 animate-spin" />
  ) : null;

  return (
    <Button
      type="button"
      size="sm"
      variant={approvalDecisionButtonVariant(decision)}
      disabled={disabled}
      onClick={onClick}
      className={className}
    >
      {spinner}
      {label}
    </Button>
  );
}

function approvalDecisionButtonVariant(
  decision: PendingInteractionApprovalDecision,
): "default" | "outline" | "ghost" {
  switch (decision) {
    case "allow_once":
      return "default";
    case "allow_for_session":
      return "outline";
    case "deny":
      return "ghost";
  }
}

function approvalResolutionDecision(
  resolution: PendingInteractionResolution | null,
): PendingInteractionApprovalDecision | null {
  if (!resolution || "kind" in resolution) {
    return null;
  }

  return resolution.decision;
}

function ApprovalDetailList({
  className,
  lines,
}: {
  className: string;
  lines: readonly string[];
}) {
  return (
    <ul
      className={cn(
        "min-w-0 max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]",
        className,
      )}
    >
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function ToolUseAskCard({ ask }: { ask: PendingInteractionToolUseAsk }) {
  const iconUrl = usePluginIconUrl(ask.icon.glyph);

  return (
    <div
      className="min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card px-3 py-2"
      data-testid="tool-use-ask"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-foreground">
        {iconUrl !== undefined ? (
          <PluginCompactIconMask
            url={iconUrl}
            className="size-3.5"
            style={presentationTintStyle(ask)}
          />
        ) : (
          <Icon
            name={presentationIconName(ask) ?? "Terminal"}
            fallback="Terminal"
            className="size-3.5 shrink-0"
            style={presentationTintStyle(ask)}
          />
        )}
        <span className="min-w-0 truncate font-mono">
          {ask.headline ?? ask.tool}
        </span>
      </div>
      {ask.headline !== null ? (
        <p className="mt-1 text-xs text-muted-foreground">Tool: {ask.tool}</p>
      ) : null}
      {ask.detail !== null ? (
        <MarkdownPreview
          content={ask.detail}
          className="mt-1 text-xs text-muted-foreground"
          imagePolicy="alt-text"
        />
      ) : null}
    </div>
  );
}

function CommandPreview({
  command,
  cwd,
  detailLines,
}: {
  command: string;
  cwd: string | null;
  detailLines: readonly string[];
}) {
  const [showsAllLines, setShowsAllLines] = useState(false);
  const lines = command.split("\n");

  const hiddenLineCount = Math.max(
    0,
    lines.length - COMMAND_PREVIEW_LINE_COUNT,
  );

  const visibleCommand =
    showsAllLines || hiddenLineCount === 0
      ? command
      : lines.slice(0, COMMAND_PREVIEW_LINE_COUNT).join("\n");

  const highlightedCommand = useMemo(
    () =>
      visibleCommand.length > 128_000 ? null : highlightCommand(visibleCommand),
    [visibleCommand],
  );

  return (
    <div
      className="min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-card"
      data-testid="command-preview"
    >
      <pre
        className={cn(
          getDetailScrollMaxHeightClass("base"),
          "omnyo-code-highlight max-w-full overflow-auto whitespace-pre px-3 py-2 font-mono text-xs leading-relaxed text-foreground",
        )}
      >
        <span aria-hidden="true" className="select-none text-subtle-foreground">
          ${" "}
        </span>
        {highlightedCommand === null ? (
          visibleCommand
        ) : (
          <code dangerouslySetInnerHTML={{ __html: highlightedCommand }} />
        )}
      </pre>
      {hiddenLineCount > 0 ? (
        <button
          type="button"
          onClick={() => setShowsAllLines((value) => !value)}
          className={cn(
            "block w-full border-t border-border px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground",
            CONTROL_HOVER_TRANSITION,
          )}
        >
          {showsAllLines
            ? "Show less"
            : hiddenLineCount === 1
              ? "Show 1 more line"
              : `Show ${hiddenLineCount} more lines`}
        </button>
      ) : null}
      {cwd ? (
        <div
          className="flex min-w-0 items-center gap-1.5 border-t border-border px-3 py-1.5 text-xs"
          title={cwd}
        >
          <Icon
            name="Folder"
            className="size-3.5 shrink-0 text-subtle-foreground"
            aria-hidden="true"
          />
          <span className="shrink-0 text-subtle-foreground">Runs in</span>
          <span className="min-w-0 truncate font-mono text-muted-foreground">
            {cwd}
          </span>
        </div>
      ) : null}
      {detailLines.length > 0 ? (
        <ApprovalDetailList
          className="border-t border-border px-3 py-2"
          lines={detailLines}
        />
      ) : null}
    </div>
  );
}

function buildApprovalSubject({
  interaction,
  payload,
  subject,
}: BuildApprovalSubjectInput): ApprovalSubject {
  switch (subject.kind) {
    case "command": {
      const rawCommand = subject.command;

      const command = rawCommand
        ? unwrapBacktickedCommand(
            extractShellCommandFromString(rawCommand) ?? rawCommand,
          )
        : null;

      const detailLines = formatPendingInteractionSubjectDetailLines(
        interaction,
      )
        .filter(
          (line) =>
            !line.startsWith("Command: ") &&
            line !== `Action: ${rawCommand}` &&
            line !== `Action: ${command}`,
        )
        .filter((line) => !line.startsWith("Cwd: "));

      return {
        title: payload.reason ?? "Do you want to run this command?",
        body: command ? (
          <CommandPreview
            command={command}
            cwd={subject.cwd ?? null}
            detailLines={detailLines}
          />
        ) : null,
      };
    }

    case "file_change":
    case "permission_grant": {
      const detailLines =
        formatPendingInteractionSubjectDetailLines(interaction);

      return {
        title:
          payload.reason ??
          (subject.kind === "file_change"
            ? "Do you want to make these changes?"
            : "Do you want to grant this permission?"),
        body:
          detailLines.length > 0 ? (
            <ApprovalDetailList
              className="rounded-lg border border-border bg-card px-3 py-2"
              lines={detailLines}
            />
          ) : null,
      };
    }

    case "tool_use": {
      const ask = describePendingInteractionToolUse({ ...payload, subject });

      return {
        title: ask.title,
        body: <ToolUseAskCard ask={ask} />,
      };
    }

    default:
      return assertNever(subject);
  }
}

function labelForApprovalDecision(
  decision: PendingInteractionApprovalDecision,
  subjectKind: PendingInteractionApprovalSubject["kind"],
): string {
  if (subjectKind === "plan") {
    switch (decision) {
      case "allow_once":
        return "Approve plan";
      case "allow_for_session":
        return "Approve & auto-accept edits";
      case "deny":
        return "Keep planning";
    }
  }

  switch (decision) {
    case "allow_once":
      return "Allow once";
    case "allow_for_session":
      return "Allow for session";
    case "deny":
      return "Deny";
  }
}
