import {
  getThread,
  insertEvents,
  markThreadDeleted,
  markThreadStorageDeleted,
  noopNotifier,
} from "@omnyo/db";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";

function seedHistory(harness: TestAppHarness, threadId: string, count: number) {
  insertEvents(
    harness.db,
    noopNotifier,
    Array.from({ length: count }, (_, index) => ({
      threadId,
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
}

function eventCount(harness: TestAppHarness, threadId: string): number {
  return Number(
    harness.db.$client
      .prepare("SELECT count(*) FROM events WHERE thread_id = ?")
      .pluck()
      .get(threadId),
  );
}

describe("deleted thread history purge", () => {
  it("lets other work run between dependents while deleting a thread family", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const owner = seedThread(harness.deps, { projectId: project.id });

      const children = Array.from({ length: 4 }, () =>
        seedThread(harness.deps, {
          projectId: project.id,
          lifecycleOwnerThreadId: owner.id,
        }),
      );

      const remaining = () =>
        children.filter((child) => getThread(harness.db, child.id) !== null)
          .length;

      const observed = new Set<number>();
      let sampling = true;

      const sample = () => {
        observed.add(remaining());

        if (sampling) setImmediate(sample);
      };

      setImmediate(sample);

      const response = await harness.app.request(
        `/api/v1/threads/${owner.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true }),
        },
      );

      sampling = false;

      expect(response.status).toBe(200);
      expect(remaining()).toBe(0);
      expect(
        [...observed].some((count) => count > 0 && count < children.length),
      ).toBe(true);
    });
  });

  it("charges blocked offline attempts and resumes at the next deleted chat even with equal timestamps", async () => {
    await withTestHarness(async (h) => {
      const host = seedHost(h.deps, { id: "host_offline_budget" });
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

      const env = seedEnvironment(h.deps, {
        projectId: project.id,
        hostId: host.id,
      });

      const deleted = (["active", "active", "idle"] as const).map((status) => {
        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: env.id,
          status,
        });

        seedHistory(h, thread.id, 1);
        markThreadDeleted(h.db, h.hub, { threadId: thread.id, deletedAt: 123 });

        return thread.id;
      });

      const debug = vi.spyOn(h.deps.logger, "debug");

      const visits = vi.spyOn(
        h.deps.terminalSessions,
        "closeDeletedThreadTerminals",
      );

      const now = vi
        .spyOn(performance, "now")
        .mockImplementation(() => visits.mock.calls.length * 1_000);

      try {
        for (let pass = 0; pass < deleted.length * 2; pass++) {
          await runThreadLifecycleSweep(h.deps);
          expect(eventCount(h, deleted[2]!)).toBe(pass < 2 ? 1 : 0);
          expect(visits).toHaveBeenCalledTimes(pass + 1);
          expect(visits).toHaveBeenLastCalledWith({
            threadId: deleted[pass % deleted.length],
          });
        }
      } finally {
        now.mockRestore();
        visits.mockRestore();
      }

      const waiting =
        "Thread storage deletion is waiting for its host to reconnect";

      expect(
        debug.mock.calls.filter(([, message]) => message === waiting),
      ).toEqual([
        [
          { environmentId: env.id, hostId: host.id, threadId: deleted[0] },
          waiting,
        ],
      ]);
      expect(eventCount(h, deleted[0]!)).toBe(1);
      expect(eventCount(h, deleted[1]!)).toBe(1);
    });
  });
  it("caps teardown attempts even when the clock is stationary and continues after the cursor row is removed", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

      const ids = Array.from({ length: 66 }, () => {
        const t = seedThread(h.deps, { projectId: project.id });
        markThreadDeleted(h.db, h.hub, { threadId: t.id, deletedAt: 123 });
        markThreadStorageDeleted(h.db, { threadId: t.id });

        return t.id;
      });

      const now = vi.spyOn(performance, "now").mockReturnValue(0);

      try {
        await runThreadLifecycleSweep(h.deps);
        expect(ids.filter((id) => getThread(h.db, id) !== null)).toEqual(
          ids.slice(64),
        );
        await runThreadLifecycleSweep(h.deps);
        expect(ids.every((id) => getThread(h.db, id) === null)).toBe(true);
      } finally {
        now.mockRestore();
      }
    });
  });
  it("yields between costly teardown transactions without abandoning the pass", async () => {
    await withTestHarness(async (h) => {
      const { host } = seedHostSession(h.deps);
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

      const ids = Array.from({ length: 3 }, () => {
        const thread = seedThread(h.deps, { projectId: project.id });
        markThreadDeleted(h.db, h.hub, { threadId: thread.id, deletedAt: 123 });
        markThreadStorageDeleted(h.db, { threadId: thread.id });

        return thread.id;
      });

      const visits = vi.spyOn(
        h.deps.terminalSessions,
        "closeDeletedThreadTerminals",
      );

      const clock = vi
        .spyOn(performance, "now")
        .mockImplementation(() => visits.mock.calls.length * 25);

      const remaining = () =>
        ids.filter((id) => getThread(h.db, id) !== null).length;

      const observed = new Promise<number>((resolve) => {
        setImmediate(() => resolve(remaining()));
      });

      try {
        await runThreadLifecycleSweep(h.deps);
        expect(await observed).toBe(2);
        expect(remaining()).toBe(0);
      } finally {
        clock.mockRestore();
        visits.mockRestore();
      }
    });
  });

  it("stops purging deleted histories once a sweep spends its time budget", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const deleted = Array.from({ length: 3 }, () => {
        const thread = seedThread(harness.deps, { projectId: project.id });
        seedHistory(harness, thread.id, 150);
        markThreadDeleted(harness.db, harness.deps.hub, {
          threadId: thread.id,
        });
        markThreadStorageDeleted(harness.db, { threadId: thread.id });

        return thread;
      });

      let clock = 0;

      const now = vi.spyOn(performance, "now").mockImplementation(() => {
        clock += 1_000;

        return clock;
      });

      try {
        await runThreadLifecycleSweep(harness.deps);
      } finally {
        now.mockRestore();
      }

      const counts = deleted.map((thread) => eventCount(harness, thread.id));
      expect(counts.filter((count) => count < 150)).toEqual([50]);
      expect(counts.filter((count) => count === 150)).toHaveLength(2);
    });
  });
});
