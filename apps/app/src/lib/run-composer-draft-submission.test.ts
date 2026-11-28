// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptDraftState } from "@omnyo/client-core";
import type { CapturedAttachmentUploads } from "@/components/promptbox/usePendingAttachmentUploads";
import { recoverInterruptedComposerSubmissions } from "./composer-submission-journal";
import { runComposerDraftSubmission } from "./run-composer-draft-submission";

const THREAD_SCOPE = {
  kind: "thread" as const,
  projectId: "proj_1",
  threadId: "thr_1",
};

function makeDraft(text: string): PromptDraftState {
  return {
    attachments: [],
    mentions: [],
    text,
  };
}

function makeUploads(
  overrides: Partial<CapturedAttachmentUploads> = {},
): CapturedAttachmentUploads {
  return {
    files: [new File(["hello"], "notes.txt", { type: "text/plain" })],
    restore: vi.fn(),
    wait: vi.fn().mockResolvedValue({ attachments: [], error: null }),
    ...overrides,
  };
}

describe("runComposerDraftSubmission", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("clears the draft, dispatches, and completes the submission journal", async () => {
    const clearIfCurrentMatches = vi.fn(() => true);
    const clearAttachmentError = vi.fn();
    const restoreFailedDraft = vi.fn();
    const onComplete = vi.fn();

    const outcome = await runComposerDraftSubmission({
      scope: THREAD_SCOPE,
      draft: makeDraft("Ship it"),
      uploads: null,
      clearDraft: { kind: "match", clearIfCurrentMatches },
      clearAttachmentError,
      restoreFailedDraft,
      onDispatch: async (submission) => {
        expect(submission.input).toEqual([
          { type: "text", text: "Ship it", mentions: [] },
        ]);

        return "dispatched";
      },
      onComplete,
    });

    expect(outcome).toEqual({ status: "completed", result: "dispatched" });
    expect(clearIfCurrentMatches).toHaveBeenCalledTimes(1);
    expect(clearAttachmentError).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith("dispatched");
    expect(restoreFailedDraft).not.toHaveBeenCalled();

    const recovered: PromptDraftState[] = [];
    recoverInterruptedComposerSubmissions((_, draft) => recovered.push(draft));
    expect(recovered).toEqual([]);
  });

  it("aborts and restores uploads when clearIfCurrentMatches rejects", async () => {
    const uploads = makeUploads();
    const cancel = vi.fn();
    const onDispatch = vi.fn();

    const outcome = await runComposerDraftSubmission({
      scope: THREAD_SCOPE,
      draft: makeDraft("Stale"),
      uploads,
      sendReservation: { cancel },
      clearDraft: {
        kind: "match",
        clearIfCurrentMatches: () => false,
      },
      restoreFailedDraft: vi.fn(),
      onDispatch,
    });

    expect(outcome).toEqual({ status: "aborted" });
    expect(onDispatch).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(uploads.restore).toHaveBeenCalledTimes(1);
  });

  it("restores draft, uploads, and cancels reservation on dispatch failure", async () => {
    const uploads = makeUploads();
    const cancel = vi.fn();
    const restoreFailedDraft = vi.fn();
    const onError = vi.fn();
    const failure = new Error("Network down");

    const outcome = await runComposerDraftSubmission({
      scope: THREAD_SCOPE,
      draft: makeDraft("Retry me"),
      uploads,
      sendReservation: { cancel },
      clearDraft: {
        kind: "match",
        clearIfCurrentMatches: () => true,
      },
      restoreFailedDraft,
      onDispatch: async () => {
        throw failure;
      },
      onError,
    });

    expect(outcome).toEqual({ status: "failed", error: failure });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(uploads.restore).toHaveBeenCalledTimes(1);
    expect(restoreFailedDraft).toHaveBeenCalledWith(makeDraft("Retry me"));
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it("supports staged callback completion and rethrowError for new-thread flows", async () => {
    const restoreFailedDraft = vi.fn();

    const outcome = await runComposerDraftSubmission({
      scope: { kind: "new-thread" },
      draft: makeDraft("Start thread"),
      uploads: null,
      clearDraft: {
        kind: "match",
        clearIfCurrentMatches: () => false,
        requireCleared: false,
      },
      shouldRestoreFailed: ({ clearedDraft, uploads }) =>
        clearedDraft || uploads !== null,
      restoreFailedDraft,
      onDispatch: async (_, { markStaged }) => {
        markStaged();

        const recovered: PromptDraftState[] = [];
        recoverInterruptedComposerSubmissions((_, draft) =>
          recovered.push(draft),
        );
        expect(recovered).toEqual([]);
      },
      rethrowError: true,
    });

    expect(outcome).toEqual({ status: "completed", result: undefined });
    expect(restoreFailedDraft).not.toHaveBeenCalled();
  });

  it("skips restoring when shouldRestoreFailed returns false and rethrows transformed error", async () => {
    const restoreFailedDraft = vi.fn();

    await expect(
      runComposerDraftSubmission({
        scope: THREAD_SCOPE,
        draft: makeDraft("Hello"),
        uploads: null,
        clearDraft: { kind: "none" },
        shouldRestoreFailed: () => false,
        restoreFailedDraft,
        onDispatch: async () => {
          throw new Error("raw failure");
        },
        onError: () => {
          throw new Error("formatted failure");
        },
        rethrowError: true,
      }),
    ).rejects.toThrow("formatted failure");

    expect(restoreFailedDraft).not.toHaveBeenCalled();
  });
});
