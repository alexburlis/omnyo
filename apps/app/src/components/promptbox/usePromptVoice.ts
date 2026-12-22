import { shellHaptic } from "@/lib/native-shell/native-shell";
import { useCallback, useId, useMemo, useRef, type RefObject } from "react";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { prepareVoiceInput, transcribeVoiceInput } from "@/lib/api";
import {
  getPromptDraftAccessor,
  restoreFailedPromptDraft,
} from "@/hooks/usePromptDraftStorage";
import { mergeRecoveredPromptDraftV1 } from "@/lib/prompt-draft-recovery-v1";
import { resolvePendingThreadDraftScope } from "@/lib/pending-chat-creations";
import { appToast } from "@/components/ui/app-toast";
import { appendPromptText } from "@/lib/composer-attachment-submission";
import { beginComposerSubmission } from "@/lib/composer-submission-journal";
import {
  capturePendingVoiceTranscriptions,
  combineCapturedVoiceTranscriptions,
  createCapturedVoiceForJob,
  dismissFailedVoiceSend,
  downloadVoiceTranscriptionJob,
  recordFailedVoiceSend,
  retryVoiceTranscriptionJob,
  useDraftVoiceTranscriptions,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type CapturedVoiceTranscriptions,
} from "@/lib/voice-transcription-store";
import {
  emptyPromptDraftState,
  type PromptDraftState,
} from "@omnyo/client-core";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type { PromptBoxHandle, PromptVoiceConfig } from "./PromptBoxInternal";

type VoiceDraft = Pick<PluginComposerHost, "getCurrent" | "setDraft"> &
  Partial<
    Pick<
      PluginComposerHost,
      | "scope"
      | "draftScope"
      | "textEffectKey"
      | "submit"
      | "submitDraft"
      | "submitVoiceDraft"
      | "reserveSubmission"
      | "captureAttachments"
    >
  >;

function currentVoiceDraft(draft: VoiceDraft) {
  if (!draft.draftScope) return draft;
  const scope = resolvePendingThreadDraftScope(draft.draftScope);

  return scope === draft.draftScope ? draft : getPromptDraftAccessor(scope);
}

function conversationKeyForDraft(draft: VoiceDraft | undefined): string {
  if (draft?.scope?.kind === "thread") {
    const scope = draft.draftScope
      ? resolvePendingThreadDraftScope(draft.draftScope)
      : draft.scope;

    return scope.kind === "thread" ? scope.threadId : draft.scope.threadId;
  }

  if (draft?.draftScope?.kind === "thread") {
    const scope = resolvePendingThreadDraftScope(draft.draftScope);

    return scope.kind === "thread" ? scope.threadId : draft.draftScope.threadId;
  }

  return "new-thread";
}

function restoreVoicePrefixDraft(
  originDraft: VoiceDraft,
  submittedDraft: PromptDraftState,
) {
  if (originDraft.draftScope) {
    restoreFailedPromptDraft(
      resolvePendingThreadDraftScope(originDraft.draftScope),
      submittedDraft,
    );
  } else {
    const current = currentVoiceDraft(originDraft);
    current.setDraft(
      mergeRecoveredPromptDraftV1(current.getCurrent(), submittedDraft),
    );
  }
}

function dispatchVoiceDraftSubmission(
  originDraft: VoiceDraft,
  submitVoiceDraft: NonNullable<VoiceDraft["submitVoiceDraft"]>,
  submittedDraft: PromptDraftState,
  capturedVoice: CapturedVoiceTranscriptions,
  capturedUploads: ReturnType<
    NonNullable<VoiceDraft["captureAttachments"]>
  > | null,
): void {
  const sendReservation = originDraft.reserveSubmission?.();

  const submission = submitVoiceDraft(
    submittedDraft,
    capturedVoice,
    sendReservation,
    capturedUploads,
  );

  void submission.catch((error: unknown) => {
    if (error instanceof VoiceTranscriptionCancelledError) {
      capturedUploads?.restore();
      restoreVoicePrefixDraft(originDraft, submittedDraft);

      return;
    }

    if (error instanceof VoiceTranscriptionFailedError) {
      const conversationKey = conversationKeyForDraft(originDraft);

      if (originDraft.scope?.kind === "new-thread") {
        return;
      }

      const entryId = `voice-send-failed:${error.jobIds.join(",")}`;

      recordFailedVoiceSend({
        id: entryId,
        conversationKey,
        jobIds: error.jobIds,
        durationMs: capturedVoice.durationMs,
        reason: error.reason,
        prefixText: submittedDraft.text.trim(),
        hasAttachments:
          submittedDraft.attachments.length > 0 ||
          (capturedUploads?.files.length ?? 0) > 0,
        retrySend: () => {
          dismissFailedVoiceSend(entryId);

          for (const id of error.jobIds) retryVoiceTranscriptionJob(id);

          const retriedHandle = combineCapturedVoiceTranscriptions(
            error.jobIds.map((id) => createCapturedVoiceForJob(id)),
          );

          if (!retriedHandle) {
            capturedUploads?.restore();
            restoreVoicePrefixDraft(originDraft, submittedDraft);

            return;
          }

          dispatchVoiceDraftSubmission(
            originDraft,
            submitVoiceDraft,
            submittedDraft,
            retriedHandle,
            capturedUploads,
          );
        },
        moveToDraft: () => {
          dismissFailedVoiceSend(entryId);
          capturedVoice.restore();
          capturedUploads?.restore();
          restoreVoicePrefixDraft(originDraft, submittedDraft);
        },
        download: () => {
          for (const id of error.jobIds) downloadVoiceTranscriptionJob(id);
        },
        dismiss: () => {
          dismissFailedVoiceSend(entryId);
          capturedUploads?.restore();

          if (
            submittedDraft.text.trim().length > 0 ||
            submittedDraft.attachments.length > 0
          ) {
            restoreVoicePrefixDraft(originDraft, submittedDraft);
          }
        },
      });

      return;
    }

    capturedVoice.restore();

    appToast.error("Voice message not sent", {
      persistent: true,
      description:
        error instanceof Error && error.message.length > 0
          ? error.message
          : "Review your draft before sending again.",
    });
  });
}

export function usePromptVoice(
  promptBoxRef: RefObject<PromptBoxHandle | null>,
  draft?: VoiceDraft,
): PromptVoiceConfig {
  const fallbackTargetId = useId();
  const stoppedRef = useRef(false);

  const originRef = useRef<{
    draft: VoiceDraft | undefined;
    editor: PromptBoxHandle | null;
    targetKey: string;
  } | null>(null);

  const resolvedDraftScope = draft?.draftScope
    ? resolvePendingThreadDraftScope(draft.draftScope)
    : undefined;

  const targetKey = resolvedDraftScope
    ? getPromptDraftAccessor(resolvedDraftScope).storageKey
    : (draft?.textEffectKey ?? `prompt-voice:${fallbackTargetId}`);

  const pendingTranscriptions = useDraftVoiceTranscriptions(targetKey);

  const deliverDraftText = useCallback(
    (
      targetDraft: VoiceDraft | undefined,
      editor: PromptBoxHandle | null,
      text: string,
    ) => {
      if (targetDraft) {
        const current = currentVoiceDraft(targetDraft);
        current.setDraft(appendPromptText(current.getCurrent(), text));
      } else {
        editor?.insertTextAtCursor(text);
      }
    },
    [],
  );

  const voiceInput = useVoiceInput({
    backgroundTranscription: true,
    backgroundTargetKey: targetKey,
    onTranscript: (text) => {
      const origin = originRef.current;
      deliverDraftText(
        origin?.draft ?? draft,
        origin?.editor ?? promptBoxRef.current,
        text,
      );
    },
    onTranscribe: async ({
      file,
      promptContext,
      signal,
      recordingId,
      attempt,
      willRetryProviderFailure,
    }) => {
      const result = await transcribeVoiceInput(file, promptContext, signal, {
        recordingId,
        attempt,
        willRetryProviderFailure,
      });

      return result.text;
    },
    getPromptContext: () => promptBoxRef.current?.getTextBeforeCursor(),
    onPrepare: () => {
      shellHaptic("impact-light");
      prepareVoiceInput();
    },
  });

  const start = useCallback(() => {
    if (voiceInput.state === "starting" || voiceInput.state === "recording")
      return;
    stoppedRef.current = false;
    originRef.current = { draft, editor: promptBoxRef.current, targetKey };

    return voiceInput.start();
  }, [draft, promptBoxRef, targetKey, voiceInput]);

  const canSend =
    draft === undefined ||
    draft.submitVoiceDraft !== undefined ||
    draft.submitDraft !== undefined ||
    draft.submit !== undefined;

  const canPromoteOnSubmit = draft?.submitVoiceDraft !== undefined;

  const accept = useCallback(
    (send: boolean) => {
      if (voiceInput.state !== "recording" || stoppedRef.current) return;

      const origin = originRef.current ?? {
        draft,
        editor: promptBoxRef.current,
        targetKey,
      };

      const originDraft = origin.draft;

      if (
        send &&
        originDraft !== undefined &&
        !originDraft.submitVoiceDraft &&
        !originDraft.submitDraft &&
        !originDraft.submit
      ) {
        return;
      }

      stoppedRef.current = true;

      if (!send) {
        voiceInput.stopToStoreJob({
          targetKey: origin.targetKey,
          mode: "draft",
          onDeliverDraft: (text) =>
            deliverDraftText(originDraft, origin.editor, text),
          onCaptureReleased: () => shellHaptic("selection"),
        });

        return;
      }

      if (originDraft?.submitVoiceDraft) {
        const job = voiceInput.stopToStoreJob({
          targetKey: origin.targetKey,
          mode: "send",
          onDeliverDraft: (text) =>
            deliverDraftText(originDraft, origin.editor, text),
          onCaptureReleased: () => shellHaptic("impact-light"),
        });

        if (!job) {
          stoppedRef.current = false;

          return;
        }

        const existingDraftJobs = capturePendingVoiceTranscriptions(
          origin.targetKey,
        );

        const newHandle = createCapturedVoiceForJob(job.id);

        const combined = combineCapturedVoiceTranscriptions([
          existingDraftJobs,
          newHandle,
        ]);

        if (!combined) return;

        const current = currentVoiceDraft(originDraft);
        const submittedDraft = current.getCurrent();
        const capturedUploads = originDraft.captureAttachments?.() ?? null;
        current.setDraft(emptyPromptDraftState());

        dispatchVoiceDraftSubmission(
          originDraft,
          originDraft.submitVoiceDraft,
          submittedDraft,
          combined,
          capturedUploads,
        );

        return;
      }

      if (originDraft?.submitDraft) {
        const job = voiceInput.stopToStoreJob({
          targetKey: origin.targetKey,
          mode: "send",
          onDeliverDraft: (text) =>
            deliverDraftText(originDraft, origin.editor, text),
          onCaptureReleased: () => shellHaptic("impact-light"),
        });

        if (!job) {
          stoppedRef.current = false;

          return;
        }

        const current = currentVoiceDraft(originDraft);
        const submittedDraft = current.getCurrent();
        const capturedUploads = originDraft.captureAttachments?.() ?? null;
        const sendReservation = originDraft.reserveSubmission?.();

        const journal = originDraft.draftScope
          ? beginComposerSubmission({
              scope: originDraft.draftScope,
              draft: submittedDraft,
            })
          : null;

        current.setDraft(emptyPromptDraftState());

        const existingDraftJobs = capturePendingVoiceTranscriptions(
          origin.targetKey,
        );

        const newHandle = createCapturedVoiceForJob(job.id);

        const combined = combineCapturedVoiceTranscriptions([
          existingDraftJobs,
          newHandle,
        ]);

        void (
          combined?.wait() ??
          Promise.reject(new VoiceTranscriptionCancelledError())
        ).then(
          async (text) => {
            const completedDraft = appendPromptText(submittedDraft, text);

            try {
              await originDraft.submitDraft?.(
                completedDraft,
                { experimental_data: null },
                undefined,
                sendReservation,
                capturedUploads,
              );
            } finally {
              journal?.complete();
              sendReservation?.cancel();
            }
          },
          (error: unknown) => {
            journal?.complete();
            sendReservation?.cancel();
            capturedUploads?.restore();
            restoreVoicePrefixDraft(originDraft, submittedDraft);

            if (error instanceof VoiceTranscriptionFailedError) {
              combined?.restore();
            }
          },
        );

        return;
      }

      voiceInput.stopToStoreJob({
        targetKey: origin.targetKey,
        mode: "draft",
        onDeliverDraft: async (text) => {
          if (originDraft) {
            const current = currentVoiceDraft(originDraft);
            current.setDraft(appendPromptText(current.getCurrent(), text));
            await originDraft.submit?.({ experimental_data: null }, undefined);
          } else {
            origin.editor?.sendVoiceTranscript(text);
          }
        },
        onCaptureReleased: () => shellHaptic("impact-light"),
      });
    },
    [deliverDraftText, draft, promptBoxRef, targetKey, voiceInput],
  );

  const stop = useCallback(() => accept(false), [accept]);
  const send = useCallback(() => accept(true), [accept]);

  const cancel = useCallback(() => {
    stoppedRef.current = false;
    voiceInput.cancel();
  }, [voiceInput]);

  return useMemo<PromptVoiceConfig>(
    () => ({
      state: voiceInput.state,
      microphoneWarning: voiceInput.microphoneWarning,
      isSupported: voiceInput.isSupported,
      unsupportedReason: voiceInput.unsupportedReason,
      stream: voiceInput.stream,
      start,
      stop,
      send,
      cancel,
      pendingTranscriptions,
      canSend,
      canPromoteOnSubmit,
    }),
    [
      voiceInput.state,
      voiceInput.microphoneWarning,
      voiceInput.isSupported,
      voiceInput.unsupportedReason,
      voiceInput.stream,
      start,
      stop,
      send,
      cancel,
      pendingTranscriptions,
      canSend,
      canPromoteOnSubmit,
    ],
  );
}
