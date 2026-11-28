// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PromptDraftState } from "@omnyo/client-core";
import type { InlineQueuedMessageEditState } from "./useInlineQueuedMessageEditing";
import { useQueuedMessageComposerHost } from "./useQueuedMessageComposerHost";

function makeEditState(
  overrides: Partial<InlineQueuedMessageEditState> = {},
): InlineQueuedMessageEditState {
  return {
    editSessionId: 1,
    expectedUpdatedAt: 1,
    ownerThreadId: "thr_1",
    queuedMessageId: "qm_1",
    queuedMessageIndex: 0,
    model: "claude-sonnet-4-6",
    reasoningLevel: "medium",
    serviceTier: "default",
    permissionMode: "auto",
    draft: {
      attachments: [],
      mentions: [],
      text: "initial queued text",
    },
    ...overrides,
  };
}

describe("useQueuedMessageComposerHost", () => {
  it("returns null host when no queued message edit session is active", () => {
    const editStateRef = { current: null };

    const { result } = renderHook(() =>
      useQueuedMessageComposerHost({
        editState: null,
        editStateRef,
        selectedProviderId: "claude",
        supportsServiceTier: false,
        onSetDraft: vi.fn(),
        onFocus: vi.fn(),
      }),
    );

    expect(result.current.host).toBeNull();
    expect(() =>
      result.current.restoreHistoryDraft({
        attachments: [],
        mentions: [],
        text: "history",
      }),
    ).toThrow("This composer is no longer available.");
  });

  it("exposes queued-message host state, draft mutations, selection, and availability guards", () => {
    const initial = makeEditState();

    const editStateRef: { current: InlineQueuedMessageEditState | null } = {
      current: initial,
    };

    const onSetDraft = vi.fn(
      (
        draft: PromptDraftState,
        isCurrent: (
          current: InlineQueuedMessageEditState | null,
        ) => current is InlineQueuedMessageEditState,
      ) => {
        if (isCurrent(editStateRef.current)) {
          editStateRef.current = { ...editStateRef.current, draft };
        }
      },
    );

    const onFocus = vi.fn();

    const initialProps: { editState: InlineQueuedMessageEditState | null } = {
      editState: initial,
    };

    const { result, rerender } = renderHook(
      ({ editState }: { editState: InlineQueuedMessageEditState | null }) =>
        useQueuedMessageComposerHost({
          editState,
          editStateRef,
          selectedProviderId: "claude",
          supportsServiceTier: true,
          onSetDraft,
          onFocus,
        }),
      { initialProps },
    );

    const activeHost = result.current.host;
    expect(activeHost).not.toBeNull();
    expect(activeHost?.scope).toEqual({
      kind: "queued-message",
      threadId: "thr_1",
      queuedMessageId: "qm_1",
    });
    expect(activeHost?.textEffectKey).toBe("queued-message:thr_1:qm_1:1");
    expect(activeHost?.isAvailable?.()).toBe(true);
    expect(activeHost?.getCurrent()).toEqual(initial.draft);
    expect(activeHost?.getSelection?.()).toMatchObject({
      providerId: "claude",
      model: "claude-sonnet-4-6",
      reasoningLevel: "medium",
      serviceTier: "default",
      permissionMode: "auto",
    });

    const updatedDraft: PromptDraftState = {
      attachments: [],
      mentions: [],
      text: "updated queued text",
    };

    act(() => {
      activeHost?.setDraft(updatedDraft);
      activeHost?.focus();
    });

    expect(onSetDraft).toHaveBeenCalledTimes(1);
    expect(editStateRef.current?.draft).toEqual(updatedDraft);
    expect(onFocus).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.restoreHistoryDraft({
        attachments: [],
        mentions: [],
        text: "restored history",
      });
    });

    expect(editStateRef.current?.draft.text).toBe("restored history");

    editStateRef.current = null;
    rerender({ editState: null });

    expect(result.current.host).toBeNull();
    expect(activeHost?.isAvailable?.()).toBe(false);
    expect(activeHost?.getCurrent()).toEqual({
      attachments: [],
      mentions: [],
      text: "",
    });
  });
});
