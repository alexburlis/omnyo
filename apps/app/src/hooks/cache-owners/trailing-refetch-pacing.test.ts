import {
  QueryClient,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { threadListQueryKey } from "../queries/query-keys";
import { createRealtimeCacheEffects } from "../realtime-cache-effects";
import {
  disposeTrailingActiveRefetches,
  invalidateQueryKeysWithoutCancelingActiveFetches,
  resolveTrailingRefetchDelayMs,
} from "./realtime-cache-registry";

describe("resolveTrailingRefetchDelayMs", () => {
  it("keeps fast threads responsive", () => {
    expect(resolveTrailingRefetchDelayMs(0)).toBe(50);
    expect(resolveTrailingRefetchDelayMs(12)).toBe(50);
  });

  it("waits out an expensive build so the duty cycle stays near half", () => {
    expect(resolveTrailingRefetchDelayMs(240)).toBe(240);
  });

  it("caps the delay so a pathological build cannot freeze updates", () => {
    expect(resolveTrailingRefetchDelayMs(30_000)).toBe(1_000);
  });
});

function pendingRead(queryKey: QueryKey) {
  vi.useFakeTimers();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });

  const first = createDeferredPromise<string>();
  const read = vi.fn(async () => "fresh").mockReturnValueOnce(first.promise);
  const observer = new QueryObserver(queryClient, { queryKey, queryFn: read });
  const stop = observer.subscribe(() => {});

  onTestFinished(() => {
    disposeTrailingActiveRefetches(queryClient);
    stop();
    first.resolve("stale");
    queryClient.clear();
    vi.useRealTimers();
  });

  return { queryClient, first, read, observer, stop };
}

it.each(["success", "disconnect", "cancel"])(
  "ignores unrelated writes and catches up once after %s",
  async (outcome) => {
    const prefix = ["threadSearch", { projectId: "proj_a" }];
    const queryKey = ["threadSearch", { projectId: "proj_a", limit: 20 }];
    const { queryClient, first, read } = pendingRead(queryKey);
    const queryKeys = [prefix];
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys,
    });
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys,
    });
    const scans = vi.spyOn(queryClient.getQueryCache(), "findAll");
    queryClient.setQueryData(["threadSearch", { projectId: "proj_b" }], 1);
    expect(scans).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(read).toHaveBeenCalledOnce();

    if (outcome === "cancel") {
      await queryClient.cancelQueries({ queryKey });
      expect(scans.mock.calls).toEqual([[{ queryKey }]]);
    } else {
      if (outcome === "disconnect") first.reject(new Error("disconnected"));
      else first.resolve("stale");

      expect(scans).not.toHaveBeenCalled();
    }

    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(queryKey)).toBe("fresh");
    expect(queryClient.getQueryCache().hasListeners()).toBe(false);
  },
);

it("ignores longer keys during an exact thread list refresh", async () => {
  const key = threadListQueryKey({ archived: false });
  const { queryClient, first, read } = pendingRead(key);
  const effects = createRealtimeCacheEffects({ queryClient });
  onTestFinished(() => effects.dispose());
  effects.handleChanged({
    type: "changed",
    entity: "thread",
    id: "thr_test",
    changes: ["title-changed"],
  });
  await vi.advanceTimersByTimeAsync(1_500);
  const scans = vi.spyOn(queryClient.getQueryCache(), "findAll");
  queryClient.setQueryData([...key, "page"], 1);
  expect(scans).not.toHaveBeenCalled();
  first.resolve("stale");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it.each(["disable", "remove", "finish"])(
  "releases the pending listener on %s without fetching inactive data",
  async (transition) => {
    const queryKey = ["threadPluginBootstrap", "thr_test"];
    const { queryClient, first, observer, read, stop } = pendingRead(queryKey);
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys: [queryKey],
      includeInactive: transition !== "disable",
    });
    const cache = queryClient.getQueryCache();
    expect(cache.hasListeners()).toBe(true);

    if (transition === "disable") {
      observer.setOptions({ ...observer.options, enabled: false });
    } else {
      stop();
      expect(cache.hasListeners()).toBe(true);

      if (transition === "remove") queryClient.removeQueries({ queryKey });
      else first.resolve("stale");
    }

    await vi.advanceTimersByTimeAsync(1_000);
    expect(cache.hasListeners()).toBe(false);
    expect(read).toHaveBeenCalledOnce();

    if (transition === "finish")
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
  },
);
