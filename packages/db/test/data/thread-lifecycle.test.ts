import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DbTransaction } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import { threads } from "../../src/schema.js";
import {
  archiveThread,
  unarchiveThread,
  applyThreadLifecycleEvent,
  applyThreadLifecycleEventInTransaction,
  createThread,
  getThread,
  markThreadDeleted,
  requireThreadLifecycleEventApplied,
  ThreadLifecycleEventNotAppliedError,
} from "../../src/data/threads.js";
import { readStoredThreadWork } from "../../src/data/thread-work.js";
import { createProject } from "../../src/data/projects.js";
import { upsertHost } from "../../src/data/hosts.js";
import { withWriteAfterFirstRead } from "../helpers/interleave.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";

function setup() {
  const db = createMigratedConnection();

  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });

  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });

  return { db, host, project };
}

it("records exactly one work generation per real unarchive even with identical timestamps", () => {
  const { db, project } = setup();

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
    status: "idle",
  });

  const current = () => readStoredThreadWork(db, [thread.id]).get(thread.id);
  vi.useFakeTimers();

  try {
    expect(current()?.unarchiveRevision).toBe(0);

    for (const revision of [1, 2]) {
      archiveThread(db, noopNotifier, thread.id);
      unarchiveThread(db, noopNotifier, thread.id);
      unarchiveThread(db, noopNotifier, thread.id);
      expect(current()).toMatchObject({
        unarchiveRevision: revision,
        corrupt: false,
      });
    }
  } finally {
    vi.useRealTimers();
  }
});

describe("applyThreadLifecycleEvent", () => {
  it("applies a legal event and persists the row", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "starting",
    });

    const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
      event: { type: "run.started" },
      threadId: thread.id,
    });

    expect(outcome.applied).toBe(true);

    if (outcome.applied) {
      expect(outcome.thread.status).toBe("active");
    }

    expect(getThread(db, thread.id)?.status).toBe("active");
  });

  it("applies events inside an existing transaction", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "active",
    });

    const outcome = db.transaction((tx) =>
      applyThreadLifecycleEventInTransaction(tx, noopNotifier, {
        event: { type: "run.succeeded" },
        threadId: thread.id,
      }),
    );

    expect(outcome.applied).toBe(true);
    expect(getThread(db, thread.id)?.status).toBe("idle");
  });

  it("no-ops as illegal-transition and leaves the row untouched", () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status: "idle",
      });

      vi.setSystemTime(2_000);

      const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
        event: { type: "run.succeeded" },
        threadId: thread.id,
      });

      expect(outcome).toEqual({
        applied: false,
        detail: "no transition for run.succeeded from status idle",
        reason: "illegal-transition",
      });
      expect(getThread(db, thread.id)).toEqual(thread);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no-ops as superseded when the thread is deleted", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "starting",
    });

    markThreadDeleted(db, noopNotifier, { threadId: thread.id });
    const beforeRow = getThread(db, thread.id);

    const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
      event: { type: "run.started" },
      threadId: thread.id,
    });

    expect(outcome).toEqual({
      applied: false,
      detail: "deletedAt set",
      reason: "superseded",
    });
    expect(getThread(db, thread.id)).toEqual(beforeRow);
  });

  it("no-ops as not-found for a missing thread", () => {
    const { db } = setup();

    const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
      event: { type: "run.started" },
      threadId: "thr_nonexistent",
    });

    expect(outcome).toEqual({
      applied: false,
      detail: "thread not found: thr_nonexistent",
      reason: "not-found",
    });
  });

  it("no-ops as cas-conflict when the status changes between load and update", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "starting",
    });

    const outcome = db.transaction((tx: DbTransaction) => {
      const interleaved = withWriteAfterFirstRead(tx, () => {
        tx.update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, thread.id))
          .run();
      });

      return applyThreadLifecycleEventInTransaction(interleaved, noopNotifier, {
        event: { type: "run.started" },
        threadId: thread.id,
      });
    });

    expect(outcome).toEqual({
      applied: false,
      detail: "status changed from starting while applying run.started",
      reason: "cas-conflict",
    });
    expect(getThread(db, thread.id)?.status).toBe("idle");
  });

  it("never changes latestAttentionAt, which only inbox receipts advance", () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const cases = [
        {
          event: { type: "run.succeeded" },
          parent: false,
          status: "active",
          target: "idle",
        },
        {
          event: { type: "run.succeeded" },
          parent: true,
          status: "active",
          target: "idle",
        },
        {
          event: { type: "run.started" },
          parent: false,
          status: "starting",
          target: "active",
        },
        {
          event: { type: "run.failed" },
          parent: false,
          status: "starting",
          target: "error",
        },
      ] as const;

      let now = 1_000;

      for (const testCase of cases) {
        const parentThreadId = testCase.parent
          ? createThread(db, noopNotifier, {
              projectId: project.id,
              providerId: "codex",
            }).id
          : null;

        const thread = createThread(db, noopNotifier, {
          parentThreadId,
          projectId: project.id,
          providerId: "codex",
          status: testCase.status,
        });

        now += 1_000;
        vi.setSystemTime(now);

        const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
          event: testCase.event,
          threadId: thread.id,
        });

        expect(outcome.applied).toBe(true);

        if (!outcome.applied) {
          continue;
        }

        expect(outcome.thread.status).toBe(testCase.target);
        expect(outcome.thread.updatedAt).toBe(now);
        expect(outcome.thread.latestAttentionAt).toBe(thread.latestAttentionAt);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("requireThreadLifecycleEventApplied", () => {
  it("throws a typed error carrying reason and detail on a no-op", () => {
    const { db, project } = setup();

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    const outcome = applyThreadLifecycleEvent(db, noopNotifier, {
      event: { type: "run.succeeded" },
      threadId: thread.id,
    });

    let caught: ThreadLifecycleEventNotAppliedError | null = null;

    try {
      requireThreadLifecycleEventApplied(outcome);
    } catch (error) {
      if (error instanceof ThreadLifecycleEventNotAppliedError) {
        caught = error;
      }
    }

    expect(caught?.reason).toBe("illegal-transition");
    expect(caught?.detail).toBe(
      "no transition for run.succeeded from status idle",
    );
  });
});
