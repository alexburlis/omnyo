import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import {
  emptyPromptDraftState,
  type PromptDraftState,
} from "@omnyo/client-core";
import type { ComposerSelection } from "@omnyo/plugin-sdk";
import {
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { readExecutionSelection } from "@/components/promptbox/composer-selection-settle";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import type { InlineQueuedMessageEditState } from "./useInlineQueuedMessageEditing";

const NO_QUEUED_EDITOR_SELECTION: ComposerSelection = {};

const ENDED_EDIT_SESSION_DRAFT = emptyPromptDraftState();

let queuedComposerOwnershipSequence = 0;

function nextQueuedComposerOwnershipKey(baseKey: string): string {
  queuedComposerOwnershipSequence += 1;

  return `${baseKey}:active:ownership:${queuedComposerOwnershipSequence}`;
}

export interface QueuedMessageEditSessionIdentity {
  editSessionId: number;
  ownerThreadId: string;
  queuedMessageId: string;
}

export function isMatchingQueuedMessageEditSession(
  current: InlineQueuedMessageEditState | null,
  session: QueuedMessageEditSessionIdentity,
): current is InlineQueuedMessageEditState {
  return (
    current?.editSessionId === session.editSessionId &&
    current.ownerThreadId === session.ownerThreadId &&
    current.queuedMessageId === session.queuedMessageId
  );
}

export interface UseQueuedMessageComposerHostArgs {
  editState: InlineQueuedMessageEditState | null;
  editStateRef: RefObject<InlineQueuedMessageEditState | null>;
  selectedProviderId: string;
  supportsServiceTier: boolean;
  onSetDraft: (
    draft: PromptDraftState,
    isCurrentSession: (
      current: InlineQueuedMessageEditState | null,
    ) => current is InlineQueuedMessageEditState,
  ) => void;
  onFocus: () => void;
  onSubmit?: () => Promise<void>;
  uniqueOwnershipKey?: boolean;
}

export function useQueuedMessageComposerHost({
  editState,
  editStateRef,
  selectedProviderId,
  supportsServiceTier,
  onSetDraft,
  onFocus,
  onSubmit,
  uniqueOwnershipKey = false,
}: UseQueuedMessageComposerHostArgs) {
  const editSessionId = editState?.editSessionId ?? null;
  const ownerThreadId = editState?.ownerThreadId ?? null;
  const queuedMessageId = editState?.queuedMessageId ?? null;

  const session = useMemo<QueuedMessageEditSessionIdentity | null>(
    () =>
      editSessionId === null ||
      ownerThreadId === null ||
      queuedMessageId === null
        ? null
        : {
            editSessionId,
            ownerThreadId,
            queuedMessageId,
          },
    [editSessionId, ownerThreadId, queuedMessageId],
  );

  const hostIdentity = useMemo(() => {
    if (session === null) return null;

    const baseKey = `queued-message:${session.ownerThreadId}:${session.queuedMessageId}:${session.editSessionId}`;

    return uniqueOwnershipKey
      ? nextQueuedComposerOwnershipKey(baseKey)
      : baseKey;
  }, [session, uniqueOwnershipKey]);

  const activeIdentityRef = useRef<string | null>(hostIdentity);

  useLayoutEffect(() => {
    activeIdentityRef.current = hostIdentity;

    return () => {
      if (activeIdentityRef.current === hostIdentity) {
        activeIdentityRef.current = null;
      }
    };
  }, [hostIdentity]);

  const subscribeDraft = useComposerHostDraftNotifier(editState?.draft ?? null);

  const selection = useMemo(
    () =>
      editState
        ? readExecutionSelection({
            selectedProviderId,
            selectedThreadModel: editState.model,
            reasoningLevel: editState.reasoningLevel,
            serviceTier: editState.serviceTier,
            supportsServiceTier,
            permissionMode: editState.permissionMode,
          })
        : NO_QUEUED_EDITOR_SELECTION,
    [editState, selectedProviderId, supportsServiceTier],
  );

  const composerSelection = useComposerHostSelection(
    hostIdentity ?? "",
    selection,
  );

  const host = useMemo<PluginComposerHost | null>(() => {
    if (session === null || hostIdentity === null) {
      return null;
    }

    const identity = hostIdentity;

    const isCurrent = (
      current: InlineQueuedMessageEditState | null,
    ): current is InlineQueuedMessageEditState =>
      isMatchingQueuedMessageEditSession(current, session);

    return {
      scope: {
        kind: "queued-message",
        threadId: session.ownerThreadId,
        queuedMessageId: session.queuedMessageId,
      },
      textEffectKey: identity,
      getCurrent: () => {
        if (activeIdentityRef.current !== identity) {
          return ENDED_EDIT_SESSION_DRAFT;
        }

        const current = editStateRef.current;

        return isCurrent(current) ? current.draft : ENDED_EDIT_SESSION_DRAFT;
      },
      subscribeDraft,
      getSelection: composerSelection.getSelection,
      subscribeSelection: composerSelection.subscribeSelection,
      setDraft: (draft) => {
        if (activeIdentityRef.current !== identity) {
          return;
        }

        onSetDraft(draft, isCurrent);
      },
      isAvailable: () =>
        activeIdentityRef.current === identity &&
        isCurrent(editStateRef.current),
      focus: () => {
        if (activeIdentityRef.current === identity) {
          onFocus();
        }
      },
      ...(onSubmit === undefined
        ? {}
        : {
            submit: () => {
              if (activeIdentityRef.current !== identity) {
                return Promise.resolve();
              }

              return onSubmit();
            },
          }),
    };
  }, [
    composerSelection,
    editStateRef,
    hostIdentity,
    onFocus,
    onSubmit,
    onSetDraft,
    session,
    subscribeDraft,
  ]);

  const textEffects = useComposerTextEffects(host?.textEffectKey ?? null);

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) => {
      if (host === null) {
        throw new Error("This composer is no longer available.");
      }

      createCoreComposerActions(host).restoreDraft(draft);
    },
    [host],
  );

  return {
    host,
    textEffects,
    restoreHistoryDraft,
  };
}
