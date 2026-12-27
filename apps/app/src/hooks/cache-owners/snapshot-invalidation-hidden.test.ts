// @vitest-environment jsdom
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INBOX_SNAPSHOT_QUERY_KEY,
  INBOX_SNAPSHOT_QUERY_POLICY,
  markInboxSnapshotDirty,
} from "./inbox-snapshot-cache-owner";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("snapshot invalidation while document is hidden", () => {
  it("defers dirty inbox refetches while hidden and coalesces to one on visibility return", async () => {
    vi.useFakeTimers();
    let visibilityState: DocumentVisibilityState = "visible";

    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState,
    );

    const client = new QueryClient();
    const fetch = vi.fn().mockResolvedValue("initial");

    const observer = new QueryObserver(client, {
      queryKey: INBOX_SNAPSHOT_QUERY_KEY,
      queryFn: fetch,
      ...INBOX_SNAPSHOT_QUERY_POLICY,
    });

    const unsubscribe = observer.subscribe(() => {});

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(1);

      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));

      for (let i = 0; i < 50; i += 1) {
        markInboxSnapshotDirty(client);
      }

      await vi.advanceTimersByTimeAsync(5_000);
      expect(fetch).toHaveBeenCalledTimes(1);

      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
      client.clear();
    }
  });
});
