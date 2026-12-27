// @vitest-environment jsdom

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { teamMeQueryKey } from "./team-cache-owner";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import {
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import {
  clearThreadOpenCachesForRuntimeChange,
  getThreadOpenRuntimeId,
  hasThreadOpenDisplay,
  rememberThreadOpenRuntimeId,
  rememberThreadTimelineRuntimeId,
} from "./thread-open-cache-owner";
import {
  createThreadOpenSnapshotWriter,
  THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS,
  resetThreadOpenSnapshotsForTest,
  seedThreadOpenSnapshot,
  seedThreadOpenSnapshots,
} from "./thread-open-snapshots";

const clients: QueryClient[] = [];

const savedAt = Date.now() - 1_000;

const owner = { userId: "owner", relayUserId: null, role: "owner" };

function client() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  queryClient.setQueryData(teamMeQueryKey(), owner);
  clients.push(queryClient);

  return queryClient;
}

function record(overrides: { runtimeId?: string; archivedAt?: number } = {}) {
  const runtimeId = overrides.runtimeId ?? "runtime";

  return {
    schema: 3 as const,
    account: JSON.stringify(["owner", null, "owner"]),
    key: `${window.location.origin}\u0000thread`,
    origin: window.location.origin,
    threadId: "thread",
    runtimeId,
    savedAt,
    bootstrap: {
      ...makeThreadResponse({
        id: "thread",
        projectId: "project",
        archivedAt: overrides.archivedAt ?? null,
      }),
      environment: null,
      host: null,
    },
    timeline: makeThreadTimelineResponse({ runtimeId, maxSeq: 12 }),
  };
}

afterEach(() => {
  for (const queryClient of clients.splice(0)) queryClient.clear();
  resetThreadOpenSnapshotsForTest();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("thread open snapshots", () => {
  it("makes a persisted chat displayable before any network read and marks it for refresh", () => {
    const queryClient = client();

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(true);
    expect(hasThreadOpenDisplay(queryClient, "project", "thread")).toBe(true);
    expect(
      queryClient.getQueryState(threadTimelineQueryKey("thread"))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(threadDetailBootstrapQueryKey("thread"))
        ?.isInvalidated,
    ).toBe(true);
  });

  it("marks unobserved and retained snapshots stale without scanning unrelated chats", () => {
    const queryClient = client();
    const timeline = threadTimelineQueryKey("thread");
    const other = threadTimelineQueryKey("other");
    queryClient.setQueryDefaults([timeline[0]], {
      queryKeyHashFn: (key) => JSON.stringify(["timeline", key]),
    });
    queryClient.setQueryData(other, record().timeline);

    const retained = new QueryObserver(queryClient, {
      queryKey: timeline,
      enabled: false,
    });

    const release = retained.subscribe(() => {});
    const scan = vi.spyOn(queryClient.getQueryCache(), "findAll");

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(true);

    for (const queryKey of [
      threadDetailBootstrapQueryKey("thread"),
      timeline,
    ]) {
      expect(queryClient.getQueryState(queryKey)).toMatchObject({
        dataUpdatedAt: savedAt,
        isInvalidated: true,
        fetchStatus: "idle",
      });
      expect(scan).not.toHaveBeenCalledWith(
        expect.objectContaining({ queryKey }),
      );
    }

    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
    release();
  });

  it.each([false, true])(
    "refreshes an observed snapshot without replacing a live request (in flight=%s)",
    async (inFlight) => {
      const queryClient = client();
      const queryKey = threadTimelineQueryKey("thread");

      const live = makeThreadTimelineResponse({
        runtimeId: "runtime",
        maxSeq: 13,
      });

      let finish!: (value: typeof live) => void;

      const queryFn = vi.fn(
        () =>
          new Promise<typeof live>((resolve) => {
            finish = resolve;
          }),
      );

      const observer = new QueryObserver(queryClient, { queryKey, queryFn });
      const unsubscribe = observer.subscribe(() => {});

      try {
        expect(queryFn).toHaveBeenCalledTimes(1);

        if (!inFlight)
          await queryClient.cancelQueries({ queryKey, exact: true });

        expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(
          true,
        );
        expect(queryClient.getQueryData(queryKey)).toMatchObject({
          maxSeq: 12,
        });
        expect(queryFn).toHaveBeenCalledTimes(inFlight ? 1 : 2);
        finish(live);
        await vi.waitFor(() => {
          expect(queryClient.getQueryData(queryKey)).toMatchObject({
            maxSeq: 13,
          });
          expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(
            false,
          );
        });
      } finally {
        unsubscribe();
      }
    },
  );

  it("keeps the snapshot runtime local to its chat until the server identifies itself", () => {
    const queryClient = client();
    seedThreadOpenSnapshot(queryClient, "thread", record());
    expect(getThreadOpenRuntimeId(queryClient)).toBeUndefined();
    expect(
      queryClient.getQueryData(threadOpenRuntimeIdentityQueryKey()),
    ).toBeUndefined();
  });

  it("ignores a snapshot from a server runtime the client already knows is gone", () => {
    const queryClient = client();
    rememberThreadOpenRuntimeId(queryClient, "newer-runtime");

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(false);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("thread")),
    ).toBeUndefined();
  });

  it("never replaces data that was already loaded", () => {
    const queryClient = client();

    const live = makeThreadTimelineResponse({
      runtimeId: "runtime",
      maxSeq: 40,
    });

    queryClient.setQueryData(threadTimelineQueryKey("thread"), live);

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(false);
    expect(queryClient.getQueryData(threadTimelineQueryKey("thread"))).toBe(
      live,
    );
  });

  it("drops archived or malformed snapshots", () => {
    const queryClient = client();

    expect(
      seedThreadOpenSnapshot(queryClient, "thread", record({ archivedAt: 5 })),
    ).toBe(false);
    expect(
      seedThreadOpenSnapshot(queryClient, "thread", {
        ...record(),
        timeline: { rows: "not rows" },
      }),
    ).toBe(false);
    expect(
      queryClient.getQueryData(threadDetailBootstrapQueryKey("thread")),
    ).toBeUndefined();
  });

  it("rejects mismatched accounts, origins, keys, threads and expired records", () => {
    const queryClient = client();
    const snapshot = record();

    for (const invalid of [
      { account: JSON.stringify(["other", null, "owner"]) },
      { origin: "https://other.example" },
      { key: "other" },
      { threadId: "other" },
      { savedAt: 0 },
    ]) {
      expect(
        seedThreadOpenSnapshot(queryClient, "thread", {
          ...snapshot,
          ...invalid,
        }),
      ).toBe(false);
    }

    queryClient.removeQueries({ queryKey: teamMeQueryKey() });
    expect(seedThreadOpenSnapshot(queryClient, "thread", snapshot)).toBe(false);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("thread")),
    ).toBeUndefined();
  });

  it("shares concurrent reads and loads only requested chat records", async () => {
    const { data, getKeys } = installSnapshotStore();

    for (const threadId of ["t1", "t2", "unrelated"]) {
      const snapshot = record();
      const key = `${window.location.origin}\u0000${threadId}`;
      data.set(key, {
        ...snapshot,
        key,
        threadId,
        bootstrap: { ...snapshot.bootstrap, id: threadId },
      });
    }

    const queryClient = client();
    rememberThreadOpenRuntimeId(queryClient, "runtime");

    await Promise.all([
      seedThreadOpenSnapshots(queryClient, ["t1"], () => true),
      seedThreadOpenSnapshots(queryClient, ["t1", "missing"], () => true),
    ]);

    expect(getKeys).toEqual([
      `${window.location.origin}\u0000t1`,
      `${window.location.origin}\u0000missing`,
    ]);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("t1")),
    ).toBeDefined();
    await seedThreadOpenSnapshots(queryClient, ["t2", "missing"], () => true);
    expect(getKeys).toHaveLength(3);
    expect(getKeys[2]).toBe(`${window.location.origin}\u0000t2`);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("t2")),
    ).toBeDefined();

    clearThreadOpenCachesForRuntimeChange(queryClient, "newer-runtime");
    queryClient.removeQueries({ queryKey: threadTimelineQueryKey("t2") });
    queryClient.removeQueries({
      queryKey: threadDetailBootstrapQueryKey("t2"),
    });
    await seedThreadOpenSnapshots(queryClient, ["t2", "missing"], () => true);
    expect(getKeys).toHaveLength(3);
  });

  it("restores a full 1.4 MB chat and drops the stale copy when UTF-8 data exceeds the record budget", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", (run: () => void) => run());
    const { data } = installSnapshotStore();
    const queryClient = client();
    const snapshot = record();
    const writer = createThreadOpenSnapshotWriter(queryClient);
    writer.setTargets(new Set(["thread"]));
    rememberThreadTimelineRuntimeId(queryClient, "thread", "runtime");
    queryClient.setQueryData(
      threadDetailBootstrapQueryKey("thread"),
      snapshot.bootstrap,
    );

    const write = async (text: string) => {
      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () => ({
          ...snapshot.timeline,
          rows: [conversationRow({ id: "answer", threadId: "thread", text })],
        }),
        staleTime: 0,
      });
      await vi.advanceTimersByTimeAsync(THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
    };

    try {
      const text = "example content ".repeat(90_000);
      await write(text);
      expect(data.size).toBe(1);
      const restored = client();
      await seedThreadOpenSnapshots(restored, ["thread"], () => true);
      expect(restored.getQueryData(threadTimelineQueryKey("thread"))).toEqual(
        queryClient.getQueryData(threadTimelineQueryKey("thread")),
      );

      await write("界".repeat(750_000));
      expect(data.size).toBe(0);
    } finally {
      writer.dispose();
    }
  });

  it("skips JSON.stringify and writes when bootstrap/timeline references are unchanged or rows exceed max bytes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", (run: () => void) => run());
    const { data, storePutCount } = installSnapshotStoreWithCounts();
    const queryClient = client();
    const snapshot = record();
    rememberThreadOpenRuntimeId(queryClient, "runtime");
    rememberThreadTimelineRuntimeId(queryClient, "thread", "runtime");
    const writer = createThreadOpenSnapshotWriter(queryClient);
    writer.setTargets(new Set(["thread"]));
    const stringifySpy = vi.spyOn(JSON, "stringify");

    const recordStringifyCalls = () =>
      stringifySpy.mock.calls.filter(
        ([value]) =>
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value) &&
          "timeline" in value,
      );

    try {
      await queryClient.fetchQuery({
        queryKey: threadDetailBootstrapQueryKey("thread"),
        queryFn: async () => snapshot.bootstrap,
        staleTime: 0,
      });
      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () => snapshot.timeline,
        staleTime: 0,
      });
      await vi.advanceTimersByTimeAsync(THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
      expect(data.size).toBe(1);
      expect(storePutCount()).toBe(1);

      stringifySpy.mockClear();
      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () => snapshot.timeline,
        staleTime: 0,
      });
      await vi.advanceTimersByTimeAsync(THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
      expect(storePutCount()).toBe(1);
      expect(recordStringifyCalls()).toHaveLength(0);

      stringifySpy.mockClear();

      const oversizedTimeline = {
        ...snapshot.timeline,
        rows: [
          conversationRow({
            id: "huge",
            threadId: "thread",
            text: "a".repeat(2 * 1024 * 1024 + 16),
          }),
        ],
      };

      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () => oversizedTimeline,
        staleTime: 0,
      });
      await vi.advanceTimersByTimeAsync(THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
      expect(data.size).toBe(0);
      expect(recordStringifyCalls()).toHaveLength(0);
    } finally {
      stringifySpy.mockRestore();
      writer.dispose();
    }
  });
});

function installSnapshotStoreWithCounts() {
  const data = new Map<string, unknown>();
  const getKeys: string[] = [];
  let puts = 0;

  const makeRequest = <T>(result: T) => {
    const request = {
      result,
      onsuccess: null as null | (() => void),
    };

    queueMicrotask(() => request.onsuccess?.());

    return request;
  };

  const store = {
    get: (key: string) => {
      getKeys.push(key);

      return makeRequest(data.get(key));
    },
    put: (value: { key: string }) => {
      puts += 1;
      data.set(value.key, value);
    },
    delete: (key: string) => data.delete(key),
  };

  vi.stubGlobal("indexedDB", {
    open: () =>
      makeRequest({
        transaction: () => {
          const transaction = {
            objectStore: () => store,
            oncomplete: null as null | (() => void),
          };

          queueMicrotask(() => transaction.oncomplete?.());

          return transaction;
        },
      }),
  });

  return { data, getKeys, storePutCount: () => puts };
}

function installSnapshotStore() {
  const data = new Map<string, unknown>();
  const getKeys: string[] = [];

  const makeRequest = <T>(result: T) => {
    const request = {
      result,
      onsuccess: null as null | (() => void),
    };

    queueMicrotask(() => request.onsuccess?.());

    return request;
  };

  const store = {
    get: (key: string) => {
      getKeys.push(key);

      return makeRequest(data.get(key));
    },
    put: (value: { key: string }) => data.set(value.key, value),
    delete: (key: string) => data.delete(key),
  };

  vi.stubGlobal("indexedDB", {
    open: () =>
      makeRequest({
        transaction: () => {
          const transaction = {
            objectStore: () => store,
            oncomplete: null as null | (() => void),
          };

          queueMicrotask(() => transaction.oncomplete?.());

          return transaction;
        },
      }),
  });

  return { data, getKeys };
}
