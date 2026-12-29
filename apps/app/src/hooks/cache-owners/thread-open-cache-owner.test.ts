// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import type { TimelineUserConversationRow } from "@omnyo/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OmnyoHttpError } from "@/lib/sdk";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import {
  commandRow,
  conversationRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import {
  clearPersistedThreadTimelineDisplays,
  estimateThreadTimelineBytes,
  evictInactiveThreadPayloadCaches,
  forgetThreadOpenCache,
  getCompletedThreadTimelineDetails,
  getThreadTimelineHistoryGeneration,
  hasThreadOpenDisplay,
  normalizeThreadTimelineVisitedPages,
  peekPersistedThreadTimelineDisplay,
  pruneExpiredThreadPayloadCaches,
  rememberCompletedThreadTimelineDetails,
  rememberThreadTimelineVisitedPages,
  restoreThreadTimelineVisitedPages,
  subscribeThreadOpenBudget,
  THREAD_OPEN_CACHE_GC_MS,
  THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES,
  readPersistedThreadTimelineDisplay,
  rememberThreadOpenRuntimeId,
  rememberThreadTimelineRuntimeId,
  schedulePersistedThreadTimelineDisplay,
  THREAD_OPEN_CACHE_MAX_THREADS,
  THREAD_TIMELINE_DISPLAY_CACHE_MAX_TOTAL_BYTES,
  touchThreadOpenCache,
} from "./thread-open-cache-owner";
import { registerThreadUiStateCleanup } from "@/lib/thread-ui-state-cleanup";

const clients: QueryClient[] = [];

function warmThread() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  clients.push(client);
  client.setQueryData(threadDetailBootstrapQueryKey("thread"), {
    ...makeThreadResponse({ id: "thread", projectId: "project" }),
    environment: null,
    host: null,
  });
  client.setQueryData(threadOpenRuntimeIdentityQueryKey(), "runtime");
  rememberThreadOpenRuntimeId(client, "runtime");
  rememberThreadTimelineRuntimeId(client, "thread", "runtime");

  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

it("skips activity lookups for hydrated and updated chats under budget", () => {
  const client = warmThread();
  const response = makeThreadTimelineResponse({ runtimeId: "runtime" });
  client.setQueryData(threadTimelineQueryKey("other"), response);
  const lookups = vi.spyOn(client, "defaultQueryOptions");
  const stop = subscribeThreadOpenBudget(client, vi.fn());

  expect(lookups).toHaveBeenCalledTimes(1);
  lookups.mockClear();
  client.setQueryData(threadTimelineQueryKey("thread"), response);
  expect(
    lookups.mock.calls.map(([options]) => options.queryKey),
  ).not.toContainEqual(threadTimelineQueryKey("other"));
  stop();
});

describe("warm thread display admission", () => {
  it("admits a resolved empty timeline without waiting for another read", () => {
    const client = warmThread();
    client.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );

    expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(true);
  });

  it("requires matching thread, project and runtime identities", () => {
    const client = warmThread();
    client.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );

    expect(hasThreadOpenDisplay(client, "another-project", "thread")).toBe(
      false,
    );
    expect(hasThreadOpenDisplay(client, "project", "another-thread")).toBe(
      false,
    );
    client.setQueryData(threadDetailBootstrapQueryKey("thread"), {
      ...makeThreadResponse({ id: "another-thread", projectId: "project" }),
      environment: null,
      host: null,
    });
    expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(false);
  });

  it("rejects an old runtime while its new identity is being reconciled", () => {
    const client = warmThread();
    client.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );
    client.setQueryData(threadOpenRuntimeIdentityQueryKey(), "new-runtime");

    expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(false);
  });

  it("rejects a response from another runtime when timeline metadata has not been recorded", () => {
    const client = new QueryClient();
    clients.push(client);
    client.setQueryData(threadDetailBootstrapQueryKey("thread"), {
      ...makeThreadResponse({ id: "thread", projectId: "project" }),
      environment: null,
      host: null,
    });
    client.setQueryData(threadOpenRuntimeIdentityQueryKey(), "runtime");
    client.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "another-runtime" }),
    );

    expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(false);
  });

  it.each(["bootstrap", "timeline"])(
    "rejects a confirmed %s not-found while stale data remains",
    async (kind) => {
      const client = warmThread();
      client.setQueryData(
        threadTimelineQueryKey("thread"),
        makeThreadTimelineResponse({ runtimeId: "runtime" }),
      );

      const queryKey =
        kind === "bootstrap"
          ? threadDetailBootstrapQueryKey("thread")
          : threadTimelineQueryKey("thread");

      await expect(
        client.fetchQuery({
          queryKey,
          staleTime: 0,
          queryFn: () =>
            Promise.reject(
              new OmnyoHttpError({
                status: 404,
                message: "Missing",
                code: null,
                body: null,
              }),
            ),
        }),
      ).rejects.toThrow();

      expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(false);
    },
  );

  it("allows cached content after a visible refresh failure", async () => {
    const client = warmThread();
    client.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "runtime" }),
    );
    await expect(
      client.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        staleTime: 0,
        queryFn: () => Promise.reject(new Error("Refresh failed")),
      }),
    ).rejects.toThrow("Refresh failed");

    expect(hasThreadOpenDisplay(client, "project", "thread")).toBe(true);
  });
});

describe("persisted display cache reads", () => {
  const scope = {
    origin: window.location.origin,
    runtimeId: "runtime",
    threadId: "thread",
  };

  function userRow(id: string): TimelineUserConversationRow {
    return {
      id,
      kind: "conversation",
      role: "user",
      threadId: "thread",
      turnId: null,
      sourceSeqStart: 1,
      sourceSeqEnd: 1,
      messageSeq: 1,
      startedAt: 1,
      createdAt: 1,
      text: id,
      mentions: [],
      attachments: null,
      initiator: "user",
      senderThreadId: null,
      systemMessageKind: "unlabeled",
      systemMessageSubject: null,
      turnRequest: {
        clientRequestId: null,
        isGrouped: false,
        kind: "message",
        status: "accepted",
      },
    };
  }

  function persist(rows: TimelineUserConversationRow[]) {
    const writes: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
      writes.push(() => callback({ didTimeout: true, timeRemaining: () => 0 }));

      return writes.length;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    readPersistedThreadTimelineDisplay(scope);
    schedulePersistedThreadTimelineDisplay({
      ...scope,
      surfaceKey: "thread",
      response: {
        ...makeThreadTimelineResponse({ runtimeId: "runtime" }),
        rows,
        timelinePage: {
          ...makeThreadTimelineResponse().timelinePage,
          historySnapshot: "snapshot",
        },
      },
    });

    for (const write of writes) write();
    vi.unstubAllGlobals();
  }

  afterEach(() => {
    clearPersistedThreadTimelineDisplays();
  });

  it("follows storage rewritten by another tab between reads", () => {
    persist([userRow("first")]);
    expect(readPersistedThreadTimelineDisplay(scope)?.rows).toEqual([
      userRow("first"),
    ]);

    const stored = window.localStorage.getItem(
      "omnyo.threadTimelineDisplay.v1",
    );

    if (stored === null) throw new Error("Expected a persisted display");
    window.localStorage.setItem(
      "omnyo.threadTimelineDisplay.v1",
      stored.replaceAll('"first"', '"second"'),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: "omnyo.threadTimelineDisplay.v1" }),
    );

    expect(readPersistedThreadTimelineDisplay(scope)?.rows).toEqual([
      userRow("second"),
    ]);

    window.localStorage.removeItem("omnyo.threadTimelineDisplay.v1");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "omnyo.threadTimelineDisplay.v1" }),
    );
    expect(readPersistedThreadTimelineDisplay(scope)).toBeNull();
  });
});

describe("persisted display writes for opened chats", () => {
  const origin = window.location.origin;
  const storageKey = "omnyo.threadTimelineDisplay.v1";
  const idleWrites: Array<() => void> = [];

  function row(threadId: string, text: string): TimelineUserConversationRow {
    return {
      id: `${threadId}:row`,
      kind: "conversation",
      role: "user",
      threadId,
      turnId: null,
      sourceSeqStart: 1,
      sourceSeqEnd: 1,
      messageSeq: 1,
      startedAt: 1,
      createdAt: 1,
      text,
      mentions: [],
      attachments: null,
      initiator: "user",
      senderThreadId: null,
      systemMessageKind: "unlabeled",
      systemMessageSubject: null,
      turnRequest: {
        clientRequestId: null,
        isGrouped: false,
        kind: "message",
        status: "accepted",
      },
    };
  }

  it("rejects oversized payloads before serializing them and keeps the fitting prefix", () => {
    const first = { rows: [row("thread", "🗂")], olderCursor: null };

    const large = {
      rows: [
        row("thread", "x".repeat(THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES + 1)),
      ],
      olderCursor: null,
    };

    const stringify = vi.spyOn(JSON, "stringify");

    try {
      const result = normalizeThreadTimelineVisitedPages([first, large]);
      expect(stringify.mock.calls.some(([value]) => value === large)).toBe(
        false,
      );
      expect(result?.pages).toEqual([first]);
      expect(result?.bytes).toBe(
        new TextEncoder().encode(JSON.stringify(first)).length,
      );
      expect(normalizeThreadTimelineVisitedPages([large])).toBeNull();
    } finally {
      stringify.mockRestore();
    }
  });

  function schedule(
    threadId: string,
    runtimeId: string,
    text: string,
    queryClient?: QueryClient,
  ) {
    schedulePersistedThreadTimelineDisplay({
      origin,
      runtimeId,
      threadId,
      surfaceKey: threadId,
      queryClient,
      response: {
        ...makeThreadTimelineResponse({ runtimeId }),
        rows: [row(threadId, text)],
        timelinePage: {
          ...makeThreadTimelineResponse().timelinePage,
          historySnapshot: `${threadId}-snapshot`,
        },
      },
    });

    for (const write of idleWrites.splice(0)) write();
  }

  beforeEach(() => {
    idleWrites.length = 0;
    vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
      idleWrites.push(() =>
        callback({ didTimeout: true, timeRemaining: () => 0 }),
      );

      return idleWrites.length;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    clearPersistedThreadTimelineDisplays();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearPersistedThreadTimelineDisplays();
  });

  it("writes the current runtime's display although storage still names the previous runtime", () => {
    readPersistedThreadTimelineDisplay({
      origin,
      runtimeId: "runtime-old",
      threadId: "opened",
    });
    schedule("opened", "runtime-old", "before restart");

    const client = new QueryClient();
    clients.push(client);
    schedule("opened", "runtime-new", "unverified write");
    expect(
      peekPersistedThreadTimelineDisplay({ origin, threadId: "opened" })?.rows,
    ).toEqual([row("opened", "before restart")]);

    rememberThreadOpenRuntimeId(client, "runtime-new");
    schedule("opened", "runtime-new", "after restart", client);
    expect(
      peekPersistedThreadTimelineDisplay({ origin, threadId: "opened" })?.rows,
    ).toEqual([row("opened", "after restart")]);
  });

  it("keeps an opened chat's display when the in-memory thread cache evicts it", () => {
    const client = new QueryClient();
    clients.push(client);
    rememberThreadOpenRuntimeId(client, "runtime");
    readPersistedThreadTimelineDisplay({
      origin,
      runtimeId: "runtime",
      threadId: "opened",
    });
    schedule("opened", "runtime", "opened chat", client);
    touchThreadOpenCache(client, "opened");

    for (let index = 0; index <= THREAD_OPEN_CACHE_MAX_THREADS; index += 1)
      touchThreadOpenCache(client, `browsed-${index}`);

    expect(
      peekPersistedThreadTimelineDisplay({ origin, threadId: "opened" })?.rows,
    ).toEqual([row("opened", "opened chat")]);
  });

  it("bounds stored displays by thread count and total bytes, keeping the most recent", () => {
    const client = new QueryClient();
    clients.push(client);
    rememberThreadOpenRuntimeId(client, "runtime");
    const text = "x".repeat(90 * 1024);
    const threadIds = Array.from({ length: 30 }, (_, index) => `chat-${index}`);

    for (const threadId of threadIds)
      schedule(threadId, "runtime", text, client);

    const stored = window.localStorage.getItem(storageKey) ?? "";

    expect(new TextEncoder().encode(stored).byteLength).toBeLessThanOrEqual(
      THREAD_TIMELINE_DISPLAY_CACHE_MAX_TOTAL_BYTES,
    );

    const retained = threadIds.filter(
      (threadId) =>
        peekPersistedThreadTimelineDisplay({ origin, threadId }) !== null,
    );

    expect(retained.length).toBeGreaterThan(0);
    expect(retained.length).toBeLessThanOrEqual(THREAD_OPEN_CACHE_MAX_THREADS);
    expect(retained).toEqual(threadIds.slice(-retained.length));
  });

  it("matches exact UTF-8 JSON byte length for multi-row visited pages with multibyte text", () => {
    const page = {
      rows: [row("thread", "alpha 🗂"), row("thread-2", "über 日本語 🚀")],
      olderCursor: null,
    };

    const result = normalizeThreadTimelineVisitedPages([page]);

    expect(result?.bytes).toBe(
      new TextEncoder().encode(JSON.stringify(page)).length,
    );
  });

  it("coalesces intermediate streaming display writes while keeping the oldest small fallback and newest response", () => {
    const client = new QueryClient();
    clients.push(client);
    rememberThreadOpenRuntimeId(client, "runtime");

    const scheduleResponse = (
      text: string,
      kind: "assistant" | "running-command" = "assistant",
    ) => {
      const targetRow =
        kind === "assistant"
          ? conversationRow({
              id: "stream:row",
              role: "assistant",
              threadId: "stream",
              turnId: "turn-1",
              seq: 1,
              text,
            })
          : commandRow({
              id: "stream:row",
              threadId: "stream",
              turnId: "turn-1",
              seq: 1,
              command: "stream-cmd",
              output: text,
              status: "pending",
            });

      schedulePersistedThreadTimelineDisplay({
        origin,
        runtimeId: "runtime",
        threadId: "stream",
        surfaceKey: "stream",
        queryClient: client,
        response: {
          ...makeThreadTimelineResponse({ runtimeId: "runtime" }),
          rows: [targetRow],
          timelinePage: {
            ...makeThreadTimelineResponse().timelinePage,
            historySnapshot: "stream-snapshot",
          },
        },
      });
    };

    scheduleResponse("oldest-fallback");
    scheduleResponse("intermediate-should-be-dropped");
    scheduleResponse(
      "x".repeat(THREAD_TIMELINE_DISPLAY_CACHE_MAX_TOTAL_BYTES + 1),
      "running-command",
    );

    for (const write of idleWrites.splice(0)) write();

    const persisted = peekPersistedThreadTimelineDisplay({
      origin,
      threadId: "stream",
    });

    expect(persisted?.rows).toHaveLength(1);
    expect(persisted?.rows[0]).toMatchObject({ text: "oldest-fallback" });

    scheduleResponse("oldest-2");
    scheduleResponse("intermediate-2");
    scheduleResponse("newest-wins");

    for (const write of idleWrites.splice(0)) write();

    expect(
      peekPersistedThreadTimelineDisplay({ origin, threadId: "stream" })
        ?.rows[0],
    ).toMatchObject({ text: "newest-wins" });
  });

  it("skips redundant localStorage writes when the persisted display snapshot is unchanged", () => {
    const client = new QueryClient();
    clients.push(client);
    rememberThreadOpenRuntimeId(client, "runtime");

    const setItem = vi.spyOn(Storage.prototype, "setItem");

    try {
      schedule("unchanged", "runtime", "same text", client);
      expect(setItem).toHaveBeenCalledTimes(1);

      schedule("unchanged", "runtime", "same text", client);
      expect(setItem).toHaveBeenCalledTimes(1);
    } finally {
      setItem.mockRestore();
    }
  });

  it("triggers registered UI state cleanup listeners when forgetting a thread cache", () => {
    const client = warmThread();
    const cleanup = vi.fn();
    const unregister = registerThreadUiStateCleanup(cleanup);

    try {
      forgetThreadOpenCache(client, "thread");
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledWith("thread");
    } finally {
      unregister();
    }
  });

  it("estimates UTF-16 text bytes and extrapolates large tool payloads past the node budget", () => {
    const text = "a".repeat(10_000);

    const textBytes = estimateThreadTimelineBytes({
      ...makeThreadTimelineResponse({ runtimeId: "runtime" }),
      rows: [
        conversationRow({
          id: "u1",
          role: "assistant",
          threadId: "thread",
          turnId: "t1",
          seq: 1,
          text,
        }),
      ],
    });

    expect(textBytes).toBeGreaterThanOrEqual(20_000);

    const largeItems = Array.from({ length: 2_500 }, () => ({
      value: "x".repeat(100),
    }));

    const payloadBytes = estimateThreadTimelineBytes({
      ...makeThreadTimelineResponse({ runtimeId: "runtime" }),
      rows: [
        {
          id: "tool-1",
          kind: "work",
          workKind: "tool",
          threadId: "thread",
          turnId: "t1",
          sourceSeqStart: 1,
          sourceSeqEnd: 1,
          createdAt: 1,
          startedAt: 1,
          completedAt: 1,
          status: "completed",
          title: "Search",
          toolName: "search",
          toolArgs: { items: largeItems },
          output: null,
          detail: null,
          error: null,
          durationMs: 1,
          callId: "c1",
          parentToolCallId: null,
          childRows: [],
          presentation: null,
        } as unknown as Parameters<
          typeof estimateThreadTimelineBytes
        >[0]["rows"][number],
      ],
    });

    expect(payloadBytes).toBeGreaterThan(2_500 * 200);

    const nestedPayload = {
      l1: {
        l2: {
          l3: {
            l4: {
              l5: {
                l6: {
                  l7: {
                    l8: "z".repeat(4_000),
                  },
                },
              },
            },
          },
        },
      },
    };

    const nestedBytes = estimateThreadTimelineBytes({
      ...makeThreadTimelineResponse({ runtimeId: "runtime" }),
      rows: [
        {
          id: "tool-nested",
          kind: "work",
          workKind: "tool",
          threadId: "thread",
          turnId: "t1",
          sourceSeqStart: 2,
          sourceSeqEnd: 2,
          createdAt: 2,
          startedAt: 2,
          completedAt: 2,
          status: "completed",
          title: "Nested",
          toolName: "nested",
          toolArgs: nestedPayload,
          output: null,
          detail: null,
          error: null,
          durationMs: 1,
          callId: "c2",
          parentToolCallId: null,
          childRows: [],
          presentation: null,
        } as unknown as Parameters<
          typeof estimateThreadTimelineBytes
        >[0]["rows"][number],
      ],
    });

    expect(nestedBytes).toBeGreaterThanOrEqual(8_000);
  });

  it("evicts inactive thread visited pages, details, and queries without touching active or sidebar queries", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    clients.push(client);

    const inactiveTimeline = makeThreadTimelineResponse({
      runtimeId: "runtime",
    });

    const activeTimeline = makeThreadTimelineResponse({ runtimeId: "runtime" });
    client.setQueryData(threadTimelineQueryKey("inactive"), inactiveTimeline);
    client.setQueryData(threadDetailBootstrapQueryKey("inactive"), {
      id: "inactive",
    });
    client.setQueryData(["thread-list"], [{ id: "inactive" }]);
    client.setQueryData(threadTimelineQueryKey("active"), activeTimeline);

    const generation = getThreadTimelineHistoryGeneration(client, "inactive");

    const detailIdentity = {
      threadId: "inactive",
      turnId: "turn-1",
      sourceSeqStart: 1,
      sourceSeqEnd: 2,
      itemId: null,
    };

    rememberThreadTimelineVisitedPages(client, "inactive", {
      historyGeneration: generation,
      latestWindowEndSequence: 10,
      surfaceKey: "desktop",
      pages: [{ rows: [row("inactive", "older")], olderCursor: null }],
    });
    rememberCompletedThreadTimelineDetails({
      identity: detailIdentity,
      queryClient: client,
      response: { rows: [row("inactive", "detail")] } as never,
    });

    const unsubscribe = client.getQueryCache().subscribe(() => {});

    const activeQuery = client
      .getQueryCache()
      .find({ queryKey: threadTimelineQueryKey("active") });

    const fakeObserver = {
      options: { queryKey: threadTimelineQueryKey("active") },
      onQueryUpdate: () => {},
      onUnsubscribe: () => {},
    };

    activeQuery?.addObserver(fakeObserver as never);

    try {
      evictInactiveThreadPayloadCaches(client, "active");
      expect(client.getQueryData(threadTimelineQueryKey("active"))).toEqual(
        activeTimeline,
      );

      evictInactiveThreadPayloadCaches(client, "inactive");
      expect(
        restoreThreadTimelineVisitedPages(client, "inactive", {
          surfaceKey: "desktop",
        }),
      ).toBeNull();
      expect(
        getCompletedThreadTimelineDetails({
          identity: detailIdentity,
          queryClient: client,
        }),
      ).toBeNull();
      expect(
        client.getQueryData(threadTimelineQueryKey("inactive")),
      ).toBeUndefined();
      expect(
        client.getQueryData(threadDetailBootstrapQueryKey("inactive")),
      ).toBeUndefined();

      expect(client.getQueryData(["thread-list"])).toEqual([
        { id: "inactive" },
      ]);
    } finally {
      activeQuery?.removeObserver(fakeObserver as never);
      unsubscribe();
    }
  });

  it("prunes expired visited pages and completed details past THREAD_OPEN_CACHE_GC_MS", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    clients.push(client);
    const baseNow = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(baseNow);

    try {
      const generation = getThreadTimelineHistoryGeneration(client, "stale");
      rememberThreadTimelineVisitedPages(client, "stale", {
        historyGeneration: generation,
        latestWindowEndSequence: 5,
        surfaceKey: "desktop",
        pages: [{ rows: [row("stale", "old")], olderCursor: null }],
      });

      expect(pruneExpiredThreadPayloadCaches(client, baseNow + 1_000)).toBe(0);
      expect(
        pruneExpiredThreadPayloadCaches(
          client,
          baseNow + THREAD_OPEN_CACHE_GC_MS + 1,
        ),
      ).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
