import type { PromptDraftState } from "@omnyo/client-core";
import type { CapturedAttachmentUploads } from "@/components/promptbox/usePendingAttachmentUploads";
import type { PromptDraftScope } from "@/hooks/usePromptDraftStorage";
import type { CapturedVoiceTranscriptions } from "@/lib/voice-transcription-store";
import type { EmbeddedConversation } from "./embedded-conversation";
import { prepareComposerAttachmentSubmission } from "./composer-attachment-submission";

export type ComposerAttachmentSubmission = ReturnType<
  typeof prepareComposerAttachmentSubmission
>;

export type ComposerDraftClearMode =
  | {
      kind: "match";
      clearIfCurrentMatches: (
        draft: PromptDraftState,
        options?: { editorAlreadyCleared?: boolean },
      ) => boolean;
      clearEditor?: () => void;
      requireCleared?: boolean;
    }
  | {
      kind: "always";
      clear: (draft: PromptDraftState) => void;
    }
  | {
      kind: "none";
    };

export interface ComposerSubmissionReservation {
  cancel: () => void;
}

export interface ComposerDraftSubmissionHelpers {
  markStaged: () => void;
}

export interface RunComposerDraftSubmissionArgs<TResult = void> {
  scope: PromptDraftScope;
  draft: PromptDraftState;
  uploads: CapturedAttachmentUploads | null;
  conversation?: EmbeddedConversation;
  pendingVoice?: CapturedVoiceTranscriptions | null;
  sendReservation?: ComposerSubmissionReservation;
  clearDraft: ComposerDraftClearMode;
  clearAttachmentError?: () => void;
  restoreFailedDraft: (draft: PromptDraftState) => void;
  shouldRestoreFailed?: (context: {
    clearedDraft: boolean;
    uploads: CapturedAttachmentUploads | null;
    error: unknown;
  }) => boolean;
  onPrepare?: (
    submission: ComposerAttachmentSubmission,
  ) => "continue" | "abort";
  onBeforeDispatch?: () => void;
  onDispatch: (
    submission: ComposerAttachmentSubmission,
    helpers: ComposerDraftSubmissionHelpers,
  ) => TResult | Promise<TResult>;
  onComplete?: (result: TResult) => void;
  onBeforeRestoreError?: (error: unknown) => void;
  onError?: (error: unknown) => void;
  rethrowError?: boolean;
}

export type ComposerDraftSubmissionOutcome<TResult = void> =
  | { status: "aborted" }
  | { status: "completed"; result: TResult }
  | { status: "failed"; error: unknown };

export async function runComposerDraftSubmission<TResult = void>({
  scope,
  draft,
  uploads,
  conversation,
  pendingVoice,
  sendReservation,
  clearDraft,
  clearAttachmentError,
  restoreFailedDraft,
  shouldRestoreFailed,
  onPrepare,
  onBeforeDispatch,
  onDispatch,
  onComplete,
  onBeforeRestoreError,
  onError,
  rethrowError = false,
}: RunComposerDraftSubmissionArgs<TResult>): Promise<
  ComposerDraftSubmissionOutcome<TResult>
> {
  const submission = prepareComposerAttachmentSubmission({
    scope,
    conversation,
    draft,
    uploads,
    pendingVoice,
  });

  if (onPrepare !== undefined) {
    let decision: "continue" | "abort";

    try {
      decision = onPrepare(submission);
    } catch (prepareError) {
      sendReservation?.cancel();
      uploads?.restore();
      submission.complete();
      throw prepareError;
    }

    if (decision === "abort") {
      sendReservation?.cancel();
      uploads?.restore();
      submission.complete();

      return { status: "aborted" };
    }
  } else if (
    submission.input.length === 0 &&
    submission.pendingVoice === null
  ) {
    sendReservation?.cancel();
    uploads?.restore();
    submission.complete();

    return { status: "aborted" };
  }

  let clearedDraft = false;

  if (clearDraft.kind === "match") {
    const clearEditor = clearDraft.clearEditor;

    if (clearEditor) {
      clearEditor();
      clearedDraft = clearDraft.clearIfCurrentMatches(draft, {
        editorAlreadyCleared: true,
      });
    } else {
      clearedDraft = clearDraft.clearIfCurrentMatches(draft);
    }

    if (!clearedDraft && clearDraft.requireCleared !== false) {
      sendReservation?.cancel();
      uploads?.restore();
      submission.complete();

      return { status: "aborted" };
    }
  } else if (clearDraft.kind === "always") {
    clearDraft.clear(draft);
    clearedDraft = true;
  }

  clearAttachmentError?.();
  onBeforeDispatch?.();

  try {
    const result = await onDispatch(submission, {
      markStaged: () => {
        submission.complete();
      },
    });

    submission.complete();
    onComplete?.(result);

    return { status: "completed", result };
  } catch (error) {
    sendReservation?.cancel();
    onBeforeRestoreError?.(error);

    const shouldRestore =
      shouldRestoreFailed?.({ clearedDraft, uploads, error }) ?? true;

    if (shouldRestore) {
      submission.restoreFailed(restoreFailedDraft);
    } else {
      submission.complete();
    }

    onError?.(error);

    if (rethrowError) {
      throw error;
    }

    return { status: "failed", error };
  }
}
