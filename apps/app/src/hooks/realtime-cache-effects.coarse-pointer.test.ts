import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { threadTimelineQueryKey } from "./queries/query-keys";

describe("createRealtimeCacheEffects on coarse pointers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the coarse debounce except for a visible sequenced reply", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      location: { origin: "http://localhost" },
      matchMedia: (query: string) => ({
        matches: query === "(pointer: coarse)",
      }),
    });
    vi.resetModules();

    try {
      const coarseModule = await import("./realtime-cache-effects");

      const queryClient = createAppQueryClient({
        defaultOptions: {
          queries: {
            gcTime: Infinity,
            retry: false,
          },
        },
        showMutationErrorToasts: false,
      });

      const effects = coarseModule.createRealtimeCacheEffects({ queryClient });
      const timelineKey = threadTimelineQueryKey("thr_1");
      queryClient.setQueryData(timelineKey, { rows: [] });

      const foregroundObserver = new QueryObserver(queryClient, {
        queryKey: timelineKey,
        queryFn: async () => ({ rows: [] }),
        staleTime: Infinity,
      });

      const stopForeground = foregroundObserver.subscribe(() => {});

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: {
          eventTypes: ["item/agentMessage/delta"],
          projectId: "project-1",
        },
        changes: ["events-appended"],
      });

      vi.advanceTimersByTime(50);
      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).not.toBe(
        true,
      );
      vi.advanceTimersByTime(100);
      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
      stopForeground();

      const activeKey = threadTimelineQueryKey("thr_active");
      const fetchTimeline = vi.fn(async () => ({ rows: [], maxSeq: 2 }));

      queryClient.setQueryData(activeKey, { rows: [], maxSeq: 1 });

      const observer = new QueryObserver(queryClient, {
        queryKey: activeKey,
        queryFn: fetchTimeline,
        staleTime: Infinity,
      });

      const unsubscribe = observer.subscribe(() => {});

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_active",
        metadata: {
          eventTypes: ["item/agentMessage/delta"],
          timelineSequence: 2,
        },
        changes: ["events-appended"],
      });
      expect(fetchTimeline).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(150);
      expect(fetchTimeline).toHaveBeenCalledOnce();
      unsubscribe();
      effects.dispose();
      queryClient.clear();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
