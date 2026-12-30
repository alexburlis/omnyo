// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadListEntry, ThreadWithRuntime } from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
  threadQueryKey,
} from "../queries/query-keys";
import {
  applyOptimisticReadFloor,
  beginManualUnread,
  hasOptimisticReadFloorForAttention,
  markThreadReadOptimistically,
  resetThreadReadQueueForTests,
} from "./thread-read-queue";

function seedThread(
  queryClient: QueryClient,
  overrides: {
    id: string;
    lastReadAt: number | null;
    latestAttentionAt: number;
  },
) {
  const entry: ThreadListEntry = makeThreadListEntry({
    ...overrides,
    projectId: "proj_1",
  });

  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(overrides.id),
    makeThreadResponse({ ...overrides, projectId: "proj_1" }),
  );
  queryClient.setQueryData(threadListQueryKey({ archived: false }), [entry]);
  queryClient.setQueryData(sidebarNavigationQueryKey(), {
    projects: [{ id: "proj_1", name: "Proj", threads: [entry] }],
    personalProject: { id: "personal", name: "Personal", threads: [] },
  });

  return entry;
}

describe("thread-read-queue", () => {
  const clients: QueryClient[] = [];

  afterEach(() => {
    for (const client of clients) {
      resetThreadReadQueueForTests(client);
      client.clear();
    }

    clients.length = 0;
  });

  it("marks a thread read synchronously across caches and coalesces in-flight requests", async () => {
    const queryClient = new QueryClient();
    clients.push(queryClient);
    seedThread(queryClient, {
      id: "thr_1",
      lastReadAt: 10,
      latestAttentionAt: 20,
    });

    let resolveSend!: (value: ReturnType<typeof makeThreadResponse>) => void;

    const send = vi.fn(
      () =>
        new Promise<ReturnType<typeof makeThreadResponse>>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const first = markThreadReadOptimistically(queryClient, "thr_1", {
      send,
      now: 100,
    });

    expect(
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("thr_1"))
        ?.lastReadAt,
    ).toBe(100);
    expect(hasOptimisticReadFloorForAttention(queryClient, "thr_1", 20)).toBe(
      true,
    );

    const second = markThreadReadOptimistically(queryClient, "thr_1", {
      send,
      now: 110,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(second).toBeUndefined();

    resolveSend(
      makeThreadResponse({
        id: "thr_1",
        projectId: "proj_1",
        lastReadAt: 120,
        latestAttentionAt: 20,
      }),
    );
    await first;

    expect(
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("thr_1"))
        ?.lastReadAt,
    ).toBe(120);
  });

  it("makes the thread unread again immediately when newer attention arrives", () => {
    const queryClient = new QueryClient();
    clients.push(queryClient);

    const entry = seedThread(queryClient, {
      id: "thr_2",
      lastReadAt: 10,
      latestAttentionAt: 20,
    });

    void markThreadReadOptimistically(queryClient, "thr_2", {
      now: 50,
      send: () => new Promise(() => {}),
    });

    expect(
      applyOptimisticReadFloor(queryClient, {
        ...entry,
        lastReadAt: 10,
        latestAttentionAt: 20,
      }).lastReadAt,
    ).toBe(50);

    expect(
      applyOptimisticReadFloor(queryClient, {
        ...entry,
        lastReadAt: 10,
        latestAttentionAt: 60,
      }).lastReadAt,
    ).toBe(10);
  });

  it("lets manual unread supersede an older in-flight markRead", async () => {
    const queryClient = new QueryClient();
    clients.push(queryClient);
    seedThread(queryClient, {
      id: "thr_3",
      lastReadAt: 10,
      latestAttentionAt: 20,
    });

    let resolveSend!: (value: ReturnType<typeof makeThreadResponse>) => void;

    const request = markThreadReadOptimistically(queryClient, "thr_3", {
      now: 100,
      send: () =>
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
    });

    beginManualUnread(queryClient, "thr_3");
    queryClient.setQueryData<ThreadWithRuntime>(
      threadQueryKey("thr_3"),
      (current) => (current ? { ...current, lastReadAt: null } : current),
    );

    resolveSend(
      makeThreadResponse({
        id: "thr_3",
        projectId: "proj_1",
        lastReadAt: 100,
        latestAttentionAt: 20,
      }),
    );
    await request;

    expect(
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("thr_3"))
        ?.lastReadAt,
    ).toBeNull();
  });

  it("rolls back only on genuine HTTP error and ignores AbortError", async () => {
    const queryClient = new QueryClient();
    clients.push(queryClient);
    seedThread(queryClient, {
      id: "thr_4",
      lastReadAt: 10,
      latestAttentionAt: 20,
    });

    await markThreadReadOptimistically(queryClient, "thr_4", {
      now: 100,
      send: () => Promise.reject(new DOMException("Aborted", "AbortError")),
    });

    expect(
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("thr_4"))
        ?.lastReadAt,
    ).toBe(100);

    await markThreadReadOptimistically(queryClient, "thr_4", {
      now: 100,
      force: true,
      send: () => Promise.reject(new Error("HTTP 500")),
    });

    expect(
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey("thr_4"))
        ?.lastReadAt,
    ).toBe(10);
  });
});
