import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ThreadQueuedMessage,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
import type { AttachmentsConfig } from "@/components/promptbox/PromptBoxInternal";
import type {
  ExecutionControlsProps,
  ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import type { QueuedMessageInlineEditor } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import type {
  FollowUpComposerProps,
  FollowUpPromptBoxProps,
} from "@/components/promptbox/FollowUpPromptBox";
import {
  isPromptDraftInputEmpty,
  usePromptDraftController,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useInlineQueuedMessageEditing } from "./useInlineQueuedMessageEditing";
import { useHosts } from "@/hooks/queries/host-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useComposerAttachmentUploads } from "./useComposerAttachmentUploads";
import { inlineQueuedExecutionControls } from "./inline-queued-execution";
import { useQueuedMessageComposerHost } from "./useQueuedMessageComposerHost";
import {
  buildInlineDraftComposer,
  QUEUED_MESSAGE_SAVE,
} from "./buildInlineDraftComposer";

interface UseFollowUpComposerControllerArgs {
  ownerThreadId: string;
  projectId: string;
  draftScope: PromptDraftScope;
  queuedMessages: readonly ThreadQueuedMessage[];
  targetHostId: string | undefined;
}

export function useFollowUpComposerController({
  ownerThreadId,
  projectId,
  draftScope,
  queuedMessages,
  targetHostId,
}: UseFollowUpComposerControllerArgs) {
  const [editFocusNonce, setEditFocusNonce] = useState(0);
  const clearInlineAttachmentErrorRef = useRef<() => void>(() => {});

  const {
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    beginEditQueuedMessage,
    beginQueuedMessageEditSave,
    queuedMessageDraftSession,
  } = useInlineQueuedMessageEditing({
    ownerThreadId,
    queuedMessages,
    onBeginEdit: () => {
      clearInlineAttachmentErrorRef.current();
      setEditFocusNonce((nonce) => nonce + 1);
    },
  });

  const inlineDraftSessionRef = useLatestRef(queuedMessageDraftSession);

  const promptDraft = usePromptDraftController(draftScope);
  const { localHostId } = useHostDaemon();
  const remote = Boolean(targetHostId && targetHostId !== localHostId);

  const host = useHosts({ enabled: remote }).data?.find(
    (item) => item.id === targetHostId,
  );

  const handleChangeMessage = useCallback<
    FollowUpComposerProps["onChangeMessage"]
  >(
    (text, mentions) => {
      const session = inlineDraftSessionRef.current;

      if (session) session.setDraft((draft) => ({ ...draft, mentions, text }));
      else promptDraft.setTextAndMentions(text, mentions);
    },
    [inlineDraftSessionRef, promptDraft],
  );

  const updateActiveComposerAttachments = useCallback<
    NonNullable<AttachmentsConfig["onUpdate"]>
  >(
    (update) => {
      const session = inlineDraftSessionRef.current;

      if (session)
        session.setDraft((draft) => ({
          ...draft,
          attachments: update(draft.attachments),
        }));
      else promptDraft.updateAttachments(update);
    },
    [inlineDraftSessionRef, promptDraft],
  );

  const {
    bottomAttachmentError,
    setBottomAttachmentError,
    handleAttachBottomFiles,
    isAttachingBottomFiles,
    bottomPendingUploads,
    captureBottomUploads,
    inlineAttachmentError,
    setInlineAttachmentError,
    handleAttachInlineFiles,
    isAttachingInlineFiles,
    inlinePendingUploads,
  } = useComposerAttachmentUploads({
    destination:
      remote && host?.managedFiles
        ? { threadId: ownerThreadId, hostId: host.id, hostName: host.name }
        : undefined,
    projectId,
    draftKey: promptDraft.storageKey,
    addDraftAttachment: promptDraft.addAttachment,
    inlineEditSessionId: queuedMessageDraftSession?.editSessionId ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });

  useEffect(() => {
    clearInlineAttachmentErrorRef.current = () =>
      setInlineAttachmentError(null);
  }, [setInlineAttachmentError]);

  const bottomAttachmentsConfig = useMemo<AttachmentsConfig>(
    () => ({
      acceptWhileUploading: true,
      targetHostId,
      projectId,
      isAttaching: isAttachingBottomFiles,
      pendingUploads: bottomPendingUploads,
      error: bottomAttachmentError,
      onAttachFiles: handleAttachBottomFiles,
      onUpdate: promptDraft.updateAttachments,
    }),
    [
      bottomAttachmentError,
      bottomPendingUploads,
      handleAttachBottomFiles,
      isAttachingBottomFiles,
      projectId,
      promptDraft.updateAttachments,
      targetHostId,
    ],
  );

  const inlineAttachmentsConfig = useMemo<AttachmentsConfig>(
    () => ({
      items: inlineEditingQueuedMessage?.draft.attachments,
      targetHostId,
      projectId,
      isAttaching: isAttachingInlineFiles,
      pendingUploads: inlinePendingUploads,
      error: inlineAttachmentError,
      onAttachFiles: handleAttachInlineFiles,
      onUpdate: updateActiveComposerAttachments,
    }),
    [
      handleAttachInlineFiles,
      inlineAttachmentError,
      inlineEditingQueuedMessage?.draft.attachments,
      inlinePendingUploads,
      isAttachingInlineFiles,
      projectId,
      targetHostId,
      updateActiveComposerAttachments,
    ],
  );

  const focusInlineQueuedComposer = useCallback(() => {
    setEditFocusNonce((nonce) => nonce + 1);
  }, []);

  return {
    editFocusNonce,
    focusInlineQueuedComposer,
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    beginEditQueuedMessage,
    beginQueuedMessageEditSave,
    promptDraft,
    handleChangeMessage,
    setBottomAttachmentError,
    bottomPendingUploads,
    captureBottomUploads,
    setInlineAttachmentError,
    bottomAttachmentsConfig,
    inlineAttachmentsConfig,
  };
}

type FollowUpComposerControllerState = ReturnType<
  typeof useFollowUpComposerController
>;

interface UseFollowUpInlineQueuedEditorArgs {
  controller: FollowUpComposerControllerState;
  queuedComposerProviderId: string;
  supportsServiceTier: boolean;
  bottomExecutionConfig: ExecutionControlsProps;
  bottomPermissionConfig: ExecutionPermissionConfig;
  permissionLocked: boolean;
  inlineComposerId?: string;
  historyResetKeyPrefix?: string;
  collapseResetKeyPrefix: string;
  compactPromptPlaceholder: string;
  promptPlaceholder: string;
  runtimeDisplayStatus: ThreadRuntimeDisplayStatus;
  inlineTypeahead: FollowUpPromptBoxProps["typeahead"];
  inlinePromptActions: FollowUpPromptBoxProps["promptActions"];
  isUpdateQueuedMessagePending: boolean;
  onSaveInlineQueuedMessage: () => Promise<unknown>;
  uniqueInlineHostOwnership?: boolean;
  useUpdaterCommitForInlineDraft?: boolean;
}

export function useFollowUpInlineQueuedEditor({
  controller,
  queuedComposerProviderId,
  supportsServiceTier,
  bottomExecutionConfig,
  bottomPermissionConfig,
  permissionLocked,
  inlineComposerId,
  historyResetKeyPrefix,
  collapseResetKeyPrefix,
  compactPromptPlaceholder,
  promptPlaceholder,
  runtimeDisplayStatus,
  inlineTypeahead,
  inlinePromptActions,
  isUpdateQueuedMessagePending,
  onSaveInlineQueuedMessage,
  uniqueInlineHostOwnership = false,
  useUpdaterCommitForInlineDraft = false,
}: UseFollowUpInlineQueuedEditorArgs) {
  const {
    editFocusNonce,
    focusInlineQueuedComposer,
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    handleChangeMessage,
    inlineAttachmentsConfig,
  } = controller;

  const handleSetInlineQueuedDraft = useCallback<
    Parameters<typeof useQueuedMessageComposerHost>[0]["onSetDraft"]
  >(
    (draft, isCurrentSession) => {
      if (useUpdaterCommitForInlineDraft) {
        updateInlineQueuedMessage((current) =>
          isCurrentSession(current) ? { ...current, draft } : current,
        );

        return;
      }

      const current = inlineEditingQueuedMessageRef.current;

      if (isCurrentSession(current)) {
        commitInlineQueuedMessage({ ...current, draft });
      }
    },
    [
      commitInlineQueuedMessage,
      inlineEditingQueuedMessageRef,
      updateInlineQueuedMessage,
      useUpdaterCommitForInlineDraft,
    ],
  );

  const onSaveInlineQueuedMessageRef = useLatestRef(onSaveInlineQueuedMessage);

  const handleInlineComposerSubmit = useCallback(() => {
    void onSaveInlineQueuedMessageRef.current();
  }, [onSaveInlineQueuedMessageRef]);

  const handleQueuedHostSubmit = useCallback(async () => {
    await onSaveInlineQueuedMessageRef.current();
  }, [onSaveInlineQueuedMessageRef]);

  const {
    host: queuedPluginComposerHost,
    textEffects: queuedComposerTextEffects,
    restoreHistoryDraft: restoreQueuedHistoryDraft,
  } = useQueuedMessageComposerHost({
    editState: inlineEditingQueuedMessage,
    editStateRef: inlineEditingQueuedMessageRef,
    selectedProviderId: queuedComposerProviderId,
    supportsServiceTier,
    onSetDraft: handleSetInlineQueuedDraft,
    onFocus: focusInlineQueuedComposer,
    onSubmit: handleQueuedHostSubmit,
    uniqueOwnershipKey: uniqueInlineHostOwnership,
  });

  const inlineQueuedControls = useMemo(
    () =>
      inlineEditingQueuedMessage
        ? inlineQueuedExecutionControls({
            edit: inlineEditingQueuedMessage,
            execution: bottomExecutionConfig,
            permission: bottomPermissionConfig,
            permissionLocked,
            providerId: queuedComposerProviderId,
            update: updateInlineQueuedMessage,
          })
        : null,
    [
      bottomExecutionConfig,
      bottomPermissionConfig,
      inlineEditingQueuedMessage,
      permissionLocked,
      queuedComposerProviderId,
      updateInlineQueuedMessage,
    ],
  );

  const inlineExecutionConfig = inlineQueuedControls?.execution ?? null;
  const inlinePermissionConfig = inlineQueuedControls?.permission ?? null;

  const inlineEditor = useMemo<QueuedMessageInlineEditor | undefined>(() => {
    if (
      !inlineEditingQueuedMessage ||
      !inlineExecutionConfig ||
      !inlinePermissionConfig ||
      !queuedPluginComposerHost
    ) {
      return undefined;
    }

    const { editSessionId, queuedMessageId } = inlineEditingQueuedMessage;

    const isCrossProviderHandoff =
      bottomExecutionConfig.provider.selectedId !== queuedComposerProviderId;

    return {
      queuedMessageId,
      queuedMessageIndex: inlineEditingQueuedMessage.queuedMessageIndex,
      onDismiss: dismissInlineQueuedMessageEditor,
      content: buildInlineDraftComposer({
        attachments: inlineAttachmentsConfig,
        canModifierSubmit:
          !isUpdateQueuedMessagePending &&
          !isPromptDraftInputEmpty(inlineEditingQueuedMessage.draft),
        compactPromptPlaceholder,
        composerId:
          inlineComposerId !== undefined
            ? `${inlineComposerId}-${queuedMessageId}`
            : undefined,
        draft: inlineEditingQueuedMessage.draft,
        editFocusNonce,
        execution: inlineExecutionConfig,
        executionReadOnly: isCrossProviderHandoff,
        focusSessionKey: editSessionId,
        ...(historyResetKeyPrefix !== undefined
          ? { historyResetKey: `${historyResetKeyPrefix}:${editSessionId}` }
          : {}),
        isSubmitting: isUpdateQueuedMessagePending,
        onChangeMessage: handleChangeMessage,
        onSelectHistoryEntry: restoreQueuedHistoryDraft,
        permission: inlinePermissionConfig,
        permissionReadOnly: permissionLocked || isCrossProviderHandoff,
        pluginComposerHost: queuedPluginComposerHost,
        promptActions: inlinePromptActions,
        promptPlaceholder,
        submit: handleInlineComposerSubmit,
        ...QUEUED_MESSAGE_SAVE,
        onEscape: dismissInlineQueuedMessageEditor,
        submitMode: { kind: "ready" },
        textEffects: queuedComposerTextEffects,
        threadRuntimeDisplayStatus: runtimeDisplayStatus,
        typeahead: inlineTypeahead,
        collapseResetKey: `${collapseResetKeyPrefix}:${queuedMessageId}`,
      }),
    };
  }, [
    bottomExecutionConfig.provider.selectedId,
    collapseResetKeyPrefix,
    compactPromptPlaceholder,
    dismissInlineQueuedMessageEditor,
    editFocusNonce,
    handleChangeMessage,
    handleInlineComposerSubmit,
    historyResetKeyPrefix,
    inlineAttachmentsConfig,
    inlineComposerId,
    inlineEditingQueuedMessage,
    inlineExecutionConfig,
    inlinePermissionConfig,
    inlinePromptActions,
    inlineTypeahead,
    isUpdateQueuedMessagePending,
    permissionLocked,
    promptPlaceholder,
    queuedComposerProviderId,
    queuedComposerTextEffects,
    queuedPluginComposerHost,
    restoreQueuedHistoryDraft,
    runtimeDisplayStatus,
  ]);

  return {
    queuedPluginComposerHost,
    queuedComposerTextEffects,
    restoreQueuedHistoryDraft,
    inlineEditor,
  };
}
