import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  capturePendingVoiceTranscriptions,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type CapturedVoiceTranscriptions,
} from "@/lib/voice-transcription-store";
import { Button } from "@omnyo/shared-ui/button";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import {
  MobileNeedsYouRow,
  useMobileNeedsYouPresentation,
} from "@/components/thread/mobile-needs-you";
import { nativeQuestionSetKey } from "@/components/thread/user-questions/native-question-answering";
import { MobilePendingInteractionProvider } from "@/components/thread/pending-interactions/MobilePendingInteraction";
import { useMobileArchiveReadinessRow } from "@/components/promptbox/banner/MobileArchiveReadinessRow";
import { stageTimelineFollowUp } from "@/lib/send-outbox/stage-timeline-follow-up";
import {
  outboxEntryPlacement,
  queuedMessageShowsInChat,
} from "@/lib/send-outbox/timeline-submissions";
import {
  readTurnStartSubmissions,
  subscribeTurnStartSubmissions,
} from "@/lib/send-outbox/turn-start-submissions";
import { usePendingQueueFollowUps } from "@/hooks/usePendingQueueFollowUps";
import { useLiveThreadSpeed } from "@/hooks/useLiveThreadSpeed";
import {
  ThreadInboxReason,
  useThreadInboxReasonData,
} from "@/components/thread/ThreadInboxReason";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import { runComposerDraftSubmission } from "@/lib/run-composer-draft-submission";
import {
  uploadedAttachmentSource,
  type CapturedAttachmentUploads,
} from "@/components/promptbox/usePendingAttachmentUploads";
import {
  useWaitingToSendEntries,
  WaitingToSendCard,
} from "@/components/promptbox/banner/WaitingToSendCard";
import type { ComposerSendSlot } from "@/lib/composer-send-queue";
import { useQueryClient } from "@tanstack/react-query";
import {
  isRecentPendingChatHandoff,
  pendingChatHandoffComposerHeight,
  takePendingChatHandoff,
} from "@/lib/pending-chat-creations";
import { finishTypeAhead } from "@/lib/typed-ahead";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { projectQueuedMessagesForUpdate } from "@/lib/queued-message-wait";
import { withoutQueuedMessages } from "@/lib/compaction-queued-messages";
import { useQueuedMessagesAwaitingCompaction } from "@/components/thread/timeline/CompactionQueuedMessages";
import { useQueuedMessagesExpanded } from "@/components/promptbox/banner/queued-messages-expanded";
import { launchPendingChat } from "@/views/launch-pending-chat";
import type { MachineRemovalStatus } from "@/lib/machine-removal-display";
import { ThreadMachineStatus } from "@/components/promptbox/banner/ThreadMachineStatus";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import {
  getFollowUpPromptPlaceholder,
  getCompactFollowUpPromptPlaceholder,
} from "@/components/promptbox/follow-up-placeholder";
import { reconcileServiceTier } from "@omnyo/domain";
import type {
  PermissionMode,
  ServiceTier,
  PendingInteraction,
  PromptInput,
  ThreadQueuedMessage,
  ThreadTimelineActivePromptMode,
  ThreadTimelineModelFallback,
  ThreadTimelinePendingTodos,
  ThreadWithRuntime,
  ThreadWorkSummary,
} from "@omnyo/domain";
import type {
  ProviderCommand,
  ThreadTimelineSessionOption,
  SendMessageRequest,
  ThreadTimelineResponse,
  TimelineWorkflowWorkRow,
} from "@omnyo/server-contract";
import type {
  ExperimentalComposerSelection,
  ExperimentalComposerSubmitOptions,
} from "@omnyo/plugin-sdk";
import type { ChildThreadPendingAttention } from "@/hooks/queries/child-thread-pending-interactions";
import {
  readExecutionSelection,
  applyComposerExecutionSelection,
  useCommittedComposerState,
  useQueuedComposerSelection,
  type CommittedExecutionSelectionState,
} from "@/components/promptbox/composer-selection-settle";
import { AutomationApprovals } from "@/components/approvals/AutomationApprovals";
import { ThreadPendingInteractionBanners } from "@/components/thread/pending-interactions/ThreadPendingInteractionBanner";
import { blocksTurn } from "@/components/thread/pending-interactions/interaction-request";
import { NativeThreadAttention } from "@/components/thread/user-questions/NativeThreadAttention";
import {
  expandDecisionRequest,
  useDecisionRequestHasError,
  useDecisionViewPresentation,
} from "@/components/thread/decision-view/decision-view-store";
import { DecisionMinimizedBar } from "@/components/thread/decision-view/DecisionMinimizedBar";
import { useReadOnlyViewerPermission } from "@/components/thread/decision-view/use-read-only-viewer-permission";
import {
  proseAskDecisionKey,
  useThreadDecisionSummary,
} from "@/components/thread/decision-view/useThreadDecisionRequest";
import { useThreadAttention } from "@/hooks/queries/thread-attention";
import {
  type PluginComposerHost,
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  usePublishPluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  ThreadPromptContextBanner,
  type ThreadPromptContextBannerExpandedSection,
  type ThreadPromptParentThreadSection,
} from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { ThreadMachineAccess } from "@/components/machines/MachineAccessRequestCard";
import { ThreadContinueControl } from "@/components/thread/ThreadContinueControl";
import { ExecutionControls } from "@/components/promptbox/ExecutionControls";
import { ThreadTodoCard } from "@/components/promptbox/banner/ThreadTodoCard";
import { ThreadPromptModeCard } from "@/components/promptbox/banner/ThreadPromptModeCard";
import { ThreadWorkflowStack } from "@/components/promptbox/banner/ThreadWorkflowStack";
import { ThreadCompanionInlineSlot } from "@/components/thread-companion/ThreadCompanions";
import { ThreadBackgroundCommandsCard } from "@/components/promptbox/banner/ThreadBackgroundCommandsCard";
import { ThreadModelFallbackCard } from "@/components/promptbox/banner/ThreadModelFallbackCard";
import { InlineMessageEditorFrame } from "@/components/promptbox/InlineMessageEditorFrame";
import type { ModelPickerSelection } from "@/components/pickers/model-picker-selection";
import {
  sessionOptionViewSelections,
  SessionOptionsMenu,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import {
  buildExecutionControlsProps,
  usePlacedSessionOptions,
} from "@/components/promptbox/composer-execution-controls";
import { useThreadSessionOptionChoices } from "./useThreadSessionOptionChoices";
import {
  LazyQueuedMessagesList,
  QueuedMessagesPendingCard,
} from "@/components/promptbox/banner/LazyQueuedMessagesList";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import { useLatestRef } from "@/hooks/useLatestRef";
import type { ClaudeProfileSelection } from "@/hooks/useClaudeAccounts";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import {
  buildInlineDraftComposer,
  inlineMessageExecutionControls,
  useDraftAttachmentUploads,
  useComposerTypeahead,
  useFollowUpComposerController,
  useFollowUpInlineQueuedEditor,
  useQueuedMessageActions,
  type InlineMessageExecutionPatch,
} from "@/components/thread/embedded-chat";
import {
  useCreateThread,
  useCreateThreadQueuedMessage,
  useCancelThreadPlan,
  useStopThread,
} from "@/hooks/mutations/thread-runtime-mutations";
import {
  useRestoreThreadEnvironment,
  useUnarchiveThread,
} from "@/hooks/mutations/thread-state-mutations";
import {
  orderPendingInteractions,
  useThreadQueuedMessages,
  useThreadPromptHistory,
} from "@/hooks/queries/thread-queries";
import { useThreadDefaultExecutionOptions } from "@/hooks/queries/thread-default-execution-options-query";
import { usePredictedSendWait } from "@/hooks/usePredictedSendWait";
import {
  getMutationErrorMessage,
  showMutationErrorToast,
} from "@/lib/mutation-errors";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import { getThreadRoutePath } from "@/lib/route-paths";
import { ContinueInOwnChatBar } from "@/components/sharing/ContinueInOwnChatBar";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import {
  buildThreadHandoffCreateRequest,
  buildThreadHandoffFollowUpDraft,
  stripThreadHandoffPrefix,
  type ThreadHandoffCreateSeed,
} from "@omnyo/client-core";
import {
  emptyPromptDraftState,
  promptDraftToInput,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@omnyo/client-core";
import { isPromptDraftInputEmpty } from "@/hooks/usePromptDraftStorage";
import {
  FollowUpPromptBox,
  type FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import {
  LiveDraftFollowUpPromptBox,
  type LiveDraftFollowUpComposerProps,
} from "@/components/promptbox/LiveDraftFollowUpPromptBox";
import {
  MobileTwoTapArchiveButton,
  ThreadWorkErrorRegistrar,
  useRegisterComposerError,
} from "@/components/promptbox/chrome";
import type { HostConnectionNotice } from "@/components/thread/timeline/ThreadTimelineSurface";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  ChildThreadBannerContext,
  useComposerChildThreads,
  type ComposerChildThread,
} from "@/components/promptbox/child-thread-activity";
import type { ComposerWorkingState } from "@/components/promptbox/composer-activity";
import type { SendMessageMutationLike } from "./threadDetailMutationTypes";
import {
  expectedPluginWait,
  type ExpectedPluginWait,
} from "@/lib/expected-plugin-wait";
import { useTimeHasPassed } from "@/hooks/useTimeHasPassed";
import { useAutoCompactionOffer } from "./useAutoCompactionOffer";
import {
  buildAutoFollowUpRequest,
  buildCreateQueuedFollowUpRequest,
  buildFollowUpSubmitMode,
  buildFollowUpShortcutRequest,
  canCompactBeforeSend,
  canSubmitFollowUpShortcut,
  resolveDefaultExecutionOptionsState,
  shouldQueueFollowUpMessage,
  type FollowUpExecutionSelection,
} from "@omnyo/client-core";

const ignoreToastedCreateThreadError = () => {};

export type SentMessageEditExecutionOverrides = InlineMessageExecutionPatch;

export interface ThreadDetailSentMessageEdit {
  draft: PromptDraftState;
  execution?: SentMessageEditExecutionOverrides;
  hostElement: HTMLDivElement | null;
  isSubmitting: boolean;
  operationId: string;
  onCancel: () => void;
  onSubmit: (target: {
    execution: FollowUpExecutionSelection;
    input: PromptInput[];
  }) => void;
  updateDraft: (
    update: (current: PromptDraftState) => PromptDraftState,
  ) => void;
  updateExecution?: (
    update: (
      current: SentMessageEditExecutionOverrides,
    ) => SentMessageEditExecutionOverrides,
  ) => void;
}

const THREAD_DETAIL_COMPOSER_TEXTAREA_ID = "thread-detail-follow-up-composer";

const NO_SESSION_OPTION_SELECTIONS: SessionOptionChoices = {};

const EMPTY_QUEUED_MESSAGES: readonly ThreadQueuedMessage[] = [];

function HostConnectionErrorRegistrar({
  notice,
}: {
  notice: HostConnectionNotice | null;
}) {
  useRegisterComposerError(
    notice === null
      ? null
      : {
          id: "host-offline",
          priority: 20,
          tone: "error",
          heading: notice.label,
          version: notice.label,
          renderPrimary: () => (
            <div
              role="alert"
              data-host-connection-notice=""
              className="flex items-center gap-1.5 text-xs text-destructive-text"
            >
              <Icon
                name="AlertCircle"
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 font-medium">{notice.label}</span>
            </div>
          ),
          renderCompactRow: () => (
            <div
              role="alert"
              data-host-connection-notice=""
              className="flex items-center gap-1.5 text-xs text-destructive-text"
            >
              <Icon
                name="AlertCircle"
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">{notice.label}</span>
            </div>
          ),
        },
  );

  return null;
}

export interface ThreadDetailPromptAreaProps {
  ownerRecovery?: ReactNode;
  goalBanner?: ReactNode;
  activeBackgroundAgentCount: number;
  canRestoreEnvironment: boolean;
  contextWindowUsage?: ThreadTimelineResponse["contextWindowUsage"];
  environmentGoneStatus: "destroyed" | MachineRemovalStatus | null;
  environmentHostId?: string;
  pendingInteractions: readonly PendingInteraction[];
  queuedMessageCount: number;
  projectId: string;
  resolveMentionLink: PromptMentionLinkResolver;
  pendingTodos: ThreadTimelinePendingTodos | null;
  activePromptMode: ThreadTimelineActivePromptMode | null;
  providerCommands: readonly ProviderCommand[] | null;
  sessionOptions: readonly ThreadTimelineSessionOption[] | null;
  modelFallback: ThreadTimelineModelFallback | null;
  activeWorkflows: TimelineWorkflowWorkRow[];
  activeBackgroundCommands: TimelineWorkflowWorkRow[];
  parentThreadSection: ThreadPromptParentThreadSection | null;
  childPendingInteractions: readonly ChildThreadPendingAttention[];
  childThreads: readonly ComposerChildThread[];
  sendMessage: SendMessageMutationLike;
  sentMessageEdit?: ThreadDetailSentMessageEdit;
  steerActiveThreadOnEnter: boolean;
  composerFocusRequestNonce: number;
  onReplyWithComment?: () => void;
  dismissedNeedsYouKey?: string | null;
  onDismissNeedsYou?: (key: string) => void;
  thread: ThreadWithRuntime & { work?: ThreadWorkSummary | null };
  working: ComposerWorkingState | null;
  hostConnectionNotice?: HostConnectionNotice | null;
}

interface ThreadComposerSelectionState extends CommittedExecutionSelectionState {
  isHandoffSelection: boolean;
  handoffSelect: (selection: ModelPickerSelection) => void;
}

const ENDED_EDIT_SESSION_DRAFT = emptyPromptDraftState();

function readSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  fallback: PromptDraftState,
): PromptDraftState {
  const current = sentMessageEditRef.current;

  return current?.operationId === operationId ? current.draft : fallback;
}

function writeSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  nextDraft: PromptDraftState,
): void {
  const current = sentMessageEditRef.current;

  if (current?.operationId === operationId) {
    current.updateDraft(() => nextDraft);
  }
}

async function runWhileFollowUpShortcutSending(
  setSending: (sending: boolean) => void,
  task: () => Promise<void>,
): Promise<void> {
  setSending(true);

  try {
    await task();
  } finally {
    setSending(false);
  }
}

export const ThreadDetailPromptArea = memo(function ThreadDetailPromptArea({
  ownerRecovery,
  activeBackgroundAgentCount,
  canRestoreEnvironment,
  contextWindowUsage,
  environmentGoneStatus,
  environmentHostId,
  pendingInteractions,
  queuedMessageCount,
  projectId,
  resolveMentionLink,
  pendingTodos,
  activePromptMode,
  providerCommands,
  sessionOptions,
  modelFallback,
  activeWorkflows,
  activeBackgroundCommands,
  parentThreadSection,
  childPendingInteractions,
  childThreads: allChildThreads,
  sendMessage,
  sentMessageEdit,
  steerActiveThreadOnEnter,
  composerFocusRequestNonce,
  onReplyWithComment,
  dismissedNeedsYouKey: controlledDismissedNeedsYouKey,
  onDismissNeedsYou,
  thread,
  working,
  hostConnectionNotice = null,
  goalBanner,
}: ThreadDetailPromptAreaProps) {
  const readOnlyViewerPermission = useReadOnlyViewerPermission(
    thread.id,
    thread.deletedAt !== null,
  );

  const nativeAttention = useThreadAttention();
  const isCompactViewport = useIsCompactViewport();

  const hasNativeAttention =
    nativeAttention.error !== null ||
    nativeAttention.data?.questions.some(
      (question) => question.threadId === thread.id,
    ) === true ||
    nativeAttention.data?.callbacks.some(
      (wait) =>
        wait.threadId === thread.id || wait.sourceThreadId === thread.id,
    ) === true;

  const hasRequiredNativeQuestion =
    nativeAttention.data?.questions.some(
      (question) =>
        question.threadId === thread.id &&
        question.question.mode === "required",
    ) === true;

  const navigate = useImmediateRouteNavigate();

  const defaultExecutionOptionsQuery = useThreadDefaultExecutionOptions(
    thread.id,
    {
      enabled: true,
    },
  );

  const defaultExecutionOptions = defaultExecutionOptionsQuery.data;

  const verifiedDefaultExecutionOptions = defaultExecutionOptions;

  const hasResolvedDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined;

  const hasConcreteDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined &&
    verifiedDefaultExecutionOptions !== null;

  const defaultExecutionOptionsState = resolveDefaultExecutionOptionsState({
    hasConcreteDefaultExecutionOptions,
    hasResolvedDefaultExecutionOptions,
    isError: defaultExecutionOptionsQuery.isError,
  });

  const isDefaultExecutionOptionsLoading =
    defaultExecutionOptionsState === "loading";

  const queuedMessagesQuery = useThreadQueuedMessages(thread.id, {
    enabled: true,
  });

  const { data: appUpdateStatus } = useAppUpdateStatus({
    enabled: false,
  });

  const queuedMessages = useMemo(
    () =>
      projectQueuedMessagesForUpdate({
        queuedMessages: queuedMessagesQuery.data ?? EMPTY_QUEUED_MESSAGES,
        threadStatus: thread.status,
        newTurnsPausedForUpdate:
          appUpdateStatus?.newTurnsPausedForUpdate ?? false,
      }),
    [
      queuedMessagesQuery.data,
      thread.status,
      appUpdateStatus?.newTurnsPausedForUpdate,
    ],
  );

  const queuedMessagesPending =
    queuedMessagesQuery.data === undefined && queuedMessageCount > 0;

  const queuedMessagesRef =
    useLatestRef<readonly ThreadQueuedMessage[]>(queuedMessages);

  const [bottomPluginFocusNonce, setBottomPluginFocusNonce] = useState(0);

  const focusBottomPluginComposer = useCallback(() => {
    setBottomPluginFocusNonce((nonce) => nonce + 1);
  }, []);

  const sentMessageEditRef = useLatestRef(sentMessageEdit);
  const promptHistoryEnabled = usePromptHistoryEnabled();

  const { data: promptHistoryEntries = [] } = useThreadPromptHistory(
    thread.id,
    {
      enabled: promptHistoryEnabled,
    },
  );

  const createQueuedMessage = useCreateThreadQueuedMessage();
  const stopThread = useStopThread();
  const cancelThreadPlan = useCancelThreadPlan();
  const unarchiveThread = useUnarchiveThread();
  const restoreThreadEnvironment = useRestoreThreadEnvironment();
  const createThread = useCreateThread();
  const createThreadAsync = createThread.mutateAsync;
  const sendMessageAsync = sendMessage.mutateAsync;
  const reserveMessageSend = sendMessage.reserve;
  const queryClient = useQueryClient();

  const followUpController = useFollowUpComposerController({
    ownerThreadId: thread.id,
    projectId,
    draftScope: {
      kind: "thread",
      projectId,
      threadId: thread.id,
    },
    queuedMessages,
    targetHostId: environmentHostId,
  });

  const {
    editFocusNonce,
    focusInlineQueuedComposer: focusInlinePluginComposer,
    inlineEditingQueuedMessage,
    dismissInlineQueuedMessageEditor,
    beginEditQueuedMessage,
    beginQueuedMessageEditSave,
    promptDraft,
    setBottomAttachmentError,
    bottomPendingUploads,
    captureBottomUploads,
    setInlineAttachmentError,
    bottomAttachmentsConfig,
  } = followUpController;

  const clearSubmittedDraft = promptDraft.clearIfCurrentMatches;
  const restoreFailedDraft = promptDraft.restoreFailedDraft;
  const clearEditorRef = useRef<(() => void) | null>(null);

  const subscribeSentMessageEditDraft = useComposerHostDraftNotifier(
    sentMessageEdit?.draft ?? null,
  );

  const updateSentMessageEditDraft = sentMessageEdit?.updateDraft;

  const addSentMessageEditAttachment = useCallback(
    (attachment: PromptDraftAttachment) => {
      updateSentMessageEditDraft?.((current) =>
        current.attachments.some(
          (existing) => existing.path === attachment.path,
        )
          ? current
          : {
              ...current,
              attachments: [...current.attachments, attachment],
            },
      );
    },
    [updateSentMessageEditDraft],
  );

  const {
    attachmentError: sentMessageAttachmentError,
    handleAttachFiles: handleAttachSentMessageFiles,
    isAttachingFiles: isAttachingSentMessageFiles,
    pendingUploads: sentMessagePendingUploads,
  } = useDraftAttachmentUploads({
    projectId,
    target: sentMessageEdit
      ? {
          key: sentMessageEdit.operationId,
          addAttachment: addSentMessageEditAttachment,
        }
      : null,
  });

  const promptTextEffects = useComposerTextEffects(promptDraft.storageKey);

  const sentMessageComposerTextEffects = useComposerTextEffects(
    sentMessageEdit
      ? `sent-message:${thread.id}:${sentMessageEdit.operationId}`
      : null,
  );

  const [expandedBannerSection, setExpandedBannerSection] =
    useState<ThreadPromptContextBannerExpandedSection | null>(null);

  const [isTodoExpanded, setIsTodoExpanded] = useState(false);
  const [isPromptModeExpanded, setIsPromptModeExpanded] = useState(false);

  const [expandedWorkflowIds, setExpandedWorkflowIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const toggleWorkflowExpanded = useCallback((workflowId: string) => {
    setExpandedWorkflowIds((current) => {
      const next = new Set(current);

      if (!next.delete(workflowId)) {
        next.add(workflowId);
      }

      return next;
    });
  }, []);

  const [workflowStackExpandedThreadId, setWorkflowStackExpandedThreadId] =
    useState<string | null>(null);

  const runningWorkflowCount = activeWorkflows.filter(
    (workflow) => workflow.status === "pending",
  ).length;

  if (workflowStackExpandedThreadId !== null && runningWorkflowCount < 2) {
    setWorkflowStackExpandedThreadId(null);
  }

  const isWorkflowStackExpanded = workflowStackExpandedThreadId === thread.id;

  const [queueExpanded, setQueueExpanded] = useQueuedMessagesExpanded({
    threadId: thread.id,
    queuedMessages: queuedMessagesQuery.data ?? null,
  });

  const [isBackgroundCommandsExpanded, setIsBackgroundCommandsExpanded] =
    useState(false);

  const [isFollowUpShortcutSending, setIsFollowUpShortcutSending] =
    useState(false);

  const promptHistoryDrafts = useMemo(
    () => promptHistoryEntriesToDrafts(promptHistoryEntries),
    [promptHistoryEntries],
  );

  const [handoffSourceSelection, setHandoffSourceSelection] = useState<{
    threadId: string;
    execution: ModelPickerSelection;
    serviceTier: ServiceTier | undefined;
    permissionMode: PermissionMode;
  } | null>(null);

  const isHandoffSelection = handoffSourceSelection?.threadId === thread.id;

  const threadClaudeProfile: ClaudeProfileSelection | undefined =
    isHandoffSelection
      ? undefined
      : thread.claudeProfileBinding
        ? { kind: "profile", profileId: thread.claudeProfileBinding.profileId }
        : { kind: "unprofiled" };

  const sessionOptionChoices = useThreadSessionOptionChoices({
    threadId: thread.id,
    options: sessionOptions,
  });

  const liveSessionOptionSelections = useMemo(
    () =>
      isHandoffSelection
        ? NO_SESSION_OPTION_SELECTIONS
        : sessionOptionViewSelections(
            sessionOptions ?? [],
            sessionOptionChoices.choices,
          ),
    [isHandoffSelection, sessionOptionChoices.choices, sessionOptions],
  );

  const {
    executionOptionsRouting,
    selectedProviderId,
    setSelectedProviderId,
    setProviderModelReasoning,
    providers,
    providerOptions,
    hasMultipleProviders,
    selectedProviderComposerActions,
    selectedModel,
    setSelectedModel,
    serviceTier,
    setServiceTier,
    reasoningLevel,
    setReasoningLevel,
    permissionMode,
    setPermissionMode,
    activeModel,
    modelOptions,
    moreModelOptions,
    catalogModelOptions,
    isLoadingModels,
    modelCatalogIsSettled,
    modelCatalogIsVerified,
    modelLoadFailed,
    modelLoadError,
    modelNotice,
    reasoningOptions,
    isLoadingReasoning,
    permissionModeOptions,
    supportsPermissionModeSelection,
    supportsServiceTier,
    serviceTierOptions,
    executionInputSources,
  } = useThreadCreationOptions({
    claudeProfile: threadClaudeProfile,
    automaticClaudeProfile: isHandoffSelection,
    claudeProjectId: thread.projectId,
    enabled: thread.archivedAt === null,
    environmentId: thread.environmentId ?? undefined,
    environmentHostId,
    scope: "component-local",
    resetKey: thread.id,
    sessionOptionSelections: liveSessionOptionSelections,
    initialProviderId: thread.providerId,
    initialModel: defaultExecutionOptions?.model,
    initialServiceTier: defaultExecutionOptions?.serviceTier,
    initialReasoningLevel: defaultExecutionOptions?.reasoningLevel,
    initialPermissionMode: defaultExecutionOptions?.permissionMode,
    initialEnvironmentSelectionValue: thread.environmentId ?? undefined,
  });

  const { placedSessionOptions, pickerSessionOptionSections } =
    usePlacedSessionOptions({
      options: sessionOptions ?? [],
      permissionModeOptions,
      selectedProviderComposerActions,
      choices: sessionOptionChoices.choices,
    });

  const changeSessionSpeed = useLiveThreadSpeed({
    threadId: isHandoffSelection ? null : thread.id,
    value: serviceTier,
    onChange: setServiceTier,
  });

  const effectiveSelectedModel = activeModel?.model ?? selectedModel;

  const sourceThreadDisplayTitle = getThreadDisplayTitle({
    id: thread.id,
    title: thread.title,
    titleFallback: thread.titleFallback,
  });

  const handoffSeed = useMemo<ThreadHandoffCreateSeed>(
    () => ({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      sourceThreadId: thread.id,
      sourceThreadTitle: sourceThreadDisplayTitle,
    }),
    [
      sourceThreadDisplayTitle,
      thread.environmentId,
      thread.id,
      thread.projectId,
    ],
  );

  const beginHandoff = useCallback(() => {
    setHandoffSourceSelection((current) =>
      current?.threadId === thread.id
        ? current
        : {
            threadId: thread.id,
            execution: {
              providerId: thread.providerId,
              model: effectiveSelectedModel,
              reasoningLevel,
            },
            serviceTier,
            permissionMode,
          },
    );
    const currentDraft = promptDraft.getCurrent();

    const seededDraft = buildThreadHandoffFollowUpDraft(
      handoffSeed,
      currentDraft,
    );

    if (seededDraft !== currentDraft) {
      promptDraft.setDraft(seededDraft);
    }
  }, [
    effectiveSelectedModel,
    handoffSeed,
    permissionMode,
    promptDraft,
    reasoningLevel,
    serviceTier,
    thread.id,
    thread.providerId,
  ]);

  const exitHandoff = useCallback(() => {
    if (handoffSourceSelection?.threadId !== thread.id) return;
    setProviderModelReasoning(handoffSourceSelection.execution);
    setServiceTier(handoffSourceSelection.serviceTier);
    setPermissionMode(handoffSourceSelection.permissionMode);
    setHandoffSourceSelection(null);

    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      promptDraft.getCurrent(),
    );

    if (restoredDraft !== null) {
      promptDraft.setDraft(restoredDraft);
    }
  }, [
    handoffSeed,
    handoffSourceSelection,
    promptDraft,
    setPermissionMode,
    setProviderModelReasoning,
    setServiceTier,
    thread.id,
  ]);

  const handleProviderChange = useCallback(
    (providerId: string) => {
      if (providerId === selectedProviderId) {
        return;
      }

      beginHandoff();
      setSelectedProviderId(providerId);
    },
    [selectedProviderId, setSelectedProviderId, beginHandoff],
  );

  const handleHandoffSelect = useCallback(
    (selection: ModelPickerSelection) => {
      beginHandoff();
      setProviderModelReasoning(selection);
    },
    [beginHandoff, setProviderModelReasoning],
  );

  const applyExecutionTuple = useCallback(
    (selection: ModelPickerSelection) => {
      if (isHandoffSelection || selection.providerId !== thread.providerId) {
        handleHandoffSelect(selection);

        return;
      }

      setProviderModelReasoning(selection);
    },
    [
      handleHandoffSelect,
      isHandoffSelection,
      setProviderModelReasoning,
      thread.providerId,
    ],
  );

  const applySourceProviderTuple = useCallback(
    (selection: ModelPickerSelection) => {
      if (selection.providerId !== thread.providerId) return;
      applyExecutionTuple(selection);
    },
    [applyExecutionTuple, thread.providerId],
  );

  useEffect(() => {
    if (isHandoffSelection) {
      return;
    }

    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      promptDraft.getCurrent(),
    );

    if (restoredDraft !== null) {
      promptDraft.setDraft(restoredDraft);
    }
  }, [handoffSeed, isHandoffSelection, promptDraft]);
  const hasSentMessageEdit = sentMessageEdit !== undefined;
  useEffect(() => {
    if (hasSentMessageEdit && isHandoffSelection) {
      exitHandoff();
    }
  }, [hasSentMessageEdit, isHandoffSelection, exitHandoff]);

  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: selectedProviderId,
    commandScope: isHandoffSelection ? "new-thread" : "thread",
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions,
    threadProviderCommands:
      selectedProviderId === thread.providerId ? providerCommands : null,
    resolveMentionLink,
  });

  const {
    typeaheadConfig: inlineTypeaheadConfig,
    promptActions: inlinePromptActions,
  } = useComposerTypeahead({
    enabled: hasSentMessageEdit || inlineEditingQueuedMessage !== null,
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: thread.providerId,
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions: providers.find(
      (provider) => provider.id === thread.providerId,
    )?.composerActions,
    threadProviderCommands: providerCommands,
    resolveMentionLink,
  });

  const runtimeDisplayStatus = thread.runtime.displayStatus;
  const compactionOfferAt = contextWindowUsage?.compactionOfferAt;

  const compactionOfferDue = useTimeHasPassed(
    compactionOfferAt === undefined ? null : Date.parse(compactionOfferAt),
  );

  const [fullHistoryThreadId, setFullHistoryThreadId] = useState<string | null>(
    null,
  );

  const compactBeforeSendTokens =
    compactionOfferDue &&
    contextWindowUsage &&
    canCompactBeforeSend(runtimeDisplayStatus)
      ? contextWindowUsage.usedTokens
      : null;

  const compactFirst =
    compactBeforeSendTokens !== null && fullHistoryThreadId !== thread.id;

  const autoCompactionOffer = useAutoCompactionOffer({
    autoCompactionAt: contextWindowUsage?.autoCompactionAt,
    autoCompactionOptedOut: contextWindowUsage?.autoCompactionOptedOut === true,
    runtimeDisplayStatus,
    threadId: thread.id,
  });

  const shouldSteerWhenReady =
    runtimeDisplayStatus === "provisioning" ||
    runtimeDisplayStatus === "starting";

  const isStopRequested =
    thread.status === "stopping" ||
    (stopThread.isPending && stopThread.variables === thread.id);

  const orderedPendingInteractions =
    orderPendingInteractions(pendingInteractions);

  const blockingPendingInteractions =
    orderedPendingInteractions.filter(blocksTurn);

  const pinnedPendingInteractions = orderedPendingInteractions.filter(
    (interaction) => !blocksTurn(interaction),
  );

  const hasPendingInteraction = blockingPendingInteractions.length > 0;

  const shouldHideComposer =
    environmentGoneStatus !== null || thread.archivedAt !== null;

  const providerName =
    providers.find((provider) => provider.id === thread.providerId)
      ?.displayName ?? thread.providerId;

  const decisionSummary = useThreadDecisionSummary(thread.id, {
    includeOptional: false,
    pendingInteractions,
    enabled: !shouldHideComposer && readOnlyViewerPermission === null,
  });

  const decisionPresentation = useDecisionViewPresentation(
    thread.id,
    decisionSummary,
  );

  const hostedDecision = decisionPresentation.hosted ? decisionSummary : null;

  const {
    processingQueuedMessage: displayedProcessingQueuedMessage,
    queuedMessageActionPending,
    isUpdateQueuedMessagePending,
    sendQueuedMessageById,
    handleSaveInlineQueuedMessage,
    handleDeleteQueuedMessage,
    handleReorderQueuedMessage,
    handleSetQueuedMessageGroupBoundary,
  } = useQueuedMessageActions({
    threadId: thread.id,
    queuedMessages,
    sendProcessingPersistence: "until-left-queue",
    onSendSuccess: () => setInlineAttachmentError(null),
    onSaveSuccess: () => setInlineAttachmentError(null),
    inlineEditingQueuedMessage,
    beginQueuedMessageEditSave,
    dismissInlineQueuedMessageEditor,
  });

  const isQueueMutationPending =
    queuedMessageActionPending || isFollowUpShortcutSending;

  const isFollowUpSubmitting =
    createThread.isPending || isFollowUpShortcutSending;

  const handleStopThread = useCallback(() => {
    stopThread.mutate(thread.id);
  }, [stopThread, thread.id]);

  const handleCancelPlan = useCallback(() => {
    cancelThreadPlan.mutate(thread.id);
  }, [cancelThreadPlan, thread.id]);

  const submitMode = useMemo<FollowUpSubmitMode>(() => {
    if (isHandoffSelection && !isStopRequested) {
      if (effectiveSelectedModel.length > 0) {
        return { kind: "ready" };
      }

      return {
        kind: "blocked",
        reason: modelLoadFailed ? "unavailable" : "loading-execution-options",
      };
    }

    return buildFollowUpSubmitMode({
      hasPendingInteraction: hasPendingInteraction || hasRequiredNativeQuestion,
      isDefaultExecutionOptionsLoading: false,
      isStopRequested,
      onStop: handleStopThread,
      runtimeDisplayStatus,
    });
  }, [
    effectiveSelectedModel,
    handleStopThread,
    hasPendingInteraction,
    hasRequiredNativeQuestion,
    isHandoffSelection,
    modelLoadFailed,
    isStopRequested,
    runtimeDisplayStatus,
  ]);

  const promptPlaceholder = getFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );

  const compactPromptPlaceholder = getCompactFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );

  const submitProgrammaticallyRef = useRef<
    (
      options: ExperimentalComposerSubmitOptions,
      pluginSubmission: SendMessageRequest["pluginSubmission"],
    ) => Promise<void>
  >(async () => {});

  const submitProgrammaticallyThroughRef = useCallback(
    (
      options: ExperimentalComposerSubmitOptions,
      pluginSubmission: SendMessageRequest["pluginSubmission"],
    ) => submitProgrammaticallyRef.current(options, pluginSubmission),
    [],
  );

  const providerIds = useMemo(
    () => providerOptions.map((option) => option.value),
    [providerOptions],
  );

  const selectionState =
    useCommittedComposerState<ThreadComposerSelectionState>((version) => ({
      version,
      isSettled: modelCatalogIsSettled,
      selectedProviderId,
      selectedThreadModel: effectiveSelectedModel,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      permissionMode,
      providerIds,
      isHandoffSelection,
      changeProvider: handleProviderChange,
      changeModel: setSelectedModel,
      handoffSelect: handleHandoffSelect,
      changeReasoning: setReasoningLevel,
      changeServiceTier: changeSessionSpeed,
      changeExecution: applyExecutionTuple,
      changePermissionMode: setPermissionMode,
    }));

  const composerSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId,
        selectedThreadModel: effectiveSelectedModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    [
      effectiveSelectedModel,
      permissionMode,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      supportsServiceTier,
    ],
  );

  const { getSelection, subscribeSelection } = useComposerHostSelection(
    promptDraft.storageKey,
    composerSelection,
  );

  const applySelection = useCallback(
    async (selection: ExperimentalComposerSelection, deadline: number) => {
      const state = await selectionState.observer.waitUntil(
        () => true,
        deadline,
      );

      const applied = await applyComposerExecutionSelection(
        selectionState,
        state,
        deadline,
        selection,
        {
          changeModel(current, model) {
            if (current.isHandoffSelection) {
              current.handoffSelect({
                providerId: current.selectedProviderId,
                model,
                reasoningLevel:
                  selection.reasoningLevel ?? current.reasoningLevel,
              });
            } else {
              current.changeModel(model);
            }
          },
        },
      );

      return readExecutionSelection(applied);
    },
    [selectionState],
  );

  const setSelection = useQueuedComposerSelection(applySelection);

  const predictedSendWait = usePredictedSendWait({
    enabled:
      (submitMode.kind === "ready" ||
        submitMode.kind === "queue" ||
        submitMode.kind === "queue-while-stopping") &&
      !isHandoffSelection &&
      !shouldHideComposer,
    mode: "queue-if-active",
    threadId: thread.id,
  });

  const sendWouldQueue = predictedSendWait !== null;

  useEffect(() => {
    if (sendWouldQueue) void LazyQueuedMessagesList.preload();
  }, [sendWouldQueue]);

  const computeCanModifierSubmit = useCallback(
    (hasDraftInput: boolean) =>
      !shouldHideComposer &&
      canSubmitFollowUpShortcut({
        hasPromptDraftInput: hasDraftInput,
        isFollowUpSubmitting: false,
        isQueueMutationPending: hasDraftInput ? false : isQueueMutationPending,
        queuedMessageCount: isHandoffSelection ? 0 : queuedMessages.length,
        runtimeDisplayStatus,
        submitModeKind: submitMode.kind,
      }),
    [
      isHandoffSelection,
      isQueueMutationPending,
      queuedMessages.length,
      runtimeDisplayStatus,
      shouldHideComposer,
      submitMode.kind,
    ],
  );

  const canSubmitModifierShortcut = computeCanModifierSubmit(true);

  const followUpExecutionSelection = useMemo<FollowUpExecutionSelection>(() => {
    if (effectiveSelectedModel.length === 0) {
      return null;
    }

    return {
      model: effectiveSelectedModel,
      supportsServiceTier,
      serviceTier,
      reasoningLevel,
      permissionMode,
      executionInputSources,
    };
  }, [
    effectiveSelectedModel,
    executionInputSources,
    permissionMode,
    reasoningLevel,
    serviceTier,
    supportsServiceTier,
  ]);

  const createHandoffThread = useCallback(
    async (
      submittedDraft: PromptDraftState,
      sendAt?: number,
      pluginSubmission?: SendMessageRequest["pluginSubmission"],
      capturedUploads: CapturedAttachmentUploads | null = null,
      heldWait?: ExpectedPluginWait,
      pendingVoice: CapturedVoiceTranscriptions | null = null,
    ) => {
      if (
        isPromptDraftInputEmpty(submittedDraft) &&
        capturedUploads === null &&
        pendingVoice === null
      )
        return false;

      const sourcePathname = window.location.pathname;

      await runComposerDraftSubmission({
        scope: { kind: "thread", projectId, threadId: thread.id },
        draft: submittedDraft,
        uploads: capturedUploads,
        pendingVoice,
        clearDraft: { kind: "always", clear: clearSubmittedDraft },
        clearAttachmentError: () => setBottomAttachmentError(null),
        restoreFailedDraft,
        onPrepare: () => "continue",
        onDispatch: async (submission) => {
          const baseRequest = buildThreadHandoffCreateRequest({
            execution: {
              providerId: selectedProviderId,
              model: effectiveSelectedModel,
              reasoningLevel,
              serviceTier,
              supportsServiceTier,
              permissionMode,
            },
            draft:
              submission.input.length > 0 &&
              isPromptDraftInputEmpty(submittedDraft) &&
              pendingVoice === null
                ? { ...submittedDraft, text: "Uploading attachments" }
                : submittedDraft,
            seed: handoffSeed,
            allowEmptyInput: pendingVoice !== null,
            ...(sendAt === undefined ? {} : { sendAt }),
          });

          if (baseRequest === null) {
            throw new Error("Type a message before submitting it.");
          }

          const request = {
            ...baseRequest,
            providerId: selectedProviderId,
            model: effectiveSelectedModel,
            reasoningLevel,
            permissionMode,
            executionInputSources: {
              providerId: "explicit" as const,
              model: "explicit" as const,
              reasoningLevel: "explicit" as const,
              permissionMode: "explicit" as const,
              ...(supportsServiceTier && serviceTier
                ? { serviceTier: "explicit" as const }
                : {}),
            },
            input: submission.input,
            ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
            ...(heldWait === undefined ? {} : { expectedPluginWait: heldWait }),
          };

          await launchPendingChat({
            request: {
              ...request,
              ...(capturedUploads === null ? {} : { capturedUploads }),
              ...(submission.pendingVoice === null
                ? {}
                : { pendingVoice: submission.pendingVoice }),
              ...(submission.prepareInput === undefined
                ? {}
                : { prepareInput: submission.prepareInput }),
            },
            queryClient,
            create: (preparedRequest, context) =>
              createThreadAsync({
                ...preparedRequest,
                outbox: context,
              }),
            send: sendMessageAsync,
            onOpen: (threadId) => {
              if (window.location.pathname === sourcePathname) {
                navigate(
                  getThreadRoutePath({
                    projectId: request.projectId,
                    threadId,
                  }),
                );
              }
            },
          });
        },
        rethrowError: true,
      });

      return true;
    },
    [
      projectId,
      queryClient,
      thread.id,
      createThreadAsync,
      sendMessageAsync,
      effectiveSelectedModel,
      handoffSeed,
      navigate,
      permissionMode,
      clearSubmittedDraft,
      restoreFailedDraft,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      setBottomAttachmentError,
      supportsServiceTier,
    ],
  );

  const handleSend = useCallback(
    async (options?: { sendNow?: true }) => {
      const submittedDraft = promptDraft.getCurrent();
      const capturedUploads = captureBottomUploads();

      const capturedVoice = capturePendingVoiceTranscriptions(
        promptDraft.storageKey,
      );

      if (isHandoffSelection) {
        await createHandoffThread(
          submittedDraft,
          undefined,
          undefined,
          capturedUploads,
          undefined,
          capturedVoice,
        ).catch(ignoreToastedCreateThreadError);

        return;
      }

      const isQueuingMessage =
        shouldQueueFollowUpMessage(runtimeDisplayStatus) && !options?.sendNow;

      await runComposerDraftSubmission({
        scope: { kind: "thread", projectId, threadId: thread.id },
        draft: submittedDraft,
        uploads: capturedUploads,
        pendingVoice: capturedVoice,
        clearDraft: {
          kind: "match",
          clearIfCurrentMatches: promptDraft.clearIfCurrentMatches,
          clearEditor: () => {
            clearEditorRef.current?.();
          },
        },
        clearAttachmentError: () => setBottomAttachmentError(null),
        restoreFailedDraft: promptDraft.restoreFailedDraft,
        onDispatch: async (submission, { markStaged }) => {
          if (
            capturedVoice === null &&
            !options?.sendNow &&
            !compactFirst &&
            !(
              thread.work?.interactiveOnly && runtimeDisplayStatus === "idle"
            ) &&
            (await stageTimelineFollowUp({
              queryClient,
              threadId: thread.id,
              projectId,
              submission,
              execution: followUpExecutionSelection,
              sourceOf: uploadedAttachmentSource,
            }))
          ) {
            setFullHistoryThreadId(null);
            markStaged();

            return;
          }

          if (isQueuingMessage) {
            const request = buildCreateQueuedFollowUpRequest({
              threadId: thread.id,
              input: submission.input,
              execution: followUpExecutionSelection,
              allowEmptyInput: submission.pendingVoice !== null,
            });

            if (request) {
              await createQueuedMessage.mutateAsync({
                ...request,
                ...options,
                ...(submission.pendingVoice === null
                  ? {}
                  : { pendingVoice: submission.pendingVoice }),
                prepareInput: submission.prepareInput,
              });
            }
          } else {
            const request = buildAutoFollowUpRequest({
              compactFirst,
              threadId: thread.id,
              input: submission.input,
              execution: followUpExecutionSelection,
              allowEmptyInput: submission.pendingVoice !== null,
            });

            if (request) {
              await sendMessage.mutateAsync({
                ...request,
                ...options,
                ...(submission.pendingVoice === null
                  ? {}
                  : { pendingVoice: submission.pendingVoice }),
                prepareInput: submission.prepareInput,
              });
              setFullHistoryThreadId(null);
            }
          }
        },
        onError: (nextError) => {
          if (nextError instanceof VoiceTranscriptionCancelledError) return;

          if (nextError instanceof VoiceTranscriptionFailedError) {
            capturedVoice?.restore();

            return;
          }

          showMutationErrorToast({
            error: nextError,
            fallbackMessage: isQueuingMessage
              ? "Failed to queue message"
              : "Failed to send message",
            lifecycleOperation: isQueuingMessage
              ? "queue_message"
              : "send_message",
          });
        },
      });
    },
    [
      projectId,
      captureBottomUploads,
      queryClient,
      compactFirst,
      createHandoffThread,
      createQueuedMessage,
      followUpExecutionSelection,
      isHandoffSelection,
      promptDraft,
      sendMessage,
      setBottomAttachmentError,
      thread.id,
      thread.work?.interactiveOnly,
      runtimeDisplayStatus,
    ],
  );

  const submitDraftProgrammatically = useCallback(
    async (
      submittedDraft: PromptDraftState,
      submitOptions: ExperimentalComposerSubmitOptions,
      pluginSubmission: SendMessageRequest["pluginSubmission"],
      sendReservation?: ComposerSendSlot,
      capturedUploads: CapturedAttachmentUploads | null = null,
      clearCurrentDraft = false,
      pendingVoice: CapturedVoiceTranscriptions | null = null,
      restoreOnFailure = true,
    ) => {
      const rejectProgrammaticSubmit = (message?: string | unknown) => {
        sendReservation?.cancel();
        capturedUploads?.restore();

        if (!clearCurrentDraft && restoreOnFailure)
          restoreFailedDraft(submittedDraft);

        if (message !== undefined) {
          throw message instanceof Error ? message : new Error(String(message));
        }
      };

      let heldWait: ExpectedPluginWait | undefined;

      try {
        heldWait = expectedPluginWait(submitOptions, pluginSubmission);
      } catch (hintError) {
        rejectProgrammaticSubmit(hintError);
      }

      if (shouldHideComposer) {
        rejectProgrammaticSubmit("This thread is read-only.");
      }

      if (isHandoffSelection) {
        sendReservation?.cancel();

        if (effectiveSelectedModel.length === 0) {
          if (!clearCurrentDraft && restoreOnFailure)
            restoreFailedDraft(submittedDraft);
          capturedUploads?.restore();
          throw new Error("The selected model is still loading.");
        }

        let created = false;

        try {
          created = await createHandoffThread(
            submittedDraft,
            submitOptions.sendAt,
            pluginSubmission,
            capturedUploads,
            heldWait,
            pendingVoice,
          );
        } catch (submitError) {
          throw new Error(
            getMutationErrorMessage({
              error: submitError,
              fallbackMessage: "Failed to create thread",
              lifecycleOperation: "create_thread",
            }),
          );
        }

        if (!created) {
          throw new Error("Type a message before submitting it.");
        }

        return;
      }

      let request: ReturnType<typeof buildAutoFollowUpRequest> = null;

      await runComposerDraftSubmission({
        scope: { kind: "thread", projectId, threadId: thread.id },
        draft: submittedDraft,
        uploads: capturedUploads,
        pendingVoice,
        sendReservation,
        clearDraft: clearCurrentDraft
          ? { kind: "always", clear: clearSubmittedDraft }
          : { kind: "none" },
        clearAttachmentError: () => setBottomAttachmentError(null),
        restoreFailedDraft,
        shouldRestoreFailed: () => restoreOnFailure,
        onPrepare: (submission) => {
          request = buildAutoFollowUpRequest({
            compactFirst: compactFirst && submitOptions.sendAt === undefined,
            threadId: thread.id,
            input: submission.input,
            execution: followUpExecutionSelection,
            allowEmptyInput: submission.pendingVoice !== null,
          });

          if (request === null) {
            throw new Error("Type a message before submitting it.");
          }

          return "continue";
        },
        onDispatch: async (submission) => {
          if (request === null) return;

          await sendMessageAsync({
            ...request,
            ...(submission.pendingVoice === null
              ? {}
              : { pendingVoice: submission.pendingVoice }),
            prepareInput: submission.prepareInput,
            ...(sendReservation === undefined ? {} : { sendReservation }),
            ...(submitOptions.sendAt === undefined
              ? {}
              : { sendAt: submitOptions.sendAt }),
            ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
            ...(heldWait === undefined ? {} : { expectedPluginWait: heldWait }),
          });
        },
        onComplete: () => {
          setFullHistoryThreadId(null);
        },
        onError: (scheduleError) => {
          throw new Error(
            getMutationErrorMessage({
              error: scheduleError,
              fallbackMessage: "Failed to submit message",
              lifecycleOperation: "send_message",
            }),
          );
        },
        rethrowError: true,
      });
    },
    [
      compactFirst,
      createHandoffThread,
      shouldHideComposer,
      effectiveSelectedModel,
      followUpExecutionSelection,
      isHandoffSelection,
      clearSubmittedDraft,
      restoreFailedDraft,
      projectId,
      sendMessageAsync,
      setBottomAttachmentError,
      thread.id,
    ],
  );

  const submitProgrammatically = useCallback(
    (
      submitOptions: ExperimentalComposerSubmitOptions,
      pluginSubmission: SendMessageRequest["pluginSubmission"],
    ) => {
      const draft = promptDraft.getCurrent();

      return submitDraftProgrammatically(
        draft,
        submitOptions,
        pluginSubmission,
        undefined,
        captureBottomUploads(),
        true,
      );
    },
    [captureBottomUploads, promptDraft, submitDraftProgrammatically],
  );

  useEffect(() => {
    submitProgrammaticallyRef.current = submitProgrammatically;
  }, [submitProgrammatically]);

  const normalPluginComposerHost = useMemo<PluginComposerHost>(
    () => ({
      scope: { kind: "thread", threadId: thread.id },
      draftScope: { kind: "thread", projectId, threadId: thread.id },
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      getSelection,
      subscribeSelection,
      setDraft: promptDraft.setDraft,
      focus: focusBottomPluginComposer,
      submit: submitProgrammaticallyThroughRef,
      submitDraft: submitDraftProgrammatically,
      submitVoiceDraft: (
        draft,
        pendingVoice,
        sendReservation,
        capturedUploads,
      ) =>
        submitDraftProgrammatically(
          draft,
          { experimental_data: null },
          undefined,
          sendReservation,
          capturedUploads ?? null,
          false,
          pendingVoice,
          false,
        ),
      captureAttachments: captureBottomUploads,
      captureVoiceTranscriptions: () =>
        capturePendingVoiceTranscriptions(promptDraft.storageKey),
      reserveSubmission: isHandoffSelection
        ? undefined
        : () => reserveMessageSend(thread.id),
      setSelection,
    }),
    [
      focusBottomPluginComposer,
      captureBottomUploads,
      getSelection,
      isHandoffSelection,
      reserveMessageSend,
      projectId,
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      setSelection,
      subscribeSelection,
      submitProgrammaticallyThroughRef,
      submitDraftProgrammatically,
      thread.id,
    ],
  );

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) =>
      createCoreComposerActions(normalPluginComposerHost).restoreDraft(draft),
    [normalPluginComposerHost],
  );

  const handleModifierSubmit = useCallback(
    async (options?: { sendNow?: true }) => {
      const currentDraft = promptDraft.getCurrent();

      const hasDraftInput =
        !isPromptDraftInputEmpty(currentDraft) ||
        bottomPendingUploads.length > 0;

      if (!computeCanModifierSubmit(hasDraftInput)) {
        return;
      }

      const capturedVoice = capturePendingVoiceTranscriptions(
        promptDraft.storageKey,
      );

      const capturedUploads = captureBottomUploads();

      if (isHandoffSelection) {
        await createHandoffThread(
          currentDraft,
          undefined,
          undefined,
          capturedUploads,
          undefined,
          capturedVoice,
        ).catch(ignoreToastedCreateThreadError);

        return;
      }

      if (
        capturedVoice === null &&
        capturedUploads === null &&
        isPromptDraftInputEmpty(currentDraft)
      ) {
        const queuedShortcut = buildFollowUpShortcutRequest({
          execution: followUpExecutionSelection,
          input: [],
          queuedMessages: queuedMessagesRef.current,
          threadId: thread.id,
          allowEmptyInput: false,
        });

        if (queuedShortcut?.kind === "queued") {
          const queuedMessageId = queuedShortcut.request.queuedMessageId;

          if (queuedMessagesRef.current[0]?.id !== queuedMessageId) {
            return;
          }

          await runWhileFollowUpShortcutSending(
            setIsFollowUpShortcutSending,
            async () => {
              await sendQueuedMessageById({
                guard: "current-head",
                messageId: queuedMessageId,
                mode: queuedShortcut.request.mode,
              });
            },
          );

          return;
        }
      }

      const shortcutRef: {
        current: ReturnType<typeof buildFollowUpShortcutRequest>;
      } = { current: null };

      await runComposerDraftSubmission({
        scope: { kind: "thread", projectId, threadId: thread.id },
        draft: currentDraft,
        uploads: capturedUploads,
        pendingVoice: capturedVoice,
        clearDraft: {
          kind: "match",
          clearIfCurrentMatches: promptDraft.clearIfCurrentMatches,
          clearEditor: () => {
            clearEditorRef.current?.();
          },
        },
        clearAttachmentError: () => setBottomAttachmentError(null),
        restoreFailedDraft: promptDraft.restoreFailedDraft,
        onPrepare: (submission) => {
          shortcutRef.current = buildFollowUpShortcutRequest({
            execution: followUpExecutionSelection,
            input: submission.input,
            queuedMessages: queuedMessagesRef.current,
            threadId: thread.id,
            allowEmptyInput: submission.pendingVoice !== null,
          });

          return shortcutRef.current?.kind === "draft" ? "continue" : "abort";
        },
        onDispatch: async (submission) => {
          if (shortcutRef.current?.kind !== "draft") return;

          await sendMessage.mutateAsync({
            ...shortcutRef.current.request,
            ...options,
            ...(submission.pendingVoice === null
              ? {}
              : { pendingVoice: submission.pendingVoice }),
            prepareInput: submission.prepareInput,
          });
        },
        onError: (nextError) => {
          if (nextError instanceof VoiceTranscriptionCancelledError) return;

          if (nextError instanceof VoiceTranscriptionFailedError) {
            capturedVoice?.restore();

            return;
          }

          showMutationErrorToast({
            error: nextError,
            fallbackMessage: "Failed to send message",
            lifecycleOperation: "send_message",
          });
        },
      });

      const resolvedShortcut = shortcutRef.current;

      if (resolvedShortcut?.kind !== "queued") {
        return;
      }

      const queuedMessageId = resolvedShortcut.request.queuedMessageId;

      if (queuedMessagesRef.current[0]?.id !== queuedMessageId) {
        return;
      }

      await runWhileFollowUpShortcutSending(
        setIsFollowUpShortcutSending,
        async () => {
          await sendQueuedMessageById({
            guard: "current-head",
            messageId: queuedMessageId,
            mode: resolvedShortcut.request.mode,
          });
        },
      );
    },
    [
      projectId,
      bottomPendingUploads.length,
      captureBottomUploads,
      computeCanModifierSubmit,
      createHandoffThread,
      followUpExecutionSelection,
      isHandoffSelection,
      promptDraft,
      queuedMessagesRef,
      sendMessage,
      sendQueuedMessageById,
      setBottomAttachmentError,
      thread.id,
    ],
  );

  const handleSendQueuedMessage = useCallback(
    (messageId: string) => {
      void sendQueuedMessageById({
        guard: "exists",
        messageId,
        mode: shouldSteerWhenReady ? "steer" : "auto",
      });
    },
    [sendQueuedMessageById, shouldSteerWhenReady],
  );

  const bottomFocusEndKey = `${composerFocusRequestNonce}:${bottomPluginFocusNonce}`;

  const bottomYieldsExistingFocus = useCallback(
    () => takePendingChatHandoff(thread.id),
    [thread.id],
  );

  const [pendingChatArrival] = useState(() =>
    isRecentPendingChatHandoff(thread.id)
      ? {
          threadId: thread.id,
          composerHeight: pendingChatHandoffComposerHeight(thread.id),
        }
      : null,
  );

  const arrivesFromPendingChat = pendingChatArrival?.threadId === thread.id;

  const handleToggleBannerSection = useCallback(
    (section: ThreadPromptContextBannerExpandedSection | null) => {
      setExpandedBannerSection((previous) =>
        previous === section ? null : section,
      );
    },
    [],
  );

  const handleUnarchiveCurrentThread = useCallback(() => {
    unarchiveThread.mutate({ id: thread.id });
  }, [thread.id, unarchiveThread]);

  const handleRestoreCurrentEnvironment = useCallback(() => {
    restoreThreadEnvironment.mutate({ id: thread.id });
  }, [restoreThreadEnvironment, thread.id]);

  const handleBottomComposerSubmit = useCallback(
    (options?: { sendNow?: true }) => {
      void handleSend(options);
    },
    [handleSend],
  );

  const handleBottomComposerModifierSubmit = useCallback(
    (options?: { sendNow?: true }) => {
      void handleModifierSubmit(options);
    },
    [handleModifierSubmit],
  );

  const bottomComposerConfig = useMemo<LiveDraftFollowUpComposerProps>(
    () => ({
      history: {
        entries: promptHistoryDrafts,
        onSelectEntry: restoreHistoryDraft,
        resetKey: thread.id,
      },
      isFollowUpSubmitting: false,
      onModifierSubmit: handleBottomComposerModifierSubmit,
      onSubmit: handleBottomComposerSubmit,
      ...(isHandoffSelection
        ? {
            submitLabel: "New chat",
            submitIcon: "MessageSquarePlus",
            submitTitle: "Create new chat (Enter)",
          }
        : {}),
      compactPromptPlaceholder,
      promptPlaceholder,
      canModifierSubmit: canSubmitModifierShortcut,
      steerActiveThreadOnEnter,
      submitMode,
      sendWouldQueue,
      threadRuntimeDisplayStatus: runtimeDisplayStatus,
    }),
    [
      sendWouldQueue,
      canSubmitModifierShortcut,
      compactPromptPlaceholder,
      handleBottomComposerModifierSubmit,
      handleBottomComposerSubmit,
      isHandoffSelection,
      promptHistoryDrafts,
      promptPlaceholder,
      restoreHistoryDraft,
      runtimeDisplayStatus,
      steerActiveThreadOnEnter,
      submitMode,
      thread.id,
    ],
  );

  const sentMessageEditEmpty =
    !sentMessageEdit || isPromptDraftInputEmpty(sentMessageEdit.draft);

  const canSubmitSentMessageEdit =
    sentMessageEdit !== undefined &&
    !sentMessageEditEmpty &&
    submitMode.kind !== "blocked" &&
    !hasPendingInteraction &&
    !shouldHideComposer &&
    !isDefaultExecutionOptionsLoading &&
    !isAttachingSentMessageFiles &&
    !isFollowUpSubmitting &&
    !isQueueMutationPending &&
    !sentMessageEdit.isSubmitting &&
    activeBackgroundAgentCount === 0 &&
    activeWorkflows.length === 0 &&
    activeBackgroundCommands.length === 0;

  const sentMessageEditSubmitMode = useMemo<FollowUpSubmitMode>(
    () =>
      canSubmitSentMessageEdit || sentMessageEditEmpty
        ? { kind: "ready" }
        : submitMode.kind === "blocked"
          ? submitMode
          : { kind: "blocked", reason: "unavailable" },
    [canSubmitSentMessageEdit, sentMessageEditEmpty, submitMode],
  );

  const sentMessageExecutionOverrides = sentMessageEdit?.execution;

  const hasSentMessageExecutionOverride =
    sentMessageExecutionOverrides !== undefined &&
    (sentMessageExecutionOverrides.model !== undefined ||
      sentMessageExecutionOverrides.reasoningLevel !== undefined ||
      sentMessageExecutionOverrides.serviceTier !== undefined ||
      sentMessageExecutionOverrides.permissionMode !== undefined);

  const sentMessageModel =
    sentMessageExecutionOverrides?.model ?? effectiveSelectedModel;

  const sentMessageReasoningLevel =
    sentMessageExecutionOverrides?.reasoningLevel ?? reasoningLevel;

  const sentMessagePermissionMode =
    sentMessageExecutionOverrides?.permissionMode ?? permissionMode;

  const sentMessageModelOption = useMemo(
    () =>
      [...modelOptions, ...moreModelOptions, ...catalogModelOptions].find(
        (option) =>
          option.value === sentMessageModel &&
          (option.routeProviderId === undefined ||
            option.routeProviderId === thread.providerId),
      ),
    [
      catalogModelOptions,
      modelOptions,
      moreModelOptions,
      sentMessageModel,
      thread.providerId,
    ],
  );

  const rawSentMessageServiceTier =
    sentMessageExecutionOverrides?.serviceTier ?? serviceTier;

  const sentMessageServiceTier = !supportsServiceTier
    ? undefined
    : sentMessageModelOption !== undefined &&
        rawSentMessageServiceTier !== undefined
      ? reconcileServiceTier(
          rawSentMessageServiceTier,
          sentMessageModelOption.serviceTierOptions,
        )
      : rawSentMessageServiceTier;

  const sentMessageExecutionSelection =
    useMemo<FollowUpExecutionSelection>(() => {
      if (sentMessageModel.length === 0) {
        return null;
      }

      return {
        model: sentMessageModel,
        supportsServiceTier,
        serviceTier: sentMessageServiceTier,
        reasoningLevel: sentMessageReasoningLevel,
        permissionMode: sentMessagePermissionMode,
        executionInputSources: hasSentMessageExecutionOverride
          ? {
              model: "explicit" as const,
              reasoningLevel: "explicit" as const,
              permissionMode: "explicit" as const,
              ...(supportsServiceTier && sentMessageServiceTier !== undefined
                ? { serviceTier: "explicit" as const }
                : {}),
            }
          : executionInputSources,
      };
    }, [
      executionInputSources,
      hasSentMessageExecutionOverride,
      sentMessageModel,
      sentMessagePermissionMode,
      sentMessageReasoningLevel,
      sentMessageServiceTier,
      supportsServiceTier,
    ]);

  const handleSentMessageEditSubmit = useCallback(() => {
    if (!sentMessageEdit || !canSubmitSentMessageEdit) {
      return;
    }

    sentMessageEdit.onSubmit({
      execution: sentMessageExecutionSelection,
      input: promptDraftToInput(sentMessageEdit.draft),
    });
  }, [
    canSubmitSentMessageEdit,
    sentMessageEdit,
    sentMessageExecutionSelection,
  ]);

  const bottomExecutionConfig = useMemo(
    () =>
      buildExecutionControlsProps({
        providerRouting:
          thread.environmentId === null
            ? executionOptionsRouting
            : { environmentId: thread.environmentId },
        providers,
        modelCatalogIsVerified,
        catalogModelOptions,
        onApplySelection: applyExecutionTuple,
        favoriteChips: true,
        providerOptions,
        selectedProviderId,
        onProviderChange: handleProviderChange,
        hasMultipleProviders,
        activeModel: effectiveSelectedModel
          ? { model: effectiveSelectedModel }
          : null,
        selectedModel,
        modelOptions,
        moreModelOptions,
        isLoadingModels,
        modelLoadFailed,
        modelLoadError,
        modelNotice,
        onModelChange: setSelectedModel,
        serviceTier,
        onServiceTierChange: changeSessionSpeed,
        supportsServiceTier,
        serviceTierOptions,
        reasoningLevel,
        reasoningOptions,
        isLoadingReasoning,
        onReasoningChange: setReasoningLevel,
        handoff: {
          sourceProviderId: thread.providerId,
          active: isHandoffSelection,
          onStart: beginHandoff,
          onExit: exitHandoff,
        },
        agentOptions:
          isHandoffSelection || pickerSessionOptionSections.length === 0
            ? null
            : {
                sections: pickerSessionOptionSections,
                onChange: sessionOptionChoices.choose,
              },
      }),
    [
      applyExecutionTuple,
      beginHandoff,
      catalogModelOptions,
      changeSessionSpeed,
      effectiveSelectedModel,
      executionOptionsRouting,
      exitHandoff,
      handleProviderChange,
      hasMultipleProviders,
      isHandoffSelection,
      isLoadingModels,
      isLoadingReasoning,
      modelCatalogIsVerified,
      modelLoadError,
      modelLoadFailed,
      modelNotice,
      modelOptions,
      moreModelOptions,
      pickerSessionOptionSections,
      providerOptions,
      providers,
      reasoningLevel,
      reasoningOptions,
      selectedModel,
      selectedProviderId,
      serviceTier,
      serviceTierOptions,
      sessionOptionChoices.choose,
      setReasoningLevel,
      setSelectedModel,
      supportsServiceTier,
      thread.environmentId,
      thread.providerId,
    ],
  );

  const compactExecutionConfig = useMemo(() => {
    const {
      handoff: _handoff,
      favoriteChips: _favoriteChips,
      provider: { onChange: _onProviderChange, ...lockedProvider },
      ...lockedExecution
    } = bottomExecutionConfig;

    return {
      ...lockedExecution,
      selection: { onChange: applySourceProviderTuple },
      provider: { ...lockedProvider, selectedId: thread.providerId },
    };
  }, [applySourceProviderTuple, bottomExecutionConfig, thread.providerId]);

  const bottomPermissionConfig = useMemo(
    () => ({
      value: hasConcreteDefaultExecutionOptions ? permissionMode : undefined,
      options: hasConcreteDefaultExecutionOptions ? permissionModeOptions : [],
      onChange: setPermissionMode,
      supported:
        hasConcreteDefaultExecutionOptions && supportsPermissionModeSelection,
    }),
    [
      hasConcreteDefaultExecutionOptions,
      permissionMode,
      permissionModeOptions,
      setPermissionMode,
      supportsPermissionModeSelection,
    ],
  );

  const {
    queuedPluginComposerHost: queuedMessagePluginComposerHost,
    inlineEditor: queuedMessageEditor,
  } = useFollowUpInlineQueuedEditor({
    controller: followUpController,
    queuedComposerProviderId: thread.providerId,
    supportsServiceTier,
    bottomExecutionConfig,
    bottomPermissionConfig,
    permissionLocked: false,
    inlineComposerId: `${THREAD_DETAIL_COMPOSER_TEXTAREA_ID}-queued`,
    historyResetKeyPrefix: thread.id,
    collapseResetKeyPrefix: "queued-message",
    compactPromptPlaceholder,
    promptPlaceholder,
    runtimeDisplayStatus,
    inlineTypeahead: inlineTypeaheadConfig,
    inlinePromptActions,
    isUpdateQueuedMessagePending,
    onSaveInlineQueuedMessage: handleSaveInlineQueuedMessage,
  });

  const activePromptModeCard = useMemo(
    () => (
      <ThreadPromptModeCard
        activePromptMode={activePromptMode}
        isExitPending={false}
        isExpanded={isPromptModeExpanded}
        onExitPlanMode={handleCancelPlan}
        onToggle={() => setIsPromptModeExpanded((value) => !value)}
      />
    ),
    [activePromptMode, handleCancelPlan, isPromptModeExpanded],
  );

  usePublishPluginComposerHost(
    queuedMessageEditor
      ? queuedMessagePluginComposerHost
      : normalPluginComposerHost,
  );
  const sentMessageEditOperationId = sentMessageEdit?.operationId ?? null;

  const sentMessageSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId: thread.providerId,
        selectedThreadModel: sentMessageModel,
        reasoningLevel: sentMessageReasoningLevel,
        serviceTier: sentMessageServiceTier,
        supportsServiceTier,
        permissionMode: sentMessagePermissionMode,
      }),
    [
      sentMessageModel,
      sentMessagePermissionMode,
      sentMessageReasoningLevel,
      sentMessageServiceTier,
      supportsServiceTier,
      thread.providerId,
    ],
  );

  const sentMessageComposerSelection = useComposerHostSelection(
    `sent-message:${thread.id}:${sentMessageEditOperationId}`,
    sentMessageSelection,
  );

  const sentMessagePluginComposerHost =
    useMemo<PluginComposerHost | null>(() => {
      if (sentMessageEditOperationId === null) {
        return null;
      }

      const operationId = sentMessageEditOperationId;

      return {
        scope: { kind: "thread", threadId: thread.id },
        textEffectKey: `sent-message:${thread.id}:${operationId}`,
        getCurrent: () =>
          readSentMessageEditDraft(
            sentMessageEditRef,
            operationId,
            ENDED_EDIT_SESSION_DRAFT,
          ),
        subscribeDraft: subscribeSentMessageEditDraft,
        getSelection: sentMessageComposerSelection.getSelection,
        subscribeSelection: sentMessageComposerSelection.subscribeSelection,
        setDraft: (nextDraft) =>
          writeSentMessageEditDraft(sentMessageEditRef, operationId, nextDraft),
        isAvailable: () =>
          sentMessageEditRef.current?.operationId === operationId,
        focus: focusInlinePluginComposer,
        submit: async () => {
          handleSentMessageEditSubmit();
        },
      };
    }, [
      focusInlinePluginComposer,
      handleSentMessageEditSubmit,
      sentMessageComposerSelection,
      sentMessageEditOperationId,
      sentMessageEditRef,
      subscribeSentMessageEditDraft,
      thread.id,
    ]);

  const sentMessageControls = useMemo(
    () =>
      sentMessageEdit
        ? inlineMessageExecutionControls({
            current: {
              model: sentMessageModel,
              permissionMode: hasConcreteDefaultExecutionOptions
                ? sentMessagePermissionMode
                : undefined,
              reasoningLevel: sentMessageReasoningLevel,
              serviceTier: sentMessageServiceTier,
            },
            execution: bottomExecutionConfig,
            permission: bottomPermissionConfig,
            permissionLocked: !hasConcreteDefaultExecutionOptions,
            providerId: thread.providerId,
            onPatch: (next) =>
              sentMessageEdit.updateExecution?.((current) => ({
                ...current,
                ...next,
              })),
          })
        : null,
    [
      bottomExecutionConfig,
      bottomPermissionConfig,
      hasConcreteDefaultExecutionOptions,
      sentMessageEdit,
      sentMessageModel,
      sentMessagePermissionMode,
      sentMessageReasoningLevel,
      sentMessageServiceTier,
      thread.providerId,
    ],
  );

  const sentMessageEditorPortal = useMemo(() => {
    if (
      !sentMessageEdit?.hostElement ||
      !sentMessagePluginComposerHost ||
      !sentMessageControls
    ) {
      return null;
    }

    const { draft, hostElement, operationId } = sentMessageEdit;

    const isSentMessageCrossProviderHandoff =
      bottomExecutionConfig.provider.selectedId !== thread.providerId;

    return createPortal(
      <InlineMessageEditorFrame
        cancelLabel="Stop editing sent message"
        label="Editing message"
        onCancel={sentMessageEdit.onCancel}
        variant="cap"
      >
        {buildInlineDraftComposer({
          attachments: {
            items: draft.attachments,
            projectId,
            isAttaching: isAttachingSentMessageFiles,
            pendingUploads: sentMessagePendingUploads,
            error: sentMessageAttachmentError,
            targetHostId: environmentHostId,
            onAttachFiles: handleAttachSentMessageFiles,
            onUpdate: (update) => {
              sentMessageEdit.updateDraft((current) => ({
                ...current,
                attachments: update(current.attachments),
              }));
            },
          },
          canModifierSubmit: canSubmitSentMessageEdit,
          compactPromptPlaceholder: "Edit message",
          composerId: `${THREAD_DETAIL_COMPOSER_TEXTAREA_ID}-sent-${operationId}`,
          draft,
          editFocusNonce,
          execution: sentMessageControls.execution,
          executionReadOnly: isSentMessageCrossProviderHandoff,
          focusSessionKey: operationId,
          historyResetKey: `${thread.id}:${operationId}`,
          isSubmitting: sentMessageEdit.isSubmitting,
          onChangeMessage: (text, mentions) =>
            sentMessageEdit.updateDraft((current) => ({
              ...current,
              text,
              mentions,
            })),
          onEscape: sentMessageEdit.onCancel,
          onSelectHistoryEntry: (nextDraft) =>
            createCoreComposerActions(
              sentMessagePluginComposerHost,
            ).restoreDraft(nextDraft),
          permission: sentMessageControls.permission,
          permissionReadOnly:
            !hasConcreteDefaultExecutionOptions ||
            isSentMessageCrossProviderHandoff,
          pluginComposerHost: sentMessagePluginComposerHost,
          promptActions: inlinePromptActions,
          promptPlaceholder: "Edit message",
          submit: handleSentMessageEditSubmit,
          submitMode: sentMessageEditSubmitMode,
          submitTitle: "Submit edit (Enter)",
          suppressPluginComposerCustomizations: true,
          textEffects: sentMessageComposerTextEffects,
          threadRuntimeDisplayStatus: runtimeDisplayStatus,
          typeahead: inlineTypeaheadConfig,
          collapseResetKey: `sent-message:${operationId}`,
        })}
      </InlineMessageEditorFrame>,
      hostElement,
    );
  }, [
    bottomExecutionConfig.provider.selectedId,
    canSubmitSentMessageEdit,
    environmentHostId,
    editFocusNonce,
    handleAttachSentMessageFiles,
    handleSentMessageEditSubmit,
    hasConcreteDefaultExecutionOptions,
    isAttachingSentMessageFiles,
    sentMessagePendingUploads,
    projectId,
    inlinePromptActions,
    runtimeDisplayStatus,
    sentMessageAttachmentError,
    sentMessageComposerTextEffects,
    sentMessageControls,
    sentMessageEdit,
    sentMessageEditSubmitMode,
    sentMessagePluginComposerHost,
    thread.id,
    thread.providerId,
    inlineTypeaheadConfig,
  ]);

  const childPendingInteractionBanners = useMemo(
    () =>
      childPendingInteractions.map((item) => (
        <ThreadPendingInteractionBanners
          key={item.childThreadId}
          interactions={item.interactions}
          sourceThread={{ href: item.href, title: item.childTitle }}
          threadId={item.childThreadId}
        />
      )),
    [childPendingInteractions],
  );

  const queuedMessagesAwaitingCompaction =
    useQueuedMessagesAwaitingCompaction();

  const composerWorking =
    queuedMessagesAwaitingCompaction.length === 0 ? working : null;

  const timelineOwnsTodos =
    composerWorking === "timeline" ||
    Boolean(
      composerWorking &&
      composerWorking.pendingTodos &&
      composerWorking.pendingTodos.items.length > 0,
    );

  const { childThreads, setBannerRows } =
    useComposerChildThreads(allChildThreads);

  const hasChildActivity = !shouldHideComposer && childThreads.length > 0;

  const foregroundActivity =
    hasChildActivity &&
    composerWorking !== "timeline" &&
    composerWorking?.kind === "detail"
      ? composerWorking
      : null;

  const backgroundActivity = useMemo(
    () => (
      <ThreadBackgroundCommandsCard
        commands={activeBackgroundCommands}
        childThreads={shouldHideComposer ? [] : childThreads}
        foregroundActivity={foregroundActivity}
        isExpanded={isBackgroundCommandsExpanded}
        onToggle={() => setIsBackgroundCommandsExpanded((value) => !value)}
      />
    ),
    [
      activeBackgroundCommands,
      childThreads,
      foregroundActivity,
      isBackgroundCommandsExpanded,
      shouldHideComposer,
    ],
  );

  const promptStack = useMemo(
    () => (
      <>
        <ThreadWorkflowStack
          workflows={activeWorkflows}
          isStackExpanded={isWorkflowStackExpanded}
          onToggleStack={() =>
            setWorkflowStackExpandedThreadId((current) =>
              current === thread.id ? null : thread.id,
            )
          }
          expandedWorkflowIds={expandedWorkflowIds}
          onToggleWorkflow={toggleWorkflowExpanded}
        />
        {hasChildActivity ? null : backgroundActivity}
        {shouldHideComposer ? null : activePromptModeCard}
        <ThreadTodoCard
          pendingTodos={
            !timelineOwnsTodos &&
            thread.archivedAt === null &&
            environmentGoneStatus === null
              ? pendingTodos
              : null
          }
          isExpanded={isTodoExpanded}
          onToggle={() => setIsTodoExpanded((value) => !value)}
        />
        {environmentHostId &&
        thread.archivedAt === null &&
        environmentGoneStatus === null ? (
          <ThreadMachineStatus hostId={environmentHostId} />
        ) : null}
        <ThreadPromptContextBanner
          archivedSection={
            thread.archivedAt !== null
              ? {
                  archivedAt: thread.archivedAt,
                  onUnarchive: handleUnarchiveCurrentThread,
                  unarchivePending: false,
                }
              : null
          }
          environmentGoneSection={
            environmentGoneStatus === null
              ? null
              : {
                  status: environmentGoneStatus,
                  ...(canRestoreEnvironment
                    ? {
                        onRestore: handleRestoreCurrentEnvironment,
                        restorePending: false,
                      }
                    : {}),
                }
          }
          parentThreadSection={
            parentThreadSection?.relationship === "handoff"
              ? null
              : parentThreadSection
          }
          expandedSection={expandedBannerSection}
          onToggleSection={handleToggleBannerSection}
        />
        {modelFallback ? (
          <ThreadModelFallbackCard
            key={`${thread.id}:${modelFallback.sourceSeq}`}
            fallback={modelFallback}
            threadId={thread.id}
          />
        ) : null}
      </>
    ),
    [
      environmentHostId,
      expandedBannerSection,
      handleToggleBannerSection,
      handleUnarchiveCurrentThread,
      handleRestoreCurrentEnvironment,
      canRestoreEnvironment,
      environmentGoneStatus,
      activePromptModeCard,
      isTodoExpanded,
      activeWorkflows,
      isWorkflowStackExpanded,
      expandedWorkflowIds,
      toggleWorkflowExpanded,
      backgroundActivity,
      hasChildActivity,
      modelFallback,
      parentThreadSection,
      pendingTodos,
      timelineOwnsTodos,
      shouldHideComposer,
      thread.archivedAt,
      thread.id,
    ],
  );

  const turnStartSubmissionIds = useSyncExternalStore(
    subscribeTurnStartSubmissions,
    readTurnStartSubmissions,
    readTurnStartSubmissions,
  );

  const queuePaused = thread.work?.primary.reason.code === "queue-paused";

  const actionableQueuedMessages = useMemo(
    () =>
      queuedMessages.filter(
        (message) =>
          message.payload.kind !== "retry" &&
          !(
            message.payload.kind === "continuation" &&
            message.waitingOn?.kind !== "server-update" &&
            thread.status === "error"
          ) &&
          !queuedMessageShowsInChat(
            message,
            runtimeDisplayStatus,
            turnStartSubmissionIds,
            queuePaused,
          ),
      ),
    [
      queuedMessages,
      runtimeDisplayStatus,
      turnStartSubmissionIds,
      queuePaused,
      thread.status,
    ],
  );

  const pendingQueueFollowUps = usePendingQueueFollowUps(
    thread.id,
    runtimeDisplayStatus,
    queuedMessages,
  );

  const listedQueuedMessages = useMemo(
    () => [
      ...withoutQueuedMessages(
        actionableQueuedMessages,
        queuedMessagesAwaitingCompaction.filter(
          (message) =>
            message.id !== inlineEditingQueuedMessage?.queuedMessageId,
        ),
      ),
      ...pendingQueueFollowUps,
    ],
    [
      inlineEditingQueuedMessage?.queuedMessageId,
      actionableQueuedMessages,
      pendingQueueFollowUps,
      queuedMessagesAwaitingCompaction,
    ],
  );

  const waitingToSendEntries = useWaitingToSendEntries(thread.id).filter(
    (entry) =>
      outboxEntryPlacement(
        entry,
        thread.id,
        runtimeDisplayStatus,
        turnStartSubmissionIds,
      ) === "card",
  );

  const visibleQueueCount = shouldHideComposer
    ? 0
    : queuedMessagesPending
      ? queuedMessageCount
      : listedQueuedMessages.length;

  const promptQueue = useMemo(
    () =>
      shouldHideComposer ? null : queuedMessagesPending ? (
        <QueuedMessagesPendingCard
          attachedToComposer
          expanded={queueExpanded}
          queuedMessageCount={queuedMessageCount}
        />
      ) : (
        <LazyQueuedMessagesList
          key={thread.id}
          attachedToComposer
          queuedMessages={listedQueuedMessages}
          resolveMentionLink={resolveMentionLink}
          inlineEditor={queuedMessageEditor}
          sendAction={shouldSteerWhenReady ? "steer-when-ready" : "send-now"}
          sendDisabled={
            submitMode.kind === "blocked" ||
            runtimeDisplayStatus === "waiting-for-host" ||
            isFollowUpSubmitting ||
            isQueueMutationPending
          }
          actionDisabled={isQueueMutationPending}
          processingMessageId={displayedProcessingQueuedMessage?.id ?? null}
          processingAction={displayedProcessingQueuedMessage?.action ?? null}
          onSend={handleSendQueuedMessage}
          onReorder={handleReorderQueuedMessage}
          onSetGroupBoundary={handleSetQueuedMessageGroupBoundary}
          onEdit={beginEditQueuedMessage}
          onDelete={handleDeleteQueuedMessage}
          expanded={queueExpanded}
          onExpandedChange={setQueueExpanded}
          waitingStartThreadId={
            thread.status === "pending" ? thread.id : undefined
          }
        />
      ),
    [
      queueExpanded,
      setQueueExpanded,
      handleDeleteQueuedMessage,
      beginEditQueuedMessage,
      handleReorderQueuedMessage,
      handleSendQueuedMessage,
      handleSetQueuedMessageGroupBoundary,
      isFollowUpSubmitting,
      isQueueMutationPending,
      queuedMessageEditor,
      displayedProcessingQueuedMessage,
      queuedMessageCount,
      listedQueuedMessages,
      queuedMessagesPending,
      resolveMentionLink,
      runtimeDisplayStatus,
      shouldSteerWhenReady,
      shouldHideComposer,
      submitMode.kind,
      thread.id,
      thread.status,
    ],
  );

  const showsPendingInteraction =
    (hasPendingInteraction || hasRequiredNativeQuestion) && !shouldHideComposer;

  const hostedDecisionKey = hostedDecision?.key ?? null;
  const hostedDecisionKind = hostedDecision?.kind ?? null;
  const hostedDecisionLabel = hostedDecision?.label ?? "Needs your answer";
  const hostedDecisionPrompt = hostedDecision?.prompt ?? "";
  const hostedDecisionAskedAt = hostedDecision?.askedAt ?? 0;
  const hostedInteractionId = hostedDecision?.interactionId ?? null;

  const hostedDecisionHasError = useDecisionRequestHasError(
    thread.id,
    hostedDecisionKey,
  );

  const expandDecision = decisionPresentation.expand;

  const pendingInteractionNode = useMemo(() => {
    if (!showsPendingInteraction) return null;

    const canStopActiveTurn =
      shouldQueueFollowUpMessage(runtimeDisplayStatus) || isStopRequested;

    const stopInteractionHandler = canStopActiveTurn
      ? handleStopThread
      : undefined;

    if (hostedDecisionKey !== null) {
      const otherBlockingInteractions = blockingPendingInteractions.filter(
        (interaction) =>
          interaction.id !== hostedInteractionId &&
          interaction.payload.kind !== "user_question" &&
          interaction.payload.kind !== "approval",
      );

      return (
        <>
          <DecisionMinimizedBar
            key={hostedDecisionKey}
            threadId={thread.id}
            label={hostedDecisionLabel}
            actionLabel={hostedDecisionKind === "question" ? "Answer" : "Open"}
            prompt={hostedDecisionPrompt}
            providerName={providerName}
            askedAt={hostedDecisionAskedAt}
            hasError={hostedDecisionHasError}
            onAnswer={expandDecision}
            onStop={stopInteractionHandler}
            stopPending={isStopRequested}
          />
          {otherBlockingInteractions.length > 0 ? (
            <ThreadPendingInteractionBanners
              interactions={otherBlockingInteractions}
              threadId={thread.id}
            />
          ) : null}
        </>
      );
    }

    return (
      <>
        <ThreadPendingInteractionBanners
          interactions={blockingPendingInteractions}
          threadId={thread.id}
          providerName={providerName}
          onStop={stopInteractionHandler}
          stopPending={isStopRequested}
        />
        {hasRequiredNativeQuestion ? (
          <NativeThreadAttention
            threadId={thread.id}
            providerName={
              blockingPendingInteractions.length === 0
                ? providerName
                : undefined
            }
            onStop={
              blockingPendingInteractions.length === 0
                ? stopInteractionHandler
                : undefined
            }
            stopPending={isStopRequested}
          />
        ) : null}
      </>
    );
  }, [
    blockingPendingInteractions,
    expandDecision,
    handleStopThread,
    hasRequiredNativeQuestion,
    hostedDecisionAskedAt,
    hostedDecisionHasError,
    hostedDecisionKey,
    hostedDecisionKind,
    hostedDecisionLabel,
    hostedDecisionPrompt,
    hostedInteractionId,
    isStopRequested,
    providerName,
    runtimeDisplayStatus,
    showsPendingInteraction,
    thread.id,
  ]);

  const pinnedPendingInteractionNode =
    pinnedPendingInteractions.length > 0 && !shouldHideComposer ? (
      <ThreadPendingInteractionBanners
        interactions={pinnedPendingInteractions}
        threadId={thread.id}
      />
    ) : null;

  const pendingInteractionStack = activePromptMode
    ? activePromptModeCard
    : null;

  const sessionOptionsControl =
    isHandoffSelection || placedSessionOptions.footer.length === 0 ? null : (
      <SessionOptionsMenu
        options={placedSessionOptions.footer}
        choices={sessionOptionChoices.choices}
        onChange={sessionOptionChoices.choose}
      />
    );

  const inboxReasonParentId =
    thread.parentThreadId ?? thread.lifecycleOwnerThreadId;

  const inboxReasonData = useThreadInboxReasonData(
    thread.id,
    inboxReasonParentId,
  );

  const [localDismissedNeedsYouKey, setLocalDismissedNeedsYouKey] = useState<
    string | null
  >(null);

  const dismissedNeedsYouKey =
    controlledDismissedNeedsYouKey !== undefined
      ? controlledDismissedNeedsYouKey
      : localDismissedNeedsYouKey;

  const setDismissedNeedsYouKey =
    onDismissNeedsYou ?? setLocalDismissedNeedsYouKey;

  const needsYouKey =
    inboxReasonData.needsYou === null
      ? null
      : `${thread.id}:${inboxReasonData.needsYou.latch}`;

  const needsYouDismissed =
    needsYouKey !== null && dismissedNeedsYouKey === needsYouKey;

  const handleDismissNeedsYou = useCallback(() => {
    if (needsYouKey !== null) setDismissedNeedsYouKey(needsYouKey);
  }, [needsYouKey, setDismissedNeedsYouKey]);

  const handleSendExactAskReply = useCallback(
    async (exactReply: string) => {
      await submitDraftProgrammatically(
        { text: exactReply, mentions: [], attachments: [] },
        { experimental_data: null },
        undefined,
        reserveMessageSend(thread.id),
        null,
        false,
        undefined,
        false,
      );
    },
    [reserveMessageSend, submitDraftProgrammatically, thread.id],
  );

  const handleEditExactAskReply = useCallback(
    (exactReply: string) => {
      promptDraft.setTextAndMentions(exactReply, []);
      focusBottomPluginComposer();

      if (needsYouKey !== null) setDismissedNeedsYouKey(needsYouKey);
    },
    [
      focusBottomPluginComposer,
      needsYouKey,
      promptDraft,
      setDismissedNeedsYouKey,
    ],
  );

  const handleOpenProseAskDecision = useCallback(() => {
    const needsYou = inboxReasonData.needsYou;

    if (needsYou === null) return;

    expandDecisionRequest(thread.id, {
      key: proseAskDecisionKey(thread.id, needsYou.latch),
      optional: needsYou.action.kind !== "proposal",
    });
  }, [inboxReasonData.needsYou, thread.id]);

  const canOpenProseAskDecision =
    decisionPresentation.hosted &&
    !hasPendingInteraction &&
    !hasRequiredNativeQuestion &&
    readOnlyViewerPermission === null &&
    inboxReasonData.needsYou !== null;

  const canActOnNeedsYou =
    !shouldHideComposer &&
    !isHandoffSelection &&
    pendingInteractionNode === null;

  const hasDirectNeedsYouAction =
    inboxReasonData.needsYou !== null &&
    !needsYouDismissed &&
    canActOnNeedsYou &&
    (inboxReasonData.needsYou.action.kind === "approve" ||
      inboxReasonData.needsYou.action.kind === "manual");

  const mobileNativeQuestions =
    nativeAttention.data?.questions.filter(
      (question) => question.threadId === thread.id,
    ) ?? [];

  const firstMobileInteraction = orderedPendingInteractions[0];

  const mobileNeedsYouKey =
    !isCompactViewport ||
    shouldHideComposer ||
    readOnlyViewerPermission !== null
      ? null
      : firstMobileInteraction !== undefined
        ? `provider:${orderedPendingInteractions.map((interaction) => interaction.id).join(",")}`
        : mobileNativeQuestions.length > 0
          ? `native:${nativeQuestionSetKey(mobileNativeQuestions)}`
          : needsYouKey === null
            ? null
            : `${needsYouKey}:${inboxReasonData.needsYou?.text ?? ""}`;

  const openMobileDecision =
    hostedDecisionKey !== null
      ? expandDecision
      : canOpenProseAskDecision
        ? handleOpenProseAskDecision
        : null;

  const mobileNeedsYou = useMobileNeedsYouPresentation(
    thread.id,
    mobileNeedsYouKey,
    openMobileDecision ?? undefined,
  );

  const hasMobileNeedsYou = mobileNeedsYouKey !== null;
  const firstMobilePayload = firstMobileInteraction?.payload;

  const mobileNeedsYouText =
    hostedDecisionKey !== null && hostedDecisionPrompt.trim().length > 0
      ? hostedDecisionPrompt
      : firstMobilePayload?.kind === "user_question"
        ? (firstMobilePayload.questions[0]?.prompt ?? "Your answer is needed")
        : firstMobileInteraction !== undefined
          ? "Review the pending request"
          : (mobileNativeQuestions[0]?.question.prompt ??
            inboxReasonData.needsYou?.text ??
            "Your answer is needed");

  const archiveReadinessRow = useMobileArchiveReadinessRow(
    thread,
    isCompactViewport &&
      !hasMobileNeedsYou &&
      !shouldHideComposer &&
      readOnlyViewerPermission === null &&
      !isHandoffSelection,
  );

  const mobileNeedsYouRow =
    hasMobileNeedsYou && mobileNeedsYou.presentation !== "chat" ? (
      <MobileNeedsYouRow
        text={mobileNeedsYouText}
        onReply={openMobileDecision ?? mobileNeedsYou.reply}
        onDismiss={mobileNeedsYou.dismiss}
      />
    ) : null;

  const canStopMobileInteraction =
    shouldQueueFollowUpMessage(runtimeDisplayStatus) || isStopRequested;

  const mobileNativeOrProviderReply =
    openMobileDecision === null &&
    hasMobileNeedsYou &&
    mobileNeedsYou.presentation === "reply" &&
    (orderedPendingInteractions.length > 0 ||
      mobileNativeQuestions.length > 0) ? (
      <MobilePendingInteractionProvider
        onDismiss={mobileNeedsYou.dismiss}
        hideTrigger
      >
        {orderedPendingInteractions.length > 0 ? (
          <ThreadPendingInteractionBanners
            expandFirstOnMobile
            interactions={orderedPendingInteractions}
            threadId={thread.id}
            providerName={providerName}
            onStop={canStopMobileInteraction ? handleStopThread : undefined}
            stopPending={isStopRequested}
          />
        ) : (
          <NativeThreadAttention
            threadId={thread.id}
            providerName={providerName}
            onStop={canStopMobileInteraction ? handleStopThread : undefined}
            stopPending={isStopRequested}
          />
        )}
      </MobilePendingInteractionProvider>
    ) : null;

  const mobileNeedsYouSheet =
    openMobileDecision === null &&
    hasMobileNeedsYou &&
    orderedPendingInteractions.length === 0 &&
    mobileNativeQuestions.length === 0 ? (
      <ResponsiveDrawerShell
        open={mobileNeedsYou.presentation === "reply"}
        srLabel="Needs you"
        contentClassName="max-h-[85dvh] overflow-y-auto rounded-t-xl p-4"
        onOpenChange={(open) => {
          if (!open) mobileNeedsYou.dismiss();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Needs you</h2>
          <Button variant="ghost" size="sm" onClick={mobileNeedsYou.dismiss}>
            Close
          </Button>
        </div>
        <div className="space-y-4 pt-3">
          <ThreadInboxReason
            key={mobileNeedsYouKey}
            section="needs-you"
            expandNeedsYou
            layout="standalone"
            threadId={thread.id}
            parentThreadId={inboxReasonParentId}
            dismissed={false}
            onDismiss={mobileNeedsYou.dismiss}
            onSendExactReply={
              canActOnNeedsYou ? handleSendExactAskReply : undefined
            }
            onEditExactReply={
              canActOnNeedsYou
                ? (reply) => {
                    handleEditExactAskReply(reply);
                    mobileNeedsYou.dismiss();
                  }
                : undefined
            }
            onFocusComposer={() => {
              mobileNeedsYou.dismiss();
              focusBottomPluginComposer();
            }}
          />
        </div>
      </ResponsiveDrawerShell>
    ) : null;

  const handleCompactFirstChange = useCallback(
    (next: boolean) => setFullHistoryThreadId(next ? null : thread.id),
    [thread.id],
  );

  const compactBeforeSend = useMemo(
    () =>
      compactBeforeSendTokens === null
        ? null
        : {
            compactFirst,
            tokens: compactBeforeSendTokens,
            onCompactFirstChange: handleCompactFirstChange,
          },
    [compactBeforeSendTokens, compactFirst, handleCompactFirstChange],
  );

  const bottomContent =
    readOnlyViewerPermission !== null ? (
      <ContinueInOwnChatBar
        threadId={thread.id}
        threadTitle={thread.title ?? thread.titleFallback}
        projectId={projectId}
        sourceEnvironmentId={thread.environmentId}
        defaultProviderId={thread.providerId}
        effectivePermission={readOnlyViewerPermission}
        onReplyWithComment={onReplyWithComment}
      />
    ) : (
      <LiveDraftFollowUpPromptBox
        promptBox={FollowUpPromptBox}
        promptDraft={promptDraft}
        id={THREAD_DETAIL_COMPOSER_TEXTAREA_ID}
        machineId={environmentHostId}
        waitingMachineThreadId={
          thread.status === "pending" && !environmentHostId
            ? thread.id
            : undefined
        }
        attachments={bottomAttachmentsConfig}
        suppressSuggestion={hasDirectNeedsYouAction}
        mobileActionRow={mobileNeedsYouRow ?? archiveReadinessRow}
        mobileArchiveAction={
          isCompactViewport &&
          !shouldHideComposer &&
          readOnlyViewerPermission === null &&
          thread.archivedAt === null &&
          thread.deletedAt === null ? (
            <MobileTwoTapArchiveButton thread={thread} />
          ) : null
        }
        composerLip={
          <>
            {goalBanner}
            {shouldHideComposer || hasMobileNeedsYou ? null : (
              <ThreadInboxReason
                section="needs-you"
                layout="attached"
                threadId={thread.id}
                parentThreadId={inboxReasonParentId}
                dismissed={needsYouDismissed}
                onDismiss={handleDismissNeedsYou}
                onSendExactReply={
                  canActOnNeedsYou ? handleSendExactAskReply : undefined
                }
                onEditExactReply={
                  canActOnNeedsYou ? handleEditExactAskReply : undefined
                }
                onFocusComposer={focusBottomPluginComposer}
                onOpenDecision={
                  canOpenProseAskDecision
                    ? handleOpenProseAskDecision
                    : undefined
                }
              />
            )}
          </>
        }
        attention={
          <>
            <HostConnectionErrorRegistrar notice={hostConnectionNotice} />
            <ThreadWorkErrorRegistrar
              threadId={thread.id}
              work={thread.work}
              suppressSelfFailure={
                thread.status === "error" &&
                thread.archivedAt === null &&
                thread.deletedAt === null
              }
            />
            <ThreadContinueControl
              key={thread.id}
              threadId={thread.id}
              model={effectiveSelectedModel}
              modelOptions={modelOptions}
              moreModelOptions={moreModelOptions}
              onSelectModel={setSelectedModel}
              fallbackErrorText={thread.work?.failures?.[0]?.text ?? null}
              modelControl={
                <ExecutionControls
                  {...compactExecutionConfig}
                  selects="model"
                />
              }
              errored={
                thread.status === "error" &&
                thread.archivedAt === null &&
                thread.deletedAt === null
              }
            />
            {hasNativeAttention &&
            !hasRequiredNativeQuestion &&
            !hasMobileNeedsYou &&
            !shouldHideComposer ? (
              <NativeThreadAttention
                threadId={thread.id}
                expandable={
                  decisionPresentation.hosted &&
                  !hasPendingInteraction &&
                  readOnlyViewerPermission === null
                }
              />
            ) : null}
            {ownerRecovery}
            <ThreadInboxReason
              section="waiting"
              threadId={thread.id}
              parentThreadId={inboxReasonParentId}
            />
            {shouldHideComposer ? (
              <ThreadInboxReason
                section="needs-you"
                layout="standalone"
                threadId={thread.id}
                parentThreadId={inboxReasonParentId}
                dismissed={needsYouDismissed}
                onDismiss={handleDismissNeedsYou}
              />
            ) : null}
            {!shouldHideComposer && thread.deletedAt === null ? (
              <AutomationApprovals surface="chat" threadId={thread.id} />
            ) : null}
            {childPendingInteractionBanners}
            {hasMobileNeedsYou ? null : pinnedPendingInteractionNode}
          </>
        }
        stack={pendingInteractionNode ? pendingInteractionStack : promptStack}
        inlineCompanion={<ThreadCompanionInlineSlot />}
        queue={
          pendingInteractionNode ? null : (
            <>
              <WaitingToSendCard
                entries={waitingToSendEntries}
                attachedToComposer={
                  !shouldHideComposer && queuedMessageEditor === undefined
                }
              />
              {promptQueue}
            </>
          )
        }
        queuedMessageCount={pendingInteractionNode ? 0 : visibleQueueCount}
        pendingInteraction={hasMobileNeedsYou ? null : pendingInteractionNode}
        backgroundActivity={
          hasChildActivity && !pendingInteractionNode
            ? backgroundActivity
            : null
        }
        working={composerWorking}
        activePromptMode={isHandoffSelection ? null : activePromptMode}
        composer={shouldHideComposer ? null : bottomComposerConfig}
        computeCanModifierSubmit={computeCanModifierSubmit}
        sendWouldQueueWhenHasInput={sendWouldQueue}
        clearEditorRef={clearEditorRef}
        pluginComposerHost={normalPluginComposerHost}
        pluginComposerScope={normalPluginComposerHost.scope}
        textEffects={promptTextEffects}
        collapseResetKey={thread.id}
        arrivalHeight={
          arrivesFromPendingChat ? pendingChatArrival.composerHeight : null
        }
        takeArrivalText={arrivesFromPendingChat ? finishTypeAhead : null}
        focusEndKey={bottomFocusEndKey}
        yieldsExistingFocus={bottomYieldsExistingFocus}
        contextWindowUsage={contextWindowUsage ?? null}
        compactBeforeSend={compactBeforeSend}
        autoCompaction={autoCompactionOffer}
        execution={bottomExecutionConfig}
        permission={bottomPermissionConfig}
        sessionOptionsControl={sessionOptionsControl}
        typeahead={typeaheadConfig}
        promptActions={promptActions}
      />
    );

  return (
    <>
      {sentMessageEditorPortal}
      {mobileNativeOrProviderReply}
      {mobileNeedsYouSheet}
      {readOnlyViewerPermission === null &&
        thread.archivedAt === null &&
        thread.deletedAt === null && (
          <ThreadMachineAccess key={thread.id} threadId={thread.id} />
        )}
      <ChildThreadBannerContext.Provider value={setBannerRows}>
        {bottomContent}
      </ChildThreadBannerContext.Provider>
    </>
  );
});
