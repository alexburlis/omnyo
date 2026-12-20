// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  ServerRuntimeIdentity,
  ThreadTimelineResponse,
} from "@omnyo/server-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OmnyoHttpError, sdk } from "@/lib/sdk";
import { threadTimelineQueryKey } from "@/hooks/queries/query-keys";
import { clearPersistedThreadTimelineDisplays } from "@/hooks/cache-owners/thread-open-cache-owner";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  conversationRow,
  toolRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { makeThreadTimelineResponse } from "@/test/fixtures/thread-responses";
import { createQueryNotificationScheduler } from "@/test/queryNotificationScheduler";
import { useThreadTimelineController } from "./useThreadTimelineController";

vi.mock("@/lib/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sdk")>();

  return {
    ...actual,
    sdk: {
      server: { runtimeIdentity: vi.fn() },
      threads: { timeline: vi.fn() },
    },
  };
});

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useThreadDetailRealtimeSubscription: vi.fn(),
}));

vi.mock("@/hooks/useServerConnectionState", () => ({
  useServerConnectionState: () => "connected",
}));

const notifications = createQueryNotificationScheduler();

const RUNTIME_IDENTITY = {
  runtimeId: "runtime-test-1",
} satisfies ServerRuntimeIdentity;

beforeEach(() => {
  notifications.install();
  vi.mocked(sdk.server.runtimeIdentity).mockResolvedValue(RUNTIME_IDENTITY);
});

afterEach(() => {
  cleanup();
  clearPersistedThreadTimelineDisplays();
  notifications.restore();
  vi.mocked(sdk.threads.timeline).mockReset();
  vi.mocked(sdk.server.runtimeIdentity).mockReset();
  vi.clearAllMocks();
});

const olderRow = conversationRow({
  id: "thread-1:user-seed:1",
  role: "user",
  seq: 1,
  text: "Run the daily triage",
  threadId: "thread-1",
});

const latestRow = conversationRow({
  id: "thread-1:assistant:10",
  seq: 10,
  text: "Checking the new case",
  threadId: "thread-1",
});

const streamingRow = conversationRow({
  id: "thread-1:assistant:11",
  seq: 11,
  text: "Still working",
  threadId: "thread-1",
});

function durableSnapshot(maxSeq: number): string {
  return JSON.stringify({
    version: 5,
    threadId: "thread-1",
    maxSeq,
    status: "active",
    surface: "default",
    historyEpoch: "a".repeat(32),
  });
}

function latestPage(
  rows: ThreadTimelineResponse["rows"],
  maxSeq: number,
  timelinePage?: Partial<ThreadTimelineResponse["timelinePage"]>,
): ThreadTimelineResponse {
  return {
    runtimeId: "runtime-test-1",
    ...makeThreadTimelineResponse({
      rows,
      maxSeq,
      timelinePage: {
        historySnapshot: durableSnapshot(maxSeq),
        hasOlderRows: true,
        olderCursor: { anchorId: `window-10@${maxSeq}`, anchorSeq: 10 },
        ...timelinePage,
      },
    }),
  };
}

describe("useThreadTimelineController realtime history", () => {
  const prompt = conversationRow({ role: "user", seq: 10, text: "Check it" });
  const work = toolRow({ seq: 12 });
  const answer = conversationRow({ id: "answer", seq: 13, text: "Done" });
  const summary = turnRow({ seq: 11, sourceSeqEnd: 14, summaryCount: 2 });
  const complete = { hasOlderRows: false, olderCursor: null };
  const key = threadTimelineQueryKey("thread-1");

  it.each(["full", "paged", "split", "nested"] as const)(
    "replaces live work with its completed summary in server order (%s)",
    async (kind) => {
      const { queryClient, wrapper } = createQueryClientTestHarness({
        queries: { staleTime: Infinity },
      });

      const previous =
        kind === "split"
          ? [
              conversationRow({
                id: "previous",
                seq: 2,
                turnId: "previous-turn",
                text: "Ready",
              }),
            ]
          : [];

      const page =
        kind === "full"
          ? complete
          : kind === "split"
            ? {
                contentPage: { anchorSeq: 1, start: 1, end: 2, total: 2 },
                olderCursor: { anchorId: "before-partial", anchorSeq: 1 },
                olderRowsSourceSeqEnd: 1,
              }
            : undefined;

      const live = [
        ...previous,
        prompt,
        ...(kind === "nested"
          ? [
              turnRow({
                id: "expanded",
                seq: 11,
                children: [streamingRow, work],
              }),
            ]
          : [streamingRow, work]),
        answer,
      ];

      queryClient.setQueryData(key, latestPage(live, 13, page));

      const { result } = renderHook(
        () => useThreadTimelineController({ threadId: "thread-1" }),
        { wrapper },
      );

      if (kind !== "full") {
        vi.mocked(sdk.threads.timeline).mockResolvedValueOnce(
          latestPage([olderRow], 13, { kind: "older", ...complete }),
        );
        await act(async () => result.current.loadOlderTimelineRows());
      }

      const history = kind === "full" ? [] : [olderRow];
      expect(result.current.timelineRows).toEqual([...history, ...live]);
      const completed = [...previous, prompt, summary, answer];
      act(() => {
        queryClient.setQueryData(key, latestPage(completed, 14, page));
      });
      await waitFor(() => {
        expect(result.current.timelineRows).toEqual([...history, ...completed]);
      });
      expect(result.current.hasOlderTimelineRows).toBe(false);
    },
  );

  it("does not restore folded work when an older part of the live turn arrives late", async () => {
    const { queryClient, wrapper } = createQueryClientTestHarness({
      queries: { staleTime: Infinity },
    });

    queryClient.setQueryData(
      key,
      latestPage([work, answer], 13, {
        contentPage: { anchorSeq: 10, start: 2, end: 4, total: 4 },
      }),
    );
    const pending = createDeferredPromise<ThreadTimelineResponse>();
    vi.mocked(sdk.threads.timeline)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(
        latestPage([olderRow], 13, { kind: "older", ...complete }),
      );

    const { result } = renderHook(
      () => useThreadTimelineController({ threadId: "thread-1" }),
      { wrapper },
    );

    let request: Promise<void> = Promise.resolve();
    act(() => {
      request = result.current.loadOlderTimelineRows();
    });
    expect(sdk.threads.timeline).toHaveBeenCalledOnce();
    const completed = [prompt, summary, answer];
    act(() => {
      queryClient.setQueryData(key, latestPage(completed, 14));
    });
    await waitFor(() => expect(result.current.timelineRows).toEqual(completed));
    pending.resolve(
      latestPage([prompt, streamingRow], 13, {
        kind: "older",
        olderCursor: { anchorId: "before-prompt", anchorSeq: 10 },
      }),
    );
    await act(async () => request);
    expect(result.current.timelineRows).toEqual(completed);

    const next = conversationRow({
      id: "next",
      seq: 15,
      role: "user",
      text: "Next",
    });

    act(() => {
      queryClient.setQueryData(
        key,
        latestPage([next], 15, {
          olderCursor: { anchorId: "before-next", anchorSeq: 15 },
        }),
      );
    });
    await waitFor(() =>
      expect(result.current.timelineRows).toEqual([...completed, next]),
    );
    await act(async () => result.current.loadOlderTimelineRows());
    expect(sdk.threads.timeline).toHaveBeenLastCalledWith(
      expect.objectContaining({ beforeAnchorId: "before-prompt" }),
    );
    expect(result.current.timelineRows).toEqual([olderRow, ...completed, next]);
    expect(result.current.hasOlderTimelineRows).toBe(false);
  });

  it("retains omitted rows and nested siblings when the head covers only part of a segment", async () => {
    const { queryClient, wrapper } = createQueryClientTestHarness({
      queries: { staleTime: Infinity },
    });

    const first = turnRow({ children: [streamingRow, work], sourceSeqEnd: 12 });
    const next = turnRow({ children: [work, answer], sourceSeqEnd: 13 });
    queryClient.setQueryData(key, latestPage([prompt, first], 12));

    const { result } = renderHook(
      () => useThreadTimelineController({ threadId: "thread-1" }),
      { wrapper },
    );

    act(() => {
      queryClient.setQueryData(
        key,
        latestPage([next], 13, {
          contentPage: { anchorSeq: 10, start: 2, end: 4, total: 4 },
          olderRowsSourceSeqEnd: 11,
        }),
      );
    });
    await waitFor(() => {
      expect(result.current.timelineRows).toEqual([
        prompt,
        { ...next, children: [streamingRow, work, answer] },
      ]);
    });
  });

  it("recovers an invalidated timeline read without duplicate or missing rows", async () => {
    vi.mocked(sdk.threads.timeline)
      .mockRejectedValueOnce(
        new OmnyoHttpError({
          status: 503,
          code: "timeline_unavailable",
          message: "Chat could not load. Try again.",
          body: { code: "timeline_unavailable", retryable: true },
        }),
      )
      .mockResolvedValue(latestPage([olderRow, latestRow], 10));
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => useThreadTimelineController({ threadId: "thread-1" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.timelineRows.map((row) => row.id)).toEqual([
        olderRow.id,
        latestRow.id,
      ]);
    });
    expect(sdk.threads.timeline).toHaveBeenCalledTimes(2);
    expect(result.current.timelineError).toBeNull();
    expect(result.current.timelineLoading).toBe(false);
  });

  it("exposes a final timeline error after repeated invalidation exhausts two retries", async () => {
    const error = new OmnyoHttpError({
      status: 503,
      code: "timeline_unavailable",
      message: "Chat could not load. Try again.",
      body: { code: "timeline_unavailable", retryable: true },
    });

    vi.mocked(sdk.threads.timeline).mockRejectedValue(error);
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => useThreadTimelineController({ threadId: "thread-1" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.timelineError).toBe(error));
    expect(sdk.threads.timeline).toHaveBeenCalledTimes(3);
    expect(result.current.timelineLoading).toBe(false);
    expect(result.current.timelineRows).toEqual([]);
  });

  it("applies an in-flight older page after a realtime update rebinds the same cursor to a newer snapshot", async () => {
    const olderPage = createDeferredPromise<ThreadTimelineResponse>();
    vi.mocked(sdk.threads.timeline)
      .mockResolvedValueOnce(latestPage([latestRow], 10))
      .mockReturnValueOnce(olderPage.promise);

    const { queryClient, wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => useThreadTimelineController({ threadId: "thread-1" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.hasOlderTimelineRows).toBe(true);
    });

    let olderRequest: Promise<void> = Promise.resolve();
    act(() => {
      olderRequest = result.current.loadOlderTimelineRows();
    });
    await waitFor(() => {
      expect(sdk.threads.timeline).toHaveBeenCalledTimes(2);
    });

    act(() => {
      queryClient.setQueryData(
        threadTimelineQueryKey("thread-1"),
        latestPage([latestRow, streamingRow], 11),
      );
    });
    await waitFor(() => {
      expect(result.current.timelineRows.map((row) => row.id)).toEqual([
        latestRow.id,
        streamingRow.id,
      ]);
    });

    olderPage.resolve({
      runtimeId: "runtime-test-1",
      ...makeThreadTimelineResponse({
        rows: [olderRow],
        maxSeq: 10,
        timelinePage: {
          kind: "older",
          historySnapshot: durableSnapshot(10),
        },
      }),
    });
    await act(async () => {
      await olderRequest;
    });

    expect(result.current.timelineRows.map((row) => row.id)).toEqual([
      olderRow.id,
      latestRow.id,
      streamingRow.id,
    ]);
    expect(result.current.hasOlderTimelineRows).toBe(false);
  });
});
