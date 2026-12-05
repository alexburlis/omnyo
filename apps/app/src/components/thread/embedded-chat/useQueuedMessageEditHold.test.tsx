// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { useQueuedMessageEditHold } from "./useQueuedMessageEditHold";

const mocks = vi.hoisted(() => ({
  holdForEdit: vi.fn(),
  releaseEditHold: vi.fn(),
  showMutationErrorToast: vi.fn(),
}));

vi.mock("@/lib/sdk", async () => ({
  OmnyoHttpError: (await import("@omnyo/sdk/browser")).OmnyoHttpError,
  sdk: {
    threads: {
      queuedMessages: {
        experimental_holdForEdit: mocks.holdForEdit,
        experimental_releaseEditHold: mocks.releaseEditHold,
      },
    },
  },
}));

vi.mock("@/lib/mutation-errors", () => ({
  showMutationErrorToast: mocks.showMutationErrorToast,
}));

interface HoldProps {
  queuedMessageId: string | null;
}

const target = { queuedMessageId: "qmsg_1", threadId: "thr_1" };

describe("useQueuedMessageEditHold", () => {
  beforeEach(() => {
    mocks.holdForEdit.mockReset();
    mocks.releaseEditHold.mockReset().mockResolvedValue({ ok: true });
    mocks.showMutationErrorToast.mockReset();
  });

  it("releases the hold only after an in-flight hold request settles", async () => {
    const hold = createDeferredPromise<{ leaseMs: number }>();
    mocks.holdForEdit.mockReturnValue(hold.promise);
    const onRejected = vi.fn();

    const { rerender } = renderHook(
      ({ queuedMessageId }: HoldProps) =>
        useQueuedMessageEditHold({
          queuedMessageId,
          threadId: "thr_1",
          onRejected,
        }),
      { initialProps: { queuedMessageId: "qmsg_1" } as HoldProps },
    );

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledWith(target);
    });

    rerender({ queuedMessageId: null });
    await Promise.resolve();
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();

    hold.resolve({ leaseMs: 120_000 });
    await waitFor(() => {
      expect(mocks.releaseEditHold).toHaveBeenCalledWith(target);
    });
    expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("closes the editor when a dispatch already claimed the message", async () => {
    mocks.holdForEdit.mockRejectedValue(
      new OmnyoHttpError({
        status: 409,
        code: "invalid_request",
        message: "Queued message is already being sent",
        body: {
          code: "invalid_request",
          message: "Queued message is already being sent",
        },
      }),
    );
    const onRejected = vi.fn();
    renderHook(() => useQueuedMessageEditHold({ ...target, onRejected }));

    await waitFor(() => {
      expect(onRejected).toHaveBeenCalledTimes(1);
    });
    expect(mocks.showMutationErrorToast).toHaveBeenCalledTimes(1);
  });

  it("does not release the hold on unmount after a settled hold hands off to a successful save", async () => {
    mocks.holdForEdit.mockResolvedValue({ leaseMs: 120_000 });
    const onRejected = vi.fn();

    const { result, rerender } = renderHook(
      ({ queuedMessageId }: HoldProps) =>
        useQueuedMessageEditHold({
          queuedMessageId,
          threadId: "thr_1",
          onRejected,
        }),
      { initialProps: { queuedMessageId: "qmsg_1" } as HoldProps },
    );

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    });

    const handoff = result.current(target);
    rerender({ queuedMessageId: null });
    await Promise.resolve();
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();

    handoff.finish("saved");
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();
  });

  it("releases the hold when a handed-off save fails", async () => {
    mocks.holdForEdit.mockResolvedValue({ leaseMs: 120_000 });
    const onRejected = vi.fn();

    const { result, rerender } = renderHook(
      ({ queuedMessageId }: HoldProps) =>
        useQueuedMessageEditHold({
          queuedMessageId,
          threadId: "thr_1",
          onRejected,
        }),
      { initialProps: { queuedMessageId: "qmsg_1" } as HoldProps },
    );

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    });

    const handoff = result.current(target);
    rerender({ queuedMessageId: null });
    handoff.finish("failed");

    await waitFor(() => {
      expect(mocks.releaseEditHold).toHaveBeenCalledWith(target);
    });
  });

  it("waits for an in-flight hold and save before releasing on save completion", async () => {
    const hold = createDeferredPromise<{ leaseMs: number }>();
    mocks.holdForEdit.mockReturnValue(hold.promise);
    const onRejected = vi.fn();

    const { result, rerender } = renderHook(
      ({ queuedMessageId }: HoldProps) =>
        useQueuedMessageEditHold({
          queuedMessageId,
          threadId: "thr_1",
          onRejected,
        }),
      { initialProps: { queuedMessageId: "qmsg_1" } as HoldProps },
    );

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    });

    const handoff = result.current(target);
    rerender({ queuedMessageId: null });
    handoff.finish("saved");
    await Promise.resolve();
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();

    hold.resolve({ leaseMs: 120_000 });
    await waitFor(() => {
      expect(mocks.releaseEditHold).toHaveBeenCalledWith(target);
    });
  });

  it("chains a reopened edit hold after an in-flight save and skips releasing on failure", async () => {
    mocks.holdForEdit.mockResolvedValue({ leaseMs: 120_000 });
    const onRejected = vi.fn();

    const { result, rerender } = renderHook(
      ({ queuedMessageId }: HoldProps) =>
        useQueuedMessageEditHold({
          queuedMessageId,
          threadId: "thr_1",
          onRejected,
        }),
      { initialProps: { queuedMessageId: "qmsg_1" } as HoldProps },
    );

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    });

    const handoff = result.current(target);
    rerender({ queuedMessageId: null });
    rerender({ queuedMessageId: "qmsg_1" });

    await Promise.resolve();
    expect(mocks.holdForEdit).toHaveBeenCalledTimes(1);
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();

    handoff.finish("failed");

    await waitFor(() => {
      expect(mocks.holdForEdit).toHaveBeenCalledTimes(2);
    });
    expect(mocks.releaseEditHold).not.toHaveBeenCalled();
  });
});
