import { useAtomValue } from "jotai";
import { minimalistLiveActivityAtom } from "@/lib/interface-detail";
import { PreviewAnnouncementsProvider } from "@/components/ui/preview-announcements";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  ActiveThinking,
  ThreadRuntimeDisplayStatus,
  ThreadTimelinePendingTodos,
} from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { activeTurnStartedAt } from "@/components/promptbox/composer-activity";
import { Button } from "@omnyo/shared-ui/button";
import {
  REVEALED_CONTENT_MOTION,
  useChangedSinceMount,
} from "@omnyo/shared-ui/motion";
import { ConversationTimeline } from "@/components/ui/conversation.js";
import { HeightTransition } from "@/components/ui/height-transition.js";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { ErrorDetail } from "@/components/ui/error-detail";
import { isRouteLoadingSkeletonMounted } from "@/components/ui/route-loading-skeleton";
import { toUserAttachmentImageSrc } from "@/lib/user-attachment-images";
import {
  SHORT_LIVED_STATUS_DELAY_MS,
  useSustainedFlag,
} from "@/hooks/useSustainedFlag";
import { withoutCompactCommandRows } from "@/lib/compaction-queued-messages";
import {
  CompactionQueuedMessages,
  useQueuedMessagesAwaitingCompaction,
} from "./CompactionQueuedMessages.js";
import { ThreadTimelineLoadingSkeleton } from "./ThreadTimelineLoadingSkeleton.js";
import {
  ThreadTimelineRows,
  type ThreadTimelineRowsProps,
} from "./ThreadTimelineRows.js";
import { useAutoLoadOlderRows } from "./useAutoLoadOlderRows.js";
import type { LoadOlderTimelineRowsHandler } from "./useThreadTimelineController.js";
import { useTimelineKeyboardDismiss } from "./useTimelineKeyboardDismiss";
import { TimelineStatusIndicator } from "./TimelineStatusIndicator.js";
import type { TimelineTitleActionResolver } from "./TimelineTitleView.js";
import { TimelineReasoningExpansionProvider } from "./TimelineReasoningExpansion.js";
import { TimelineLiveProgressRow } from "./TimelineLiveProgressRow.js";
import { TimelineWorkingIndicator } from "./TimelineWorkingIndicator.js";
import { FailedVoiceSendBubbles } from "./VoiceMessageStatus.js";
import { summarizeLiveActivity } from "./live-activity.js";
import type {
  ThreadTimelineForkMessageHandler,
  ThreadTimelineEditMessageHandler,
  ThreadTimelineInlineMessageEditor,
  ThreadTimelineAddToChatHandler,
  ThreadTimelineConsumerMessageAction,
  ThreadTimelineLinkHandler,
  ThreadTimelineLocalFileLinkHandler,
  ThreadTimelineOpenPluginPanelHandler,
  ThreadTimelineUnreadDividerPlacement,
  UserAttachmentImageSrcResolver,
} from "./types.js";

export interface HostConnectionNotice {
  label: string;
}

export interface ThreadTimelineSurfaceProps {
  parallelTasks?: ThreadTimelineRowsProps["parallelTasks"];
  completion?: ThreadTimelineRowsProps["completion"];
  displayedPendingInteractions?: ThreadTimelineRowsProps["displayedPendingInteractions"];
  activeThinking: ActiveThinking | null;
  canSpawnChild?: boolean;
  contextBoundarySeq: number | null;
  hasPagedHistory?: boolean;
  hasOlderTimelineRows?: boolean;
  hostConnectionNotice?: HostConnectionNotice | null;
  isCatchingUpTimeline?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  isThreadTimelinePending: boolean;
  timelineError: boolean;
  /** The real error text shown under the failure headline. */
  timelineErrorText?: string;
  loadingContent?: ReactNode;
  leadingContent?: ReactNode;
  onForkMessage?: ThreadTimelineForkMessageHandler;
  onEditMessage?: ThreadTimelineEditMessageHandler;
  inlineMessageEditor?: ThreadTimelineInlineMessageEditor;
  onMessageAddToChat?: ThreadTimelineAddToChatHandler;
  onSelectionAddToChat?: ThreadTimelineAddToChatHandler;
  consumerMessageActions?: readonly ThreadTimelineConsumerMessageAction[];
  includePluginMessageActions?: boolean;
  onLoadOlderRows?: LoadOlderTimelineRowsHandler;
  onOpenLink?: ThreadTimelineLinkHandler;
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler;
  onOpenPluginPanel?: ThreadTimelineOpenPluginPanelHandler;
  onRetry?: () => void;
  onTitleAction?: TimelineTitleActionResolver;
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  showOngoingIndicator: boolean;
  ongoingIndicatorLabel?: string;
  ongoingIndicatorPlacement?: "timeline" | "composer";
  pendingTodos?: ThreadTimelinePendingTodos | null;
  isStopping?: boolean;
  stoppingAnchorAt?: number;
  timelineErrorClassName?: string;
  timelineRows: TimelineRow[];
  recoverySourceRows?: readonly TimelineRow[];
  threadId: string;
  threadRuntimeDisplayStatus?: ThreadRuntimeDisplayStatus;
  readOnly?: boolean;
  onWorkingVisibilityChange?: (visible: boolean) => void;
  unreadDividerPlacement?: ThreadTimelineUnreadDividerPlacement | null;
  workspaceRootPath: string | undefined;
}

function buildStopRequestedTimelineRow(
  stoppingAnchorAt: number,
  threadId: string,
): TimelineRow {
  return {
    id: `${threadId}:pending-stop`,
    threadId,
    turnId: null,
    sourceSeqStart: 0,
    sourceSeqEnd: 0,
    startedAt: stoppingAnchorAt,
    createdAt: stoppingAnchorAt,
    kind: "system",
    systemKind: "operation",
    operationKind: "thread-interrupted",
    title: "Stop requested",
    detail: null,
    status: "pending",
    completedAt: null,
  };
}

function hasConfirmedStopRow(rows: readonly TimelineRow[]): boolean {
  return rows.some(
    (row) =>
      row.kind === "system" &&
      row.systemKind === "operation" &&
      row.operationKind === "thread-interrupted",
  );
}

function useTimelineRowsWithPendingStop(
  rows: TimelineRow[],
  isStopping: boolean,
  stoppingAnchorAt: number,
  threadId: string,
): TimelineRow[] {
  return useMemo(() => {
    if (!isStopping || hasConfirmedStopRow(rows)) {
      return rows;
    }

    return [...rows, buildStopRequestedTimelineRow(stoppingAnchorAt, threadId)];
  }, [rows, isStopping, stoppingAnchorAt, threadId]);
}

export const ThreadTimelineSurface = memo(function ThreadTimelineSurface({
  completion,
  parallelTasks,
  activeThinking,
  displayedPendingInteractions,
  canSpawnChild,
  contextBoundarySeq,
  hasPagedHistory = false,
  hasOlderTimelineRows = false,
  hostConnectionNotice,
  isCatchingUpTimeline = false,
  isLoadingOlderTimelineRows = false,
  isThreadTimelinePending,
  timelineError,
  timelineErrorText,
  loadingContent,
  leadingContent,
  onForkMessage,
  onEditMessage,
  inlineMessageEditor,
  onMessageAddToChat,
  onSelectionAddToChat,
  consumerMessageActions,
  includePluginMessageActions,
  onLoadOlderRows,
  onOpenLink,
  onOpenLocalFileLink,
  onOpenPluginPanel,
  onRetry,
  onTitleAction,
  projectId,
  resolveMentionLink,
  showOngoingIndicator,
  ongoingIndicatorLabel,
  ongoingIndicatorPlacement = "timeline",
  pendingTodos = null,
  isStopping = false,
  stoppingAnchorAt = 0,
  timelineErrorClassName = "mt-6 text-destructive-text",
  timelineRows,
  recoverySourceRows = timelineRows,
  readOnly = false,
  onWorkingVisibilityChange,
  threadId,
  threadRuntimeDisplayStatus,
  unreadDividerPlacement,
  workspaceRootPath,
}: ThreadTimelineSurfaceProps) {
  const keyboardDismiss = useTimelineKeyboardDismiss(readOnly);

  const resolveUserAttachmentImageSrc =
    useCallback<UserAttachmentImageSrcResolver>(
      (path, projectId, options) =>
        toUserAttachmentImageSrc(path, projectId, threadId, options),
      [threadId],
    );

  const showCatchUpIndicator =
    isCatchingUpTimeline &&
    !isThreadTimelinePending &&
    !timelineError &&
    !showOngoingIndicator;

  const liveActivity = useMemo(
    () =>
      summarizeLiveActivity({
        activeThinking,
        label: ongoingIndicatorLabel,
        rows: showOngoingIndicator ? timelineRows : [],
      }),
    [activeThinking, ongoingIndicatorLabel, showOngoingIndicator, timelineRows],
  );

  const showActiveThinking = liveActivity.isThinking;

  const activeThinkingText = activeThinking?.text.trim() ?? "";

  const activeThinkingDetails =
    showActiveThinking && activeThinkingText.length > 0
      ? activeThinking?.text
      : undefined;

  const ongoingIndicatorKey =
    showActiveThinking && activeThinking
      ? activeThinking.id
      : (liveActivity.label ?? "working");

  const visibleTimelineRows = useMemo(
    () => withoutCompactCommandRows(timelineRows),
    [timelineRows],
  );

  const messagesAwaitingCompaction = useQueuedMessagesAwaitingCompaction();

  const minimalistLiveActivity = useAtomValue(minimalistLiveActivityAtom);

  const useActivity = minimalistLiveActivity && visibleTimelineRows.length > 0;

  const showWorkingIndicator =
    showOngoingIndicator &&
    messagesAwaitingCompaction.length === 0 &&
    !useActivity;

  const timelineRowsWithPendingStop = useTimelineRowsWithPendingStop(
    visibleTimelineRows,
    isStopping,
    stoppingAnchorAt,
    threadId,
  );

  const isOngoingIndicatorSustained = useSustainedFlag(
    showOngoingIndicator && messagesAwaitingCompaction.length === 0,
    SHORT_LIVED_STATUS_DELAY_MS,
  );

  const hasPendingTodoSteps = (pendingTodos?.items.length ?? 0) > 0;

  const activityKey = hasPendingTodoSteps ? "steps" : ongoingIndicatorKey;
  const activityChanged = useChangedSinceMount(activityKey);

  const isOngoingIndicatorVisible =
    showWorkingIndicator &&
    ongoingIndicatorPlacement === "timeline" &&
    (timelineRowsWithPendingStop.length > 0 || isOngoingIndicatorSustained);

  const showInlineLiveProgressRow =
    !useActivity &&
    ongoingIndicatorPlacement === "composer" &&
    showOngoingIndicator &&
    messagesAwaitingCompaction.length === 0 &&
    !timelineError &&
    !isThreadTimelinePending &&
    !liveActivity.isStreamingReply &&
    !liveActivity.hasPendingWork &&
    !hasPendingTodoSteps &&
    !activeThinkingDetails &&
    (timelineRowsWithPendingStop.length > 0 ||
      showActiveThinking ||
      isOngoingIndicatorSustained);

  useLayoutEffect(() => {
    if (!isOngoingIndicatorVisible || !onWorkingVisibilityChange) return;

    onWorkingVisibilityChange(true);

    return () => onWorkingVisibilityChange(false);
  }, [isOngoingIndicatorVisible, onWorkingVisibilityChange]);

  const showLoadOlderRows =
    hasOlderTimelineRows &&
    onLoadOlderRows !== undefined &&
    !isThreadTimelinePending &&
    !timelineError;

  return (
    <TimelineReasoningExpansionProvider key={threadId} threadId={threadId}>
      <PreviewAnnouncementsProvider>
        <ConversationTimeline
          {...keyboardDismiss}
          className={
            isOngoingIndicatorVisible ? "flex-1 timeline-working" : "flex-1"
          }
        >
          {leadingContent}
          {showLoadOlderRows ? (
            <LoadOlderMessages
              key={`context-boundary:${contextBoundarySeq}`}
              hasOlderTimelineRows={hasOlderTimelineRows}
              isLoadingOlderTimelineRows={isLoadingOlderTimelineRows}
              onLoadOlderRows={onLoadOlderRows}
            />
          ) : null}
          {isThreadTimelinePending ? (
            (loadingContent ?? <DelayedThreadLoadingIndicator />)
          ) : (
            <>
              {timelineError ? (
                <div
                  role="alert"
                  className={cn(
                    "flex flex-col items-start gap-2 text-sm",
                    timelineErrorClassName,
                  )}
                >
                  <p>Couldn't load this thread's messages.</p>
                  {timelineErrorText ? (
                    <ErrorDetail text={timelineErrorText} className="w-full" />
                  ) : null}
                  {onRetry ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="soft"
                      onClick={onRetry}
                    >
                      Try again
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {!timelineError &&
              !hasOlderTimelineRows &&
              timelineRowsWithPendingStop.length === 0 &&
              !parallelTasks?.children.length &&
              messagesAwaitingCompaction.length === 0 &&
              !isOngoingIndicatorVisible &&
              !hostConnectionNotice ? (
                <p className="py-8 text-center text-xs text-subtle-foreground">
                  No messages yet. Send a message below to start.
                </p>
              ) : null}
              {timelineRowsWithPendingStop.length > 0 ||
              parallelTasks?.children.length ? (
                <ThreadTimelineRows
                  parallelTasks={parallelTasks}
                  completion={completion}
                  canSpawnChild={canSpawnChild}
                  onForkMessage={onForkMessage}
                  onEditMessage={onEditMessage}
                  inlineMessageEditor={inlineMessageEditor}
                  onMessageAddToChat={onMessageAddToChat}
                  onSelectionAddToChat={onSelectionAddToChat}
                  consumerMessageActions={consumerMessageActions}
                  includePluginMessageActions={includePluginMessageActions}
                  onOpenLink={onOpenLink}
                  onOpenLocalFileLink={onOpenLocalFileLink}
                  onOpenPluginPanel={onOpenPluginPanel}
                  onTitleAction={onTitleAction}
                  projectId={projectId}
                  resolveMentionLink={resolveMentionLink}
                  resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
                  hasPagedHistory={hasPagedHistory}
                  hasOlderTimelineRows={hasOlderTimelineRows}
                  isLoadingOlderTimelineRows={isLoadingOlderTimelineRows}
                  onLoadOlderRows={onLoadOlderRows}
                  displayedPendingInteractions={displayedPendingInteractions}
                  liveActivity={
                    useActivity &&
                    showOngoingIndicator &&
                    messagesAwaitingCompaction.length === 0 &&
                    !timelineError
                      ? {
                          docked: ongoingIndicatorPlacement === "composer",
                          label: ongoingIndicatorLabel,
                          details: activeThinkingDetails,
                          pendingTodos,
                          startedAt:
                            activeTurnStartedAt(visibleTimelineRows) ??
                            liveActivity.startedAt ??
                            undefined,
                        }
                      : undefined
                  }
                  timelineRows={timelineRowsWithPendingStop}
                  recoverySourceRows={recoverySourceRows}
                  threadId={threadId}
                  threadRuntimeDisplayStatus={threadRuntimeDisplayStatus}
                  hasLiveProgressTail={
                    showInlineLiveProgressRow || isOngoingIndicatorVisible
                  }
                  readOnly={readOnly}
                  unreadDividerPlacement={unreadDividerPlacement}
                  workspaceRootPath={workspaceRootPath}
                />
              ) : null}
              {showInlineLiveProgressRow ? (
                <TimelineLiveProgressRow
                  key={activityKey}
                  details={activeThinkingDetails}
                  reasoningId={activeThinking?.id}
                  isThinking={showActiveThinking}
                  label={liveActivity.label}
                  pendingTodos={pendingTodos}
                  startedAt={
                    liveActivity.startedAt ??
                    activeTurnStartedAt(visibleTimelineRows) ??
                    undefined
                  }
                />
              ) : null}
              <CompactionQueuedMessages
                messages={messagesAwaitingCompaction}
                resolveMentionLink={resolveMentionLink}
              />
              <FailedVoiceSendBubbles conversationKey={threadId} />
            </>
          )}
          {hostConnectionNotice ? (
            <TimelineStatusIndicator
              label={hostConnectionNotice.label}
              className="mt-4 text-destructive-text"
            />
          ) : null}
          {showCatchUpIndicator ? <DelayedCatchUpIndicator /> : null}
          <HeightTransition visible={isOngoingIndicatorVisible}>
            {ongoingIndicatorPlacement === "timeline" &&
            (!minimalistLiveActivity || isOngoingIndicatorVisible) ? (
              <TimelineWorkingIndicator
                key={activityKey}
                className={
                  activityChanged
                    ? cn(REVEALED_CONTENT_MOTION, "motion-reduce:animate-none")
                    : undefined
                }
                details={activeThinkingDetails}
                reasoningId={activeThinking?.id}
                isThinking={showActiveThinking}
                label={liveActivity.label}
                pendingTodos={pendingTodos}
                startedAt={
                  hasPendingTodoSteps
                    ? (liveActivity.startedAt ??
                      activeTurnStartedAt(visibleTimelineRows) ??
                      undefined)
                    : liveActivity.startedAt
                }
              />
            ) : null}
          </HeightTransition>
        </ConversationTimeline>
      </PreviewAnnouncementsProvider>
    </TimelineReasoningExpansionProvider>
  );
});

function LoadOlderMessages({
  hasOlderTimelineRows,
  isLoadingOlderTimelineRows,
  onLoadOlderRows,
}: {
  hasOlderTimelineRows: boolean;
  isLoadingOlderTimelineRows: boolean;
  onLoadOlderRows: LoadOlderTimelineRowsHandler;
}) {
  const { isAutoLoadEnabled, loadOlderRows } = useAutoLoadOlderRows({
    hasOlderTimelineRows,
    isLoadingOlderTimelineRows,
    onLoadOlderRows,
  });

  return (
    <div className="flex justify-center pt-2 mb-3">
      {isAutoLoadEnabled ? (
        <span
          className="text-muted-foreground text-xs"
          aria-live="polite"
          role="status"
        >
          {isLoadingOlderTimelineRows ? "Loading older messages…" : " "}
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={loadOlderRows}
          disabled={isLoadingOlderTimelineRows}
        >
          <Icon name="ChevronUp" aria-hidden="true" />
          {isLoadingOlderTimelineRows
            ? "Loading older messages..."
            : "Load older messages"}
        </Button>
      )}
    </div>
  );
}

const LOADING_INDICATOR_REVEAL_DELAY_MS = 200;

const CATCH_UP_INDICATOR_LABEL = "Loading latest messages…";

const CATCH_UP_INDICATOR_REVEAL_DELAY_MS = 1_000;

function DelayedCatchUpIndicator() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(
      () => setVisible(true),
      CATCH_UP_INDICATOR_REVEAL_DELAY_MS,
    );

    return () => window.clearTimeout(id);
  }, []);

  if (!visible) return null;

  return (
    <span role="status" className="sr-only">
      {CATCH_UP_INDICATOR_LABEL}
    </span>
  );
}

function DelayedThreadLoadingIndicator() {
  const [visible, setVisible] = useState(isRouteLoadingSkeletonMounted);
  useEffect(() => {
    if (visible) {
      return;
    }

    const id = window.setTimeout(
      () => setVisible(true),
      LOADING_INDICATOR_REVEAL_DELAY_MS,
    );

    return () => window.clearTimeout(id);
  }, [visible]);

  if (!visible) {
    return null;
  }

  return <ThreadTimelineLoadingSkeleton />;
}
