// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import type { TimelineUserConversationRow } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OmnyoHttpError } from "@/lib/sdk";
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
  evictInactiveThreadPayloadCaches,
  forgetThreadOpenCache,
  getCompletedThreadTimelineDetails,
  getThreadTimelineHistoryGeneration,
  hasThreadOpenDisplay,
  normalizeThreadTimelineVisitedPages,
  pruneExpiredThreadPayloadCaches,
  rememberCompletedThreadTimelineDetails,
  rememberThreadOpenRuntimeId,
  rememberThreadTimelineRuntimeId,
  rememberThreadTimelineVisitedPages,
  restoreThreadTimelineVisitedPages,
  THREAD_OPEN_CACHE_GC_MS,
  THREAD_OPEN_CACHE_MAX_THREADS,
  THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES,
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

function userRow(threadId: string, text: string): TimelineUserConversationRow {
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

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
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

describe("thread open count-LRU cache", () => {
  it("retains up to THREAD_OPEN_CACHE_MAX_THREADS inactive chats and evicts the oldest", () => {
    const client = new QueryClient();
    clients.push(client);
    expect(THREAD_OPEN_CACHE_MAX_THREADS).toBe(12);

    for (let index = 0; index < THREAD_OPEN_CACHE_MAX_THREADS + 2; index += 1) {
      const id = `chat-${index}`;
      client.setQueryData(
        threadTimelineQueryKey(id),
        makeThreadTimelineResponse({ runtimeId: "runtime" }),
      );
      touchThreadOpenCache(client, id);
    }

    expect(
      client.getQueryData(threadTimelineQueryKey("chat-0")),
    ).toBeUndefined();
    expect(
      client.getQueryData(threadTimelineQueryKey("chat-1")),
    ).toBeUndefined();
    expect(client.getQueryData(threadTimelineQueryKey("chat-2"))).toBeDefined();
    expect(
      client.getQueryData(
        threadTimelineQueryKey(`chat-${THREAD_OPEN_CACHE_MAX_THREADS + 1}`),
      ),
    ).toBeDefined();
  });

  it("matches exact UTF-8 JSON byte length and enforces visited page cap", () => {
    const first = { rows: [userRow("thread", "alpha 🗂")], olderCursor: null };

    const large = {
      rows: [
        userRow("thread", "x".repeat(THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES + 1)),
      ],
      olderCursor: null,
    };

    const result = normalizeThreadTimelineVisitedPages([first, large]);
    expect(result?.pages).toEqual([first]);
    expect(result?.bytes).toBe(
      new TextEncoder().encode(JSON.stringify(first)).length,
    );
    expect(normalizeThreadTimelineVisitedPages([large])).toBeNull();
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
      pages: [{ rows: [userRow("inactive", "older")], olderCursor: null }],
    });
    rememberCompletedThreadTimelineDetails({
      identity: detailIdentity,
      queryClient: client,
      response: { rows: [userRow("inactive", "detail")] } as never,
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
        pages: [{ rows: [userRow("stale", "old")], olderCursor: null }],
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
