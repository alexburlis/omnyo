// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { appToast } from "@/components/ui/app-toast";
import {
  attachVoiceJobAudio,
  cancelVoiceTranscriptionJob,
  capturePendingVoiceTranscriptions,
  createVoiceTranscriptionJob,
  dismissFailedVoiceSend,
  failVoiceJobCapture,
  formatVoiceDuration,
  getOptimisticVoiceMeta,
  getVoiceTranscriptionJob,
  moveFailedVoiceSends,
  moveVoiceTranscriptionJobs,
  recordFailedVoiceSend,
  registerOptimisticVoiceEntry,
  resetVoiceTranscriptionStoreForTest,
  retryVoiceTranscriptionJob,
  subscribeVoiceTranscriptionJob,
  unregisterOptimisticVoiceEntry,
  useDraftVoiceTranscriptions,
  useFailedVoiceSends,
  useOptimisticVoiceMeta,
  useVoiceSurfaceVisibility,
  useVoiceTranscriptionJobsByIds,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  waitForVoiceTranscriptionJob,
} from "./voice-transcription-store";

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
    message: vi.fn(),
  },
}));

vi.mock("@/lib/voice-recovery-store", () => ({
  saveVoiceRecordingForRecovery: vi.fn(async () => {}),
  deleteVoiceRecordingRecovery: vi.fn(async () => {}),
}));

function makeAudio(durationMs = 3_000) {
  return {
    file: new File(["audio"], "clip.webm", { type: "audio/webm" }),
    mimeType: "audio/webm",
    durationMs,
  };
}

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  resetVoiceTranscriptionStoreForTest();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("voice-transcription-store", () => {
  it("transitions capturing -> transcribing -> resolved and never calls appToast.loading", async () => {
    const deferred = createDeferredPromise<string>();
    const deliver = vi.fn();

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:a",
      mode: "draft",
      durationMs: 2_500,
      onTranscribe: () => deferred.promise,
      onDeliverDraft: deliver,
    });

    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "capturing",
    });

    attachVoiceJobAudio(job.id, makeAudio(2_500));
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "transcribing",
      attempt: 1,
    });
    expect(appToast.loading).not.toHaveBeenCalled();

    deferred.resolve("  hello   world  ");
    await expect(waitForVoiceTranscriptionJob(job.id)).resolves.toBe(
      "hello world",
    );
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "resolved",
      text: "hello world",
    });
    expect(deliver).toHaveBeenCalledWith("hello world");
    expect(appToast.loading).not.toHaveBeenCalled();
  });

  it("delivers draft transcripts FIFO per targetKey even when the second finishes first", async () => {
    const first = createDeferredPromise<string>();
    const second = createDeferredPromise<string>();
    const delivered: string[] = [];

    const job1 = createVoiceTranscriptionJob({
      targetKey: "draft:fifo",
      mode: "draft",
      durationMs: 2_000,
      onTranscribe: () => first.promise,
      onDeliverDraft: async (text) => {
        delivered.push(`1:${text}`);
      },
    });

    const job2 = createVoiceTranscriptionJob({
      targetKey: "draft:fifo",
      mode: "draft",
      durationMs: 2_000,
      onTranscribe: () => second.promise,
      onDeliverDraft: async (text) => {
        delivered.push(`2:${text}`);
      },
    });

    attachVoiceJobAudio(job1.id, makeAudio());
    attachVoiceJobAudio(job2.id, makeAudio());

    second.resolve("second");
    await waitForVoiceTranscriptionJob(job2.id);
    await flushMicrotasks();
    first.resolve("first");
    await waitForVoiceTranscriptionJob(job1.id);
    await flushMicrotasks();

    expect(delivered).toEqual(["2:second", "1:first"]);
  });

  it("cancels an in-flight transcription by aborting its AbortSignal", async () => {
    let capturedSignal: AbortSignal | undefined;

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:cancel",
      mode: "send",
      durationMs: 3_000,
      onTranscribe: ({ signal }) => {
        capturedSignal = signal;

        return new Promise<string>(() => {});
      },
    });

    attachVoiceJobAudio(job.id, makeAudio());
    const waiting = waitForVoiceTranscriptionJob(job.id);
    cancelVoiceTranscriptionJob(job.id);

    expect(capturedSignal?.aborted).toBe(true);
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "cancelled",
    });
    await expect(waiting).rejects.toBeInstanceOf(
      VoiceTranscriptionCancelledError,
    );
  });

  it("retries a failed transcription with a fresh result promise", async () => {
    let attempt = 0;

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:retry",
      mode: "send",
      durationMs: 4_000,
      onTranscribe: async () => {
        attempt += 1;

        if (attempt === 1) throw new Error("Bad gateway");

        return "recovered text";
      },
    });

    attachVoiceJobAudio(job.id, makeAudio(4_000));
    await expect(waitForVoiceTranscriptionJob(job.id)).rejects.toBeInstanceOf(
      VoiceTranscriptionFailedError,
    );
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "failed",
      reason: "Bad gateway",
      retryable: true,
    });

    retryVoiceTranscriptionJob(job.id);
    await expect(waitForVoiceTranscriptionJob(job.id)).resolves.toBe(
      "recovered text",
    );
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "resolved",
      text: "recovered text",
    });
  });

  it("suppresses failure toast while a surface is mounted and fires persistent toast when hidden", async () => {
    const first = createVoiceTranscriptionJob({
      targetKey: "draft:visible",
      mode: "draft",
      durationMs: 2_000,
      onTranscribe: async () => {
        throw new Error("Server error");
      },
    });

    const view = renderHook(() => useVoiceSurfaceVisibility([first.id]));
    attachVoiceJobAudio(first.id, makeAudio());
    await expect(waitForVoiceTranscriptionJob(first.id)).rejects.toBeInstanceOf(
      VoiceTranscriptionFailedError,
    );
    expect(appToast.error).not.toHaveBeenCalled();
    view.unmount();

    const second = createVoiceTranscriptionJob({
      targetKey: "draft:hidden",
      mode: "draft",
      durationMs: 2_000,
      onTranscribe: async () => {
        throw new Error("Offline");
      },
    });

    attachVoiceJobAudio(second.id, makeAudio());
    await expect(
      waitForVoiceTranscriptionJob(second.id),
    ).rejects.toBeInstanceOf(VoiceTranscriptionFailedError);
    expect(appToast.error).toHaveBeenCalledWith(
      "Voice input failed",
      expect.objectContaining({
        id: second.id,
        description: "Offline",
        persistent: true,
      }),
    );
  });

  it("captures pending draft jobs for send and restores resolved text once (idempotent)", async () => {
    const deferred = createDeferredPromise<string>();
    const deliver = vi.fn();

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:promote",
      mode: "draft",
      durationMs: 2_000,
      onTranscribe: () => deferred.promise,
      onDeliverDraft: deliver,
    });

    attachVoiceJobAudio(job.id, makeAudio(2_000));

    const { result } = renderHook(() =>
      useDraftVoiceTranscriptions("draft:promote"),
    );

    expect(result.current).toHaveLength(1);

    let captured: ReturnType<typeof capturePendingVoiceTranscriptions> = null;
    act(() => {
      captured = capturePendingVoiceTranscriptions("draft:promote");
    });
    expect(captured).not.toBeNull();
    expect(result.current).toHaveLength(0);

    deferred.resolve("promoted words");
    await expect(captured!.wait()).resolves.toBe("promoted words");
    expect(deliver).not.toHaveBeenCalled();

    act(() => {
      captured!.restore();
      captured!.restore();
    });
    await flushMicrotasks();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith("promoted words");
  });

  it("aliases draft jobs and failed voice sends when pending chats move to real threads", () => {
    const job = createVoiceTranscriptionJob({
      targetKey: "draft:pending",
      mode: "draft",
      durationMs: 3_000,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    moveVoiceTranscriptionJobs("draft:pending", "draft:real");

    const { result: draftResult } = renderHook(() =>
      useDraftVoiceTranscriptions("draft:real"),
    );

    expect(draftResult.current.map((entry) => entry.id)).toEqual([job.id]);

    const retrySend = vi.fn();
    const dismiss = vi.fn();
    recordFailedVoiceSend({
      id: "fail-1",
      conversationKey: "pending_1",
      jobIds: [job.id],
      durationMs: 3_000,
      reason: "Network error",
      prefixText: "Hello",
      hasAttachments: false,
      retrySend,
      moveToDraft: vi.fn(),
      download: vi.fn(),
      dismiss,
    });

    moveFailedVoiceSends("pending_1", "real_1");

    const { result: failedResult } = renderHook(() =>
      useFailedVoiceSends("real_1"),
    );

    expect(failedResult.current).toHaveLength(1);
    expect(failedResult.current[0]?.id).toBe("fail-1");

    act(() => dismissFailedVoiceSend("fail-1"));
    expect(failedResult.current).toHaveLength(0);
  });

  it("tracks optimistic voice meta and keeps useVoiceTranscriptionJobsByIds referentially stable", () => {
    const job = createVoiceTranscriptionJob({
      targetKey: "draft:meta",
      mode: "send",
      durationMs: 5_000,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    registerOptimisticVoiceEntry("opt-1", {
      jobIds: [job.id],
      durationMs: 5_000,
      hasUploads: false,
    });

    const { result: metaResult } = renderHook(() =>
      useOptimisticVoiceMeta("opt-1"),
    );

    expect(metaResult.current).toEqual({
      jobIds: [job.id],
      durationMs: 5_000,
      hasUploads: false,
    });
    expect(getOptimisticVoiceMeta("opt-1")?.durationMs).toBe(5_000);

    const { result: jobsResult, rerender } = renderHook(
      ({ ids }: { ids: readonly string[] }) =>
        useVoiceTranscriptionJobsByIds(ids),
      { initialProps: { ids: [job.id] } },
    );

    const firstSnapshot = jobsResult.current;
    rerender({ ids: [job.id] });
    expect(jobsResult.current).toBe(firstSnapshot);

    act(() => unregisterOptimisticVoiceEntry("opt-1"));
    expect(metaResult.current).toBeNull();
  });

  it("handles capture failures cleanly and formats durations", () => {
    const job = createVoiceTranscriptionJob({
      targetKey: "draft:fail-capture",
      mode: "draft",
      durationMs: 1_500,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    failVoiceJobCapture(job.id, "No audio was captured", "recording_empty");
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "failed",
      reason: "No audio was captured",
      retryable: false,
    });

    expect(formatVoiceDuration(0)).toBeNull();
    expect(formatVoiceDuration(999)).toBeNull();
    expect(formatVoiceDuration(1_000)).toBe("0:01");
    expect(formatVoiceDuration(65_900)).toBe("1:05");
  });

  it("ignores late failVoiceJobCapture while transcribing and drops audio on resolved or cancelled", async () => {
    const deferred = createDeferredPromise<string>();

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:late-capture",
      mode: "send",
      durationMs: 2_000,
      onTranscribe: () => deferred.promise,
    });

    attachVoiceJobAudio(job.id, makeAudio());
    failVoiceJobCapture(job.id, "late mic error");
    expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
      kind: "transcribing",
      attempt: 1,
    });
    expect(getVoiceTranscriptionJob(job.id)?.hasAudio).toBe(true);

    deferred.resolve("clean");
    await expect(waitForVoiceTranscriptionJob(job.id)).resolves.toBe("clean");
    expect(getVoiceTranscriptionJob(job.id)?.hasAudio).toBe(false);

    const cancelJob = createVoiceTranscriptionJob({
      targetKey: "draft:cancel-drop",
      mode: "send",
      durationMs: 2_000,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    attachVoiceJobAudio(cancelJob.id, makeAudio());
    cancelVoiceTranscriptionJob(cancelJob.id);
    expect(getVoiceTranscriptionJob(cancelJob.id)?.hasAudio).toBe(false);
  });

  it("supports synchronous retry from a failure subscriber and rejects retry for non-retryable capture failures", async () => {
    let attempts = 0;

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:sync-retry",
      mode: "send",
      durationMs: 1_500,
      onTranscribe: async () => {
        attempts += 1;

        if (attempts === 1) throw new Error("transient");

        return "retried ok";
      },
    });

    let retried = false;
    renderHook(() => {
      const snaps = useVoiceTranscriptionJobsByIds([job.id]);

      if (!retried && snaps[0]?.phase.kind === "failed") {
        retried = true;
        retryVoiceTranscriptionJob(job.id);
      }

      return snaps;
    });

    attachVoiceJobAudio(job.id, makeAudio());
    await vi.waitFor(() => {
      expect(getVoiceTranscriptionJob(job.id)?.phase).toEqual({
        kind: "resolved",
        text: "retried ok",
      });
    });

    const captureFailed = createVoiceTranscriptionJob({
      targetKey: "draft:no-retry",
      mode: "draft",
      durationMs: 1_000,
      onTranscribe: async () => "should never run",
    });

    failVoiceJobCapture(captureFailed.id, "Empty clip");
    attachVoiceJobAudio(captureFailed.id, makeAudio());
    retryVoiceTranscriptionJob(captureFailed.id);
    expect(getVoiceTranscriptionJob(captureFailed.id)?.phase).toEqual({
      kind: "failed",
      reason: "Empty clip",
      retryable: false,
    });
  });

  it("does not re-render unrelated useVoiceTranscriptionJobsByIds subscribers", () => {
    const watched = createVoiceTranscriptionJob({
      targetKey: "draft:watched",
      mode: "send",
      durationMs: 1_000,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    let unrelatedRenders = 0;
    renderHook(() => {
      unrelatedRenders += 1;

      return useVoiceTranscriptionJobsByIds([watched.id]);
    });
    const baseline = unrelatedRenders;

    const other = createVoiceTranscriptionJob({
      targetKey: "draft:other",
      mode: "draft",
      durationMs: 1_000,
      onTranscribe: () => new Promise<string>(() => {}),
    });

    act(() => {
      attachVoiceJobAudio(other.id, makeAudio());
      cancelVoiceTranscriptionJob(other.id);
    });
    expect(unrelatedRenders).toBe(baseline);
  });

  it("does not pop a failure toast if a subscriber synchronously cancels", () => {
    const toastErrorSpy = vi.mocked(appToast.error);
    toastErrorSpy.mockClear();

    const job = createVoiceTranscriptionJob({
      targetKey: "draft:hidden-sync-cancel",
      mode: "draft",
      durationMs: 1_000,
      onTranscribe: async () => "ok",
    });

    const unsub = subscribeVoiceTranscriptionJob(job.id, () => {
      if (getVoiceTranscriptionJob(job.id)?.phase.kind === "failed") {
        cancelVoiceTranscriptionJob(job.id);
      }
    });

    try {
      failVoiceJobCapture(job.id, "Temporary failure");
      expect(getVoiceTranscriptionJob(job.id)?.phase.kind).toBe("cancelled");
      expect(toastErrorSpy).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
  });
});
