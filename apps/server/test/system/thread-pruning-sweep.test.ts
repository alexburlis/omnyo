import { performance } from "node:perf_hooks";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { audienceForThread } from "../../src/ws/audience.js";
import {
  THREAD_PRUNING_POLICIES,
  getThreadHistoryState,
  advanceThreadPruning,
  events,
  insertEvents,
  noopNotifier,
  getNextThreadPruningPolicy,
  threadPruningCursors,
  threads,
} from "@omnyo/db";
import {
  threadTimelineResponseSchema,
  type ThreadTimelineResponse,
} from "@omnyo/server-contract";
import {
  BUSY_THREAD_PRUNING_MAX_ADVANCES,
  nextThreadPruningBatchSize,
  runThreadPruningSweep,
  THREAD_PRUNING_SWEEP_BATCH_SIZE,
  THREAD_PRUNING_SWEEP_LIMITS,
  type ThreadPruningSweepLimits,
} from "../../src/services/system/thread-pruning-sweep.js";
import {
  seedHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { readJson } from "../helpers/json.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seed(harness: TestAppHarness, count: number) {
  const host = seedHost(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const thread = seedThread(harness.deps, { projectId: project.id });
  insertEvents(
    harness.db,
    noopNotifier,
    Array.from({ length: count }, (_, index) => ({
      threadId: thread.id,
      sequence: index + 1,
      scope: { kind: "turn", turnId: "turn" },
      type: "turn/diff/updated",
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: '{"diff":"unused"}',
      createdAt: 1,
    })),
  );

  return thread;
}

async function getTimeline(
  harness: TestAppHarness,
  threadId: string,
  afterSequence?: number,
): Promise<ThreadTimelineResponse> {
  const query =
    afterSequence === undefined ? "" : `?afterSequence=${afterSequence}`;

  const response = await harness.app.request(
    `/api/v1/threads/${threadId}/timeline${query}`,
  );

  expect(response.status).toBe(200);

  return threadTimelineResponseSchema.parse(await readJson(response));
}

function removedEvents(fields: unknown): boolean {
  return (
    typeof fields === "object" &&
    fields !== null &&
    "removed" in fields &&
    fields.removed !== 0
  );
}

const UNTIMED_SWEEP_LIMITS: ThreadPruningSweepLimits = {
  elapsedBudgetMs: Number.POSITIVE_INFINITY,
  maxAdvances: THREAD_PRUNING_SWEEP_LIMITS.maxAdvances,
};

describe("thread pruning batch size", () => {
  it.each([
    ["shrinks to fit the target after a slow advance", 64, 64, 100, 16],
    ["shrinks in proportion to the overrun", 64, 64, 50, 32],
    ["never drops below the minimum", 64, 64, 10_000, 16],
    ["grows by a quarter while advances stay fast", 16, 16, 5, 20],
    [
      "never grows above the sweep batch size",
      THREAD_PRUNING_SWEEP_BATCH_SIZE - 4,
      THREAD_PRUNING_SWEEP_BATCH_SIZE - 4,
      5,
      THREAD_PRUNING_SWEEP_BATCH_SIZE,
    ],
    ["keeps its size when nothing was scanned", 40, 0, 500, 40],
  ])("%s", (_label, current, scanned, elapsedMs, expected) => {
    expect(nextThreadPruningBatchSize(current, scanned, elapsedMs)).toBe(
      expected,
    );
  });
});

describe("thread pruning sweep", () => {
  it("skips busy work and rechecks activity after a committed advance", async () => {
    await withTestHarness(async (harness) => {
      const thread = seed(harness, 1200);
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, thread.id))
        .run();
      await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);
      expect(harness.db.select().from(threadPruningCursors).all()).toEqual([]);
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();

      const rewriteEpoch = getThreadHistoryState(
        harness.db,
        thread.id,
      ).rewriteEpoch;

      const notify = vi
        .spyOn(harness.deps.hub, "notifyThread")
        .mockImplementation(() => {});

      const debug = vi
        .spyOn(harness.deps.logger, "debug")
        .mockImplementation((fields, message) => {
          if (
            message === "Thread pruning policy advanced" &&
            removedEvents(fields)
          ) {
            expect(
              getThreadHistoryState(harness.db, thread.id).rewriteEpoch,
            ).not.toBe(rewriteEpoch);
            expect(harness.db.select().from(events).all()).toHaveLength(
              1200 - THREAD_PRUNING_SWEEP_BATCH_SIZE,
            );
            harness.db
              .update(threads)
              .set({ status: "active" })
              .where(eq(threads.id, thread.id))
              .run();
          }
        });

      await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        thread.id,
        ["history-compacted"],
        audienceForThread(harness.db, thread.id),
      );
      expect(harness.db.select().from(events).all()).toHaveLength(
        1200 - THREAD_PRUNING_SWEEP_BATCH_SIZE,
      );
      notify.mockRestore();
      debug.mockRestore();
    });
  });

  it("prunes a bounded chunk of idle threads even while another thread is active", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const activeThread = seedThread(harness.deps, { projectId: project.id });
      const idleThread = seedThread(harness.deps, { projectId: project.id });
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, activeThread.id))
        .run();
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, idleThread.id))
        .run();
      insertEvents(
        harness.db,
        noopNotifier,
        Array.from({ length: 200 }, (_, index) => ({
          threadId: activeThread.id,
          sequence: index + 1,
          scope: { kind: "turn", turnId: "turn" },
          type: "turn/diff/updated",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: '{"diff":"active"}',
          createdAt: 1,
        })),
      );
      insertEvents(
        harness.db,
        noopNotifier,
        Array.from({ length: 200 }, (_, index) => ({
          threadId: idleThread.id,
          sequence: index + 1,
          scope: { kind: "turn", turnId: "turn" },
          type: "turn/diff/updated",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          data: '{"diff":"idle"}',
          createdAt: 1,
        })),
      );

      const debug = vi.spyOn(harness.deps.logger, "debug");

      try {
        for (let i = 0; i < 3; i += 1) {
          await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);
        }

        const finished = debug.mock.calls.filter(
          (call) => call[1] === "Thread pruning sweep finished",
        );

        expect(finished).toHaveLength(3);

        for (const [fields] of finished) {
          expect(fields).toMatchObject({ reason: "busy" });
          expect((fields as { advances: number }).advances).toBeLessThanOrEqual(
            BUSY_THREAD_PRUNING_MAX_ADVANCES,
          );
        }
      } finally {
        debug.mockRestore();
      }

      expect(
        harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, activeThread.id))
          .all(),
      ).toHaveLength(200);

      const idleRemaining = harness.db
        .select()
        .from(events)
        .where(eq(events.threadId, idleThread.id))
        .all();

      expect(idleRemaining.length).toBeLessThan(200);
      expect(idleRemaining.length).toBeGreaterThan(0);
    });
  });

  it("keeps notifications for earlier commits when the next transaction fails, then resumes", async () => {
    await withTestHarness(async (harness) => {
      const thread = seed(harness, 1200);

      const notify = vi
        .spyOn(harness.deps.hub, "notifyThread")
        .mockImplementation(() => {});

      const debug = vi
        .spyOn(harness.deps.logger, "debug")
        .mockImplementation((fields, message) => {
          if (
            message === "Thread pruning policy advanced" &&
            removedEvents(fields)
          )
            harness.db.run(
              sql`CREATE TRIGGER fail_next_prune BEFORE UPDATE ON thread_pruning_cursors BEGIN SELECT RAISE(ABORT, 'next batch failed'); END`,
            );
        });

      await expect(
        runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS),
      ).rejects.toThrow("next batch failed");
      debug.mockRestore();
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        thread.id,
        ["history-compacted"],
        audienceForThread(harness.db, thread.id),
      );
      expect(harness.db.select().from(events).all()).toHaveLength(
        1200 - THREAD_PRUNING_SWEEP_BATCH_SIZE,
      );
      harness.db.run(sql`DROP TRIGGER fail_next_prune`);
      notify.mockRestore();

      for (let i = 0; i < 3; i++)
        await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);
      expect(
        harness.db
          .select()
          .from(events)
          .all()
          .map((row) => row.sequence),
      ).toEqual([1200]);
    });
  });

  it("notifies one history compaction per thread and answers every earlier viewer with a full timeline", async () => {
    await withTestHarness(async (harness) => {
      const thread = seed(harness, 2400);
      harness.db
        .insert(events)
        .values({
          id: `${thread.id}-message`,
          threadId: thread.id,
          sequence: 2401,
          scopeKind: "turn",
          turnId: "turn",
          type: "item/completed",
          data: JSON.stringify({
            item: { type: "agentMessage", id: "assistant-1", text: "Done." },
          }),
          createdAt: 1,
        })
        .run();
      const before = await getTimeline(harness, thread.id);
      expect(before.maxSeq).toBe(2401);
      const notify = vi.spyOn(harness.deps.hub, "notifyThread");
      const debug = vi.spyOn(harness.deps.logger, "debug");

      await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);

      expect(
        debug.mock.calls.filter(
          ([fields, message]) =>
            message === "Thread pruning policy advanced" &&
            removedEvents(fields),
        ).length,
      ).toBeGreaterThan(1);
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        thread.id,
        ["history-compacted"],
        audienceForThread(harness.db, thread.id),
      );
      expect(harness.db.select().from(events).all().length).toBeLessThan(2401);
      const cold = await getTimeline(harness, thread.id);
      const firstViewer = await getTimeline(harness, thread.id, before.maxSeq);
      const secondViewer = await getTimeline(harness, thread.id, before.maxSeq);

      for (const after of [firstViewer, secondViewer]) {
        expect(after.maxSeq).toBe(before.maxSeq);
        expect(after.delta).toBeUndefined();
        expect(after.rows).toEqual(cold.rows);
      }

      harness.db
        .insert(events)
        .values({
          id: `${thread.id}-follow-up`,
          threadId: thread.id,
          sequence: 2402,
          scopeKind: "turn",
          turnId: "turn",
          type: "item/completed",
          data: JSON.stringify({
            item: { type: "agentMessage", id: "assistant-2", text: "More." },
          }),
          createdAt: 2,
        })
        .run();
      const caughtUp = await getTimeline(harness, thread.id, before.maxSeq);
      expect(caughtUp.delta).toBeUndefined();
      expect(caughtUp.maxSeq).toBe(2402);
      const next = await getTimeline(harness, thread.id, caughtUp.maxSeq);
      expect(next.delta).toEqual({ upsertRows: [] });
      notify.mockRestore();
      debug.mockRestore();
    });
  });

  it("stops at the elapsed budget between advances", async () => {
    await withTestHarness(async (harness) => {
      seed(harness, 1200);
      let elapsed = 0;

      const now = vi
        .spyOn(performance, "now")
        .mockImplementation(() => elapsed);

      const debug = vi
        .spyOn(harness.deps.logger, "debug")
        .mockImplementation((_fields, message) => {
          if (message === "Thread pruning policy advanced")
            elapsed = THREAD_PRUNING_SWEEP_LIMITS.elapsedBudgetMs + 1;
        });

      try {
        await runThreadPruningSweep(harness.deps, THREAD_PRUNING_SWEEP_LIMITS);
        expect(
          debug.mock.calls.filter(
            (call) => call[1] === "Thread pruning policy advanced",
          ),
        ).toHaveLength(1);
      } finally {
        now.mockRestore();
        debug.mockRestore();
      }
    });
  });

  it("reports an advance that overruns the elapsed budget and then yields", async () => {
    await withTestHarness(async (harness) => {
      seed(harness, 1200);

      const now = vi
        .spyOn(performance, "now")
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0)
        .mockReturnValue(THREAD_PRUNING_SWEEP_LIMITS.elapsedBudgetMs + 25);

      const warn = vi.spyOn(harness.deps.logger, "warn");
      const debug = vi.spyOn(harness.deps.logger, "debug");

      try {
        await runThreadPruningSweep(harness.deps, THREAD_PRUNING_SWEEP_LIMITS);
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            advanceElapsedMs: THREAD_PRUNING_SWEEP_LIMITS.elapsedBudgetMs + 25,
          }),
          "Slow thread pruning advance",
        );
        expect(debug).toHaveBeenCalledWith(
          expect.objectContaining({
            advances: 1,
            maxAdvanceMs: THREAD_PRUNING_SWEEP_LIMITS.elapsedBudgetMs + 25,
            reason: "budget",
          }),
          "Thread pruning sweep finished",
        );
      } finally {
        now.mockRestore();
        warn.mockRestore();
        debug.mockRestore();
      }
    });
  });

  it("rotates durable policy progress and honors the advance budget", async () => {
    await withTestHarness(async (harness) => {
      seed(harness, 1);

      for (let i = 0; i < 100; i++) seed(harness, 1);
      const debug = vi.spyOn(harness.deps.logger, "debug");
      await runThreadPruningSweep(harness.deps, UNTIMED_SWEEP_LIMITS);

      const steps = debug.mock.calls.filter(
        (call) => call[1] === "Thread pruning policy advanced",
      );

      expect(steps.length).toBeLessThanOrEqual(
        THREAD_PRUNING_SWEEP_LIMITS.maxAdvances,
      );
      expect(harness.db.select().from(threadPruningCursors).all()).toHaveLength(
        THREAD_PRUNING_POLICIES.length,
      );
      const before = getNextThreadPruningPolicy(harness.db, new Set());
      expect(before).not.toBeNull();

      if (before === null) throw new Error("Missing next policy");
      advanceThreadPruning(harness.db, before);
      expect(getNextThreadPruningPolicy(harness.db, new Set())).not.toBe(
        before,
      );
      debug.mockRestore();
    });
  });
});
