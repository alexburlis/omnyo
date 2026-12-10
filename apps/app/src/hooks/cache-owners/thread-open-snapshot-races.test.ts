// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { QueryClient } from "@tanstack/react-query";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import {
  captureThreadOpenReadCleanup,
  getThreadOpenReadAuthority,
  setThreadOpenReadAuthority,
} from "./thread-open-read-authority";
import {
  clearThreadOpenSnapshots,
  createThreadOpenSnapshotWriter,
  THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS,
} from "./thread-open-snapshots";

vi.mock("@/lib/enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => "enrollment",
}));

const disk = new Map<string, ReturnType<typeof record>>();

const reads: (() => void)[] = [];

const stops: (() => void)[] = [];

const clients: QueryClient[] = [];

let transactionActive = false;

const transactions: (() => void)[] = [];

const database = {
  transaction: () => {
    let active = false;
    let ended = false;
    const waiting: (() => void)[] = [];
    const requests: any[] = [];

    const complete = () => {
      if (ended) return;
      ended = true;
      transactionActive = false;
      tx.oncomplete?.();
      transactions.shift()?.();
    };

    const tx: any = {
      objectStore: () => ({
        getAll: () => {
          const request: any = {};
          requests.push(request);

          const read = () => {
            request.result = [...disk.values()];
            reads.push(() => {
              if (ended) return;
              request.onsuccess?.();
              queueMicrotask(() => queueMicrotask(complete));
            });
          };

          if (active) read();
          else waiting.push(read);

          return request;
        },
        delete: (key: string) => disk.delete(key),
        put: (value: ReturnType<typeof record>) => disk.set(value.key, value),
      }),
      abort: () => {
        for (const request of requests) {
          request.error = new DOMException("Aborted", "AbortError");
          request.onerror?.();
        }

        tx.onabort?.();
        complete();
      },
    };

    const activate = () => {
      transactionActive = true;
      active = true;
      waiting.splice(0).forEach((run) => run());
    };

    if (transactionActive) transactions.push(activate);
    else activate();

    return tx;
  },
};

function authorize(member = "a", threads = ["t"], projects = ["p"]) {
  setThreadOpenReadAuthority({
    enrollment: "enrollment",
    memberId: member,
    runtimeId: "r",
    projectIds: new Set(projects),
    threadIds: new Set(threads),
    source: "live",
  });
}

function record(threadId = "t", member = "a", projectId = "p") {
  const scope = JSON.stringify(["enrollment", member, "r"]);

  return {
    schema: 3 as const,
    key: `${location.origin}\0${scope}\0${threadId}`,
    scope,
    origin: location.origin,
    threadId,
    runtimeId: "r",
    savedAt: Date.now(),
    bootstrap: makeThreadResponse({ id: threadId, projectId }),
    timeline: makeThreadTimelineResponse({
      runtimeId: "r",
      rows: [
        conversationRow({
          id: `row-${threadId}`,
          threadId,
          text: "Saved body",
        }),
      ],
    }),
  };
}

beforeEach(() => {
  disk.clear();
  reads.length = 0;
  transactionActive = false;
  transactions.length = 0;
  authorize();
  vi.stubGlobal("indexedDB", {
    open: () => {
      const request: any = { result: database };
      queueMicrotask(() => request.onsuccess?.());

      return request;
    },
  });
  vi.stubGlobal("requestIdleCallback", (callback: () => void) =>
    queueMicrotask(callback),
  );
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  clients.splice(0).forEach((client) => client.clear());
  setThreadOpenReadAuthority(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function releaseRead() {
  await vi.waitFor(() => expect(reads.length).toBe(1));
  reads.shift()!();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function writer() {
  const client = new QueryClient();
  clients.push(client);
  const saved = record();
  disk.set(saved.key, saved);
  client.setQueryData(threadDetailBootstrapQueryKey("t"), saved.bootstrap);
  client.setQueryData(threadTimelineQueryKey("t"), saved.timeline);
  const value = createThreadOpenSnapshotWriter(client);
  stops.push(value.dispose);
  const original = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    original(
      callback,
      delay === THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS ? 0 : delay,
      ...args,
    )) as typeof setTimeout);

  return value;
}

it("does not turn an authorized prune into a full purge during a transient null authority", async () => {
  const saved = record();
  disk.set(saved.key, saved);
  const pending = clearThreadOpenSnapshots();
  await vi.waitFor(() => expect(reads.length).toBe(1));
  setThreadOpenReadAuthority(null);
  await releaseRead();
  await pending;
  expect(disk.get(saved.key)).toEqual(saved);
});

it("confirmed denial removes the previous scope but preserves a newly authorized member", async () => {
  const old = record(),
    fresh = record("u", "b"),
    orphan = record("orphan", "older-member");

  disk.set(old.key, old);
  disk.set(fresh.key, fresh);
  disk.set(orphan.key, orphan);
  setThreadOpenReadAuthority(null);
  const pending = clearThreadOpenSnapshots();
  await vi.waitFor(() => expect(reads.length).toBe(1));
  authorize("b", ["u"]);
  await releaseRead();
  await pending;
  expect(disk.has(old.key)).toBe(false);
  expect(disk.get(fresh.key)).toEqual(fresh);
  expect(disk.has(orphan.key)).toBe(false);
});

it("confirmed denial with no replacement authority still purges the previous scope", async () => {
  const saved = record();
  disk.set(saved.key, saved);
  setThreadOpenReadAuthority(null);
  const pending = clearThreadOpenSnapshots();
  await releaseRead();
  await pending;
  expect(disk.size).toBe(0);
});

it("revokes project membership even if a stale thread id is still present", async () => {
  const allowed = record(),
    revoked = record("u", "a", "q");

  disk.set(allowed.key, allowed);
  disk.set(revoked.key, revoked);
  authorize("a", ["t", "u"], ["p"]);
  const pending = clearThreadOpenSnapshots();
  await releaseRead();
  await pending;
  expect(disk.get(allowed.key)).toEqual(allowed);
  expect(disk.has(revoked.key)).toBe(false);
});

it("schedules a saved read without serializing the timeline before idle, even when the query is then evicted", async () => {
  const value = writer();
  const client = clients.at(-1)!;
  const timeline = client.getQueryData(threadTimelineQueryKey("t"));
  const stringify = vi.spyOn(JSON, "stringify");
  value.setTargets(new Set(["t"]));
  value.schedule("t");
  value.schedule("t");

  const measuredTimeline = () =>
    stringify.mock.calls.some(
      ([candidate]) =>
        candidate &&
        typeof candidate === "object" &&
        Reflect.get(candidate, "timeline") === timeline,
    );

  expect(measuredTimeline()).toBe(false);
  client.removeQueries({ queryKey: threadTimelineQueryKey("t"), exact: true });
  await releaseRead();
  expect(measuredTimeline()).toBe(true);
  expect(disk.get(record().key)?.timeline.rows[0]).toMatchObject({
    text: "Saved body",
  });
});

it("waits for a competing foreground read before preparing a queued snapshot", async () => {
  const value = writer();
  const idle: Array<() => void> = [];
  vi.stubGlobal("requestIdleCallback", (fn: () => void) => idle.push(fn));
  value.setTargets(new Set(["t"]));
  value.schedule("t");
  await vi.waitFor(() => expect(idle.length).toBe(1));
  const finish = beginForegroundThreadOpen("other");

  try {
    idle.shift()!();
    expect(reads).toHaveLength(0);
    expect(idle).toHaveLength(0);
  } finally {
    finish();
  }

  await vi.waitFor(() => expect(idle.length).toBe(1));
  idle.shift()!();
  await releaseRead();
  expect(disk.has(record().key)).toBe(true);
});

it("does not delete a re-added warm target when the queued write flushes", async () => {
  const value = writer();
  value.setTargets(new Set(["t"]));
  value.schedule("t");
  value.setTargets(new Set());
  value.setTargets(new Set(["t"]));
  await releaseRead();
  expect(disk.has(record().key)).toBe(true);
});

it("does not delete a target re-added while an existing transaction reads", async () => {
  const value = writer();
  value.setTargets(new Set(["t"]));
  value.schedule("t");
  await vi.waitFor(() => expect(reads.length).toBe(1));
  value.setTargets(new Set());
  value.setTargets(new Set(["t"]));
  await releaseRead();
  expect(disk.has(record().key)).toBe(true);
});

it("leaving the warm set schedules no disk deletion or transaction", async () => {
  const value = writer();
  value.setTargets(new Set(["t"]));
  value.setTargets(new Set());
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reads).toHaveLength(0);
  expect(disk.has(record().key)).toBe(true);
});

it("commits an unrelated newer answer when another chat leaves the warm set", async () => {
  authorize("a", ["t", "u"]);
  const value = writer();
  const client = clients.at(-1)!;
  const other = record("u");
  client.setQueryData(threadDetailBootstrapQueryKey("u"), other.bootstrap);

  const timeline = makeThreadTimelineResponse({
    runtimeId: "r",
    rows: [
      conversationRow({ id: "new", threadId: "u", text: "Newest answer" }),
    ],
  });

  client.setQueryData(threadTimelineQueryKey("u"), timeline);
  value.setTargets(new Set(["t", "u"]));
  value.schedule("u");
  value.setTargets(new Set(["u"]));
  await releaseRead();
  expect(disk.has(record().key)).toBe(true);
  expect(disk.get(other.key)?.timeline.rows[0]).toMatchObject({
    text: "Newest answer",
  });
});

it("uses a newer same-scope catalog and does not delete its newly admitted record", async () => {
  const existing = record(),
    admitted = record("u");

  disk.set(existing.key, existing);
  disk.set(admitted.key, admitted);
  const pending = clearThreadOpenSnapshots();
  await vi.waitFor(() => expect(reads.length).toBe(1));
  authorize("a", ["t", "u"]);
  await releaseRead();
  await pending;
  expect(disk.get(admitted.key)).toEqual(admitted);
});

it("takes ownership of caller ACL sets once and reuses the published authority for cleanup", () => {
  const projects = new Set(["p"]),
    threads = new Set(["t"]);

  setThreadOpenReadAuthority({
    enrollment: "enrollment",
    memberId: "a",
    runtimeId: "r",
    projectIds: projects,
    threadIds: threads,
  });
  const published = getThreadOpenReadAuthority()!;
  projects.clear();
  threads.clear();
  const cleanup = captureThreadOpenReadCleanup();
  expect(published.projectIds.has("p")).toBe(true);
  expect(published.threadIds.has("t")).toBe(true);
  expect(cleanup.kind === "prune" && cleanup.authority).toBe(published);
});

it("confirmed denial without a replacement clears orphaned older scopes too", async () => {
  const owned = record(),
    orphan = record("orphan", "older-member");

  disk.set(owned.key, owned);
  disk.set(orphan.key, orphan);
  setThreadOpenReadAuthority(null);
  const pending = clearThreadOpenSnapshots();
  await releaseRead();
  await pending;
  expect(disk.size).toBe(0);
});

it("a same-member re-enrollment commits its new answer after the earlier denial transaction", async () => {
  const value = writer();
  setThreadOpenReadAuthority(null);
  const clearing = clearThreadOpenSnapshots();
  await vi.waitFor(() => expect(reads.length).toBe(1));
  authorize();
  const client = clients.at(-1)!;
  client.setQueryData(
    threadTimelineQueryKey("t"),
    makeThreadTimelineResponse({
      runtimeId: "r",
      rows: [
        conversationRow({
          id: "fresh",
          threadId: "t",
          text: "Re-enrolled answer",
        }),
      ],
    }),
  );
  value.setTargets(new Set(["t"]));
  value.schedule("t");
  await vi.waitFor(() => expect(transactions.length).toBe(1));
  expect(reads).toHaveLength(1);
  await releaseRead();
  await clearing;
  await releaseRead();
  expect(disk.get(record().key)?.timeline.rows[0]).toMatchObject({
    text: "Re-enrolled answer",
  });
});
