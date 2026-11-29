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
import type { FollowUpPromptBoxProps } from "@/components/promptbox/FollowUpPromptBox";
import type { PromptDraftScope } from "@/hooks/usePromptDraftStorage";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useInlineQueuedMessageEditing } from "./useInlineQueuedMessageEditing";
import { useActiveComposerDraft } from "./useActiveComposerDraft";
import { useComposerAttachmentUploads } from "./useComposerAttachmentUploads";
import { inlineQueuedExecutionControls } from "./inline-queued-execution";
import { useQueuedMessageComposerHost } from "./useQueuedMessageComposerHost";
import { buildInlineDraftComposer } from "./buildInlineDraftComposer";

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

  const {
    promptDraft,
    currentPromptDraft,
    currentPromptDraftInput,
    activeComposerDraft,
    activeComposerDraftInput,
    handleChangeMessage,
    updateActiveComposerAttachments,
  } = useActiveComposerDraft({
    draftScope,
    inlineDraft: inlineEditingQueuedMessage?.draft ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });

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
      items: currentPromptDraft.attachments,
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
      currentPromptDraft.attachments,
      handleAttachBottomFiles,
      isAttachingBottomFiles,
      projectId,
      promptDraft.updateAttachments,
      targetHostId,
    ],
  );

  const inlineAttachmentsConfig = useMemo<AttachmentsConfig>(
    () => ({
      items: activeComposerDraft.attachments,
      targetHostId,
      projectId,
      isAttaching: isAttachingInlineFiles,
      pendingUploads: inlinePendingUploads,
      error: inlineAttachmentError,
      onAttachFiles: handleAttachInlineFiles,
      onUpdate: updateActiveComposerAttachments,
    }),
    [
      activeComposerDraft.attachments,
      handleAttachInlineFiles,
      inlineAttachmentError,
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
    setEditFocusNonce,
    focusInlineQueuedComposer,
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    beginEditQueuedMessage,
    queuedMessageDraftSession,
    inlineDraftSessionRef,
    promptDraft,
    currentPromptDraft,
    currentPromptDraftInput,
    activeComposerDraft,
    activeComposerDraftInput,
    handleChangeMessage,
    updateActiveComposerAttachments,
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
    activeComposerDraft,
    activeComposerDraftInput,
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

  const handleInlineComposerSubmit = useCallback(() => {
    void onSaveInlineQueuedMessage();
  }, [onSaveInlineQueuedMessage]);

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

    return {
      queuedMessageId,
      queuedMessageIndex: inlineEditingQueuedMessage.queuedMessageIndex,
      onDismiss: dismissInlineQueuedMessageEditor,
      content: buildInlineDraftComposer({
        attachments: inlineAttachmentsConfig,
        canModifierSubmit:
          activeComposerDraftInput.length > 0 && !isUpdateQueuedMessagePending,
        compactPromptPlaceholder,
        composerId:
          inlineComposerId !== undefined
            ? `${inlineComposerId}-${queuedMessageId}`
            : undefined,
        draft: activeComposerDraft,
        editFocusNonce,
        execution: inlineExecutionConfig,
        focusSessionKey: editSessionId,
        ...(historyResetKeyPrefix !== undefined
          ? { historyResetKey: `${historyResetKeyPrefix}:${editSessionId}` }
          : {}),
        isSubmitting: isUpdateQueuedMessagePending,
        onChangeMessage: handleChangeMessage,
        onSelectHistoryEntry: restoreQueuedHistoryDraft,
        permission: inlinePermissionConfig,
        pluginComposerHost: queuedPluginComposerHost,
        promptActions: inlinePromptActions,
        promptPlaceholder,
        submit: handleInlineComposerSubmit,
        submitMode: { kind: "ready" },
        textEffects: queuedComposerTextEffects,
        threadRuntimeDisplayStatus: runtimeDisplayStatus,
        typeahead: inlineTypeahead,
        collapseResetKey: `${collapseResetKeyPrefix}:${queuedMessageId}`,
      }),
    };
  }, [
    activeComposerDraft,
    activeComposerDraftInput.length,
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
    promptPlaceholder,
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
