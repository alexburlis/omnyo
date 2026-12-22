// @vitest-environment jsdom

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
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
} from "./thread-open-cache-owner";
import {
  resetThreadOpenSnapshotsForTest,
  seedThreadOpenSnapshot,
  seedThreadOpenSnapshots,
} from "./thread-open-snapshots";

const clients: QueryClient[] = [];

function client() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  clients.push(queryClient);

  return queryClient;
}

function record(overrides: { runtimeId?: string; archivedAt?: number } = {}) {
  const runtimeId = overrides.runtimeId ?? "runtime";

  return {
    schema: 2 as const,
    key: `${window.location.origin}\u0000thread`,
    origin: window.location.origin,
    threadId: "thread",
    runtimeId,
    savedAt: 1_000,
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
        dataUpdatedAt: 1_000,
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

  it("shares one startup getAll() and uses single-key get() for post-startup unattempted threads", async () => {
    const makeRecord = (threadId: string) => ({
      schema: 2 as const,
      key: `${window.location.origin}\u0000${threadId}`,
      origin: window.location.origin,
      threadId,
      runtimeId: "runtime",
      savedAt: 1_000,
      bootstrap: {
        ...makeThreadResponse({
          id: threadId,
          projectId: "project",
          archivedAt: null,
        }),
        environment: null,
        host: null,
      },
      timeline: makeThreadTimelineResponse({ runtimeId: "runtime", maxSeq: 5 }),
    });

    const storeData = new Map<string, ReturnType<typeof makeRecord>>([
      [`${window.location.origin}\u0000t1`, makeRecord("t1")],
      [`${window.location.origin}\u0000t2`, makeRecord("t2")],
    ]);

    let getAllCalls = 0;
    const getKeys: string[] = [];

    const makeRequest = <T>(result: T) => {
      const request = {
        result,
        error: null,
        onsuccess: null as null | (() => void),
        onerror: null as null | (() => void),
      };

      queueMicrotask(() => request.onsuccess?.());

      return request;
    };

    const objectStore = {
      getAll: () => {
        getAllCalls += 1;

        return makeRequest([...storeData.values()]);
      },
      get: (key: string) => {
        getKeys.push(key);

        return makeRequest(storeData.get(key));
      },
    };

    const database = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => objectStore,
      transaction: () => ({ objectStore: () => objectStore }),
    };

    vi.stubGlobal("indexedDB", {
      open: () => {
        const request = {
          result: database,
          error: null,
          onupgradeneeded: null as null | (() => void),
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
          onblocked: null as null | (() => void),
        };

        queueMicrotask(() => request.onsuccess?.());

        return request;
      },
    });

    const queryClient = client();
    rememberThreadOpenRuntimeId(queryClient, "runtime");

    await Promise.all([
      seedThreadOpenSnapshots(queryClient, ["t1"], () => true),
      seedThreadOpenSnapshots(queryClient, ["t1", "missing"], () => true),
    ]);

    expect(getAllCalls).toBe(1);
    expect(getKeys).toEqual([]);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("t1")),
    ).toBeDefined();

    await seedThreadOpenSnapshots(queryClient, ["t2", "missing"], () => true);
    expect(getAllCalls).toBe(1);
    expect(getKeys).toEqual([`${window.location.origin}\u0000t2`]);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("t2")),
    ).toBeDefined();

    clearThreadOpenCachesForRuntimeChange(queryClient, "newer-runtime");
    queryClient.removeQueries({ queryKey: threadTimelineQueryKey("t2") });
    queryClient.removeQueries({
      queryKey: threadDetailBootstrapQueryKey("t2"),
    });
    await seedThreadOpenSnapshots(queryClient, ["t2", "missing"], () => true);
    expect(getAllCalls).toBe(1);
    expect(getKeys).toEqual([`${window.location.origin}\u0000t2`]);
  });
});
