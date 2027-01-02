import {
  INITIAL_TIMELINE_ROWS,
  useInitialTimelineWindow,
} from "./useInitialTimelineWindow";
import type { ThreadWorkSummary } from "@omnyo/domain";
import { removeCompletionReportFromDisplay } from "../completion-report";
import { selectCompletionMessageId } from "./completion-message";
import { MessageReferences } from "@/components/ui/message-reference-menu";
import { MarkdownTablesContainedContext } from "@/components/ui/markdown-preview";
import { formatLocalTimestamp } from "@/lib/local-time";
import { markStartupChatRendered } from "@/lib/startup-settled";
import {
  createContext,
  memo,
  use,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import {
  parseMachineStart,
  TimelineMachineStart,
} from "./TimelineMachineStart";
import { TimelineImageGallery } from "./TimelineImageGallery";
import { TimelineImagePriorityContext } from "./timeline-image-priority";
import {
  TimelineTurnActivityLine,
  TimelineTurnActivityTooltip,
} from "./TimelineTurnActivityLine";
import { ParallelTasks } from "./ParallelTasks";
import { splitDelegations, type ManagedTasks } from "./parallel-tasks";
import { hideBannerPendingTimelineRows } from "./single-ask";
import type { PendingInteraction, ThreadQuestion } from "@omnyo/domain";
import {
  CONTROL_HOVER_TRANSITION,
  REVEALED_CONTENT_MOTION,
} from "@omnyo/shared-ui/motion";
import {
  selectCollapsedDecisionProseIds,
  useCachedThreadNativeQuestions,
  useCollapsedProseDecisionIds,
  type CollapsedDecisionProseReason,
} from "@/components/thread/decision-view/decision-duplicate-prose";
import {
  findUpdatePauseResumedAt,
  foldWarningsIntoFinishedTurns,
  formatUpdatePauseLabel,
  isFoldedTurnRow,
  isUpdatePauseRow,
  latestSuccessfulReply,
  interruptionHistory,
  type InterruptionHistory,
  legacyRetryDetail,
} from "./timeline-turn-activity";
import {
  groupUnattendedTurns,
  splitTurnGroupRows,
} from "./timeline-turn-groups";
import { useAtomValue } from "jotai";
import {
  minimalistLiveActivityAtom,
  useMinimalist,
  useInterfaceOption,
} from "@/lib/interface-detail";
import {
  isActivityRow,
  minimalistActivityRows,
  startupActivity,
  type ActivityRow,
} from "./minimalist-activity";
import {
  LiveElapsedText,
  WorkingTodoChecklist,
} from "./TimelineWorkingIndicator";
import { TimelineWorkingDot } from "./TimelineStatusIndicator";
import type { TimelineLiveProgressRowProps } from "./TimelineLiveProgressRow";
import { collectLiveTimelineExpansionRowIds } from "./timeline-live-expansion";
import {
  isFailedTimelineWork,
  timelineWorkSummaryNote,
} from "./timeline-work-summary-note";
import { timelineRowFigureTiming } from "./timeline-row-figure";
import { TimelineRowFigure } from "./TimelineRowFigure";
import {
  collectMaintenanceRunOutcomes,
  maintenanceRunOutcomeFallback,
  maintenanceRunTitleText,
  NO_MAINTENANCE_RUN_OUTCOMES,
  type MaintenanceRunOutcome,
} from "./maintenance-run-rows";
import {
  findReceiptedAnswerIds,
  timelineRowRhythm,
  timelineRowRhythmStyle,
  type TimelineRowRhythm,
} from "./timeline-turn-rhythm";
import type { PromptInput, ThreadRuntimeDisplayStatus } from "@omnyo/domain";
import type {
  TimelineParentChange,
  TimelineRow,
  TimelineSystemOperationKind,
} from "@omnyo/server-contract";
import type { ThreadChatMessageReference } from "@omnyo/plugin-sdk";
import {
  assertNever,
  buildReasoningPreviewSnippet,
  buildTimelineActivityIntentTitles,
  buildTimelineRowTitle,
  buildTimelineViewRows,
  buildTimelineWorkSummaryLabel,
  buildWorkSummaryPreview,
  createTimelineViewRowsCache,
  hasTimelineExplorationIntent,
  findActiveLatestBundleId,
  isHumanThreadInput,
  isChildActivityRow,
  isPreviewActivityRow,
  isTimelineActivityRow,
  parseSentThreadMessage,
  summarizeMiddleFoldedRows,
  workRowGlyph,
  workRowPluginGlyph,
  workRowPresentation,
  type BuildTimelineRowTitleOptions,
  type ThreadTellCommand,
  type BuildTimelineViewRowsOptions,
  type ThreadTimelineViewRow,
  type TimelineActivityIntentTitle,
  type TimelineTitle,
  type TimelineViewDelegationWorkRow,
  type TimelineViewTurnRow,
  type TimelineViewWorkRow,
} from "@omnyo/thread-view";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  deferredTimelineContentItemId,
  isNonExpandableSummary,
  isRowExpandable,
  resolveDeferredTimelineContent,
} from "@omnyo/client-core";
import {
  getMessageLinkPath,
  isRunningThreadRuntimeDisplayStatus,
} from "@omnyo/client-core";
import type {
  ThreadTimelineAddToChatHandler,
  ThreadTimelineEditMessageHandler,
  ThreadTimelineInlineMessageEditor,
  ThreadTimelineForkMessageHandler,
  ThreadTimelineLinkHandler,
  ThreadTimelineLocalFileLinkHandler,
  ThreadTimelineOpenPluginPanelHandler,
  ThreadTimelineImageViewSrcResolver,
  ThreadTimelineConsumerMessageAction,
  ThreadTimelinePluginMessageAction,
  ThreadTimelineUnreadDividerPlacement,
  UserAttachmentImageSrcResolver,
} from "./types.js";
import { ConversationMessageContent } from "./ConversationMessageContent.js";
import { MessageColumnWidthContext } from "./MessageActionBar.js";
import { TimelineSelectionMenu } from "./TimelineSelectionMenu.js";
import type { MessageProseSelection } from "./SelectableMessageProse.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineWorkResult } from "./TimelineWorkResult.js";
import {
  timelineTitleLeadWords,
  timelineWorkResult,
  workResultRepeatsTitle,
} from "./timeline-work-result.js";
import {
  isActiveLatestBundleSummary,
  pastRowDimClassName,
  PAST_ROW_DIM_CLASS_NAME,
} from "./timeline-row-prominence.js";
import { TimelineRowBodyPlaceholder } from "./TimelineRowBodyPlaceholder.js";
import {
  timelineDetailIdentity,
  usePreloadTimelineRowBody,
  useTimelineRowBodyRenderersReady,
} from "./timeline-row-body-preload.js";
import {
  TimelineActionRowHeader,
  TimelineLeadingIcon,
  TimelineLedgerStaticRow,
  TimelineRowDotGlyph,
  TimelineRowGlyph,
  TimelineStaticRowHeader,
  timelineRowHorizontalPaddingClassName,
  type TimelineRowGlyphState,
  type TimelineRowHorizontalPadding,
} from "./TimelineRowHeader.js";
import {
  ExpandableTimelineTitle,
  TimelineTitleView,
  type TimelineTitleActionResolver,
} from "./TimelineTitleView.js";
import { WorkRowBody } from "./TimelineRowDetails.js";
import { TimelineDetailScroll } from "./TimelineDetailScroll.js";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import type { StatusTone } from "@omnyo/shared-ui/status-dot";
import { WorkflowPhaseStrip } from "@omnyo/shared-ui/workflow-progress";
import { presentationTintStyle } from "./presentation-display.js";
import { usePluginIconUrl } from "@/lib/plugin-logos";
import {
  PluginTimelineRendererBody,
  isPluginRenderableWorkRow,
  usePluginTimelineRenderer,
} from "./PluginTimelineRendererBody.js";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import {
  syncBottomAnchoredLayout,
  useBottomAnchoredScroll,
  useBottomAnchoredScrollActions,
} from "@/components/ui/bottom-anchored-scroll-body.js";
import type { LoadOlderTimelineRowsHandler } from "./useThreadTimelineController.js";
import {
  collectSearchedMessageAncestorRowIds,
  SearchMessageLocationProvider,
  useScrollToSearchedMessage,
  useSearchMessageLocation,
} from "./useScrollToSearchedMessage.js";
import {
  joinSignatureParts,
  timelineRowRenderSignature,
  timelineRowsSignature,
} from "@omnyo/client-core";
import {
  isTimelineLedgerRow,
  timelineRailClassName,
  timelineRailPositions,
  type TimelineRailPosition,
} from "./timeline-nested-group-line.js";
import {
  TimelineStepRailContext,
  timelineStepRailClassName,
  timelineStepRails,
  type TimelineStepLink,
  type TimelineStepRail,
} from "./timeline-step-rail";
import { GeneratedConversationMessage } from "./GeneratedConversationMessage.js";
import { ChildActivityRow } from "./ChildActivityRow.js";
import { PreviewActivityRow } from "./PreviewActivityRow.js";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { useThreadTimelineTurnSummaryDetails } from "@/hooks/queries/thread-queries";
import { type ThreadTimelineTurnSummaryDetailsQueryIdentity } from "@/hooks/queries/query-keys";
import { useSenderThreadMetadata } from "@/hooks/useSenderThreadMetadataById";
import {
  EMPTY_PLUGIN_SLOT_SNAPSHOT,
  getPluginSlotSnapshot,
  subscribePluginSlots,
  type PluginMessageActionSlot,
} from "@/lib/plugin-slots.js";
import { runPluginMessageAction } from "@/lib/plugin-message-actions.js";
import {
  usePluginComposerHost,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { isPluginSideChatSenderThread } from "@/lib/side-chat-plugin.js";
import {
  buildMessageDirectiveRegistry,
  MessageDirectiveRegistryProvider,
} from "@/components/ui/markdown-message-directives.js";
import {
  buildCodeFenceRendererRegistry,
  CodeFenceRendererRegistryProvider,
} from "@/components/ui/markdown-code-fence-renderers.js";
import {
  historyRowSpacerHeight,
  useHistoryRowWindow,
} from "./useHistoryRowWindow";
import { canonicalAppOrigin } from "@/lib/canonical-app-origin";
import { useMeasuredWidthSource } from "@/lib/measured-width-source";

export interface ThreadTimelineRowsProps {
  parallelTasks?: ManagedTasks;
  displayedPendingInteractions?: readonly PendingInteraction[];
  nativeQuestions?: readonly ThreadQuestion[];
  completion?: ThreadWorkSummary;
  initialExpanded?: ReadonlySet<string>;
  canSpawnChild?: boolean;
  onForkMessage?: ThreadTimelineForkMessageHandler;
  onEditMessage?: ThreadTimelineEditMessageHandler;
  inlineMessageEditor?: ThreadTimelineInlineMessageEditor;
  onMessageAddToChat?: ThreadTimelineAddToChatHandler;
  onSelectionAddToChat?: ThreadTimelineAddToChatHandler;
  consumerMessageActions?: readonly ThreadTimelineConsumerMessageAction[];
  includePluginMessageActions?: boolean;
  onOpenLink?: ThreadTimelineLinkHandler;
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler;
  onOpenPluginPanel?: ThreadTimelineOpenPluginPanelHandler;
  onTitleAction?: TimelineTitleActionResolver;
  projectId?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  resolveImageViewSrc?: ThreadTimelineImageViewSrcResolver;
  resolveUserAttachmentImageSrc?: UserAttachmentImageSrcResolver;
  hasPagedHistory?: boolean;
  hasOlderTimelineRows?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  onLoadOlderRows?: LoadOlderTimelineRowsHandler;
  timelineRows: TimelineRow[];
  recoverySourceRows?: readonly TimelineRow[];
  threadId?: string;
  threadRuntimeDisplayStatus?: ThreadRuntimeDisplayStatus;
  hasLiveProgressTail?: boolean;
  liveActivity?: TimelineLiveProgressRowProps;
  readOnly?: boolean;
  unreadDividerPlacement?: ThreadTimelineUnreadDividerPlacement | null;
  workspaceRootPath: string | undefined;
}

const ActivityContext = createContext<TimelineLiveProgressRowProps | undefined>(
  undefined,
);

const InsideActivityContext = createContext(false);

const TimelineLiveProgressTailContext = createContext(false);

interface TimelineGlyphContextOptions {
  scopeActive?: boolean;
  hasLiveProgressTail?: boolean;
}

interface TimelineRendererStaticContextValue {
  canSpawnChild: boolean;
  getViewRows: GetTimelineViewRows;
  onForkMessage: ThreadTimelineForkMessageHandler | undefined;
  onEditMessage: ThreadTimelineEditMessageHandler | undefined;
  inlineMessageEditor: ThreadTimelineInlineMessageEditor | undefined;
  onMessageAddToChat: ThreadTimelineAddToChatHandler | undefined;
  onSelectionAddToChat: ThreadTimelineAddToChatHandler | undefined;
  pluginMessageActions: readonly PluginMessageActionSlot[];
  consumerMessageActions: readonly ThreadTimelineConsumerMessageAction[];
  reportProseSelection:
    | ((
        rowId: string,
        selection: MessageProseSelection | null,
        message: ThreadChatMessageReference,
      ) => void)
    | undefined;
  onOpenLink: ThreadTimelineLinkHandler | undefined;
  onOpenLocalFileLink: ThreadTimelineLocalFileLinkHandler | undefined;
  onOpenPluginPanel: ThreadTimelineOpenPluginPanelHandler | undefined;
  onTitleAction: TimelineTitleActionResolver | undefined;
  projectId: string | undefined;
  resolveImageViewSrc: ThreadTimelineImageViewSrcResolver | undefined;
  resolveMentionLink: PromptMentionLinkResolver | undefined;
  resolveUserAttachmentImageSrc: UserAttachmentImageSrcResolver | undefined;
  threadId: string | undefined;
  workspaceRootPath: string | undefined;
}

interface TimelineTurnStateContextValue {
  latestReply: ReturnType<typeof latestSuccessfulReply>;
  interruptions: InterruptionHistory;
  initialAutoExpandedRowIds: ReadonlySet<string>;
  liveAutoExpandedRowIds: ReadonlySet<string>;
}

interface TimelineRowsListProps {
  compactActivityIntents: boolean;
  completion?: ThreadTimelineRowsProps["completion"];
  completionMessageId?: string | null;
  hasPagedHistory?: boolean;
  hasOlderTimelineRows?: boolean;
  isLoadingOlderTimelineRows?: boolean;
  onLoadOlderRows?: LoadOlderTimelineRowsHandler;
  rows: readonly ThreadTimelineViewRow[];
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  spacing: TimelineRowsListSpacing;
  className?: string;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
}

interface TimelineUnreadDividerProps {
  placementKey: string;
}

interface TimelineRowViewProps {
  activeLatestBundleId: string | null;
  compactActivityIntents: boolean;
  completion?: ThreadTimelineRowsProps["completion"];
  row: ThreadTimelineViewRow;
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  spacing: TimelineRowsListSpacing;
}

interface TimelineExpandableRowViewProps {
  recovered: boolean;
  activeLatestBundleId: string | null;
  compactActivityIntents: boolean;
  scopeActive: boolean;
  showAssistantMessageActions: boolean;
  title: TimelineTitle;
  horizontalPadding: TimelineRowHorizontalPadding;
  row: Exclude<ThreadTimelineViewRow, { kind: "conversation" }>;
}

interface TimelineExpandableBodyProps {
  activeLatestBundleId: string | null;
  scopeActive: boolean;
  compactActivityIntents: boolean;
  row: ThreadTimelineViewRow;
  showAssistantMessageActions: boolean;
}

interface TurnRowBodyProps {
  scopeActive: boolean;
  compactActivityIntents: boolean;
  row: TimelineViewTurnRow;
  showAssistantMessageActions: boolean;
}

interface TimelineSystemDetailBlockProps {
  detail: string;
  streaming: boolean;
}

interface TimelineRowTitleRenderStateCache {
  key: string;
  state: TimelineRowTitleRenderState;
}

type TimelineConversationViewRow = Extract<
  ThreadTimelineViewRow,
  { kind: "conversation" }
>;

type TimelineRowTitleRenderState =
  | {
      kind: "compact-activity-intents";
      titles: readonly TimelineActivityIntentTitle[];
    }
  | {
      kind: "row-title";
      title: TimelineTitle;
    };

type TimelineRowsListSpacing = "top-level" | "nested" | "bundle";

type TimelineRawRows = readonly TimelineRow[];

type GetTimelineViewRows = (
  rows: TimelineRawRows,
  options?: BuildTimelineViewRowsOptions,
) => ThreadTimelineViewRow[];

type TimelineRowsListItem =
  | {
      kind: "row";
      row: ThreadTimelineViewRow;
      rhythm: TimelineRowRhythm | null;
    }
  | {
      kind: "unread-divider";
      id: "thread-unread-divider";
      placementKey: string;
      rhythm: TimelineRowRhythm | null;
    }
  | {
      kind: "update-pause";
      id: string;
      resumedAt: number | null;
      rhythm: TimelineRowRhythm | null;
    }
  | {
      kind: "middle-fold";
      id: string;
      label: string;
      count: number;
      rhythm: TimelineRowRhythm | null;
    };

interface ConversationRowProps {
  completion?: ThreadTimelineRowsProps["completion"];
  row: TimelineConversationViewRow;
  showAssistantMessageActions: boolean;
}

interface ConversationRowContentProps extends ConversationRowProps {
  collapsedDecisionReason?: CollapsedDecisionProseReason;
  showTimestamp: boolean;
  streaming: boolean;
}

const EMPTY_COLLAPSED_DECISION_PROSE: ReadonlyMap<
  string,
  CollapsedDecisionProseReason
> = new Map();

const CollapsedDecisionProseContext = createContext<
  ReadonlyMap<string, CollapsedDecisionProseReason>
>(EMPTY_COLLAPSED_DECISION_PROSE);

const TimelineRendererStaticContext =
  createContext<TimelineRendererStaticContextValue | null>(null);

const TimelineTurnStateContext =
  createContext<TimelineTurnStateContextValue | null>(null);

const StreamingAssistantMessageIdContext = createContext<string | null>(null);

const ActiveAssistantTurnIdContext = createContext<string | null>(null);

const EMPTY_ROW_ID_SET: ReadonlySet<string> = new Set<string>();

const EMPTY_VIEW_ROWS: readonly ThreadTimelineViewRow[] = [];

const ReceiptedAnswerIdsContext =
  createContext<ReadonlySet<string>>(EMPTY_ROW_ID_SET);

const MaintenanceRunOutcomesContext = createContext<
  ReadonlyMap<string, MaintenanceRunOutcome>
>(NO_MAINTENANCE_RUN_OUTCOMES);

const UNREAD_DIVIDER_RETRACT_DELAY_MS = 2_500;

const CompactSummaryContext = createContext(false);

const TimelineSearchExpansionContext =
  createContext<ReadonlySet<string>>(EMPTY_ROW_ID_SET);

function useTimelineRendererStaticContext(): TimelineRendererStaticContextValue {
  const context = useContext(TimelineRendererStaticContext);

  if (!context) {
    throw new Error("Thread timeline renderer context is missing");
  }

  return context;
}

function useTimelineTurnStateContext(): TimelineTurnStateContextValue {
  const context = useContext(TimelineTurnStateContext);

  if (!context) {
    throw new Error("Thread timeline turn-state context is missing");
  }

  return context;
}

function timelineRowTitleRenderStateKey(
  row: ThreadTimelineViewRow,
  compactActivityIntents: boolean,
  scopeActive: boolean,
  activeLatestBundleId: string | null,
): string {
  return joinSignatureParts([
    timelineRowRenderSignature(row),
    compactActivityIntents,
    scopeActive,
    activeLatestBundleId === row.id,
  ]);
}

function withInlineProcessPreview(
  row: ThreadTimelineViewRow,
  title: TimelineTitle,
): TimelineTitle {
  let preview: string | null = null;

  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "reasoning" &&
    row.status !== "pending"
  ) {
    preview = buildReasoningPreviewSnippet(row.detail);
  } else if (row.kind === "bundle-summary" || row.kind === "step-summary") {
    preview = buildWorkSummaryPreview(row.children);
  }

  if (preview === null) {
    return title;
  }

  const wrapped = `(${preview})`;

  return {
    ...title,
    segments: [
      ...title.segments,
      {
        text: wrapped,
        em: false,
        shimmer: false,
        truncate: true,
        accent: "subtle",
      },
    ],
    plain: `${title.plain} ${wrapped}`,
  };
}

function buildTimelineRowTitleRenderState(
  row: ThreadTimelineViewRow,
  compactActivityIntents: boolean,
  scopeActive: boolean,
  activeLatestBundleId: string | null,
): TimelineRowTitleRenderState {
  if (
    compactActivityIntents &&
    shouldRenderCompactActivityIntentRows(row) &&
    !scopeActive
  ) {
    const titles = buildTimelineActivityIntentTitles(row);

    if (titles.length > 0) {
      return {
        kind: "compact-activity-intents",
        titles,
      };
    }
  }

  if (row.kind === "bundle-summary" && row.liveStep?.status === "pending") {
    return {
      kind: "row-title",
      title: buildTimelineRowTitle(row.liveStep, {
        summaryStyle: "bundle",
        workStyle: "default",
      }),
    };
  }

  const rawTitle = buildTimelineRowTitle(
    row,
    timelineRowTitleOptions(row, scopeActive, activeLatestBundleId),
  );

  const title = withInlineProcessPreview(row, rawTitle);

  return {
    kind: "row-title",
    title:
      row.kind === "system" && row.systemKind === "error"
        ? {
            ...title,
            decorations: title.decorations.filter(
              (decoration) => decoration.kind !== "status",
            ),
          }
        : title,
  };
}

function useTimelineRowTitleRenderState(
  row: ThreadTimelineViewRow,
  compactActivityIntents: boolean,
  scopeActive: boolean,
  activeLatestBundleId: string | null,
): TimelineRowTitleRenderState {
  const cacheRef = useRef<TimelineRowTitleRenderStateCache | null>(null);

  const key = timelineRowTitleRenderStateKey(
    row,
    compactActivityIntents,
    scopeActive,
    activeLatestBundleId,
  );

  const cached = cacheRef.current;

  if (cached?.key === key) {
    return cached.state;
  }

  const state = buildTimelineRowTitleRenderState(
    row,
    compactActivityIntents,
    scopeActive,
    activeLatestBundleId,
  );

  cacheRef.current = {
    key,
    state,
  };

  return state;
}

function areTimelineRowViewPropsEqual(
  previous: TimelineRowViewProps,
  next: TimelineRowViewProps,
): boolean {
  return (
    previous.compactActivityIntents === next.compactActivityIntents &&
    previous.completion === next.completion &&
    previous.scopeActive === next.scopeActive &&
    previous.showAssistantMessageActions === next.showAssistantMessageActions &&
    previous.spacing === next.spacing &&
    previous.activeLatestBundleId === next.activeLatestBundleId &&
    (previous.row === next.row ||
      timelineRowRenderSignature(previous.row) ===
        timelineRowRenderSignature(next.row))
  );
}

function areTimelineExpandableRowViewPropsEqual(
  previous: TimelineExpandableRowViewProps,
  next: TimelineExpandableRowViewProps,
): boolean {
  return (
    previous.recovered === next.recovered &&
    previous.activeLatestBundleId === next.activeLatestBundleId &&
    previous.compactActivityIntents === next.compactActivityIntents &&
    previous.scopeActive === next.scopeActive &&
    previous.showAssistantMessageActions === next.showAssistantMessageActions &&
    previous.title === next.title &&
    previous.horizontalPadding === next.horizontalPadding &&
    (previous.row === next.row ||
      timelineRowRenderSignature(previous.row) ===
        timelineRowRenderSignature(next.row))
  );
}

function areReadonlySetsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left === right) return true;

  if (left.size !== right.size) return false;

  for (const value of left) {
    if (!right.has(value)) {
      return false;
    }
  }

  return true;
}

function useStableReadonlySet(
  values: ReadonlySet<string>,
): ReadonlySet<string> {
  const valuesRef = useRef(values);

  if (!areReadonlySetsEqual(valuesRef.current, values)) {
    valuesRef.current = values;
  }

  return valuesRef.current;
}

function useTimelineSearchExpansionRowIds(
  rows: readonly ThreadTimelineViewRow[],
): ReadonlySet<string> {
  const inheritedRowIds = useContext(TimelineSearchExpansionContext);
  const { threadId } = useTimelineRendererStaticContext();
  const { target } = useSearchMessageLocation();

  return useMemo(() => {
    if (target === null) {
      return inheritedRowIds;
    }

    if (
      threadId !== undefined &&
      target.threadId !== null &&
      target.threadId !== threadId
    ) {
      return inheritedRowIds;
    }

    const localRowIds = collectSearchedMessageAncestorRowIds(
      rows,
      target.seq,
      target.match,
    );

    if (localRowIds.size === 0) {
      return inheritedRowIds;
    }

    const combinedRowIds = new Set<string>(inheritedRowIds);

    for (const id of localRowIds) {
      combinedRowIds.add(id);
    }

    return combinedRowIds;
  }, [inheritedRowIds, rows, target, threadId]);
}

function useTimelineViewRowsCache(): GetTimelineViewRows {
  const cacheRef = useRef(createTimelineViewRowsCache());

  return useCallback<GetTimelineViewRows>(
    (rawRows, options) =>
      buildTimelineViewRows(rawRows, { ...options, cache: cacheRef.current }),
    [],
  );
}

function shouldRenderCompactActivityIntentRows(
  row: ThreadTimelineViewRow,
): row is Extract<TimelineViewWorkRow, { workKind: "command" }> {
  return (
    row.kind === "work" &&
    row.workKind === "command" &&
    row.approvalStatus === null
  );
}

function timelineRowTitleOptions(
  row: ThreadTimelineViewRow,
  scopeActive: boolean,
  activeLatestBundleId: string | null,
): BuildTimelineRowTitleOptions {
  return {
    summaryStyle: row.kind === "step-summary" ? "background" : "bundle",
    workStyle: row.kind === "work" && row.inClosedStep ? "summary" : "default",
    isActiveLatestBundle: isActiveLatestBundleSummary({
      activeLatestBundleId,
      row,
      scopeActive,
    }),
  };
}

function timelineRowHorizontalPadding(
  spacing: TimelineRowsListSpacing,
): TimelineRowHorizontalPadding {
  return spacing === "bundle" ? "flush" : "default";
}

interface TimelineRowRail {
  position: TimelineRailPosition | null;
  joinsPrevious: boolean;
  className: string | undefined;
  step: TimelineStepRail | null;
}

const NO_RAIL: TimelineRowRail = {
  position: null,
  joinsPrevious: false,
  className: undefined,
  step: null,
};

const STEP_HEAD_SPACING_STEPS = 4;

export function findStreamingAssistantMessageId(
  rows: readonly ThreadTimelineViewRow[],
): string | null {
  let candidateRows: readonly ThreadTimelineViewRow[] = rows;

  for (;;) {
    const lastRow = candidateRows[candidateRows.length - 1];

    if (lastRow === undefined) {
      return null;
    }

    if (lastRow.kind === "conversation") {
      return lastRow.role === "assistant" ? lastRow.id : null;
    }

    if (
      lastRow.kind === "turn" &&
      lastRow.status === "pending" &&
      lastRow.children !== null
    ) {
      candidateRows = lastRow.children;
      continue;
    }

    if (
      lastRow.kind === "work" &&
      lastRow.workKind === "delegation" &&
      lastRow.status === "pending" &&
      lastRow.childRows !== null
    ) {
      candidateRows = lastRow.childRows;
      continue;
    }

    return null;
  }
}

const EMPTY_CONSUMER_MESSAGE_ACTIONS: readonly ThreadTimelineConsumerMessageAction[] =
  [];

function buildRowPluginMessageActions(
  slots: readonly PluginMessageActionSlot[],
  timelineThreadId: string | undefined,
  message: ThreadChatMessageReference,
  openThreadPanel: ThreadTimelineOpenPluginPanelHandler | undefined,
  composerHost: PluginComposerHost | null,
  selectedText?: string,
): readonly ThreadTimelinePluginMessageAction[] | undefined {
  if (timelineThreadId === undefined || slots.length === 0) {
    return undefined;
  }

  return slots.map((slot) => ({
    key: `${slot.pluginId}/${slot.id}/${slot.generation}`,
    pluginId: slot.pluginId,
    icon: slot.icon ?? null,
    label: slot.title,
    onSelect: () =>
      runPluginMessageAction({
        slot,
        threadId: timelineThreadId,
        message,
        selectedText,
        openThreadPanel,
        composerHost,
      }),
  }));
}

function buildRowConsumerMessageActions(
  actions: readonly ThreadTimelineConsumerMessageAction[],
  message: ThreadChatMessageReference,
): readonly ThreadTimelinePluginMessageAction[] {
  return actions
    .filter(
      (action) =>
        action.roles === undefined || action.roles.includes(message.role),
    )
    .map((action) => ({
      key: `consumer/${action.id}`,
      pluginId: action.pluginId,
      icon: action.icon,
      label: action.label,
      onSelect: () => {
        const warn = (error: unknown) => {
          console.warn(
            `ThreadChat messageAction "${action.id}" failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        };

        try {
          const result = action.run(message);

          if (result instanceof Promise) {
            result.catch(warn);
          }
        } catch (error) {
          warn(error);
        }
      },
    }));
}

function collapseDecisionProseLabel(
  reason: CollapsedDecisionProseReason,
): string {
  switch (reason) {
    case "question":
      return "Pre-ask context shown in decision";
    case "plan_review":
      return "Plan intro shown in decision";
    case "approval":
      return "Pre-approval note shown in decision";
    case "prose_ask":
      return "Message shown in decision";
  }
}

function collapseDecisionProsePreview(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/^[#>*\-\s]+/gm, "")
    .replace(/[*`~]/g, "")
    .replace(/(^|[^\w])_+|_+([^\w]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= 96) return cleaned;

  return `${cleaned.slice(0, 95).trimEnd()}…`;
}

function CollapsedDecisionProseRow({
  row,
  reason,
  children,
}: {
  row: Extract<TimelineConversationViewRow, { role: "assistant" }>;
  reason: CollapsedDecisionProseReason;
  children: ReactNode;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const { target } = useSearchMessageLocation();

  const isSearchTarget =
    target !== null &&
    (target.threadId === null || target.threadId === row.threadId) &&
    (target.match === "message"
      ? row.messageSeq === target.seq
      : row.sourceSeqStart <= target.seq && target.seq <= row.sourceSeqEnd);

  const expanded = showRaw || isSearchTarget;
  const label = collapseDecisionProseLabel(reason);

  if (!expanded) {
    const preview = collapseDecisionProsePreview(row.text);

    return (
      <div
        data-collapsed-decision-prose={row.id}
        data-collapsed-decision-prose-reason={reason}
        data-collapsed-decision-prose-state="collapsed"
        className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-dashed border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="ChevronRight" className="size-3.5 shrink-0 opacity-70" />
          <span className="min-w-0 truncate font-medium text-muted-foreground">
            {label}
          </span>
          {preview ? (
            <span className="min-w-0 truncate text-subtle-foreground">
              · {preview}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setShowRaw(true)}
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            CONTROL_HOVER_TRANSITION,
          )}
        >
          Show raw
        </button>
      </div>
    );
  }

  return (
    <div
      data-collapsed-decision-prose={row.id}
      data-collapsed-decision-prose-reason={reason}
      data-collapsed-decision-prose-state="expanded"
      className="space-y-1.5"
    >
      <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-border/50 bg-muted/15 px-2.5 py-1 text-[11px] text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon name="ChevronDown" className="size-3 shrink-0 opacity-70" />
          <span className="truncate">{label}</span>
        </span>
        {showRaw ? (
          <button
            type="button"
            aria-expanded={true}
            onClick={() => setShowRaw(false)}
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              CONTROL_HOVER_TRANSITION,
            )}
          >
            Hide raw
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function ConversationRow({
  completion,
  row,
  showAssistantMessageActions,
}: ConversationRowProps) {
  const streamingAssistantMessageId = useContext(
    StreamingAssistantMessageIdContext,
  );

  const activeTurnId = useContext(ActiveAssistantTurnIdContext);
  const receiptedAnswerIds = useContext(ReceiptedAnswerIdsContext);
  const collapsedDecisionProse = useContext(CollapsedDecisionProseContext);

  const streaming =
    row.role === "assistant" &&
    (row.status === undefined
      ? row.id === streamingAssistantMessageId
      : row.status === "streaming");

  const collapsedDecisionReason =
    row.role === "assistant" && !streaming
      ? collapsedDecisionProse.get(row.id)
      : undefined;

  return (
    <ConversationRowContent
      collapsedDecisionReason={collapsedDecisionReason}
      completion={completion}
      row={row}
      showAssistantMessageActions={showAssistantMessageActions}
      showTimestamp={
        row.role === "user" ||
        (row.status !== "streaming" &&
          !receiptedAnswerIds.has(row.id) &&
          (activeTurnId === null || row.turnId !== activeTurnId))
      }
      streaming={streaming}
    />
  );
}

function InlineMessageEditorHost({
  editor,
}: {
  editor: ThreadTimelineInlineMessageEditor;
}) {
  return (
    <div className="ml-auto w-full max-w-[70%] max-md:max-w-full">
      <div
        ref={editor.onHostElementChange}
        data-sent-message-inline-editor-host=""
      />
    </div>
  );
}

const ConversationRowContent = memo(function ConversationRowContent({
  collapsedDecisionReason,
  completion,
  row,
  showAssistantMessageActions,
  showTimestamp,
  streaming,
}: ConversationRowContentProps) {
  const composerHost = usePluginComposerHost();

  const {
    canSpawnChild,
    inlineMessageEditor,
    onEditMessage,
    onForkMessage,
    onMessageAddToChat,
    onSelectionAddToChat,
    pluginMessageActions,
    consumerMessageActions,
    reportProseSelection,
    onOpenLink,
    onOpenLocalFileLink,
    onOpenPluginPanel,
    onTitleAction,
    projectId,
    resolveMentionLink,
    resolveUserAttachmentImageSrc,
    threadId,
    workspaceRootPath,
  } = useTimelineRendererStaticContext();

  const senderThreadMetadata = useSenderThreadMetadata(
    row.role === "user" ? row.senderThreadId : null,
  );

  if (
    row.role === "user" &&
    inlineMessageEditor !== undefined &&
    inlineMessageEditor.messageId === row.id
  ) {
    return <InlineMessageEditorHost editor={inlineMessageEditor} />;
  }

  const messageReference: ThreadChatMessageReference = {
    id: row.id,
    threadId: row.threadId,
    role: row.role,
    text: row.text,
    sourceSeqEnd: row.sourceSeqEnd,
    experimental_messageSeq: row.messageSeq,
  };

  const rowSlotActions = buildRowPluginMessageActions(
    pluginMessageActions,
    threadId,
    messageReference,
    onOpenPluginPanel,
    composerHost,
  );

  const rowConsumerActions =
    consumerMessageActions.length === 0
      ? []
      : buildRowConsumerMessageActions(
          consumerMessageActions,
          messageReference,
        );

  const rowPluginActions =
    rowConsumerActions.length === 0
      ? rowSlotActions
      : [...(rowSlotActions ?? []), ...rowConsumerActions];

  const isSettledMessage =
    row.role === "user" ? row.turnRequest.status !== "pending" : !streaming;

  const onCopyLink =
    projectId === undefined || !isSettledMessage
      ? undefined
      : () => {
          void copyToClipboardWithToast(
            new URL(
              getMessageLinkPath({
                projectId,
                threadId: row.threadId,
                seq: row.messageSeq,
              }),
              canonicalAppOrigin(),
            ).toString(),
            {
              successMessage: "Message link copied",
              errorMessage: "Failed to copy message link",
            },
          );
        };

  if (row.role === "user") {
    const canEditMessage =
      onEditMessage !== undefined &&
      isHumanThreadInput(row) &&
      !row.turnRequest.isGrouped &&
      row.turnRequest.kind === "message" &&
      row.turnRequest.status === "accepted" &&
      (row.attachments?.imageUrls.length ?? 0) === 0;

    const onEdit = canEditMessage
      ? () => {
          const input: PromptInput[] = [];

          if (row.text.trim().length > 0) {
            input.push({
              type: "text",
              text: row.text,
              mentions: [...row.mentions],
            });
          }

          for (const path of row.attachments?.localImagePaths ?? []) {
            input.push({ type: "localImage", path });
          }

          for (const path of row.attachments?.localFilePaths ?? []) {
            const detail = row.attachments?.localFileDetails.find(
              (file) => file.path === path,
            );

            input.push({
              type: "localFile",
              path,
              ...(detail ? { name: detail.name } : {}),
              ...(detail?.sizeBytes == null
                ? {}
                : { sizeBytes: detail.sizeBytes }),
            });
          }

          onEditMessage({
            messageId: row.id,
            expectedRequestSequence: row.sourceSeqStart,
            input,
          });
        }
      : undefined;

    return (
      <ConversationMessageContent
        attachments={row.attachments}
        id={row.id}
        initiator={row.initiator}
        mentions={row.mentions}
        browserAnnotations={row.browserAnnotations}
        onAddToChat={onSelectionAddToChat}
        onCopyLink={onCopyLink}
        onEdit={onEdit}
        onOpenLink={onOpenLink}
        onOpenLocalFileLink={onOpenLocalFileLink}
        onOpenPluginPanel={onOpenPluginPanel}
        projectId={projectId}
        resolveMentionLink={resolveMentionLink}
        resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
        role="user"
        onTitleAction={onTitleAction}
        senderThreadId={row.senderThreadId}
        senderThreadProjectId={senderThreadMetadata?.projectId}
        senderThreadTitle={senderThreadMetadata?.title ?? null}
        senderIsPluginSideChat={isPluginSideChatSenderThread(
          senderThreadMetadata,
        )}
        systemMessageKind={row.systemMessageKind}
        systemMessageSubject={row.systemMessageSubject}
        pluginActions={rowPluginActions}
        text={row.text}
        timestamp={row.startedAt}
        threadId={row.threadId}
        turnId={row.turnId}
        turnRequest={row.turnRequest}
        workspaceRootPath={workspaceRootPath}
      />
    );
  }

  const onFork =
    onForkMessage === undefined
      ? undefined
      : () => onForkMessage({ sourceSeqEnd: row.sourceSeqEnd });

  const onSelectProse =
    reportProseSelection === undefined
      ? undefined
      : (selection: MessageProseSelection | null) =>
          reportProseSelection(
            row.id,
            selection === null
              ? null
              : { ...selection, sourceSeqEnd: row.sourceSeqEnd },
            messageReference,
          );

  const messageCompletion = completion;

  const assistantMessage = (
    <ConversationMessageContent
      attachments={row.attachments}
      id={row.id}
      onAddToChat={onMessageAddToChat}
      onCopyLink={onCopyLink}
      onFork={onFork}
      forkDisabled={!canSpawnChild}
      onSelectProse={onSelectProse}
      onOpenLink={onOpenLink}
      onOpenLocalFileLink={onOpenLocalFileLink}
      onOpenPluginPanel={onOpenPluginPanel}
      pluginActions={rowPluginActions}
      projectId={projectId}
      resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
      role="assistant"
      showActions={showAssistantMessageActions}
      showTimestamp={showTimestamp}
      streaming={streaming}
      text={row.text}
      displayText={
        messageCompletion === undefined
          ? undefined
          : removeCompletionReportFromDisplay({
              text: row.text,
              assessmentReason: messageCompletion.assessment.reason,
            })
      }
      timestamp={row.createdAt}
      threadId={row.threadId}
      turnId={row.turnId}
      turnGit={row.turnGit}
      workspaceRootPath={workspaceRootPath}
    />
  );

  if (collapsedDecisionReason !== undefined && !streaming) {
    return (
      <CollapsedDecisionProseRow row={row} reason={collapsedDecisionReason}>
        {assistantMessage}
      </CollapsedDecisionProseRow>
    );
  }

  return assistantMessage;
});

function TimelineUnreadDivider({ placementKey }: TimelineUnreadDividerProps) {
  const bottomAnchor = useBottomAnchoredScroll();

  const [retractedPlacementKey, setRetractedPlacementKey] = useState<
    string | null
  >(null);

  const retracted = retractedPlacementKey === placementKey;
  const isAtBottom = bottomAnchor?.isAtBottom ?? false;

  useEffect(() => {
    if (retracted || !isAtBottom) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setRetractedPlacementKey(placementKey);
    }, UNREAD_DIVIDER_RETRACT_DELAY_MS);

    return () => window.clearTimeout(timeoutId);
  }, [isAtBottom, placementKey, retracted]);

  return (
    <div
      role="separator"
      aria-label="New messages"
      aria-hidden={retracted ? "true" : undefined}
      className="flex items-center gap-2 px-2 py-1 text-2xs font-medium text-timeline-accent"
      data-testid="thread-unread-divider"
      data-unread-divider=""
      data-retracted={retracted ? "" : undefined}
    >
      <span className="shrink-0" data-unread-divider-word="">
        New
      </span>
      <span
        className="h-px w-14 shrink-0 bg-linear-to-r from-timeline-accent to-transparent"
        data-unread-divider-rule=""
        aria-hidden
      />
    </div>
  );
}

function TimelineUpdatePauseDivider({
  resumedAt,
}: {
  resumedAt: number | null;
}) {
  return (
    <div
      role="separator"
      aria-label={formatUpdatePauseLabel(resumedAt)}
      className="flex items-center gap-2.5 px-2 py-1 text-2xs text-subtle-foreground"
      data-testid="thread-update-pause-divider"
    >
      <span className="h-px min-w-0 flex-1 bg-border-hairline" aria-hidden />
      <span className="shrink-0">{formatUpdatePauseLabel(resumedAt)}</span>
      <span className="h-px min-w-0 flex-1 bg-border-hairline" aria-hidden />
    </div>
  );
}

function TimelineSystemDetailBlock({
  detail,
  streaming,
}: TimelineSystemDetailBlockProps) {
  return (
    <TimelineDetailScroll
      size="base"
      streaming={streaming}
      contentKey={detail}
      className="overflow-hidden rounded-2xl border border-border bg-card"
    >
      <pre className="whitespace-pre-wrap px-4 py-3 font-mono text-xs leading-5 text-muted-foreground wrap-anywhere @max-[34rem]/page:px-3 @max-[34rem]/page:py-2 @max-[34rem]/page:text-2xs @max-[34rem]/page:leading-4">
        {detail}
      </pre>
    </TimelineDetailScroll>
  );
}

function TimelineExpandableBody(props: TimelineExpandableBodyProps) {
  const { row } = props;
  const { threadId } = useTimelineRendererStaticContext();
  const itemId = deferredTimelineContentItemId(row);

  const [lastInlineRow, setLastInlineRow] = useState(
    itemId === null ? row : null,
  );

  if (itemId === null && row !== lastInlineRow) {
    setLastInlineRow(row);
  }

  const preloadBody = usePreloadTimelineRowBody(row, threadId);
  useEffect(() => {
    preloadBody();
  }, [preloadBody]);

  const deferred = useTimelineDetailRows(
    timelineDetailIdentity(row, threadId, itemId ?? ""),
    itemId !== null,
  );

  const resolved =
    itemId !== null && deferred.rows !== undefined
      ? resolveDeferredTimelineContent(row, deferred.rows)
      : null;

  const displayRow =
    itemId === null
      ? row
      : (resolved ??
        (lastInlineRow !== null && lastInlineRow.id === row.id
          ? lastInlineRow
          : null));

  const renderersReady = useTimelineRowBodyRenderersReady(row);

  if (displayRow !== null && renderersReady) {
    return <TimelineExpandableBodyContent {...props} row={displayRow} />;
  }

  if (
    displayRow === null &&
    (deferred.error !== null || deferred.rows !== undefined)
  ) {
    return (
      <TimelineDetailLoadError
        horizontalPadding="flush"
        headline="Couldn't load the details of this step."
        error={
          deferred.error ??
          "The server's response did not include this step's content."
        }
        onRetry={deferred.retry}
      />
    );
  }

  return <TimelineRowBodyPlaceholder />;
}

function TimelineExpandableBodyContent({
  activeLatestBundleId,
  scopeActive,
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TimelineExpandableBodyProps) {
  const { workspaceRootPath, resolveImageViewSrc } =
    useTimelineRendererStaticContext();

  switch (row.kind) {
    case "bundle-summary":
    case "step-summary": {
      const list = (
        <TimelineRowsList
          rows={row.children}
          scopeActive={scopeActive}
          showAssistantMessageActions={showAssistantMessageActions}
          compactActivityIntents={true}
          spacing="bundle"
          unreadDividerPlacement={null}
        />
      );

      if (!isNonExpandableSummary(row.children)) {
        return list;
      }

      const isFrontier =
        row.kind === "bundle-summary" && row.id === activeLatestBundleId;

      return (
        <TimelineDetailScroll
          size="summary"
          streaming={isFrontier}
          contentKey={timelineRowsSignature(row.children)}
        >
          {list}
        </TimelineDetailScroll>
      );
    }

    case "turn": {
      if (row.turnGroup !== undefined) {
        return (
          <TurnGroupBody
            row={row}
            compactActivityIntents={compactActivityIntents}
          />
        );
      }

      const body = (
        <TurnRowBody
          scopeActive={scopeActive && row.status === "pending"}
          row={row}
          compactActivityIntents={compactActivityIntents}
          showAssistantMessageActions={
            showAssistantMessageActions && row.status === "pending"
          }
        />
      );

      if (!isFoldedTurnRow(row)) return body;

      return (
        <div className="flex flex-col pt-0.5" data-turn-activity-details="">
          {row.absorbedRows !== undefined ? (
            <TimelineRowsList
              rows={row.absorbedRows}
              scopeActive={false}
              showAssistantMessageActions={false}
              compactActivityIntents={compactActivityIntents}
              spacing="nested"
              unreadDividerPlacement={null}
            />
          ) : null}
          {body}
        </div>
      );
    }

    case "work":
      if (row.workKind === "delegation") {
        return <DelegationRowBody row={row} />;
      }

      return (
        <WorkRowBodyWithPluginRenderer
          row={row}
          resolveImageViewSrc={resolveImageViewSrc}
          workspaceRootPath={workspaceRootPath}
        />
      );
    case "system":
      if (row.systemKind === "operation" && row.operationKind === "reasoning") {
        return row.detail ? (
          <TimelineReasoningDetail text={row.detail} />
        ) : null;
      }

      if (row.systemKind === "error") {
        const state = use(TimelineTurnStateContext);

        // INVARIANT: An old retry instruction must stay hidden even in expanded history.
        const hideRetry =
          row.detail === legacyRetryDetail && state?.interruptions.has(row.id);

        if ((!row.detail || hideRetry) && !row.errorCode) return null;

        return (
          <div className="space-y-1.5">
            {row.errorCode ? (
              <div className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
                <span className="shrink-0">Error code</span>
                <code className="min-w-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-tight text-subtle-foreground wrap-anywhere">
                  {row.errorCode}
                </code>
              </div>
            ) : null}
            {row.detail && !hideRetry ? (
              <TimelineSystemDetailBlock
                detail={row.detail}
                streaming={row.status === "pending"}
              />
            ) : null}
          </div>
        );
      }

      return row.detail ? (
        <TimelineSystemDetailBlock
          detail={row.detail}
          streaming={row.status === "pending"}
        />
      ) : null;
    case "conversation":
      return null;
    default:
      return assertNever(row);
  }
}

function WorkRowBodyWithPluginRenderer({
  row,
  resolveImageViewSrc,
  workspaceRootPath,
}: {
  row: TimelineViewWorkRow;
  resolveImageViewSrc: ThreadTimelineImageViewSrcResolver | undefined;
  workspaceRootPath: string | undefined;
}) {
  const slot = usePluginTimelineRenderer(row);

  const original = useCallback(
    () => (
      <WorkRowBody
        row={row}
        resolveImageViewSrc={resolveImageViewSrc}
        workspaceRootPath={workspaceRootPath}
      />
    ),
    [resolveImageViewSrc, row, workspaceRootPath],
  );

  if (slot !== null && isPluginRenderableWorkRow(row)) {
    return (
      <PluginTimelineRendererBody row={row} slot={slot} original={original} />
    );
  }

  return original();
}

function TurnGroupBody({
  compactActivityIntents,
  row,
}: {
  compactActivityIntents: boolean;
  row: TimelineViewTurnRow;
}) {
  const rows = row.children ?? EMPTY_VIEW_ROWS;
  const sections = useMemo(() => splitTurnGroupRows(rows), [rows]);
  const searchExpandedRowIds = useTimelineSearchExpansionRowIds(rows);
  const [showQuick, setShowQuick] = useState(false);

  const searchTargetsQuickRow = [...sections.quickRowIds].some((id) =>
    searchExpandedRowIds.has(id),
  );

  const hasNotableRows = sections.notableRows.length > 0;
  const showsAllRows = showQuick || searchTargetsQuickRow || !hasNotableRows;

  return (
    <div className="flex flex-col pt-0.5" data-turn-group-details="">
      <TimelineRowsList
        rows={showsAllRows ? rows : sections.notableRows}
        scopeActive={false}
        showAssistantMessageActions={false}
        compactActivityIntents={compactActivityIntents}
        spacing="nested"
        unreadDividerPlacement={null}
      />
      {hasNotableRows && sections.quickTurnCount > 0 ? (
        <button
          type="button"
          className="flex min-h-7 items-center self-start text-xs text-subtle-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11"
          aria-expanded={showsAllRows}
          onClick={() => setShowQuick((shown) => !shown)}
        >
          {showsAllRows
            ? "Hide quick steps"
            : sections.quickTurnCount === 1
              ? "Show 1 quick step"
              : `Show ${sections.quickTurnCount} quick steps`}
        </button>
      ) : null}
    </div>
  );
}

function TurnRowBody({
  scopeActive,
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TurnRowBodyProps) {
  return (
    <ActiveAssistantTurnIdContext.Provider
      value={row.status === "pending" ? row.turnId : null}
    >
      {row.children === null ? (
        <LazyTurnRowBody
          scopeActive={scopeActive}
          compactActivityIntents={compactActivityIntents}
          row={row}
          showAssistantMessageActions={showAssistantMessageActions}
        />
      ) : (
        <TimelineRowsList
          rows={row.children}
          scopeActive={scopeActive}
          showAssistantMessageActions={showAssistantMessageActions}
          compactActivityIntents={compactActivityIntents}
          spacing="nested"
          unreadDividerPlacement={null}
        />
      )}
    </ActiveAssistantTurnIdContext.Provider>
  );
}

function useTimelineDetailRows(
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
  enabled: boolean,
) {
  const {
    data,
    fetchNextPage,
    hasNextPage,
    error,
    isError,
    isFetchingNextPage,
    refetch,
  } = useThreadTimelineTurnSummaryDetails(identity, { enabled });

  const retry = useCallback((): void => {
    void refetch();
  }, [refetch]);

  const loadEarlier = useCallback((): void => {
    void fetchNextPage();
  }, [fetchNextPage]);

  return {
    hasEarlierRows: hasNextPage,
    error: isError
      ? formatErrorForDisplay(error, "The server did not say why.")
      : null,
    isLoadingEarlierRows: isFetchingNextPage,
    loadEarlier,
    retry,
    rows: data,
  };
}

function TimelineDetailLoadError({
  horizontalPadding,
  headline,
  error,
  onRetry,
}: {
  horizontalPadding: TimelineRowHorizontalPadding;
  headline: string;
  error: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-start gap-2 text-sm text-destructive-text",
        timelineRowHorizontalPaddingClassName(horizontalPadding),
      )}
    >
      <div className="flex items-center gap-2">
        <span>{headline}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRetry}
          className="h-7 cursor-pointer border-destructive px-2 text-destructive-text hover:text-destructive-text"
        >
          <Icon name="RotateCcw" />
          Retry
        </Button>
      </div>
      <ErrorDetail text={error} className="w-full" />
    </div>
  );
}

function LoadEarlierTimelineDetailRow({
  isLoading,
  onClick,
}: {
  isLoading: boolean;
  onClick: () => void;
}) {
  return (
    <TimelineActionRowHeader
      disabled={isLoading}
      onClick={onClick}
      summaryClassName={PAST_ROW_DIM_CLASS_NAME}
    >
      {isLoading ? "Loading earlier activity..." : "Load earlier activity"}
    </TimelineActionRowHeader>
  );
}

function LazyTurnRowBody({
  scopeActive,
  compactActivityIntents,
  row,
  showAssistantMessageActions,
}: TurnRowBodyProps) {
  const { getViewRows, threadId } = useTimelineRendererStaticContext();

  const detail = useTimelineDetailRows(
    timelineDetailIdentity(row, threadId, null),
    true,
  );

  const rows = detail.rows
    ? getViewRows(detail.rows, { closedScope: !scopeActive })
    : null;

  return (
    <div className="flex flex-col gap-2">
      {rows ? (
        <>
          {detail.hasEarlierRows ? (
            <LoadEarlierTimelineDetailRow
              isLoading={detail.isLoadingEarlierRows}
              onClick={detail.loadEarlier}
            />
          ) : null}
          <TimelineRowsList
            rows={rows}
            scopeActive={scopeActive}
            showAssistantMessageActions={showAssistantMessageActions}
            compactActivityIntents={compactActivityIntents}
            spacing="nested"
            unreadDividerPlacement={null}
          />
        </>
      ) : detail.error !== null ? (
        <TimelineDetailLoadError
          horizontalPadding="default"
          headline="Couldn't load the details of this turn."
          error={detail.error}
          onRetry={detail.retry}
        />
      ) : (
        <TimelineStaticRowHeader>
          <span className={PAST_ROW_DIM_CLASS_NAME}>
            Loading turn details...
          </span>
        </TimelineStaticRowHeader>
      )}
    </div>
  );
}

function findDelegationViewRow(
  rows: readonly ThreadTimelineViewRow[],
  callId: string,
): TimelineViewDelegationWorkRow | null {
  for (const row of rows) {
    if (
      row.kind === "work" &&
      row.workKind === "delegation" &&
      row.callId === callId
    ) {
      return row;
    }
  }

  return null;
}

function DeferredDelegationChildRows({
  fallbackRows,
  row,
}: {
  fallbackRows: readonly ThreadTimelineViewRow[] | null;
  row: TimelineViewDelegationWorkRow;
}) {
  const { getViewRows, threadId } = useTimelineRendererStaticContext();

  const detail = useTimelineDetailRows(
    timelineDetailIdentity(row, threadId, row.callId),
    true,
  );

  const loadedRows = detail.rows
    ? (findDelegationViewRow(
        getViewRows(detail.rows, { closedScope: true }),
        row.callId,
      )?.childRows ?? [])
    : null;

  const rows = loadedRows ?? fallbackRows;

  if (rows === null && detail.error !== null) {
    return (
      <TimelineDetailLoadError
        horizontalPadding="default"
        headline="Couldn't load this subagent's activity."
        error={detail.error}
        onRetry={detail.retry}
      />
    );
  }

  if (rows === null) {
    return (
      <TimelineStaticRowHeader>
        <span className={PAST_ROW_DIM_CLASS_NAME}>
          Loading subagent activity...
        </span>
      </TimelineStaticRowHeader>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {loadedRows !== null && detail.hasEarlierRows ? (
        <LoadEarlierTimelineDetailRow
          isLoading={detail.isLoadingEarlierRows}
          onClick={detail.loadEarlier}
        />
      ) : null}
      {rows.length > 0 ? (
        <TimelineRowsList
          rows={rows}
          scopeActive={false}
          showAssistantMessageActions={false}
          compactActivityIntents={false}
          spacing="nested"
          unreadDividerPlacement={null}
        />
      ) : null}
    </div>
  );
}

function DelegationRowBody({ row }: { row: TimelineViewDelegationWorkRow }) {
  const {
    onOpenLink,
    onOpenLocalFileLink,
    projectId,
    resolveUserAttachmentImageSrc,
    workspaceRootPath,
  } = useTimelineRendererStaticContext();

  const delegationActive = row.status === "pending";
  const [lastInlineChildRows, setLastInlineChildRows] = useState(row.childRows);

  if (row.childRows !== null && row.childRows !== lastInlineChildRows) {
    setLastInlineChildRows(row.childRows);
  }

  return (
    <TimelineDetailScroll
      size="delegation"
      streaming={delegationActive}
      contentKey={`${row.childRows === null ? "deferred" : timelineRowsSignature(row.childRows)}|${row.output.length}`}
    >
      <div className="flex flex-col gap-3">
        {row.childRows === null ? (
          <DeferredDelegationChildRows
            fallbackRows={lastInlineChildRows}
            row={row}
          />
        ) : row.childRows.length > 0 ? (
          <TimelineRowsList
            rows={row.childRows}
            scopeActive={delegationActive}
            showAssistantMessageActions={false}
            compactActivityIntents={false}
            spacing="nested"
            unreadDividerPlacement={null}
          />
        ) : null}
        {row.output.trim().length > 0 ? (
          <ConversationMessageContent
            attachments={null}
            id={row.id}
            onOpenLink={onOpenLink}
            onOpenLocalFileLink={onOpenLocalFileLink}
            projectId={projectId}
            resolveUserAttachmentImageSrc={resolveUserAttachmentImageSrc}
            role="assistant"
            showActions={false}
            streaming={delegationActive}
            text={row.output}
            timestamp={row.startedAt}
            threadId={row.threadId}
            turnId={row.turnId}
            turnGit={null}
            workspaceRootPath={workspaceRootPath}
          />
        ) : null}
      </div>
    </TimelineDetailScroll>
  );
}

function leadingIconForWorkRow(
  row: ThreadTimelineViewRow,
): IconName | undefined {
  if (row.kind !== "work") {
    return undefined;
  }

  return workRowGlyph(row, (glyph): glyph is string => glyph.length > 0);
}

const noNeverGlyph = (_glyph: string): _glyph is never => false;

function systemOperationLeadingIcon(
  operationKind: TimelineSystemOperationKind,
  parentChangeAction: TimelineParentChange["action"] | null,
): IconName | undefined {
  switch (operationKind) {
    case "reasoning":
      return "AiBrain01";
    case "parent-change":
      return parentChangeAction === "release" ? "UserRound" : "ChildThread";
    case "thread-provisioning":
      return "Terminal";
    case "thread-interrupted":
      return "AlertCircle";
    case "compaction":
      return "CircleArrowShrink";
    case "context-clear":
      return "Clean";
    case "generic":
    case "warning":
    case "deprecation":
    case "provider-unhandled":
      return undefined;
    default:
      return assertNever(operationKind);
  }
}

function leadingIconForSystemRow(
  row: ThreadTimelineViewRow,
): IconName | undefined {
  if (row.kind === "system" && row.systemKind === "error") {
    return "AlertCircle";
  }

  if (row.kind !== "system" || row.systemKind !== "operation") {
    return undefined;
  }

  return systemOperationLeadingIcon(
    row.operationKind,
    row.operationKind === "parent-change" ? row.parentChange.action : null,
  );
}

function leadingIconForRow(row: ThreadTimelineViewRow): IconName | undefined {
  return leadingIconForWorkRow(row) ?? leadingIconForSystemRow(row);
}

function ledgerLeadingIconForRow(
  row: ThreadTimelineViewRow,
): IconName | undefined {
  if (row.kind === "bundle-summary" || row.kind === "step-summary") {
    return "Layers";
  }

  return leadingIconForRow(row);
}

function isAwaitingApproval(row: ThreadTimelineViewRow): boolean {
  return (
    "approvalStatus" in row && row.approvalStatus === "waiting_for_approval"
  );
}

function timelineRowGlyphState(
  row: ThreadTimelineViewRow,
  options?: TimelineGlyphContextOptions,
): TimelineRowGlyphState {
  switch (row.kind) {
    case "conversation":
    case "turn":
      return "idle";
    case "bundle-summary":
      if (row.status === "pending") return "running";

      if (
        options?.scopeActive &&
        (row.liveRole !== undefined || row.liveStep !== undefined)
      ) {
        return options.hasLiveProgressTail ? "idle" : "running";
      }

      return timelineWorkSummaryNote(row.children)?.tone === "negative"
        ? "failed"
        : "idle";
    case "step-summary":
      if (row.status === "pending") return "running";

      return timelineWorkSummaryNote(row.children)?.tone === "negative"
        ? "failed"
        : "idle";
    case "system":
    case "work":
      if (row.status === "pending") {
        return isAwaitingApproval(row) ? "idle" : "running";
      }

      return row.status === "error" || isFailedTimelineWork(row)
        ? "failed"
        : "idle";
    default:
      return assertNever(row);
  }
}

/** An idle step may have finished, been stopped or refused, or be waiting for you. */
function timelineRowSettledTone(
  row: ThreadTimelineViewRow,
  options?: TimelineGlyphContextOptions,
): StatusTone {
  if (isAwaitingApproval(row)) return "warning";

  if (
    row.kind === "bundle-summary" &&
    options?.scopeActive &&
    row.liveRole === "settled"
  ) {
    return "success";
  }

  const denied = "approvalStatus" in row && row.approvalStatus === "denied";

  return !denied && "status" in row && row.status === "completed"
    ? "success"
    : "neutral";
}

function shouldUseAgyDotGlyph(
  row: ThreadTimelineViewRow,
  iconUrl: string | undefined,
  style: CSSProperties | undefined,
): boolean {
  if (iconUrl !== undefined || style !== undefined) {
    return false;
  }

  if (row.kind === "work") {
    if (row.workKind === "extension") {
      return false;
    }

    if (
      row.workKind === "tool" &&
      row.presentation?.icon?.glyph !== undefined &&
      row.presentation.icon.glyph !== "Toolbox"
    ) {
      return false;
    }

    return true;
  }

  return (
    row.kind === "bundle-summary" ||
    row.kind === "step-summary" ||
    (row.kind === "system" &&
      row.systemKind === "operation" &&
      row.operationKind === "reasoning")
  );
}

function renderLedgerRowGlyph(
  row: ThreadTimelineViewRow,
  {
    icon,
    fallback,
    iconUrl,
    style,
    state,
    settledTone,
  }: {
    icon: IconName | undefined;
    fallback?: IconName;
    iconUrl: string | undefined;
    style: CSSProperties | undefined;
    state: TimelineRowGlyphState;
    settledTone: StatusTone;
  },
): ReactNode {
  if (shouldUseAgyDotGlyph(row, iconUrl, style)) {
    const isReasoning =
      row.kind === "system" &&
      row.systemKind === "operation" &&
      row.operationKind === "reasoning";

    return (
      <TimelineRowDotGlyph
        state={state}
        settledTone={settledTone}
        variant={isReasoning ? "hollow" : "solid"}
        dotKind={isReasoning ? "thought" : "work"}
      />
    );
  }

  return (
    <TimelineRowGlyph
      icon={icon}
      fallback={fallback}
      iconUrl={iconUrl}
      style={style}
      state={state}
    />
  );
}

function needsLiveDetail(row: ThreadTimelineViewRow): boolean {
  if (row.kind === "system") return row.systemKind === "error";

  if (row.kind === "conversation") return false;

  if (row.kind === "turn" && row.status === "pending") return true;

  if (row.status === "error" || row.status === "interrupted") return true;

  switch (row.kind) {
    case "turn":
    case "bundle-summary":
    case "step-summary":
      return row.children?.some(needsLiveDetail) ?? false;
    case "work":
      return (
        row.workKind === "approval" ||
        row.workKind === "form" ||
        row.workKind === "question" ||
        timelineWorkResult(row) !== null ||
        (row.workKind === "delegation" &&
          !!row.childRows?.some(needsLiveDetail))
      );
  }
}

function holdsFailedExpansion(row: ThreadTimelineViewRow): boolean {
  if (row.kind === "system" && row.systemKind === "error") {
    return true;
  }

  return (
    row.kind === "work" &&
    (row.workKind === "command" || row.workKind === "tool") &&
    isFailedTimelineWork(row)
  );
}

function isTimelineRailRow(row: ThreadTimelineViewRow): boolean {
  if (!isTimelineLedgerRow(row)) return false;

  return !(
    row.kind === "work" &&
    row.workKind === "command" &&
    parseSentThreadMessage(row) !== null
  );
}

function rendersCompactActivityIntents(
  compactActivityIntents: boolean,
  row: ThreadTimelineViewRow,
  scopeActive: boolean,
): boolean {
  return (
    compactActivityIntents &&
    !scopeActive &&
    shouldRenderCompactActivityIntentRows(row) &&
    hasTimelineExplorationIntent(row)
  );
}

function leadingIconStyleForRow(
  row: ThreadTimelineViewRow,
): CSSProperties | undefined {
  if (row.kind !== "work") {
    return undefined;
  }

  return presentationTintStyle(workRowPresentation(row));
}

function useLeadingIconUrlForRow(
  row: ThreadTimelineViewRow,
): string | undefined {
  return usePluginIconUrl(
    row.kind === "work" ? workRowPluginGlyph(row) : undefined,
  );
}

type GeneratedMessageProps = ComponentProps<
  typeof GeneratedConversationMessage
>;

const NO_ATTACHMENTS: GeneratedMessageProps["attachmentItems"] = {
  filePaths: [],
  fileDetails: [],
  imageItems: [],
};

const NO_MENTIONS: GeneratedMessageProps["mentions"] = [];

const ACCEPTED_MESSAGE: GeneratedMessageProps["turnRequest"] = {
  clientRequestId: null,
  isGrouped: false,
  kind: "message",
  status: "accepted",
};

function SentThreadMessageRow({
  message,
  sentAt,
}: {
  message: ThreadTellCommand;
  sentAt: number;
}) {
  const context = useTimelineRendererStaticContext();
  const recipient = useSenderThreadMetadata(message.threadId);

  return (
    <GeneratedConversationMessage
      attachmentItems={NO_ATTACHMENTS}
      automationLink={null}
      mentions={NO_MENTIONS}
      onOpenLink={context.onOpenLink}
      onOpenLocalFileLink={context.onOpenLocalFileLink}
      onTitleAction={context.onTitleAction}
      projectId={context.projectId}
      resolveMentionLink={context.resolveMentionLink}
      sourceIsPluginSideChat={false}
      sourceKind="agent-recipient"
      sourceName={recipient?.title ?? "Agent"}
      sourceProjectId={recipient?.projectId ?? null}
      sourceThreadId={message.threadId}
      systemMessageKind="unlabeled"
      systemMessageSubject={null}
      text={message.message}
      threadId={context.threadId}
      timestamp={sentAt}
      turnRequest={ACCEPTED_MESSAGE}
      workspaceRootPath={context.workspaceRootPath}
    />
  );
}

function MaintenanceRunRow({
  horizontalPadding,
  row,
}: {
  horizontalPadding: TimelineRowHorizontalPadding;
  row: Extract<TimelineConversationViewRow, { role: "user" }>;
}) {
  const outcome =
    useContext(MaintenanceRunOutcomesContext).get(row.id) ??
    maintenanceRunOutcomeFallback(row);

  const text = maintenanceRunTitleText(outcome);

  const title = useMemo<TimelineTitle>(
    () => ({
      segments: [
        {
          text,
          em: false,
          shimmer: outcome.state === "running",
          truncate: false,
        },
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: text,
    }),
    [outcome.state, text],
  );

  return (
    <TimelineStaticRowHeader
      horizontalPadding={horizontalPadding}
      className={outcome.state === "done" ? PAST_ROW_DIM_CLASS_NAME : undefined}
    >
      <span
        className="inline-flex min-w-0 max-w-full items-center gap-1.5"
        data-maintenance-run-state={outcome.state}
      >
        <TimelineLeadingIcon
          icon="CircleArrowShrink"
          iconUrl={undefined}
          style={undefined}
        />
        <ExpandableTimelineTitle title={title} />
      </span>
    </TimelineStaticRowHeader>
  );
}

const sentences =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "sentence" })
    : null;

function MinimalistActivity({
  row,
  showAssistantMessageActions,
}: {
  row: ActivityRow;
  showAssistantMessageActions: boolean;
}) {
  const live = row.status === "pending";
  const activity = useContext(ActivityContext);
  const expand = useInterfaceOption("liveSteps");
  const timing = useInterfaceOption("workingTime");
  const search = useContext(TimelineSearchExpansionContext);
  const { initialAutoExpandedRowIds } = useTimelineTurnStateContext();
  const todos = live ? activity?.pendingTodos?.items : undefined;
  const details = live ? activity?.details : undefined;
  const showStatus = live && !activity?.docked;
  const label = showStatus ? (activity?.label ?? "Working") : "Activity";

  const title: TimelineTitle = {
    plain: label,
    tone: "summary",
    segments: [{ text: label, em: false, shimmer: false, truncate: true }],
    decorations: [],
    action: null,
  };

  const progress = row.progress?.text.trim();

  const preview = activity?.docked
    ? progress
    : progress
      ? (sentences?.segment(progress)[Symbol.iterator]().next().value
          ?.segment ?? progress)
      : null;

  const startedAt = activity?.startedAt ?? row.startedAt;
  const canOpen = row.children.length > 0 || !!details || !!todos?.length;

  if (!canOpen && !showStatus) return null;

  return (
    <div
      data-minimalist-activity={live ? "running" : "finished"}
      className="min-w-0"
    >
      {preview ? (
        <p
          aria-live="polite"
          className="mb-1 text-sm leading-relaxed wrap-anywhere"
        >
          {preview}
        </p>
      ) : null}
      <ExpandableTimelineRow
        expansionKey={row.id}
        title={title}
        horizontalPadding="flush"
        contentClassName="px-0"
        headerClassName="min-h-7 text-subtle-foreground hover:bg-transparent"
        chevronAlwaysVisible
        expandable={canOpen}
        autoExpanded={
          (live && expand) ||
          row.children.some((child) => initialAutoExpandedRowIds.has(child.id))
        }
        forceExpanded={search.has(row.id)}
        titleContent={
          showStatus ? (
            <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
              <TimelineWorkingDot />
              <span className="truncate">{label}</span>
              {timing ? (
                <span className="shrink-0 tabular-nums">
                  · <LiveElapsedText startedAt={startedAt} />
                </span>
              ) : null}
            </span>
          ) : (
            <TimelineTurnActivityLine row={row} />
          )
        }
        renderBody={() => (
          <InsideActivityContext.Provider value={true}>
            <div
              data-turn-activity-details=""
              className="border-l border-border-hairline pl-3"
            >
              <TimelineRowsList
                rows={row.children}
                scopeActive={live}
                showAssistantMessageActions={showAssistantMessageActions}
                compactActivityIntents={false}
                spacing="nested"
                unreadDividerPlacement={null}
              />
              {details ? <TimelineReasoningDetail text={details} /> : null}
              {todos?.length ? <WorkingTodoChecklist items={todos} /> : null}
            </div>
          </InsideActivityContext.Provider>
        )}
      />
    </div>
  );
}

function TimelineRowView({
  activeLatestBundleId,
  compactActivityIntents,
  completion,
  row,
  scopeActive,
  showAssistantMessageActions,
  spacing,
}: TimelineRowViewProps) {
  const horizontalPadding = timelineRowHorizontalPadding(spacing);
  const { onOpenLink, onTitleAction } = useTimelineRendererStaticContext();

  const titleState = useTimelineRowTitleRenderState(
    row,
    compactActivityIntents,
    scopeActive,
    activeLatestBundleId,
  );

  const pluginRendererSlot = usePluginTimelineRenderer(
    row.kind === "work" ? row : null,
  );

  const staticLeadingIconUrl = useLeadingIconUrlForRow(row);
  const hasLiveProgressTail = useContext(TimelineLiveProgressTailContext);
  const insideActivity = useContext(InsideActivityContext);

  if (isActivityRow(row))
    return (
      <MinimalistActivity
        row={row}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    );

  if (insideActivity && row.kind === "turn")
    return (
      <TurnRowBody
        row={row}
        scopeActive={false}
        compactActivityIntents={false}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    );

  if (row.kind === "conversation") {
    if (row.role === "user" && row.maintenance === "auto-compaction") {
      return (
        <MaintenanceRunRow row={row} horizontalPadding={horizontalPadding} />
      );
    }

    return (
      <ConversationRow
        completion={completion}
        row={row}
        showAssistantMessageActions={showAssistantMessageActions}
      />
    );
  }

  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "generic" &&
    row.status === "completed" &&
    !row.detail &&
    !row.activityRef &&
    !row.contentDeferred
  ) {
    const start = parseMachineStart(row.title);

    if (start) return <TimelineMachineStart {...start} />;
  }

  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "generic" &&
    row.speedChange
  ) {
    const changedAt = new Date(row.createdAt);

    return (
      <TimelineStaticRowHeader horizontalPadding={horizontalPadding}>
        <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 text-xs">
          <span className="inline-flex items-center gap-1 font-medium">
            <Icon name="Zap" className="size-3" aria-hidden />
            System
          </span>
          <span>{row.title}</span>
          <time
            className="text-subtle-foreground tabular-nums"
            dateTime={changedAt.toISOString()}
            title={formatLocalTimestamp(changedAt, "fullLong")}
          >
            {formatLocalTimestamp(changedAt, "clock")}
          </time>
        </span>
      </TimelineStaticRowHeader>
    );
  }

  const sentThreadMessage =
    row.kind === "work" && row.workKind === "command"
      ? parseSentThreadMessage(row)
      : null;

  if (sentThreadMessage !== null) {
    return (
      <SentThreadMessageRow
        message={sentThreadMessage}
        sentAt={row.startedAt}
      />
    );
  }

  if (titleState.kind === "compact-activity-intents") {
    const glyphOptions = { scopeActive, hasLiveProgressTail };
    const glyphState = timelineRowGlyphState(row, glyphOptions);
    const lastIndex = titleState.titles.length - 1;

    return (
      <>
        {titleState.titles.map((entry, index) => (
          <TimelineLedgerStaticRow
            key={entry.id}
            horizontalPadding={horizontalPadding}
            glyph={
              <TimelineRowDotGlyph
                dotKind="work"
                state={
                  glyphState === "running" && index !== lastIndex
                    ? "idle"
                    : glyphState
                }
                settledTone={
                  glyphState === "running"
                    ? "success"
                    : timelineRowSettledTone(row, glyphOptions)
                }
              />
            }
            figure={
              index === lastIndex ? (
                <TimelineRowFigure timing={timelineRowFigureTiming(row)} />
              ) : undefined
            }
          >
            <TimelineTitleView
              title={entry.title}
              onTitleAction={onTitleAction}
              ledger="row"
            />
          </TimelineLedgerStaticRow>
        ))}
      </>
    );
  }

  if (isTimelineActivityRow(row) && isChildActivityRow(row)) {
    return (
      <ChildActivityRow
        horizontalPadding={horizontalPadding}
        onTitleAction={onTitleAction}
        row={row}
        title={titleState.title}
      />
    );
  }

  if (isTimelineActivityRow(row) && isPreviewActivityRow(row)) {
    return (
      <PreviewActivityRow
        horizontalPadding={horizontalPadding}
        onOpenLink={onOpenLink}
        onTitleAction={onTitleAction}
        row={row}
        title={titleState.title}
      />
    );
  }

  if (
    !isRowExpandable(row) &&
    pluginRendererSlot === null &&
    isTimelineLedgerRow(row)
  ) {
    return (
      <TimelineLedgerStaticRow
        horizontalPadding={horizontalPadding}
        glyph={renderLedgerRowGlyph(row, {
          icon: ledgerLeadingIconForRow(row),
          fallback: "ListTodo",
          iconUrl: staticLeadingIconUrl,
          style: leadingIconStyleForRow(row),
          state: timelineRowGlyphState(row, {
            scopeActive,
            hasLiveProgressTail,
          }),
          settledTone: timelineRowSettledTone(row, {
            scopeActive,
            hasLiveProgressTail,
          }),
        })}
        figure={<TimelineRowFigure timing={timelineRowFigureTiming(row)} />}
      >
        <TimelineTitleView
          title={titleState.title}
          onTitleAction={onTitleAction}
          ledger="row"
          monoEmphasis={row.kind === "work" && row.workKind === "command"}
        />
      </TimelineLedgerStaticRow>
    );
  }

  const failure =
    (row.kind === "system" && row.systemKind === "error") ||
    (row.kind === "turn" && row.status === "error");

  const state =
    failure || (row.kind === "turn" && row.status === "interrupted")
      ? use(TimelineTurnStateContext)
      : null;

  const reply = failure ? state?.latestReply : undefined;

  const recovered =
    state?.interruptions.get(row.id) === "resumed" ||
    (reply !== undefined &&
      reply.threadId === row.threadId &&
      reply.sourceSeqStart > row.sourceSeqEnd);

  const startup = insideActivity ? startupActivity(row) : null;

  if (
    !startup &&
    !recovered &&
    !isRowExpandable(row) &&
    pluginRendererSlot === null
  ) {
    const staticLeadingIcon = leadingIconForRow(row);
    const staticLeadingIconStyle = leadingIconStyleForRow(row);

    const TitleView =
      row.kind === "system" ? ExpandableTimelineTitle : TimelineTitleView;

    return (
      <TimelineStaticRowHeader
        horizontalPadding={horizontalPadding}
        className={pastRowDimClassName({
          activeLatestBundleId,
          row,
          scopeActive,
        })}
      >
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          <TimelineLeadingIcon
            icon={staticLeadingIcon}
            iconUrl={staticLeadingIconUrl}
            style={staticLeadingIconStyle}
            tone={
              row.kind === "system" && row.systemKind === "error"
                ? "danger"
                : undefined
            }
          />
          <TitleView title={titleState.title} onTitleAction={onTitleAction} />
          {row.kind === "system" &&
          row.systemKind === "error" &&
          row.errorCode ? (
            <code className="min-w-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-tight text-subtle-foreground wrap-anywhere">
              {row.errorCode}
            </code>
          ) : null}
        </span>
      </TimelineStaticRowHeader>
    );
  }

  return (
    <MemoizedTimelineExpandableRowView
      activeLatestBundleId={activeLatestBundleId}
      recovered={recovered}
      row={row}
      scopeActive={scopeActive}
      showAssistantMessageActions={showAssistantMessageActions}
      title={titleState.title}
      horizontalPadding={horizontalPadding}
      compactActivityIntents={compactActivityIntents}
    />
  );
}

const MemoizedTimelineRowView = memo(
  TimelineRowView,
  areTimelineRowViewPropsEqual,
);

function TimelineExpandableRowView({
  activeLatestBundleId,
  recovered,
  compactActivityIntents,
  scopeActive,
  showAssistantMessageActions,
  title,
  horizontalPadding,
  row,
}: TimelineExpandableRowViewProps) {
  const { onTitleAction, threadId } = useTimelineRendererStaticContext();
  const preloadBody = usePreloadTimelineRowBody(row, threadId);

  const { initialAutoExpandedRowIds, liveAutoExpandedRowIds } =
    useTimelineTurnStateContext();

  const searchExpandedRowIds = useContext(TimelineSearchExpansionContext);

  const insideActivity = useContext(InsideActivityContext);
  const startup = insideActivity ? startupActivity(row) : null;
  const leadingIcon = leadingIconForRow(row);
  const leadingIconUrl = useLeadingIconUrlForRow(row);
  const leadingIconStyle = leadingIconStyleForRow(row);

  const foldedTurn = isFoldedTurnRow(row) ? row : null;
  const recoveredError = recovered && row.kind === "system";
  const limitLiveExpansion = !useInterfaceOption("liveSteps");
  const minimalistLiveActivity = useAtomValue(minimalistLiveActivityAtom);

  const hasLiveProgressTail = useContext(TimelineLiveProgressTailContext);
  const glyphOptions = { scopeActive, hasLiveProgressTail };

  const liveBundle =
    row.kind === "bundle-summary" &&
    (row.liveRole !== undefined || row.liveStep !== undefined);

  const ledgerRow = startup !== null || isTimelineLedgerRow(row);

  const isSummary =
    row.kind === "step-summary" || row.kind === "bundle-summary";

  const result = useMemo(() => timelineWorkResult(row), [row]);

  const summaryNote = useMemo(
    () =>
      isSummary && !(scopeActive && liveBundle) && row.status !== "pending"
        ? timelineWorkSummaryNote(row.children)
        : null,
    [row, isSummary, liveBundle, scopeActive],
  );

  const compactSummary =
    liveBundle ||
    (limitLiveExpansion &&
      isSummary &&
      !row.children.some(
        (child) =>
          child.status === "pending" ||
          ("approvalStatus" in child && child.approvalStatus !== null) ||
          (child.status !== "interrupted" &&
            !isFailedTimelineWork(child) &&
            needsLiveDetail(child)),
      ));

  const displayTitle = useMemo(() => {
    if (compactSummary && isSummary && row.status !== "pending") {
      const milestone = buildTimelineWorkSummaryLabel(row, { active: false });

      return {
        ...title,
        plain: milestone,
        segments: [
          { text: milestone, em: false, shimmer: false, truncate: true },
        ],
      };
    }

    return result === null
      ? title
      : {
          ...title,
          decorations: title.decorations.filter(
            (decoration) => decoration.kind !== "status",
          ),
        };
  }, [compactSummary, isSummary, result, row, title]);

  const renderBody = useCallback(
    () => (
      <CompactSummaryContext.Provider value={compactSummary}>
        {recoveredError ? (
          <div className="text-sm whitespace-pre-wrap wrap-anywhere">
            {row.title}
          </div>
        ) : null}
        {startup === "features" && row.kind === "system" ? (
          <p className="text-xs leading-5 text-muted-foreground wrap-anywhere">
            {row.title}
          </p>
        ) : null}
        <TimelineExpandableBody
          activeLatestBundleId={activeLatestBundleId}
          scopeActive={scopeActive && row.status === "pending"}
          row={row}
          compactActivityIntents={compactActivityIntents}
          showAssistantMessageActions={showAssistantMessageActions}
        />
      </CompactSummaryContext.Provider>
    ),
    [
      compactSummary,
      recoveredError,
      startup,
      activeLatestBundleId,
      compactActivityIntents,
      row,
      scopeActive,
      showAssistantMessageActions,
    ],
  );

  const inCompactSummary = useContext(CompactSummaryContext);

  if (
    minimalistLiveActivity &&
    scopeActive &&
    row.kind === "turn" &&
    row.status === "pending"
  ) {
    return renderBody();
  }

  const collapseDetails =
    compactSummary ||
    ((inCompactSummary || (scopeActive && minimalistLiveActivity)) &&
      isFailedTimelineWork(row));

  const visibleResult =
    result !== null &&
    workResultRepeatsTitle(result, timelineTitleLeadWords(title))
      ? null
      : result;

  const workflowProgress =
    row.kind === "work" && row.workKind === "workflow" ? row.workflow : null;

  const parallelCountNote =
    row.kind === "bundle-summary" &&
    row.liveRole === "active" &&
    row.children.length > 1
      ? `+${row.children.length - 1} more`
      : null;

  const resultContent =
    visibleResult !== null ? (
      <TimelineWorkResult result={visibleResult} />
    ) : summaryNote !== null ? (
      <span
        data-timeline-work-summary-note={summaryNote.tone}
        className={cn(
          "shrink-0 whitespace-nowrap text-xs",
          summaryNote.tone === "negative"
            ? "text-destructive-text"
            : "text-timeline-meta",
        )}
      >
        {summaryNote.text}
      </span>
    ) : parallelCountNote !== null ? (
      <span
        data-timeline-work-parallel-count=""
        className="shrink-0 whitespace-nowrap text-xs text-timeline-meta"
      >
        {parallelCountNote}
      </span>
    ) : workflowProgress !== null &&
      workflowProgress.phases.length > 1 &&
      row.kind === "work" ? (
      <WorkflowPhaseStrip
        progress={workflowProgress}
        settled={row.status !== "pending"}
        className="w-16 shrink-0 self-center"
      />
    ) : undefined;

  return (
    <ExpandableTimelineRow
      expansionKey={
        foldedTurn !== null
          ? foldedTurn.id
          : row.kind === "system" &&
              row.systemKind === "operation" &&
              row.operationKind === "reasoning"
            ? (row.reasoningId ?? row.id)
            : row.id
      }
      title={displayTitle}
      expandable={startup !== "setup" || isRowExpandable(row)}
      chevronAlwaysVisible={
        insideActivity ||
        collapseDetails ||
        foldedTurn !== null ||
        (row.kind === "system" && row.systemKind === "error")
      }
      result={resultContent}
      titleContent={
        recoveredError ? (
          <span className="text-sm text-muted-foreground">Recovered</span>
        ) : foldedTurn !== null ? (
          <TimelineTurnActivityLine row={foldedTurn} recovered={recovered} />
        ) : startup !== null ? (
          <span className="text-sm text-muted-foreground">
            {startup === "setup"
              ? "Chat setup complete"
              : "Experimental features enabled"}
          </span>
        ) : ledgerRow ? (
          <TimelineTitleView
            title={displayTitle}
            onTitleAction={onTitleAction}
            ledger={isSummary && !liveBundle ? "sentence" : "row"}
            monoEmphasis={row.kind === "work" && row.workKind === "command"}
          />
        ) : undefined
      }
      ledger={
        ledgerRow
          ? {
              glyph: renderLedgerRowGlyph(row, {
                icon:
                  startup === "features"
                    ? "Info"
                    : ledgerLeadingIconForRow(row),
                fallback:
                  row.kind === "work"
                    ? workRowGlyph(row, noNeverGlyph)
                    : "ListTodo",
                iconUrl: leadingIconUrl,
                style: leadingIconStyle,
                state: timelineRowGlyphState(row, glyphOptions),
                settledTone: timelineRowSettledTone(row, glyphOptions),
              }),
              figure: (
                <TimelineRowFigure timing={timelineRowFigureTiming(row)} />
              ),
            }
          : undefined
      }
      contentClassName={foldedTurn !== null ? "px-0" : undefined}
      headerTooltip={
        foldedTurn !== null ? (
          <TimelineTurnActivityTooltip row={foldedTurn} />
        ) : undefined
      }
      headerClassName={
        foldedTurn !== null
          ? "h-7 min-h-7 text-subtle-foreground hover:bg-transparent hover:text-subtle-foreground"
          : undefined
      }
      summaryClassName={
        foldedTurn !== null || ledgerRow
          ? undefined
          : pastRowDimClassName({
              activeLatestBundleId,
              row,
              scopeActive,
            })
      }
      horizontalPadding={horizontalPadding}
      leadingIcon={recoveredError ? "CircleCheck" : leadingIcon}
      leadingIconFallback={
        row.kind === "work" ? workRowGlyph(row, noNeverGlyph) : undefined
      }
      leadingIconUrl={leadingIconUrl}
      leadingIconStyle={leadingIconStyle}
      leadingIconTone={
        !recoveredError && row.kind === "system" && row.systemKind === "error"
          ? "danger"
          : undefined
      }
      lingerOnCollapse={!recovered}
      autoExpanded={
        initialAutoExpandedRowIds.has(row.id) ||
        (!recovered &&
          !collapseDetails &&
          (holdsFailedExpansion(row) ||
            (limitLiveExpansion
              ? (isSummary || liveAutoExpandedRowIds.has(row.id)) &&
                needsLiveDetail(row)
              : liveAutoExpandedRowIds.has(row.id))))
      }
      forceExpanded={searchExpandedRowIds.has(row.id)}
      onTitleAction={onTitleAction}
      onIntent={preloadBody}
      renderBody={renderBody}
    />
  );
}

const MemoizedTimelineExpandableRowView = memo(
  TimelineExpandableRowView,
  areTimelineExpandableRowViewPropsEqual,
);

function findUnreadDividerIndex(
  rows: readonly ThreadTimelineViewRow[],
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null,
): number {
  if (unreadDividerPlacement === null) {
    return -1;
  }

  switch (unreadDividerPlacement.kind) {
    case "before-first":
      return rows.length > 0 ? 0 : -1;
    case "after-cutoff":
      return rows.findIndex((row) =>
        isUnreadDividerCandidateAfterCutoff(
          unreadDividerPlacement.cutoffAt,
          row,
        ),
      );
    default:
      assertNever(unreadDividerPlacement);
  }
}

function isUserAuthoredConversationRow(row: ThreadTimelineViewRow): boolean {
  return (
    row.kind === "conversation" &&
    row.role === "user" &&
    isHumanThreadInput(row)
  );
}

function isUnreadDividerCandidateAfterCutoff(
  cutoffAt: number,
  row: ThreadTimelineViewRow,
): boolean {
  if (row.startedAt <= cutoffAt) {
    return false;
  }

  return !isUserAuthoredConversationRow(row);
}

function unreadDividerPlacementKey(
  placement: ThreadTimelineUnreadDividerPlacement | null,
): string {
  if (placement === null) {
    return "none";
  }

  switch (placement.kind) {
    case "before-first":
      return "before-first";
    case "after-cutoff":
      return `after-cutoff:${placement.cutoffAt}`;
    default:
      return assertNever(placement);
  }
}

const MIDDLE_FOLD_MIN_RUN = 7;

const MIDDLE_FOLD_HEAD_COUNT = 3;

const MIDDLE_FOLD_TAIL_COUNT = 2;

function isMiddleFoldableLedgerRow(
  row: ThreadTimelineViewRow,
  searchExpandedRowIds: ReadonlySet<string>,
): boolean {
  if (!isTimelineLedgerRow(row)) return false;

  if (
    row.kind === "work" &&
    row.workKind === "command" &&
    parseSentThreadMessage(row) !== null
  ) {
    return false;
  }

  if (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "compaction"
  ) {
    return false;
  }

  if (
    row.kind === "work" &&
    (row.workKind === "question" || row.workKind === "form")
  ) {
    return false;
  }

  if (row.kind === "bundle-summary" && row.liveRole !== undefined) {
    return false;
  }

  if (timelineRowGlyphState(row) !== "idle") return false;

  if (isAwaitingApproval(row)) return false;

  return !searchExpandedRowIds.has(row.id);
}

type TimelineRowListItem = Extract<TimelineRowsListItem, { kind: "row" }>;

function applyMiddleFoldToItems(
  items: readonly TimelineRowsListItem[],
  expandedFoldKeys: ReadonlySet<string>,
  searchExpandedRowIds: ReadonlySet<string>,
  foldRoutineSteps: boolean,
): TimelineRowsListItem[] {
  const result: TimelineRowsListItem[] = [];
  let run: TimelineRowListItem[] = [];

  const flushRun = () => {
    if (run.length < (foldRoutineSteps ? 2 : MIDDLE_FOLD_MIN_RUN)) {
      result.push(...run);
      run = [];

      return;
    }

    const head = foldRoutineSteps ? [] : run.slice(0, MIDDLE_FOLD_HEAD_COUNT);

    const hidden = foldRoutineSteps
      ? run
      : run.slice(MIDDLE_FOLD_HEAD_COUNT, -MIDDLE_FOLD_TAIL_COUNT);

    const tail = foldRoutineSteps ? [] : run.slice(-MIDDLE_FOLD_TAIL_COUNT);
    const first = run[0]!;
    const firstHidden = hidden[0]!;
    const foldKey = `middle-fold:${first.row.id}:${firstHidden.row.id}`;

    if (expandedFoldKeys.has(foldKey)) {
      result.push(...run);
      run = [];

      return;
    }

    const summary = summarizeMiddleFoldedRows(hidden.map((entry) => entry.row));

    result.push(
      ...head,
      {
        kind: "middle-fold",
        id: foldKey,
        label: foldRoutineSteps
          ? summary.breakdown || `${summary.count} actions`
          : summary.label,
        count: summary.count,
        rhythm: firstHidden.rhythm,
      },
      ...tail,
    );
    run = [];
  };

  for (const item of items) {
    if (
      item.kind === "row" &&
      isMiddleFoldableLedgerRow(item.row, searchExpandedRowIds) &&
      (!foldRoutineSteps ||
        ("status" in item.row &&
          item.row.status === "completed" &&
          item.row.kind !== "system" &&
          !needsLiveDetail(item.row)))
    ) {
      run.push(item);
      continue;
    }

    flushRun();
    result.push(item);
  }

  flushRun();

  return result;
}

function buildTimelineRowsListItems(
  quietAnswerIds: ReadonlySet<string> | null,
  rows: readonly ThreadTimelineViewRow[],
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null,
): TimelineRowsListItem[] {
  const items: TimelineRowsListItem[] = [];

  const dividerIndex = findUnreadDividerIndex(rows, unreadDividerPlacement);

  for (const [index, row] of rows.entries()) {
    const rhythm =
      quietAnswerIds === null
        ? null
        : timelineRowRhythm({
            previous: rows[index - 1],
            quietAnswerIds,
            row,
          });

    let rowRhythm = rhythm;

    if (index === dividerIndex) {
      items.push({
        kind: "unread-divider",
        id: "thread-unread-divider",
        placementKey: unreadDividerPlacementKey(unreadDividerPlacement),
        rhythm,
      });
      rowRhythm = rhythm === null ? null : "within";
    }

    if (!isUpdatePauseRow(row)) {
      items.push({ kind: "row", row, rhythm: rowRhythm });
      continue;
    }

    if (items[items.length - 1]?.kind === "update-pause") continue;

    items.push({
      kind: "update-pause",
      id: row.id,
      resumedAt: findUpdatePauseResumedAt(rows, index),
      rhythm: rowRhythm,
    });
  }

  return items;
}

const SENT_USER_ROW_ENTRANCE_CLASS_NAME =
  "animate-in max-md:fade-in-0 slide-in-from-bottom-1 duration-(--motion-duration-base) ease-out";

function rowArrivalKey(row: ThreadTimelineViewRow): string {
  if (row.kind !== "conversation" || row.role !== "user") return row.id;
  const { submissionId, clientRequestId } = row.turnRequest;

  // INVARIANT: An outbox row has its submission ID before the host assigns a request ID.
  if (submissionId) return `submission:${submissionId}`;

  return clientRequestId === null ? row.id : `request:${clientRequestId}`;
}

type RowArrival = "sent" | "live";

const NO_ROW_ARRIVALS: ReadonlyMap<string, RowArrival> = new Map();

const MAX_TRACKED_ARRIVED_ROWS = 256;

function capSetSize<T>(set: Set<T>, maxSize: number): void {
  while (set.size > maxSize) {
    const oldest = set.values().next().value;

    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function capMapSize<K, V>(map: Map<K, V>, maxSize: number): void {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;

    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function rowUsesScopeActive(
  row: ThreadTimelineViewRow,
  activeLatestBundleId: string | null,
  compactActivityIntents: boolean,
  minimalistLiveActivity: boolean,
): boolean {
  switch (row.kind) {
    case "conversation":
      return false;
    case "bundle-summary":
      return (
        row.status === "pending" ||
        row.liveRole !== undefined ||
        row.liveStep !== undefined ||
        row.id === activeLatestBundleId ||
        (minimalistLiveActivity && isFailedTimelineWork(row))
      );
    case "turn":
      return row.status === "pending";
    case "work":
      return (
        row.status === "pending" ||
        (compactActivityIntents &&
          shouldRenderCompactActivityIntentRows(row)) ||
        (minimalistLiveActivity && isFailedTimelineWork(row))
      );
    case "system":
    case "step-summary":
      return (
        row.status === "pending" ||
        (minimalistLiveActivity && isFailedTimelineWork(row))
      );
  }
}

function useArrivedRowIds(
  rows: readonly ThreadTimelineViewRow[],
  isTopLevel: boolean,
  active: boolean,
): ReadonlyMap<string, RowArrival> {
  const tracker = useRef({
    known: new Set<string>(),
    arrived: NO_ROW_ARRIVALS,
    latestSeq: Number.NEGATIVE_INFINITY,
    active: false,
  });

  const previous = tracker.current;
  // INVARIANT: The final answer can arrive in the same update that ends the turn.
  const live = active || previous.active;

  let arrived = previous.arrived;

  if (isTopLevel || live) {
    const { known, latestSeq } = previous;

    let lastKnownIndex = -1;

    rows.forEach((row, index) => {
      if (known.has(rowArrivalKey(row))) lastKnownIndex = index;
    });

    if (lastKnownIndex >= 0 && lastKnownIndex < rows.length - 1) {
      let next: Map<string, RowArrival> | null = null;

      for (const row of rows.slice(lastKnownIndex + 1)) {
        if (known.has(rowArrivalKey(row))) continue;

        if (row.kind === "system" && row.systemKind === "error") continue;

        const sent = isUserAuthoredConversationRow(row);

        if (!sent && (!live || row.sourceSeqEnd <= latestSeq)) continue;

        if (next === null) next = new Map(previous.arrived);
        next.delete(row.id);
        next.set(row.id, sent ? "sent" : "live");
      }

      if (next !== null) {
        capMapSize(next, MAX_TRACKED_ARRIVED_ROWS);
        arrived = next;
      }
    }
  }

  useLayoutEffect(() => {
    const current = tracker.current;
    const isLive = active || current.active;

    if (!isTopLevel && !isLive) return;

    for (const row of rows) {
      current.known.add(rowArrivalKey(row));
      current.latestSeq = Math.max(current.latestSeq, row.sourceSeqEnd);
    }

    capSetSize(current.known, MAX_TRACKED_ARRIVED_ROWS);
    current.arrived = arrived;
    current.active = active;
  }, [active, arrived, isTopLevel, rows]);

  return arrived;
}

const TimelineRowItemWrapper = memo(function TimelineRowItemWrapper({
  children,
  entering,
  isFirst,
  rail,
  rhythm,
  row,
  spacing,
}: {
  children: ReactNode;
  entering: RowArrival | undefined;
  isFirst: boolean;
  rail: TimelineRowRail;
  rhythm: TimelineRowRhythm | null;
  row: ThreadTimelineViewRow;
  spacing: TimelineRowsListSpacing;
}) {
  const isTopLevel = spacing === "top-level";
  const stepSpacingSteps = stepRailSpacingSteps(rail.step);

  return (
    <div
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind === "conversation" ? row.role : row.kind}
      data-timeline-rail={rail.position ?? undefined}
      data-timeline-step={rail.step?.role}
      className={cn(
        spacing === "nested" &&
          !isFirst &&
          !rail.joinsPrevious &&
          stepSpacingSteps === undefined &&
          "mt-2",
        rail.className,
        entering === "sent" && SENT_USER_ROW_ENTRANCE_CLASS_NAME,
        entering === "live" && REVEALED_CONTENT_MOTION,
        entering === "live" && "ease-out motion-reduce:animate-none",
      )}
      style={
        stepSpacingSteps !== undefined
          ? stepSpacingSteps === 0
            ? undefined
            : { marginTop: `calc(var(--spacing) * ${stepSpacingSteps})` }
          : isTopLevel
            ? timelineRowRhythmStyle(rail.joinsPrevious ? null : rhythm)
            : undefined
      }
    >
      <TimelineStepRailContext.Provider value={rail.step}>
        {children}
      </TimelineStepRailContext.Provider>
    </div>
  );
});

function stepRailSpacingSteps(
  step: TimelineStepRail | null,
): number | undefined {
  if (step === null) return undefined;

  if (step.role === "work") return 0;

  return step.startsRun ? undefined : STEP_HEAD_SPACING_STEPS;
}

function timelineStepLink(
  row: ThreadTimelineViewRow,
  continuesTurn: boolean,
  options?: TimelineGlyphContextOptions,
): TimelineStepLink {
  if (row.kind === "conversation") {
    return row.role === "assistant"
      ? { kind: "head", continuesTurn }
      : { kind: "other" };
  }

  if (!isTimelineRailRow(row)) return { kind: "other" };

  return {
    kind: "work",
    continuesTurn,
    state: timelineRowGlyphState(row, options),
  };
}

function TimelineRowsList({
  compactActivityIntents,
  completion,
  completionMessageId = null,
  hasOlderTimelineRows,
  isLoadingOlderTimelineRows,
  onLoadOlderRows,
  rows,
  scopeActive,
  showAssistantMessageActions,
  spacing,
  className,
  unreadDividerPlacement,
}: TimelineRowsListProps) {
  const { threadId } = useTimelineRendererStaticContext();
  const currentRows = useRef(rows);
  currentRows.current = rows;
  const isTopLevelList = spacing === "top-level";

  const unreadCutoffAt =
    unreadDividerPlacement?.kind === "after-cutoff"
      ? unreadDividerPlacement.cutoffAt
      : null;

  const minimalistLiveActivity = useAtomValue(minimalistLiveActivityAtom);

  const insideActivity = useContext(InsideActivityContext);
  const activity = useContext(ActivityContext);
  const showLive = activity !== undefined;
  const { interruptions } = useTimelineTurnStateContext();
  const minimalist = useMinimalist();

  const displayRows = useMemo(() => {
    if (!isTopLevelList) return rows;

    if (minimalistLiveActivity)
      return minimalistActivityRows(
        rows,
        scopeActive || showLive,
        unreadCutoffAt,
        showLive,
        interruptions,
      );

    if (minimalist) return rows;

    return groupUnattendedTurns(
      foldWarningsIntoFinishedTurns(rows),
      unreadCutoffAt,
    );
  }, [
    minimalistLiveActivity,
    minimalist,
    showLive,
    interruptions,
    scopeActive,
    isTopLevelList,
    rows,
    unreadCutoffAt,
  ]);

  const searchExpandedRowIds = useTimelineSearchExpansionRowIds(displayRows);
  const stableSearchExpandedRowIds = useStableReadonlySet(searchExpandedRowIds);

  const isInitialRevealPending = useScrollToSearchedMessage(rows, threadId, {
    hasOlderRows: hasOlderTimelineRows,
    isLoadingOlderRows: isLoadingOlderTimelineRows,
    onLoadOlderRows,
    reportsMissingTarget: spacing === "top-level",
  });

  const activeLatestBundleId = useMemo(
    () => findActiveLatestBundleId(rows),
    [rows],
  );

  const receiptedAnswerIds = useMemo(
    () =>
      isTopLevelList ? findReceiptedAnswerIds(displayRows) : EMPTY_ROW_ID_SET,
    [isTopLevelList, displayRows],
  );

  const stableReceiptedAnswerIds = useStableReadonlySet(receiptedAnswerIds);

  const arrivedRows = useArrivedRowIds(
    displayRows,
    isTopLevelList,
    scopeActive,
  );

  const foldRoutineSteps = !useInterfaceOption("stepGroups");

  const [expandedFoldKeys, setExpandedFoldKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const toggleMiddleFold = useCallback((foldKey: string) => {
    setExpandedFoldKeys((current) => {
      const next = new Set(current);

      if (!next.delete(foldKey)) {
        next.add(foldKey);
      }

      return next;
    });
  }, []);

  const items = useMemo(() => {
    const base = buildTimelineRowsListItems(
      isTopLevelList
        ? showAssistantMessageActions
          ? stableReceiptedAnswerIds
          : EMPTY_ROW_ID_SET
        : null,
      displayRows,
      unreadDividerPlacement,
    );

    return spacing === "bundle" ||
      insideActivity ||
      (minimalistLiveActivity && isTopLevelList)
      ? base
      : applyMiddleFoldToItems(
          base,
          expandedFoldKeys,
          stableSearchExpandedRowIds,
          foldRoutineSteps,
        );
  }, [
    insideActivity,
    minimalistLiveActivity,
    foldRoutineSteps,
    displayRows,
    expandedFoldKeys,
    isTopLevelList,
    showAssistantMessageActions,
    spacing,
    stableReceiptedAnswerIds,
    stableSearchExpandedRowIds,
    unreadDividerPlacement,
  ]);

  const hasLiveProgressTail = useContext(TimelineLiveProgressTailContext);
  const prevRailsRef = useRef<Map<string, TimelineRowRail>>(new Map());

  const rails = useMemo((): TimelineRowRail[] => {
    const continuesTurn = (rhythm: TimelineRowRhythm | null): boolean =>
      rhythm === null || rhythm === "within";

    const glyphOptions = { scopeActive, hasLiveProgressTail };

    const steps =
      spacing === "bundle"
        ? items.map(() => null)
        : timelineStepRails(
            items.map((item) =>
              item.kind === "row"
                ? timelineStepLink(
                    item.row,
                    continuesTurn(item.rhythm),
                    glyphOptions,
                  )
                : { kind: "other" },
            ),
          );

    const positions = timelineRailPositions(
      items.map((item, index) =>
        item.kind === "row"
          ? {
              eligible: steps[index] === null && isTimelineRailRow(item.row),
              continuesTurn: continuesTurn(item.rhythm),
            }
          : { eligible: false, continuesTurn: false },
      ),
    );

    const prevRails = prevRailsRef.current;
    const nextRailsMap = new Map<string, TimelineRowRail>();

    const result = items.map((item, index) => {
      const itemKey = item.kind === "row" ? item.row.id : item.id;
      const prev = prevRails.get(itemKey);
      const step = steps[index] ?? null;

      if (step !== null) {
        const className = timelineStepRailClassName(step);

        const sameStep =
          prev !== undefined &&
          prev.step !== null &&
          (prev.step === step ||
            (prev.step.role === "head" && step.role === "head"
              ? prev.step.line === step.line &&
                prev.step.startsRun === step.startsRun &&
                prev.step.hasWork === step.hasWork &&
                prev.step.state === step.state
              : prev.step.role === "work" &&
                step.role === "work" &&
                prev.step.line === step.line &&
                prev.step.followsHead === step.followsHead));

        if (
          prev !== undefined &&
          prev.position === null &&
          !prev.joinsPrevious &&
          prev.className === className &&
          sameStep
        ) {
          nextRailsMap.set(itemKey, prev);

          return prev;
        }

        const next: TimelineRowRail = {
          position: null,
          joinsPrevious: false,
          className,
          step,
        };

        nextRailsMap.set(itemKey, next);

        return next;
      }

      const position = positions[index] ?? null;

      if (position === null || item.kind !== "row") {
        nextRailsMap.set(itemKey, NO_RAIL);

        return NO_RAIL;
      }

      const joinsPrevious = position === "middle" || position === "last";

      const className = timelineRailClassName({
        position,
        end: rendersCompactActivityIntents(
          compactActivityIntents,
          item.row,
          scopeActive,
        )
          ? "last-line"
          : "first-line",
      });

      if (
        prev !== undefined &&
        prev.position === position &&
        prev.joinsPrevious === joinsPrevious &&
        prev.className === className &&
        prev.step === null
      ) {
        nextRailsMap.set(itemKey, prev);

        return prev;
      }

      const next: TimelineRowRail = {
        position,
        joinsPrevious,
        className,
        step: null,
      };

      nextRailsMap.set(itemKey, next);

      return next;
    });

    prevRailsRef.current = nextRailsMap;

    return result;
  }, [
    compactActivityIntents,
    hasLiveProgressTail,
    items,
    scopeActive,
    spacing,
  ]);

  const listRef = useRef<HTMLDivElement>(null);

  const bottomAnchor = useBottomAnchoredScrollActions();

  const searchLocation = useSearchMessageLocation();

  const initialWindow = useInitialTimelineWindow({
    listRef,
    count: items.length,
    restoreInTail:
      Boolean(bottomAnchor?.initialRestoreRowId) &&
      items
        .slice(-INITIAL_TIMELINE_ROWS)
        .some(
          (item) =>
            item.kind === "row" &&
            item.row.id === bottomAnchor?.initialRestoreRowId,
        ),
    enabled:
      isTopLevelList &&
      searchLocation.target === null &&
      (typeof window === "undefined" || window.location.hash.length === 0) &&
      stableSearchExpandedRowIds.size === 0,
  });

  const windowEnabled =
    initialWindow.start === 0 && isTopLevelList && items.length >= 24;

  const observedHeights = useHistoryRowWindow(listRef, windowEnabled);

  const leadItem = items[initialWindow.start];

  const leadKey =
    leadItem === undefined
      ? null
      : leadItem.kind === "row"
        ? leadItem.row.id
        : leadItem.id;

  const prevLeadKeyRef = useRef<string | null>(null);
  const prevObservedHeightsRef = useRef(observedHeights);

  useLayoutEffect(() => {
    if (!isTopLevelList) return;

    const prevLeadKey = prevLeadKeyRef.current;
    const prevObservedHeights = prevObservedHeightsRef.current;
    prevLeadKeyRef.current = leadKey;
    prevObservedHeightsRef.current = observedHeights;

    if (!bottomAnchor) return;

    const leadChanged =
      prevLeadKey !== null && leadKey !== null && prevLeadKey !== leadKey;

    const heightsChanged = prevObservedHeights !== observedHeights;

    if (leadChanged || heightsChanged) {
      syncBottomAnchoredLayout(bottomAnchor);
    }
  }, [bottomAnchor, isTopLevelList, leadKey, observedHeights]);

  const listItems = items.slice(initialWindow.start).map((item, offset) => {
    const index = offset + initialWindow.start;

    const height =
      observedHeights &&
      item.kind === "row" &&
      !stableSearchExpandedRowIds.has(item.row.id)
        ? historyRowSpacerHeight(item.row.id, index, observedHeights)
        : null;

    return item.kind === "unread-divider" ? (
      <div key={item.id} style={timelineRowRhythmStyle(item.rhythm)}>
        <TimelineUnreadDivider placementKey={item.placementKey} />
      </div>
    ) : item.kind === "update-pause" ? (
      <div key={item.id} style={timelineRowRhythmStyle(item.rhythm)}>
        <TimelineUpdatePauseDivider resumedAt={item.resumedAt} />
      </div>
    ) : item.kind === "middle-fold" ? (
      <div key={item.id} style={timelineRowRhythmStyle(item.rhythm)}>
        <button
          type="button"
          data-testid="timeline-middle-fold"
          onClick={() => toggleMiddleFold(item.id)}
          className="flex min-h-6 w-full items-center gap-3 px-0 text-left text-xs text-timeline-meta hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className="flex h-4 w-5 shrink-0 items-center justify-center"
          >
            <span className="text-[11px] leading-none">…</span>
          </span>
          <span className="min-w-0 truncate">{item.label}</span>
        </button>
      </div>
    ) : (
      <TimelineRowItemWrapper
        key={item.row.id}
        entering={arrivedRows.get(item.row.id)}
        isFirst={index === 0}
        rail={rails[index] ?? NO_RAIL}
        rhythm={item.rhythm}
        row={item.row}
        spacing={spacing}
      >
        {height !== null ? (
          <div aria-hidden="true" data-history-spacer="" style={{ height }} />
        ) : isTopLevelList ? (
          <TimelineImagePriorityContext.Provider
            value={index >= items.length - 6 ? "eager" : "lazy"}
          >
            <MemoizedTimelineRowView
              activeLatestBundleId={activeLatestBundleId}
              completion={
                item.row.id === completionMessageId ? completion : undefined
              }
              row={item.row}
              scopeActive={
                scopeActive &&
                rowUsesScopeActive(
                  item.row,
                  activeLatestBundleId,
                  compactActivityIntents,
                  minimalistLiveActivity,
                )
              }
              showAssistantMessageActions={showAssistantMessageActions}
              spacing={spacing}
              compactActivityIntents={compactActivityIntents}
            />
          </TimelineImagePriorityContext.Provider>
        ) : (
          <MemoizedTimelineRowView
            activeLatestBundleId={activeLatestBundleId}
            completion={
              item.row.id === completionMessageId ? completion : undefined
            }
            row={item.row}
            scopeActive={
              scopeActive &&
              rowUsesScopeActive(
                item.row,
                activeLatestBundleId,
                compactActivityIntents,
                minimalistLiveActivity,
              )
            }
            showAssistantMessageActions={showAssistantMessageActions}
            spacing={spacing}
            compactActivityIntents={compactActivityIntents}
          />
        )}
      </TimelineRowItemWrapper>
    );
  });

  const {
    measureRef: messageColumnWidthSourceRef,
    source: messageColumnWidthSource,
  } = useMeasuredWidthSource({ enabled: isTopLevelList });

  const attachList = useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node;
      messageColumnWidthSourceRef(node);
    },
    [messageColumnWidthSourceRef],
  );

  return (
    <TimelineSearchExpansionContext.Provider value={stableSearchExpandedRowIds}>
      <MessageColumnWidthContext.Provider
        value={isTopLevelList ? messageColumnWidthSource : null}
      >
        <div
          ref={isTopLevelList ? attachList : undefined}
          className={cn(
            "flex min-w-0 flex-col gap-0 [&_button:not(:disabled)]:cursor-pointer",

            initialWindow.start > 0 && "mt-auto",
            className,
          )}
          data-timeline-row-list={spacing}
          data-initial-history-pending={
            initialWindow.start > 0 ? "" : undefined
          }
          style={isInitialRevealPending ? { visibility: "hidden" } : undefined}
          aria-busy={isInitialRevealPending || undefined}
        >
          {initialWindow.start > 0 ? (
            <button
              type="button"
              className="mx-auto mb-3 text-xs text-muted-foreground"
              onClick={initialWindow.revealAll}
            >
              Show earlier messages
            </button>
          ) : null}
          {isTopLevelList ? (
            <ReceiptedAnswerIdsContext.Provider
              value={stableReceiptedAnswerIds}
            >
              {listItems}
            </ReceiptedAnswerIdsContext.Provider>
          ) : (
            listItems
          )}
        </div>
      </MessageColumnWidthContext.Provider>
    </TimelineSearchExpansionContext.Provider>
  );
}

function ThreadTimelineRowsComponent(props: ThreadTimelineRowsProps) {
  const ownerKey = props.threadId ?? props.timelineRows[0]?.threadId ?? "";
  const hasRows = props.timelineRows.length > 0;

  useEffect(() => {
    if (hasRows) markStartupChatRendered();
  }, [hasRows]);

  return (
    <TimelineImageGallery key={ownerKey}>
      <SearchMessageLocationProvider threadId={props.threadId}>
        <MessageReferences projectId={props.projectId}>
          <ThreadTimelineRowsForTimelineView {...props} />
        </MessageReferences>
      </SearchMessageLocationProvider>
    </TimelineImageGallery>
  );
}

function ThreadTimelineRowsForTimelineView(props: ThreadTimelineRowsProps) {
  const getViewRows = useTimelineViewRowsCache();

  const { target } = useSearchMessageLocation();
  const groupDelegations = props.parallelTasks !== undefined && target === null;

  const { rows, native } = useMemo(() => {
    const source = hideBannerPendingTimelineRows(
      props.timelineRows,
      props.displayedPendingInteractions,
    );

    if (!groupDelegations || !props.threadId)
      return { rows: getViewRows(source), native: [] };
    const split = splitDelegations(source, props.threadId);

    return {
      rows: getViewRows(split.rows),
      native: split.delegations.map((row): TimelineViewDelegationWorkRow => ({
        ...row,
        childRows:
          row.childRows === null
            ? null
            : getViewRows(row.childRows, {
                closedScope: row.status !== "pending",
              }),
      })),
    };
  }, [
    getViewRows,
    props.timelineRows,
    props.displayedPendingInteractions,
    props.threadId,
    groupDelegations,
  ]);

  const scopeActive =
    props.threadRuntimeDisplayStatus !== undefined &&
    isRunningThreadRuntimeDisplayStatus(props.threadRuntimeDisplayStatus);

  const maintenanceRunOutcomes = useMemo(
    () => collectMaintenanceRunOutcomes(props.timelineRows, scopeActive),
    [props.timelineRows, scopeActive],
  );

  const streamingAssistantMessageId = useMemo(
    () => (scopeActive ? findStreamingAssistantMessageId(rows) : null),
    [rows, scopeActive],
  );

  const computedAutoExpansionRowIds = useMemo(
    () => collectLiveTimelineExpansionRowIds({ rows, scopeActive }),
    [rows, scopeActive],
  );

  const liveAutoExpandedRowIds = useStableReadonlySet(
    computedAutoExpansionRowIds,
  );

  const initialAutoExpandedRowIds = useStableReadonlySet(
    props.initialExpanded ?? EMPTY_ROW_ID_SET,
  );

  const projectId = props.projectId;

  const messageDirectiveSlots = useSyncExternalStore(
    subscribePluginSlots,
    () => getPluginSlotSnapshot().messageDirectives,
    () => EMPTY_PLUGIN_SLOT_SNAPSHOT.messageDirectives,
  );

  const codeFenceRendererSlots = useSyncExternalStore(
    subscribePluginSlots,
    () => getPluginSlotSnapshot().codeFenceRenderers,
    () => EMPTY_PLUGIN_SLOT_SNAPSHOT.codeFenceRenderers,
  );

  const messageActionSlots = useSyncExternalStore(
    subscribePluginSlots,
    () => getPluginSlotSnapshot().messageActions,
    () => EMPTY_PLUGIN_SLOT_SNAPSHOT.messageActions,
  );

  const messageDirectiveRegistry = useMemo(
    () => buildMessageDirectiveRegistry(messageDirectiveSlots),
    [messageDirectiveSlots],
  );

  const codeFenceRendererRegistry = useMemo(
    () => buildCodeFenceRendererRegistry(codeFenceRendererSlots),
    [codeFenceRendererSlots],
  );

  const onSelectionAddToChat = props.onSelectionAddToChat;
  const timelineThreadId = props.threadId;

  const hasPluginSelectionActions =
    timelineThreadId !== undefined &&
    props.includePluginMessageActions !== false &&
    !props.readOnly &&
    messageActionSlots.length > 0;

  const hasSelectionActions =
    onSelectionAddToChat !== undefined || hasPluginSelectionActions;

  const [activeSelection, setActiveSelection] = useState<{
    rowId: string;
    selection: MessageProseSelection;
    message: ThreadChatMessageReference;
  } | null>(null);

  const reportProseSelection = useMemo<
    | ((
        rowId: string,
        selection: MessageProseSelection | null,
        message: ThreadChatMessageReference,
      ) => void)
    | undefined
  >(
    () =>
      hasSelectionActions
        ? (rowId, selection, message) => {
            setActiveSelection((current) => {
              if (selection !== null) {
                return { rowId, selection, message };
              }

              return current?.rowId === rowId ? null : current;
            });
          }
        : undefined,
    [hasSelectionActions],
  );

  const dismissSelection = useCallback(() => {
    setActiveSelection(null);
  }, []);

  const handleSelectionAddToChat = useCallback<ThreadTimelineAddToChatHandler>(
    (...args) => {
      onSelectionAddToChat?.(...args);
      setActiveSelection(null);
    },
    [onSelectionAddToChat],
  );

  const selectionAddToChatHandler =
    onSelectionAddToChat === undefined ? undefined : handleSelectionAddToChat;

  const onOpenPluginPanel = props.onOpenPluginPanel;
  const composerHost = usePluginComposerHost();

  const selectionPluginActions = useMemo<
    readonly ThreadTimelinePluginMessageAction[]
  >(() => {
    if (activeSelection === null) {
      return [];
    }

    return (
      buildRowPluginMessageActions(
        props.includePluginMessageActions === false || props.readOnly
          ? EMPTY_PLUGIN_SLOT_SNAPSHOT.messageActions
          : messageActionSlots,
        timelineThreadId,
        activeSelection.message,
        onOpenPluginPanel,
        composerHost,
        activeSelection.selection.text,
      ) ?? []
    );
  }, [
    activeSelection,
    composerHost,
    messageActionSlots,
    props.includePluginMessageActions,
    props.readOnly,
    onOpenPluginPanel,
    timelineThreadId,
  ]);

  const completionMessageId = useMemo(
    () =>
      props.completion === undefined || scopeActive
        ? null
        : selectCompletionMessageId(props.timelineRows, props.completion),
    [props.completion, props.timelineRows, scopeActive],
  );

  const cachedNativeQuestions = useCachedThreadNativeQuestions(props.threadId);

  const resolvedNativeQuestions =
    props.nativeQuestions ?? cachedNativeQuestions;

  const absorbedProseIds = useCollapsedProseDecisionIds(props.threadId);

  const previousCollapsedDecisionProseRef = useRef<
    ReadonlyMap<string, CollapsedDecisionProseReason> | undefined
  >(undefined);

  const collapsedDecisionProse = useMemo(() => {
    const next = selectCollapsedDecisionProseIds({
      rows: props.timelineRows,
      pendingInteractions: props.displayedPendingInteractions,
      nativeQuestions: resolvedNativeQuestions,
      absorbedProseIds,
    });

    const previous = previousCollapsedDecisionProseRef.current;

    if (previous !== undefined && previous.size === next.size) {
      let identical = true;

      for (const [id, reason] of next) {
        if (previous.get(id) !== reason) {
          identical = false;
          break;
        }
      }

      if (identical) return previous;
    }

    previousCollapsedDecisionProseRef.current = next;

    return next;
  }, [
    absorbedProseIds,
    props.displayedPendingInteractions,
    props.timelineRows,
    resolvedNativeQuestions,
  ]);

  const staticContextValue = useMemo<TimelineRendererStaticContextValue>(
    () => ({
      canSpawnChild: !props.readOnly && (props.canSpawnChild ?? false),
      getViewRows,
      onForkMessage: props.readOnly ? undefined : props.onForkMessage,
      onEditMessage: props.readOnly ? undefined : props.onEditMessage,
      inlineMessageEditor: props.readOnly
        ? undefined
        : props.inlineMessageEditor,
      onMessageAddToChat: props.onMessageAddToChat,
      onSelectionAddToChat: selectionAddToChatHandler,
      pluginMessageActions:
        timelineThreadId === undefined ||
        props.readOnly ||
        props.includePluginMessageActions === false
          ? EMPTY_PLUGIN_SLOT_SNAPSHOT.messageActions
          : messageActionSlots,
      consumerMessageActions: props.readOnly
        ? EMPTY_CONSUMER_MESSAGE_ACTIONS
        : (props.consumerMessageActions ?? EMPTY_CONSUMER_MESSAGE_ACTIONS),
      reportProseSelection,
      onOpenLink: props.onOpenLink,
      onOpenLocalFileLink: props.onOpenLocalFileLink,
      onOpenPluginPanel: props.onOpenPluginPanel,
      onTitleAction: props.onTitleAction,
      projectId,
      resolveImageViewSrc: props.resolveImageViewSrc,
      resolveMentionLink: props.resolveMentionLink,
      resolveUserAttachmentImageSrc: props.resolveUserAttachmentImageSrc,
      threadId: props.threadId,
      workspaceRootPath: props.workspaceRootPath,
    }),
    [
      props.canSpawnChild,
      props.readOnly,
      getViewRows,
      props.onForkMessage,
      props.onEditMessage,
      props.inlineMessageEditor,
      props.onMessageAddToChat,
      selectionAddToChatHandler,
      messageActionSlots,
      props.includePluginMessageActions,
      props.consumerMessageActions,
      reportProseSelection,
      timelineThreadId,
      props.onOpenLink,
      props.onOpenLocalFileLink,
      props.onOpenPluginPanel,
      props.onTitleAction,
      projectId,
      props.resolveImageViewSrc,
      props.resolveMentionLink,
      props.resolveUserAttachmentImageSrc,
      props.threadId,
      props.workspaceRootPath,
    ],
  );

  const recoveryRows = props.recoverySourceRows ?? props.timelineRows;

  const latestReply = useMemo(
    () => latestSuccessfulReply(recoveryRows, scopeActive),
    [recoveryRows, scopeActive],
  );

  const interruptions = useMemo(
    () => interruptionHistory(recoveryRows, scopeActive),
    [recoveryRows, scopeActive],
  );

  const turnStateContextValue = useMemo<TimelineTurnStateContextValue>(
    () => ({
      latestReply,
      interruptions,
      initialAutoExpandedRowIds,
      liveAutoExpandedRowIds,
    }),
    [
      initialAutoExpandedRowIds,
      liveAutoExpandedRowIds,
      latestReply,
      interruptions,
    ],
  );

  return (
    <CodeFenceRendererRegistryProvider registry={codeFenceRendererRegistry}>
      <ActivityContext.Provider value={props.liveActivity}>
        <MessageDirectiveRegistryProvider registry={messageDirectiveRegistry}>
          <TimelineRendererStaticContext.Provider value={staticContextValue}>
            <ActiveAssistantTurnIdContext.Provider
              value={
                scopeActive ? (rows[rows.length - 1]?.turnId ?? null) : null
              }
            >
              <StreamingAssistantMessageIdContext.Provider
                value={streamingAssistantMessageId}
              >
                <TimelineTurnStateContext.Provider
                  value={turnStateContextValue}
                >
                  <MarkdownTablesContainedContext.Provider value>
                    <CollapsedDecisionProseContext.Provider
                      value={collapsedDecisionProse}
                    >
                      <MaintenanceRunOutcomesContext.Provider
                        value={maintenanceRunOutcomes}
                      >
                        <TimelineLiveProgressTailContext.Provider
                          value={props.hasLiveProgressTail ?? false}
                        >
                          <TimelineRowsList
                            completion={props.completion}
                            completionMessageId={completionMessageId}
                            hasPagedHistory={props.hasPagedHistory}
                            hasOlderTimelineRows={props.hasOlderTimelineRows}
                            isLoadingOlderTimelineRows={
                              props.isLoadingOlderTimelineRows
                            }
                            onLoadOlderRows={props.onLoadOlderRows}
                            rows={rows}
                            scopeActive={scopeActive}
                            showAssistantMessageActions={!props.readOnly}
                            compactActivityIntents={false}
                            spacing="top-level"
                            unreadDividerPlacement={
                              props.unreadDividerPlacement ?? null
                            }
                          />
                          {props.parallelTasks ? (
                            <ParallelTasks
                              managed={
                                props.readOnly
                                  ? { ...props.parallelTasks, writable: false }
                                  : props.parallelTasks
                              }
                              native={native}
                              onOpenLink={props.onOpenLink}
                              renderNative={(row) => (
                                <DelegationRowBody key={row.id} row={row} />
                              )}
                            />
                          ) : null}
                        </TimelineLiveProgressTailContext.Provider>
                      </MaintenanceRunOutcomesContext.Provider>
                    </CollapsedDecisionProseContext.Provider>
                  </MarkdownTablesContainedContext.Provider>
                  {hasSelectionActions ? (
                    <TimelineSelectionMenu
                      selection={activeSelection?.selection ?? null}
                      onAddToChat={selectionAddToChatHandler}
                      pluginActions={selectionPluginActions}
                      onDismiss={dismissSelection}
                    />
                  ) : null}
                </TimelineTurnStateContext.Provider>
              </StreamingAssistantMessageIdContext.Provider>
            </ActiveAssistantTurnIdContext.Provider>
          </TimelineRendererStaticContext.Provider>
        </MessageDirectiveRegistryProvider>
      </ActivityContext.Provider>
    </CodeFenceRendererRegistryProvider>
  );
}

export const ThreadTimelineRows = memo(ThreadTimelineRowsComponent);

ThreadTimelineRows.displayName = "ThreadTimelineRows";
