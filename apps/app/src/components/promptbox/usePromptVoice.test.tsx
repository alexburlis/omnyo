// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeVoiceInput } from "@/lib/api";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import type { PromptBoxHandle } from "./PromptBoxInternal";
import { usePromptVoice } from "./usePromptVoice";
import type { PromptDraftState } from "@omnyo/client-core";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { recoverInterruptedComposerSubmissions } from "@/lib/composer-submission-journal";
import { reserveComposerSend } from "@/lib/composer-send-queue";
import {
  attachVoiceJobAudio,
  cancelVoiceTranscriptionJob,
  createVoiceTranscriptionJob,
  failVoiceJobCapture,
  resetVoiceTranscriptionStoreForTest,
  useFailedVoiceSends,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type CapturedVoiceTranscriptions,
  type VoiceTranscriptionSnapshot,
} from "@/lib/voice-transcription-store";
import { appToast } from "@/components/ui/app-toast";
import { createDeferredPromise } from "@omnyo/test-helpers";

vi.mock("@/lib/api", () => ({
  transcribeVoiceInput: vi.fn(),
  prepareVoiceInput: vi.fn(),
}));

vi.mock("@/hooks/useVoiceInput", () => ({ useVoiceInput: vi.fn() }));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    message: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/lib/voice-recovery-store", () => ({
  saveVoiceRecordingForRecovery: vi.fn(async () => {}),
  deleteVoiceRecordingRecovery: vi.fn(async () => {}),
}));

let state: "idle" | "recording";

const createdJobs: VoiceTranscriptionSnapshot[] = [];

const stopToStoreJob = vi.fn(
  (jobOptions: {
    targetKey: string;
    mode: "draft" | "send";
    onDeliverDraft?: (text: string) => void | Promise<void>;
    onCaptureReleased?: () => void;
  }): VoiceTranscriptionSnapshot | null => {
    const job = createVoiceTranscriptionJob({
      targetKey: jobOptions.targetKey,
      mode: jobOptions.mode,
      durationMs: 3_000,
      onDeliverDraft: jobOptions.onDeliverDraft,
      onTranscribe: async (args) => {
        const result = await transcribeVoiceInput(
          args.file,
          args.promptContext,
          args.signal,
        );

        return result.text;
      },
    });

    createdJobs.push(job);
    jobOptions.onCaptureReleased?.();

    return job;
  },
);

const stop = vi.fn();

const start = vi.fn(async () => {});

const cancel = vi.fn();

function attachAudio(index: number, durationMs = 3_000) {
  const job = createdJobs[index];

  if (!job) throw new Error(`Missing voice job at index ${index}`);
  attachVoiceJobAudio(job.id, {
    file: new File(["audio"], `clip-${index}.webm`, { type: "audio/webm" }),
    mimeType: "audio/webm",
    durationMs,
  });

  return job;
}

function createDraft(text: string) {
  let current: PromptDraftState = { text, mentions: [], attachments: [] };
  const submitDraft = vi.fn(async (_draft: PromptDraftState) => {});

  return {
    getCurrent: () => current,
    setDraft: (next: PromptDraftState) => {
      current = next;
    },
    submitDraft,
  };
}

function createPromptRef() {
  return {
    current: {
      captureHeightForLayoutChange: vi.fn(),
      focusEnd: vi.fn(),
      getTextBeforeCursor: vi.fn(),
      insertTextAtCursor: vi.fn(),
      insertTypedText: vi.fn(),
      sendVoiceTranscript: vi.fn(),
      playVoiceCompletionTransition: vi.fn(),
      openAttachmentPicker: vi.fn(),
      applyPromptAction: vi.fn(),
      clearEditor: vi.fn(),
    } satisfies PromptBoxHandle,
  };
}

beforeEach(() => {
  state = "idle";
  createdJobs.length = 0;
  vi.mocked(useVoiceInput).mockImplementation(() => ({
    state,
    microphoneWarning: null,
    isSupported: true,
    unsupportedReason: null,
    stream: null,
    isRecording: state === "recording",
    isProcessing: false,
    isListening: state === "recording",
    start,
    stop,
    stopToStoreJob,
    cancel,
  }));
});

afterEach(() => {
  cleanup();
  resetVoiceTranscriptionStoreForTest();
  vi.clearAllMocks();
});

describe("usePromptVoice", () => {
  it("stops to a draft store job without calling appToast.loading", async () => {
    const deferred = createDeferredPromise<{ text: string }>();
    vi.mocked(transcribeVoiceInput).mockReturnValueOnce(deferred.promise);
    const draft = createDraft("Prefix");
    state = "recording";

    const { result } = renderHook(() =>
      usePromptVoice(createPromptRef(), { ...draft, textEffectKey: "draft-1" }),
    );

    act(() => result.current.stop());
    expect(stopToStoreJob).toHaveBeenCalledWith(
      expect.objectContaining({ targetKey: "draft-1", mode: "draft" }),
    );
    expect(result.current.pendingTranscriptions).toHaveLength(1);
    expect(appToast.loading).not.toHaveBeenCalled();

    await act(async () => {
      attachAudio(0);
      deferred.resolve({ text: "spoken draft" });
      await deferred.promise;
    });

    expect(draft.getCurrent().text).toBe("Prefix spoken draft");
    expect(result.current.pendingTranscriptions).toHaveLength(0);
  });

  it("sends immediately with CapturedVoiceTranscriptions and promotes existing in-flight draft chips", async () => {
    const first = createDeferredPromise<{ text: string }>();
    const second = createDeferredPromise<{ text: string }>();
    vi.mocked(transcribeVoiceInput)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const draft = createDraft("Context");
    let capturedVoice: CapturedVoiceTranscriptions | undefined;

    const submitVoiceDraft = vi.fn(
      async (
        _draft: PromptDraftState,
        pending: CapturedVoiceTranscriptions,
      ) => {
        capturedVoice = pending;
        await pending.wait();
      },
    );

    state = "recording";

    const { result, rerender } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...draft,
        textEffectKey: "draft-promote",
        submitVoiceDraft,
      }),
    );

    act(() => result.current.stop());
    attachAudio(0);
    expect(result.current.pendingTranscriptions).toHaveLength(1);

    state = "idle";
    rerender();
    await act(() => result.current.start());
    state = "recording";
    rerender();

    act(() => result.current.send());
    attachAudio(1);

    expect(submitVoiceDraft).toHaveBeenCalledOnce();
    expect(submitVoiceDraft.mock.calls[0]?.[0].text).toBe("Context");
    expect(draft.getCurrent().text).toBe("");
    expect(capturedVoice?.ids).toHaveLength(2);
    expect(result.current.pendingTranscriptions).toHaveLength(0);

    first.resolve({ text: "part one" });
    second.resolve({ text: "part two" });
    await expect(capturedVoice?.wait()).resolves.toBe("part one part two");
  });

  it("restores prefix draft without toast when a voice send is cancelled", async () => {
    const draft = createDraft("Keep me");
    const sent = createDeferredPromise<void>();
    let capturedVoice: CapturedVoiceTranscriptions | undefined;

    const submitVoiceDraft = vi.fn(
      async (
        _draft: PromptDraftState,
        pending: CapturedVoiceTranscriptions,
      ) => {
        capturedVoice = pending;
        await sent.promise;
        await pending.wait();
      },
    );

    state = "recording";

    const { result } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...draft,
        textEffectKey: "draft-cancel",
        submitVoiceDraft,
      }),
    );

    act(() => result.current.send());
    expect(draft.getCurrent().text).toBe("");

    await act(async () => {
      cancelVoiceTranscriptionJob(capturedVoice!.ids[0]!);
      sent.resolve();
      await Promise.resolve();
    });

    expect(draft.getCurrent().text).toBe("Keep me");
    expect(appToast.error).not.toHaveBeenCalled();
  });

  it("records a FailedVoiceSendEntry on thread scope and skips it on new-thread scope", async () => {
    const threadDraft = createDraft("Thread prefix");

    const threadSubmit = vi.fn(
      async (
        _draft: PromptDraftState,
        pending: CapturedVoiceTranscriptions,
      ) => {
        await pending.wait();
      },
    );

    state = "recording";

    const { result: threadVoice } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...threadDraft,
        scope: {
          kind: "thread",
          threadId: "thr-fail",
        },
        textEffectKey: "draft-thr-fail",
        submitVoiceDraft: threadSubmit,
      }),
    );

    const { result: failedEntries } = renderHook(() =>
      useFailedVoiceSends("thr-fail"),
    );

    act(() => threadVoice.current.send());
    await act(async () => {
      failVoiceJobCapture(createdJobs[0]!.id, "Network down");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(failedEntries.current).toHaveLength(1);
    expect(failedEntries.current[0]?.reason).toBe("Network down");
    expect(failedEntries.current[0]?.prefixText).toBe("Thread prefix");

    const newThreadDraft = createDraft("New chat prefix");

    const newThreadSubmit = vi.fn(async () => {
      throw new VoiceTranscriptionFailedError(["job-nt"], "Bad audio");
    });

    const { result: newThreadVoice } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...newThreadDraft,
        scope: { kind: "new-thread", projectId: "proj-1" },
        textEffectKey: "draft-new-fail",
        submitVoiceDraft: newThreadSubmit,
      }),
    );

    const { result: newThreadFailed } = renderHook(() =>
      useFailedVoiceSends("new-thread"),
    );

    await act(async () => {
      newThreadVoice.current.send();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(newThreadFailed.current).toHaveLength(0);
  });

  it("restores in-flight voice job once when submitVoiceDraft throws a non-voice error", async () => {
    const deferred = createDeferredPromise<{ text: string }>();
    vi.mocked(transcribeVoiceInput).mockReturnValueOnce(deferred.promise);
    const draft = createDraft("");

    const submitVoiceDraft = vi.fn(async () => {
      throw new Error("This thread is read-only.");
    });

    state = "recording";

    const { result } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...draft,
        textEffectKey: "draft-readonly",
        submitVoiceDraft,
      }),
    );

    await act(async () => {
      result.current.send();
      await Promise.resolve();
    });
    expect(result.current.pendingTranscriptions).toHaveLength(1);

    await act(async () => {
      attachAudio(0);
      deferred.resolve({ text: "spoken words" });
      await deferred.promise;
    });

    await vi.waitFor(() => {
      expect(draft.getCurrent().text).toBe("spoken words");
    });
    expect(appToast.error).toHaveBeenCalledWith(
      "Voice message not sent",
      expect.objectContaining({
        description: "This thread is read-only.",
      }),
    );
  });

  it("reports canSend accurately for edit-only composers vs read-only drafts", () => {
    const editDraft = {
      ...createDraft("Edit"),
      submit: vi.fn(async () => {}),
      submitDraft: undefined,
    };

    const { result: editResult } = renderHook(() =>
      usePromptVoice(createPromptRef(), editDraft),
    );

    expect(editResult.current.canSend).toBe(true);
    expect(editResult.current.canPromoteOnSubmit).toBe(false);

    const noSubmitDraft = {
      getCurrent: () => ({ text: "", mentions: [], attachments: [] }),
      setDraft: vi.fn(),
    };

    const { result: noSubmitResult } = renderHook(() =>
      usePromptVoice(createPromptRef(), noSubmitDraft),
    );

    expect(noSubmitResult.current.canSend).toBe(false);
    expect(noSubmitResult.current.canPromoteOnSubmit).toBe(false);
  });

  it("journals submitted draft on submitDraft path so reload recovery still works", async () => {
    const draftScope = {
      kind: "thread" as const,
      projectId: "voice-project",
      threadId: "voice-reload-journal",
    };

    const accessor = getPromptDraftAccessor(draftScope);

    const original = {
      text: "Known typed context",
      mentions: [],
      attachments: [],
    };

    accessor.setDraft(original);

    const owner = {};

    const reserveSubmission = vi.fn(() =>
      reserveComposerSend(owner, draftScope.threadId),
    );

    const draft = {
      ...accessor,
      draftScope,
      submitDraft: vi.fn(async () => {}),
      reserveSubmission,
    };

    state = "recording";

    const { result } = renderHook(() =>
      usePromptVoice(createPromptRef(), draft),
    );

    act(() => result.current.send());
    expect(accessor.getCurrent().text).toBe("");

    const restore = vi.fn();
    expect(recoverInterruptedComposerSubmissions(restore)).toEqual({
      recovered: 1,
      failed: 0,
    });
    expect(restore).toHaveBeenCalledWith(draftScope, original);

    await act(async () => {
      cancelVoiceTranscriptionJob(createdJobs[0]!.id);
      await Promise.resolve();
    });
    expect(recoverInterruptedComposerSubmissions(vi.fn())).toEqual({
      recovered: 0,
      failed: 0,
    });
  });

  it("passes VoiceTranscriptionCancelledError cleanly from submitDraft without crashing", async () => {
    const draft = createDraft("Prefix");
    state = "recording";

    const { result } = renderHook(() =>
      usePromptVoice(createPromptRef(), {
        ...draft,
        textEffectKey: "draft-submit-cancel",
      }),
    );

    act(() => result.current.send());
    await act(async () => {
      cancelVoiceTranscriptionJob(createdJobs[0]!.id);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(draft.submitDraft).not.toHaveBeenCalled();
    expect(draft.getCurrent().text).toBe("Prefix");
    expect(new VoiceTranscriptionCancelledError().name).toBe(
      "VoiceTranscriptionCancelledError",
    );
  });
});
