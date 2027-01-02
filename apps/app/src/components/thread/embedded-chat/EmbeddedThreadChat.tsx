import { isPromptDraftInputEmpty } from "@/hooks/usePromptDraftStorage";
import { useLiveThreadSpeed } from "@/hooks/useLiveThreadSpeed";
import {
  capturePendingVoiceTranscriptions,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type CapturedVoiceTranscriptions,
  type OptimisticVoiceMeta,
} from "@/lib/voice-transcription-store";
import { isRunningThreadRuntimeDisplayStatus } from "@omnyo/client-core";
import { useQueuedMessagesExpanded } from "@/components/promptbox/banner/queued-messages-expanded";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import type { EmbeddedConversation } from "@/lib/embedded-conversation";
import { runComposerDraftSubmission } from "@/lib/run-composer-draft-submission";
import type { CapturedAttachmentUploads } from "@/components/promptbox/usePendingAttachmentUploads";
import type { ComposerSendSlot } from "@/lib/composer-send-queue";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  defaultAppSettings,
  type PromptInput,
  type ThreadQueuedMessage,
} from "@omnyo/domain";
import type { SendMessageDelivery } from "@omnyo/server-contract";
import type { ComposerSubmitOptions, JsonValue } from "@omnyo/plugin-sdk";
import type { ModelPickerSelection } from "@/components/pickers/model-picker-selection";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import type { TimelineScrollViewState } from "@/components/ui/bottom-anchored-scroll-snapshot";
import {
  PageShell,
  THREAD_TIMELINE_SHELL_PROPS,
} from "@/components/ui/page-shell.js";
import { useChatWidthClassName } from "@/lib/chat-width-preference";
import { LazyFollowUpPromptBox } from "@/components/promptbox/LazyFollowUpPromptBox";
import {
  LiveDraftFollowUpPromptBox,
  type LiveDraftFollowUpComposerProps,
} from "@/components/promptbox/LiveDraftFollowUpPromptBox";
import {
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { ThreadMachineAccess } from "@/components/machines/MachineAccessRequestCard";
import { ThreadPendingInteractionBanners } from "@/components/thread/pending-interactions/ThreadPendingInteractionBanner";
import { LazyQueuedMessagesList } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import type { ExecutionPermissionConfig } from "@/components/promptbox/ExecutionControls";
import { buildExecutionControlsProps } from "@/components/promptbox/composer-execution-controls";
import { OverflowFade } from "@/components/ui/overflow-fade";
import {
  ThreadTimelinePanelContent,
  ThreadTimelineSurface,
  type ThreadTimelineAddToChatHandler,
  type ThreadTimelineConsumerMessageAction,
  type ThreadTimelineLinkHandler,
  type ThreadTimelineLocalFileLinkHandler,
  type ThreadTimelineSurfaceProps,
} from "@/components/thread/timeline";
import { CompactionQueuedMessagesProvider } from "@/components/thread/timeline/CompactionQueuedMessages";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import {
  orderPendingInteractions,
  useThread,
  useThreadPendingInteractions,
  useThreadQueuedMessages,
} from "@/hooks/queries/thread-queries";
import { useThreadDefaultExecutionOptions } from "@/hooks/queries/thread-default-execution-options-query";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  useCreateThreadQueuedMessage,
  useSendThreadMessage,
  useStopThread,
} from "@/hooks/mutations/thread-runtime-mutations";
import { useMarkThreadRead } from "@/hooks/mutations/thread-state-mutations";
import { useThreadReadTracking } from "@/hooks/useThreadReadTracking";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import {
  getMutationErrorMessage,
  showMutationErrorToast,
} from "@/lib/mutation-errors";
import type { PromptDraftState } from "@omnyo/client-core";
import type { PromptDraftScope } from "@/hooks/usePromptDraftStorage";
import { appToast } from "@/components/ui/app-toast";
import {
  buildFollowUpSubmitMode,
  canSubmitFollowUpShortcut,
  shouldQueueFollowUpMessage,
} from "@omnyo/client-core";
import {
  SHORT_LIVED_STATUS_DELAY_MS,
  useSustainedFlag,
} from "@/hooks/useSustainedFlag";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useComposerTypeahead } from "./useComposerTypeahead";
import {
  useFollowUpComposerController,
  useFollowUpInlineQueuedEditor,
} from "./useFollowUpComposerController";
import { useQueuedMessageActions } from "./useQueuedMessageActions";

function reportQueuedSendDelivery(delivery: SendMessageDelivery): void {
  if (delivery !== "queued") {
    return;
  }

  appToast.message(
    "Message queued until this thread can take it. It sends by itself; do not send it again.",
  );
}

let pluginComposerHostOwnershipSequence = 0;

function createPluginComposerHostIdentity(scopeIdentity: string): string {
  pluginComposerHostOwnershipSequence += 1;

  return `${scopeIdentity}:ownership:${pluginComposerHostOwnershipSequence}`;
}

interface EmbeddedThreadChatComposerProps {
  draftScope: PromptDraftScope;
  executionDefaultsThreadId: string;
  executionResetKey: string;
  executionEnvironmentId?: string;
  executionEnvironmentHostId?: string;
  permissionPolicy: "editable" | "snapshot";
  pluginComposerBottomScope?: PluginComposerHost["scope"] | null;
  composerIdentity?: string;
  focusRequestKey?: number;
  placeholder?: string;
}

interface EmbeddedThreadChatSharedProps {
  threadId: string;
  projectId: string;
  providerId: string;
  promptContextEnvironmentId: string | null;
  resolveMentionLink: PromptMentionLinkResolver;
  leadingContent?: ReactNode;
  consumerMessageActions?: readonly ThreadTimelineConsumerMessageAction[];
  includePluginMessageActions?: boolean;
  onOpenLink?: ThreadTimelineLinkHandler;
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler;
  workspaceRootPath?: string;
  layout?: "contained" | "document";
  measure?: "panel" | "page";
}

interface EmbeddedThreadChatComposerModeProps extends EmbeddedThreadChatSharedProps {
  variant: "compact";
  surfaceTone?: "background" | "sidebar";
  composer: EmbeddedThreadChatComposerProps;
  conversation?: EmbeddedConversation;
  footer?: never;
}

interface EmbeddedThreadChatHostedFooterProps {
  variant: "hosted-footer";
  footer: ReactNode;
  topOverlay?: ReactNode;
  scrollOverlay?: ReactNode;
  surface: ThreadTimelineSurfaceProps;
  viewState?: TimelineScrollViewState | null;
  composer?: never;
}

type EmbeddedThreadChatProps =
  | EmbeddedThreadChatComposerModeProps
  | EmbeddedThreadChatHostedFooterProps;

export function EmbeddedThreadChat(props: EmbeddedThreadChatProps) {
  if (props.variant === "hosted-footer") {
    return <EmbeddedThreadChatHostedFooter {...props} />;
  }

  return <EmbeddedThreadChatWithComposer {...props} />;
}

function EmbeddedThreadChatHostedFooter({
  footer,
  topOverlay,
  scrollOverlay,
  surface,
  viewState,
}: EmbeddedThreadChatHostedFooterProps) {
  const chatWidthClassName = useChatWidthClassName();

  return (
    <CompactionQueuedMessagesProvider
      runtimeStatus={surface.threadRuntimeDisplayStatus}
      threadId={surface.threadId}
      timelineRows={surface.timelineRows}
    >
      <div
        data-thread-window=""
        className="flex h-full min-h-0 min-w-0 flex-col overflow-clip"
      >
        <PageShell
          key={surface.threadId}
          scrollBehavior="bottom-anchor"
          animateFollowLatest={
            surface.showOngoingIndicator || surface.activeThinking !== null
          }
          {...THREAD_TIMELINE_SHELL_PROPS}
          maxWidthClassName={chatWidthClassName}
          footer={footer}
          topOverlay={topOverlay}
          scrollOverlay={scrollOverlay}
          viewState={viewState}
        >
          <ThreadTimelineSurface {...surface} />
        </PageShell>
      </div>
    </CompactionQueuedMessagesProvider>
  );
}

const EMPTY_QUEUED_MESSAGES: readonly ThreadQueuedMessage[] = [];

function EmbeddedThreadChatWithComposer({
  threadId,
  projectId,
  providerId,
  promptContextEnvironmentId,
  resolveMentionLink,
  leadingContent,
  consumerMessageActions,
  includePluginMessageActions,
  onOpenLink,
  onOpenLocalFileLink,
  workspaceRootPath,
  layout = "contained",
  measure = "panel",
  surfaceTone = "background",
  composer,
  conversation,
}: EmbeddedThreadChatComposerModeProps) {
  const chatWidthClassName = useChatWidthClassName();
  const systemConfigQuery = useSystemConfig();

  const steerActiveThreadOnEnter =
    systemConfigQuery.data?.generalSettings.steerActiveThreadOnEnter ??
    defaultAppSettings.steerActiveThreadOnEnter;

  const surfaceKey = threadId;
  const markThreadRead = useMarkThreadRead();
  const stopThread = useStopThread();
  const sendThreadMessage = useSendThreadMessage();
  const sendThreadMessageAsync = sendThreadMessage.mutateAsync;
  const reserveMessageSend = sendThreadMessage.reserve;
  const createQueuedMessage = useCreateThreadQueuedMessage();
  const threadQuery = useThread(threadId);
  const pendingInteractionsQuery = useThreadPendingInteractions(threadId);

  const composerBlockingPendingInteractions = orderPendingInteractions(
    pendingInteractionsQuery.data,
  ).filter((interaction) => interaction.payload.kind !== "plugin");

  const hasComposerBlockingPendingInteraction =
    composerBlockingPendingInteractions.length > 0;

  useThreadReadTracking({
    markThreadRead,
    thread: threadQuery.data,
  });
  const { data: queuedMessagesData } = useThreadQueuedMessages(threadId);
  const queuedMessages = queuedMessagesData ?? EMPTY_QUEUED_MESSAGES;

  const executionOptionsQuery = useThreadDefaultExecutionOptions(
    composer.executionDefaultsThreadId,
    { enabled: true },
  );

  const defaultExecutionOptions = executionOptionsQuery.data;

  const threadCreationOptions = useThreadCreationOptions({
    enabled: true,
    scope: "component-local",
    environmentId: composer.executionEnvironmentId,
    environmentHostId: composer.executionEnvironmentHostId,
    resetKey: composer.executionResetKey,
    initialProviderId: providerId,
    initialModel: defaultExecutionOptions?.model,
    initialServiceTier: defaultExecutionOptions?.serviceTier,
    initialReasoningLevel: defaultExecutionOptions?.reasoningLevel,
    initialPermissionMode: defaultExecutionOptions?.permissionMode,
  });

  const {
    executionOptionsRouting,
    selectedProviderId,
    setProviderModelReasoning,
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
    modelCatalogIsVerified,
    providers: executionProviders,
    modelLoadFailed,
    modelLoadError,
    modelNotice,
    reasoningOptions,
    isLoadingReasoning,
    permissionModeOptions,
    supportsPermissionModeSelection,
    supportsServiceTier,
    serviceTierOptions,
    isLoadingModels,
    executionInputSources,
  } = threadCreationOptions;

  const changeSessionSpeed = useLiveThreadSpeed({
    threadId,
    value: serviceTier,
    onChange: setServiceTier,
  });

  const selectedExecutionModel = activeModel?.model ?? selectedModel;

  const selectedExecutionServiceTier = supportsServiceTier
    ? serviceTier
    : undefined;

  const snapshotPermissionMode = defaultExecutionOptions?.permissionMode;

  const effectivePermissionMode =
    composer.permissionPolicy === "snapshot"
      ? snapshotPermissionMode
      : permissionMode;

  const displayStatus = threadQuery.data?.runtime.displayStatus ?? "idle";

  const executionRequestFields = useMemo(
    () => ({
      executionInputSources: {
        ...executionInputSources,
        ...(composer.permissionPolicy === "snapshot" &&
        snapshotPermissionMode !== undefined
          ? { permissionMode: "explicit" as const }
          : {}),
      },
      ...(selectedExecutionModel.length > 0
        ? {
            model: selectedExecutionModel,
            reasoningLevel,
            ...(selectedExecutionServiceTier
              ? { serviceTier: selectedExecutionServiceTier }
              : {}),
          }
        : {}),
      ...(effectivePermissionMode !== undefined
        ? { permissionMode: effectivePermissionMode }
        : {}),
    }),
    [
      composer.permissionPolicy,
      effectivePermissionMode,
      executionInputSources,
      reasoningLevel,
      selectedExecutionModel,
      selectedExecutionServiceTier,
      snapshotPermissionMode,
    ],
  );

  const [composerFocusNonce, setComposerFocusNonce] = useState(0);

  const isTurnSubmitting =
    sendThreadMessage.isPending || createQueuedMessage.isPending;

  const [queueExpanded, setQueueExpanded] = useQueuedMessagesExpanded({
    threadId,
    queuedMessages: queuedMessagesData ?? null,
  });

  const followUpController = useFollowUpComposerController({
    ownerThreadId: threadId,
    projectId,
    draftScope: composer.draftScope,
    queuedMessages,
    targetHostId: composer.executionEnvironmentHostId,
  });

  const {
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

  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId,
    providerId,
    environmentId: promptContextEnvironmentId,
    currentThreadId: threadId,
    selectedProviderComposerActions,
    resolveMentionLink,
  });

  const isStopRequested =
    threadQuery.data?.status === "stopping" ||
    (stopThread.isPending && stopThread.variables === threadId);

  const handleStopThread = useCallback(() => {
    stopThread.mutate(threadId);
  }, [stopThread, threadId]);

  const isProvisioning =
    displayStatus === "provisioning" || displayStatus === "starting";

  const isDefaultExecutionOptionsLoading =
    executionOptionsQuery.isPlaceholderData ||
    (defaultExecutionOptions === undefined && executionOptionsQuery.isLoading);

  const {
    processingQueuedMessage,
    queuedMessageActionPending,
    isUpdateQueuedMessagePending,
    sendQueuedMessageById,
    handleSaveInlineQueuedMessage,
    handleDeleteQueuedMessage,
    handleReorderQueuedMessage,
    handleSetQueuedMessageGroupBoundary,
  } = useQueuedMessageActions({
    threadId,
    queuedMessages,
    sendProcessingPersistence: "clear-on-settle",
    onSaveSuccess: () => setInlineAttachmentError(null),
    inlineEditingQueuedMessage,
    beginQueuedMessageEditSave,
    dismissInlineQueuedMessageEditor,
  });

  const clearEditorRef = useRef<(() => void) | null>(null);
  const clearSubmittedDraft = promptDraft.clearIfCurrentMatches;
  const restoreFailedDraft = promptDraft.restoreFailedDraft;

  const submitMode = useMemo<LiveDraftFollowUpComposerProps["submitMode"]>(
    () =>
      buildFollowUpSubmitMode({
        hasPendingInteraction: hasComposerBlockingPendingInteraction,
        isDefaultExecutionOptionsLoading: false,
        isStopRequested,
        onStop: handleStopThread,
        runtimeDisplayStatus: displayStatus,
      }),
    [
      displayStatus,
      hasComposerBlockingPendingInteraction,
      handleStopThread,
      isStopRequested,
    ],
  );

  const defaultSendOrQueueInput = useCallback(
    async (
      input: PromptInput[],
      prepareInput?: () => Promise<PromptInput[]>,
      options?: { sendNow?: true },
      pendingVoice?: OptimisticVoiceMeta | null,
    ) => {
      if (shouldQueueFollowUpMessage(displayStatus) && !options?.sendNow) {
        await createQueuedMessage.mutateAsync({
          id: threadId,
          input,
          ...(pendingVoice ? { pendingVoice } : {}),
          prepareInput,
          ...executionRequestFields,
        });

        return;
      }

      const result = await sendThreadMessage.mutateAsync({
        id: threadId,
        input,
        ...(pendingVoice ? { pendingVoice } : {}),
        prepareInput,
        mode: "queue-if-active",
        ...options,
        ...executionRequestFields,
      });

      reportQueuedSendDelivery(
        result.delivery === "stored" || result.delivery === "waiting"
          ? "sent"
          : result.delivery,
      );
    },
    [
      createQueuedMessage,
      displayStatus,
      executionRequestFields,
      sendThreadMessage,
      threadId,
    ],
  );

  const submitDraftProgrammatically = useCallback(
    async (
      submittedDraft: PromptDraftState,
      options: ComposerSubmitOptions,
      pluginSubmission: { pluginId: string; data: JsonValue } | undefined,
      sendReservation?: ComposerSendSlot,
      capturedUploads: CapturedAttachmentUploads | null = null,
      clearCurrentDraft = false,
      pendingVoice: CapturedVoiceTranscriptions | null = null,
    ) => {
      await runComposerDraftSubmission({
        scope: composer.draftScope,
        conversation,
        draft: submittedDraft,
        uploads: capturedUploads,
        pendingVoice,
        sendReservation,
        clearDraft: clearCurrentDraft
          ? { kind: "always", clear: clearSubmittedDraft }
          : { kind: "none" },
        clearAttachmentError: () => setBottomAttachmentError(null),
        restoreFailedDraft,
        shouldRestoreFailed: () => pendingVoice === null,
        onPrepare: (submission) => {
          if (
            submission.input.length === 0 &&
            submission.pendingVoice === null
          ) {
            throw new Error("Type a message before submitting it.");
          }

          return "continue";
        },
        onDispatch: async (submission) => {
          const result = await sendThreadMessageAsync({
            id: threadId,
            ...(sendReservation === undefined ? {} : { sendReservation }),
            input: submission.input,
            ...(submission.pendingVoice === null
              ? {}
              : { pendingVoice: submission.pendingVoice }),
            prepareInput: submission.prepareInput,
            mode: "queue-if-active",
            ...executionRequestFields,
            ...(options.sendAt === undefined ? {} : { sendAt: options.sendAt }),
            ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
          });

          reportQueuedSendDelivery(
            result.delivery === "stored" || result.delivery === "waiting"
              ? "sent"
              : result.delivery,
          );
        },
        onError: (error) => {
          throw new Error(
            getMutationErrorMessage({
              error,
              fallbackMessage: "Failed to submit message",
              lifecycleOperation: "send_message",
            }),
          );
        },
        rethrowError: true,
      });
    },
    [
      composer.draftScope,
      conversation,
      executionRequestFields,
      clearSubmittedDraft,
      restoreFailedDraft,
      sendThreadMessageAsync,
      setBottomAttachmentError,
      threadId,
    ],
  );

  const submitProgrammatically = useCallback(
    (
      options: ComposerSubmitOptions,
      pluginSubmission: { pluginId: string; data: JsonValue } | undefined,
    ) =>
      submitDraftProgrammatically(
        promptDraft.getCurrent(),
        options,
        pluginSubmission,
        undefined,
        captureBottomUploads(),
        true,
      ),
    [captureBottomUploads, promptDraft, submitDraftProgrammatically],
  );

  const submitProgrammaticallyRef = useLatestRef(submitProgrammatically);

  const handleSubmit = useCallback(
    (options?: { sendNow?: true }) => {
      const capturedVoice = capturePendingVoiceTranscriptions(
        promptDraft.storageKey,
      );

      void runComposerDraftSubmission({
        scope: composer.draftScope,
        conversation,
        draft: promptDraft.getCurrent(),
        uploads: captureBottomUploads(),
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
        onDispatch: (submission) =>
          defaultSendOrQueueInput(
            submission.input,
            submission.prepareInput,
            options,
            submission.pendingVoice,
          ),
        onError: (error) => {
          if (error instanceof VoiceTranscriptionCancelledError) return;

          if (error instanceof VoiceTranscriptionFailedError) {
            capturedVoice?.restore();

            return;
          }

          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to send message",
            lifecycleOperation: shouldQueueFollowUpMessage(displayStatus)
              ? "queue_message"
              : "send_message",
          });
        },
      });
    },
    [
      composer.draftScope,
      conversation,
      captureBottomUploads,
      defaultSendOrQueueInput,
      displayStatus,
      promptDraft,
      setBottomAttachmentError,
    ],
  );

  const isQueueMutationPending = queuedMessageActionPending;

  const handleSendQueuedMessage = useCallback(
    (queuedMessageId: string) => {
      void sendQueuedMessageById({
        guard: "exists",
        messageId: queuedMessageId,
        mode: isProvisioning ? "steer" : "auto",
      });
    },
    [isProvisioning, sendQueuedMessageById],
  );

  const computeCanModifierSubmit = useCallback(
    (hasDraftInput: boolean) =>
      canSubmitFollowUpShortcut({
        hasPromptDraftInput: hasDraftInput,
        isFollowUpSubmitting: false,
        isQueueMutationPending: hasDraftInput ? false : isQueueMutationPending,
        queuedMessageCount: queuedMessages.length,
        runtimeDisplayStatus: displayStatus,
        submitModeKind: submitMode.kind,
      }),
    [
      displayStatus,
      isQueueMutationPending,
      queuedMessages.length,
      submitMode.kind,
    ],
  );

  const canSubmitModifierShortcut = computeCanModifierSubmit(true);

  const handleModifierSubmit = useCallback(
    (options?: { sendNow?: true }) => {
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

      void runComposerDraftSubmission({
        scope: composer.draftScope,
        conversation,
        draft: currentDraft,
        uploads: captureBottomUploads(),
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
          if (
            submission.input.length === 0 &&
            submission.pendingVoice === null
          ) {
            const nextQueuedMessage = queuedMessages[0];

            if (nextQueuedMessage) {
              void sendQueuedMessageById({
                guard: "current-head",
                messageId: nextQueuedMessage.id,
                mode: "steer",
              });
            }

            return "abort";
          }

          return "continue";
        },
        onDispatch: async (submission) => {
          const result = await sendThreadMessage.mutateAsync({
            id: threadId,
            input: submission.input,
            ...(submission.pendingVoice === null
              ? {}
              : { pendingVoice: submission.pendingVoice }),
            prepareInput: submission.prepareInput,
            mode: "steer-if-active",
            ...options,
            ...executionRequestFields,
          });

          reportQueuedSendDelivery(
            result.delivery === "stored" || result.delivery === "waiting"
              ? "sent"
              : result.delivery,
          );
        },
        onError: (error) => {
          if (error instanceof VoiceTranscriptionCancelledError) return;

          if (error instanceof VoiceTranscriptionFailedError) {
            capturedVoice?.restore();

            return;
          }

          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to send message",
            lifecycleOperation: "send_message",
          });
        },
      });
    },
    [
      composer.draftScope,
      conversation,
      bottomPendingUploads.length,
      captureBottomUploads,
      computeCanModifierSubmit,
      executionRequestFields,
      promptDraft,
      queuedMessages,
      sendQueuedMessageById,
      sendThreadMessage,
      setBottomAttachmentError,
      threadId,
    ],
  );

  const composerActions = useMemo(
    () =>
      createCoreComposerActions({
        getCurrent: promptDraft.getCurrent,
        setDraft: promptDraft.setDraft,
        focus: () => setComposerFocusNonce((nonce) => nonce + 1),
      }),
    [promptDraft.getCurrent, promptDraft.setDraft],
  );

  const handleAddToChat = useCallback<ThreadTimelineAddToChatHandler>(
    (text, attachments, mentions) => {
      composerActions.addQuote(text, attachments, mentions);
      composerActions.focus();
    },
    [composerActions],
  );

  const restoreHistoryDraft = composerActions.restoreDraft;

  const bottomScope = composer.pluginComposerBottomScope ?? null;

  const bottomComposerHostIdentity = useMemo(
    () =>
      createPluginComposerHostIdentity(
        `${composer.composerIdentity ?? surfaceKey}:bottom:active`,
      ),
    [composer.composerIdentity, surfaceKey],
  );

  const activeBottomComposerIdentityRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeBottomComposerIdentityRef.current = bottomComposerHostIdentity;

    return () => {
      if (
        activeBottomComposerIdentityRef.current === bottomComposerHostIdentity
      ) {
        activeBottomComposerIdentityRef.current = null;
      }
    };
  }, [bottomComposerHostIdentity]);
  const subscribeBottomDraft = useComposerHostDraftNotifier(promptDraft);

  const bottomSelection = useMemo(
    () => ({
      ...(selectedProviderId ? { providerId: selectedProviderId } : {}),
      ...(selectedExecutionModel ? { model: selectedExecutionModel } : {}),
      reasoningLevel,
      ...(selectedExecutionServiceTier !== undefined
        ? { serviceTier: selectedExecutionServiceTier }
        : {}),
      ...(effectivePermissionMode !== undefined
        ? { permissionMode: effectivePermissionMode }
        : {}),
    }),
    [
      effectivePermissionMode,
      reasoningLevel,
      selectedExecutionModel,
      selectedExecutionServiceTier,
      selectedProviderId,
    ],
  );

  const { getSelection, subscribeSelection } = useComposerHostSelection(
    bottomComposerHostIdentity,
    bottomSelection,
  );

  const setStoredPromptDraft = promptDraft.setDraft;
  const getStoredPromptDraft = promptDraft.getCurrent;
  const storedPromptDraftKey = promptDraft.storageKey;

  const bottomPluginComposerHost = useMemo<PluginComposerHost | null>(() => {
    if (bottomScope === null) return null;
    const identity = bottomComposerHostIdentity;

    return {
      scope: bottomScope,
      draftScope: composer.draftScope,
      textEffectKey: storedPromptDraftKey,
      getCurrent: getStoredPromptDraft,
      subscribeDraft: subscribeBottomDraft,
      getSelection,
      subscribeSelection,
      setDraft: setStoredPromptDraft,
      submit: (options, pluginSubmission) =>
        submitProgrammaticallyRef.current(options, pluginSubmission),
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
        ),
      captureAttachments: captureBottomUploads,
      captureVoiceTranscriptions: () =>
        capturePendingVoiceTranscriptions(promptDraft.storageKey),
      reserveSubmission: () => reserveMessageSend(threadId),
      focus: () => {
        if (activeBottomComposerIdentityRef.current === identity) {
          setComposerFocusNonce((nonce) => nonce + 1);
        }
      },
    };
  }, [
    composer.draftScope,
    captureBottomUploads,
    bottomComposerHostIdentity,
    bottomScope,
    getStoredPromptDraft,
    getSelection,
    setStoredPromptDraft,
    storedPromptDraftKey,
    promptDraft.storageKey,
    submitProgrammaticallyRef,
    submitDraftProgrammatically,
    reserveMessageSend,
    threadId,
    subscribeBottomDraft,
    subscribeSelection,
  ]);

  const bottomComposerTextEffects = useComposerTextEffects(
    bottomPluginComposerHost?.textEffectKey ?? null,
  );

  const isProvisioningSustained = useSustainedFlag(
    isProvisioning,
    SHORT_LIVED_STATUS_DELAY_MS,
  );

  const composerPlaceholder = isStopRequested
    ? "Stopping thread..."
    : isProvisioningSustained
      ? "Provisioning thread..."
      : (composer.placeholder ?? "Reply…");

  const bottomComposerConfig = useMemo<LiveDraftFollowUpComposerProps>(
    () => ({
      history: {
        entries: [],
        onSelectEntry: restoreHistoryDraft,
      },
      isFollowUpSubmitting: false,
      onModifierSubmit: handleModifierSubmit,
      onSubmit: handleSubmit,
      compactPromptPlaceholder: composerPlaceholder,
      promptPlaceholder: composerPlaceholder,
      canModifierSubmit: canSubmitModifierShortcut,
      steerActiveThreadOnEnter,
      submitMode,
      threadRuntimeDisplayStatus: displayStatus,
    }),
    [
      canSubmitModifierShortcut,
      composerPlaceholder,
      displayStatus,
      handleModifierSubmit,
      handleSubmit,
      restoreHistoryDraft,
      steerActiveThreadOnEnter,
      submitMode,
    ],
  );

  const applySameProviderTuple = useCallback(
    (selection: ModelPickerSelection) => {
      if (selection.providerId !== selectedProviderId) return;
      setProviderModelReasoning(selection);
    },
    [selectedProviderId, setProviderModelReasoning],
  );

  const bottomExecutionConfig = useMemo(
    () =>
      buildExecutionControlsProps({
        providerRouting: executionOptionsRouting,
        providers: executionProviders,
        modelCatalogIsVerified,
        catalogModelOptions,
        onApplySelection: applySameProviderTuple,
        providerOptions,
        selectedProviderId,
        hasMultipleProviders,
        activeModel,
        selectedModel,
        modelOptions,
        moreModelOptions,
        isLoadingModels: isLoadingModels || isDefaultExecutionOptionsLoading,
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
      }),
    [
      activeModel,
      applySameProviderTuple,
      catalogModelOptions,
      changeSessionSpeed,
      executionOptionsRouting,
      executionProviders,
      hasMultipleProviders,
      isDefaultExecutionOptionsLoading,
      isLoadingModels,
      isLoadingReasoning,
      modelCatalogIsVerified,
      modelLoadError,
      modelLoadFailed,
      modelNotice,
      modelOptions,
      moreModelOptions,
      providerOptions,
      reasoningLevel,
      reasoningOptions,
      selectedModel,
      selectedProviderId,
      serviceTier,
      serviceTierOptions,
      setReasoningLevel,
      setSelectedModel,
      supportsServiceTier,
    ],
  );

  const bottomPermissionConfig = useMemo<ExecutionPermissionConfig>(
    () =>
      composer.permissionPolicy === "snapshot"
        ? {
            value: snapshotPermissionMode,
            options: permissionModeOptions,
            onChange: () => {},
            supported: supportsPermissionModeSelection,
          }
        : {
            value: permissionMode,
            options: permissionModeOptions,
            onChange: setPermissionMode,
            supported: supportsPermissionModeSelection,
          },
    [
      composer.permissionPolicy,
      permissionMode,
      permissionModeOptions,
      setPermissionMode,
      snapshotPermissionMode,
      supportsPermissionModeSelection,
    ],
  );

  const { inlineEditor } = useFollowUpInlineQueuedEditor({
    controller: followUpController,
    queuedComposerProviderId: selectedProviderId,
    supportsServiceTier,
    bottomExecutionConfig,
    bottomPermissionConfig,
    permissionLocked: composer.permissionPolicy === "snapshot",
    collapseResetKeyPrefix: `${surfaceKey}:queued-message`,
    compactPromptPlaceholder: composerPlaceholder,
    promptPlaceholder: composerPlaceholder,
    runtimeDisplayStatus: displayStatus,
    inlineTypeahead: typeaheadConfig,
    inlinePromptActions: promptActions,
    isUpdateQueuedMessagePending,
    onSaveInlineQueuedMessage: handleSaveInlineQueuedMessage,
    uniqueInlineHostOwnership: true,
    useUpdaterCommitForInlineDraft: true,
  });

  const queuedMessagesStack = useMemo(
    () =>
      queuedMessages.length > 0 && !hasComposerBlockingPendingInteraction ? (
        <LazyQueuedMessagesList
          attachedToComposer
          queuedMessages={queuedMessages}
          resolveMentionLink={resolveMentionLink}
          inlineEditor={inlineEditor}
          sendAction={isProvisioning ? "steer-when-ready" : "send-now"}
          sendDisabled={
            submitMode.kind === "blocked" || queuedMessageActionPending
          }
          actionDisabled={queuedMessageActionPending}
          processingMessageId={processingQueuedMessage?.id ?? null}
          processingAction={processingQueuedMessage?.action ?? null}
          onSend={handleSendQueuedMessage}
          onReorder={handleReorderQueuedMessage}
          onSetGroupBoundary={handleSetQueuedMessageGroupBoundary}
          onEdit={beginEditQueuedMessage}
          onDelete={handleDeleteQueuedMessage}
          expanded={queueExpanded}
          onExpandedChange={setQueueExpanded}
          waitingStartThreadId={
            threadQuery.data?.status === "pending" ? threadId : undefined
          }
        />
      ) : null,
    [
      beginEditQueuedMessage,
      handleDeleteQueuedMessage,
      queueExpanded,
      setQueueExpanded,
      handleReorderQueuedMessage,
      handleSendQueuedMessage,
      handleSetQueuedMessageGroupBoundary,
      inlineEditor,
      isProvisioning,
      processingQueuedMessage?.action,
      processingQueuedMessage?.id,
      hasComposerBlockingPendingInteraction,
      queuedMessageActionPending,
      queuedMessages,
      resolveMentionLink,
      submitMode.kind,
      threadId,
      threadQuery.data?.status,
    ],
  );

  const surfaceClassName =
    surfaceTone === "sidebar" ? "bg-sidebar" : "bg-background";

  const canStopActiveTurn =
    shouldQueueFollowUpMessage(displayStatus) || isStopRequested;

  const pendingInteractionBanner = hasComposerBlockingPendingInteraction ? (
    <ThreadPendingInteractionBanners
      interactions={composerBlockingPendingInteractions}
      threadId={threadId}
      providerName={
        executionProviders.find((provider) => provider.id === providerId)
          ?.displayName ?? providerId
      }
      onStop={canStopActiveTurn ? handleStopThread : undefined}
      stopPending={isStopRequested}
    />
  ) : null;

  const [timelineWorkingVisible, setTimelineWorkingVisible] = useState(false);

  const footer = (
    <div className={cn("relative", surfaceClassName)}>
      <OverflowFade placement="above" tone={surfaceTone} />
      <div className="px-4 pb-4 pt-2">
        <ThreadMachineAccess key={threadId} threadId={threadId} />
        <LiveDraftFollowUpPromptBox
          promptBox={LazyFollowUpPromptBox}
          promptDraft={promptDraft}
          clearEditorRef={clearEditorRef}
          computeCanModifierSubmit={computeCanModifierSubmit}
          attachments={bottomAttachmentsConfig}
          attention={null}
          stack={null}
          working={timelineWorkingVisible ? "timeline" : null}
          queue={queuedMessagesStack}
          editingQueue={Boolean(inlineEditor && queuedMessagesStack)}
          queuedMessageCount={
            hasComposerBlockingPendingInteraction ? 0 : queuedMessages.length
          }
          pendingInteraction={pendingInteractionBanner}
          composer={bottomComposerConfig}
          pluginComposerHost={bottomPluginComposerHost}
          pluginComposerScope={bottomPluginComposerHost?.scope ?? null}
          textEffects={bottomComposerTextEffects}
          contextWindowUsage={null}
          execution={bottomExecutionConfig}
          permission={bottomPermissionConfig}
          permissionReadOnly={composer.permissionPolicy === "snapshot"}
          typeahead={typeaheadConfig}
          promptActions={promptActions}
          collapseResetKey={surfaceKey}
          focusEndKey={
            composer.focusRequestKey === undefined
              ? composerFocusNonce
              : `${composerFocusNonce}:${composer.focusRequestKey}`
          }
          isPrimaryComposer={false}
        />
      </div>
    </div>
  );

  const maxWidthClassName =
    measure === "page" ? chatWidthClassName : "max-w-none";

  const timelineBody = (
    <ThreadTimelinePanelContent
      displayedPendingInteractions={composerBlockingPendingInteractions}
      isTurnSubmitting={isTurnSubmitting}
      leadingContent={leadingContent}
      consumerMessageActions={consumerMessageActions}
      includePluginMessageActions={includePluginMessageActions}
      onOpenLink={onOpenLink}
      onOpenLocalFileLink={onOpenLocalFileLink}
      onMessageAddToChat={handleAddToChat}
      onSelectionAddToChat={handleAddToChat}
      projectId={projectId}
      resolveMentionLink={resolveMentionLink}
      onWorkingVisibilityChange={setTimelineWorkingVisible}
      threadId={threadId}
      conversation={conversation}
      workspaceRootPath={workspaceRootPath}
    />
  );

  if (layout === "document") {
    return (
      <div
        key={surfaceKey}
        data-thread-window=""
        data-surface-tone={surfaceTone}
        className={cn("flex min-w-0 flex-col", surfaceClassName)}
      >
        <div
          className={cn(
            "mx-auto flex w-full min-w-0 flex-col",
            measure === "page" ? "px-4 pb-3 pt-3" : "px-2 pb-3 pt-3",
            maxWidthClassName,
          )}
        >
          {timelineBody}
        </div>
        <div className="sticky bottom-0 z-20">{footer}</div>
      </div>
    );
  }

  return (
    <div
      data-thread-window=""
      data-surface-tone={surfaceTone}
      className="flex min-h-0 flex-1 flex-col"
    >
      <BottomAnchoredScrollBody
        key={surfaceKey}
        scrollAreaClassName={cn(surfaceClassName, "scroll-pt-4")}
        contentClassName={
          measure === "page" ? "pb-3 !pt-4" : "!px-2 pb-3 !pt-4"
        }
        maxWidthClassName={maxWidthClassName}
        footer={footer}
        animateFollowLatest={
          isTurnSubmitting || isRunningThreadRuntimeDisplayStatus(displayStatus)
        }
      >
        {timelineBody}
      </BottomAnchoredScrollBody>
    </div>
  );
}
