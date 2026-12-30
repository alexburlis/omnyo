import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InboxSnapshot } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { startInboxTurn } from "@/lib/inbox-predictions";
import {
  INBOX_SNAPSHOT_QUERY_KEY,
  INBOX_SNAPSHOT_QUERY_POLICY,
  fetchInboxSnapshot,
  inboxServerRevision,
  markInboxSnapshotDirty,
  inboxSnapshotState,
  patchInboxSnapshotFromThreadListEntries,
  predictInboxSnapshot,
  readPredictedInboxSnapshot,
  subscribeInboxSnapshot,
} from "./inbox-snapshot-cache-owner";
import {
  applyRealtimeThreadPatchesBatch,
  REALTIME_THREAD_CHANGE_REGISTRY,
} from "./realtime-cache-registry";

afterEach(() => vi.useRealTimers());

describe("shared Inbox snapshot", () => {
  it("refreshes on attention changes but skips read receipts, settings and timeline-only events", () => {
    for (const [kind, entry] of Object.entries(
      REALTIME_THREAD_CHANGE_REGISTRY,
    )) {
      expect(
        [...entry.dirty, ...("urgent" in entry ? entry.urgent : [])].some(
          (handler) =>
            handler.name === "dirtyInboxSnapshot" ||
            handler.name === "refreshArchivedSnapshots",
        ),
        kind,
      ).toBe(
        ![
          "execution-changed",
          "events-appended",
          "history-compacted",
          "read-state-changed",
          "tabs-changed",
          "terminals-changed",
        ].includes(kind),
      );
    }
  });

  it("coalesces changes and retains a trailing refresh while a request is in flight", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    let finish: (() => void) | undefined;
    const fetch = vi.fn().mockResolvedValue("initial");

    const observer = new QueryObserver(client, {
      queryKey: INBOX_SNAPSHOT_QUERY_KEY,
      queryFn: fetch,
      ...INBOX_SNAPSHOT_QUERY_POLICY,
    });

    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    fetch.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = () => resolve("refreshed");
        }),
    );
    markInboxSnapshotDirty(client);
    markInboxSnapshotDirty(client);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersToNextTimerAsync();
    expect(fetch).toHaveBeenCalledTimes(2);
    markInboxSnapshotDirty(client);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetch).toHaveBeenCalledTimes(2);
    finish?.();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersToNextTimerAsync();
    expect(fetch).toHaveBeenCalledTimes(3);
    unsubscribe();
    client.clear();
  });

  it("retries errors while preserving the prior snapshot as stale", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const fetch = vi.fn().mockResolvedValue("last snapshot");

    const observer = new QueryObserver(client, {
      queryKey: INBOX_SNAPSHOT_QUERY_KEY,
      queryFn: fetch,
      ...INBOX_SNAPSHOT_QUERY_POLICY,
    });

    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    fetch.mockRejectedValue(new Error("offline"));
    const refresh = observer.refetch();
    await vi.advanceTimersByTimeAsync(8_000);
    await refresh;
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(inboxSnapshotState(observer.getCurrentResult())).toEqual({
      snapshot: "last snapshot",
      status: "error",
      stale: true,
    });
    expect(INBOX_SNAPSHOT_QUERY_POLICY.refetchOnWindowFocus).toBe(true);
    expect(INBOX_SNAPSHOT_QUERY_POLICY.refetchOnReconnect).toBe(true);
    unsubscribe();
    client.clear();
  });

  const server = (revision: string, titles: string[]): InboxSnapshot => ({
    revision,
    generatedAt: 0,
    inbox: titles.map((title) => ({
      threadId: title,
      projectId: "proj",
      title,
      shelved: false,
      automationId: null,
      state: "finished",
      reason: { kind: "recap", text: `Summary for ${title}`, threadId: title },
      recap: null,
      archiveReady: false,
      optionalQuestion: null,
      pendingResults: 0,
      view: "inbox",
      card: null,
      waiting: null,
      running: null,
      runs: null,
      incident: null,
      sortAt: 100,
      latch: "inbox",
    })),
    waiting: [],
    running: [],
    shelf: [],
    counts: {
      needsYou: 0,
      inbox: titles.length,
      questions: 0,
      running: 0,
      waiting: 0,
      onYou: [],
      nextBackAt: null,
    },
    lastMove: null,
  });

  it.each([{ ids: ["a"] }, { ids: ["a", "b"] }])(
    "keeps result subtitles and order while opening $ids during a refresh",
    async ({ ids }) => {
      const client = new QueryClient();
      const initial = server("r1", ["a", "b"]);
      client.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, initial);
      const pending = createDeferredPromise<InboxSnapshot>();

      const refresh = client.fetchQuery({
        queryKey: INBOX_SNAPSHOT_QUERY_KEY,
        queryFn: () => fetchInboxSnapshot(client, () => pending.promise),
      });

      applyRealtimeThreadPatchesBatch(
        client,
        ids.map((threadId) => ({
          threadId,
          changes: ["read-state-changed"],
          hasPendingInteraction: undefined,
          statusChange: undefined,
          listEntry: makeThreadListEntry({
            id: threadId,
            lastReadAt: 200,
            updatedAt: 200,
            work: makeThreadWorkSummary(),
          }),
        })),
      );

      const during = readPredictedInboxSnapshot(client);
      const fresh = server("r2", ["a", "b"]);
      fresh.inbox[0]!.reason.text = "Updated result";
      pending.resolve(fresh);
      await refresh;
      expect(during?.inbox).toEqual(initial.inbox);
      expect(readPredictedInboxSnapshot(client)?.inbox).toEqual(fresh.inbox);
      client.clear();
    },
  );

  it("keeps running details on read and applies real activity and stop updates", () => {
    const client = new QueryClient();
    const label = "Checking the build";

    const snapshot = startInboxTurn(server("r1", ["a"]), "a", {
      label,
      at: 100,
    });

    client.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, snapshot);

    const active = makeThreadListEntry({
      id: "a",
      status: "active",
      runtime: { displayStatus: "active" },
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: { code: "owned-work", text: "Working" },
        },
      }),
    });

    patchInboxSnapshotFromThreadListEntries(client, [active]);
    expect(readPredictedInboxSnapshot(client)?.running[0]?.running?.label).toBe(
      label,
    );

    patchInboxSnapshotFromThreadListEntries(client, [
      { ...active, status: "stopping", lastMessageAt: 200, updatedAt: 300 },
    ]);
    expect(readPredictedInboxSnapshot(client)?.running[0]).toMatchObject({
      sortAt: 200,
      reason: { kind: "activity", text: "Stopping" },
      running: { label: "Stopping" },
    });
    client.clear();
  });

  it("shows a prediction at once and keeps it until a fetch that started after the server confirmed", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();

    const responses: ((snapshot: InboxSnapshot) => void)[] = [];

    const observer = new QueryObserver(client, {
      queryKey: INBOX_SNAPSHOT_QUERY_KEY,
      queryFn: () =>
        fetchInboxSnapshot(
          client,
          () =>
            new Promise<InboxSnapshot>((resolve) => responses.push(resolve)),
        ),
      ...INBOX_SNAPSHOT_QUERY_POLICY,
    });

    const unsubscribe = observer.subscribe(() => {});
    const notified = vi.fn();
    const unsubscribeStore = subscribeInboxSnapshot(client, notified);
    responses.shift()?.(server("r1", ["a", "b"]));
    await vi.advanceTimersByTimeAsync(0);

    const titles = () =>
      readPredictedInboxSnapshot(client)?.inbox.map((entry) => entry.title);

    const prediction = predictInboxSnapshot(client, (snapshot) => ({
      ...snapshot,
      inbox: snapshot.inbox.filter((entry) => entry.threadId !== "a"),
    }));

    expect(titles()).toEqual(["b"]);
    expect(notified).toHaveBeenCalled();
    expect(readPredictedInboxSnapshot(client)).toBe(
      readPredictedInboxSnapshot(client),
    );
    const predictedRevision = readPredictedInboxSnapshot(client)?.revision;
    expect(predictedRevision).not.toBe("r1");
    expect(inboxServerRevision(predictedRevision ?? "")).toBe("r1");

    void observer.refetch();
    await vi.advanceTimersByTimeAsync(0);
    prediction.settle();
    responses.shift()?.(server("r2", ["a", "b"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(titles()).toEqual(["b"]);

    await vi.advanceTimersToNextTimerAsync();
    responses.shift()?.(server("r3", ["b"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(titles()).toEqual(["b"]);
    expect(readPredictedInboxSnapshot(client)?.revision).toBe("r3");

    const discarded = predictInboxSnapshot(client, (snapshot) => ({
      ...snapshot,
      inbox: [],
    }));

    expect(titles()).toEqual([]);
    discarded.discard();
    expect(titles()).toEqual(["b"]);
    unsubscribeStore();
    unsubscribe();
    client.clear();
  });
});
