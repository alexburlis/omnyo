import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { createConnection } from "../../src/connection.js";
import {
  createEnvironment,
  environmentHasLiveThreads,
  listProviderLifecycleEnvironments,
} from "../../src/data/environments.js";
import { createThread } from "../../src/data/threads.js";
import { recordPluginThreadWorkspaceRelease } from "../../src/data/plugin-thread-workspace-releases.js";
import { insertEvents } from "../../src/data/events.js";
import { listActiveBackgroundTaskCountsByThreadIds } from "../../src/data/background-work.js";
import { noopNotifier } from "../../src/notifier.js";
import {
  environments,
  events,
  pendingInteractions,
  pluginThreadWorkspaceReleases,
  queuedThreadMessages,
  threads,
  threadWaitConditions,
  threadWaits,
  threadProducers,
} from "../../src/schema.js";
import {
  createDbHostAndProject,
  backgroundTaskDataJson,
  makeEventInput,
  queueTestMessage,
} from "../helpers/event-fixtures.js";

function setup() {
  const { db, project, host } = createDbHostAndProject();
  onTestFinished(() => {
    db.$client.close();
  });

  const environment = createEnvironment(db, noopNotifier, {
    projectId: project.id,
    hostId: host.id,
    path: "/tmp/worker-checkout",
    providerOwnsPath: true,
    status: "ready",
    environmentProvider: {
      environmentProviderId: "worktree",
      pluginId: "worktrees",
      instanceKey: "worker",
      selection: {
        machine: { type: "existing", hostId: host.id },
        inputs: null,
      },
    },
  });

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "idle",
    visibility: "hidden",
    originPluginId: "pursue",
  });

  const request = (sequence: number) =>
    insertEvents(db, noopNotifier, [
      makeEventInput(thread.id, sequence, "client/turn/requested"),
    ]);

  request(1);

  const release = (
    overrides: Partial<
      Parameters<typeof recordPluginThreadWorkspaceRelease>[1]
    > = {},
  ) =>
    db.transaction(
      (tx) =>
        recordPluginThreadWorkspaceRelease(tx, {
          threadId: thread.id,
          environmentId: environment.id,
          pluginId: "pursue",
          turnRequestSequence: 1,
          ...overrides,
        }),
      { behavior: "immediate" },
    );

  const updateThread = (patch: Partial<typeof threads.$inferInsert>) =>
    db.update(threads).set(patch).where(eq(threads.id, thread.id)).run();

  const candidates = () =>
    listProviderLifecycleEnvironments(db, "worktree", {
      pluginId: "worktrees",
      teardownMessage: "blocked",
    }).map((row) => row.id);

  const wait = (
    status: (typeof threadWaits.$inferInsert)["status"] = "live",
    waiterThreadId = thread.id,
  ) =>
    db
      .insert(threadWaits)
      .values({
        id: "wait",
        threadId: waiterThreadId,
        key: "callback:source",
        generation: 1,
        kind: "chat",
        status,
        readiness: "all",
        createdBy: "agent",
        ownerAccepted: false,
        forText: "Receive result",
        marker: "callback-marker",
        chainStartAt: 1,
        checkCount: 0,
        coversReceiptIds: "[]",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();

  return {
    db,
    project,
    host,
    environment,
    thread,
    request,
    release,
    updateThread,
    candidates,
    wait,
  };
}

describe("plugin thread workspace releases", () => {
  it("only excludes a positively released hidden idle thread from provider protection", () => {
    const { db, environment, thread, release, candidates } = setup();

    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(candidates()).toEqual([]);
    expect(release()).toBe("released");
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
    expect(candidates()).toEqual([environment.id]);
    expect(
      db.select().from(threads).where(eq(threads.id, thread.id)).get(),
    ).toMatchObject({ environmentId: environment.id, visibility: "hidden" });
    expect(release()).toBe("already-released");
    expect(db.select().from(pluginThreadWorkspaceReleases).all()).toHaveLength(
      1,
    );
  });

  it.each([
    { status: "pending" },
    { status: "starting" },
    { status: "active" },
    { status: "stopping" },
    { status: "error" },
    { visibility: "visible" },
    { pinnedAt: 1 },
    { shelvedAt: 1 },
    { pluginHome: true },
    { archivedAt: 1 },
    { deletedAt: 1 },
    { environmentId: null },
    { originPluginId: "other-plugin" },
  ] satisfies Partial<typeof threads.$inferInsert>[])(
    "refuses a non-releasable binding %j",
    (patch) => {
      const { db, release, updateThread } = setup();
      updateThread(patch);
      expect(release()).toBe("stale");
      expect(db.select().from(pluginThreadWorkspaceReleases).all()).toEqual([]);
    },
  );

  it("refuses a stale turn or another plugin without overwriting a valid receipt", () => {
    const { db, release, request } = setup();
    expect(release({ turnRequestSequence: 0 })).toBe("stale");
    expect(release({ pluginId: "other-plugin" })).toBe("stale");
    expect(release()).toBe("released");
    const receipt = db.select().from(pluginThreadWorkspaceReleases).get();
    expect(release({ pluginId: "other-plugin" })).toBe("stale");
    expect(db.select().from(pluginThreadWorkspaceReleases).get()).toEqual(
      receipt,
    );
    request(2);
    expect(release()).toBe("stale");
    expect(release({ turnRequestSequence: 2 })).toBe("released");
    expect(release({ turnRequestSequence: 2 })).toBe("already-released");
  });

  it.each([
    [{ visibility: "visible" }, { visibility: "hidden" }],
    [{ pinnedAt: 1 }, { pinnedAt: null }],
    [{ shelvedAt: 1 }, { shelvedAt: null }],
    [{ pluginHome: true }, { pluginHome: false }],
    [{ status: "active" }, { status: "idle" }],
    [{ environmentId: null }, {}],
    [{ archivedAt: 1 }, { archivedAt: null }],
    [{ deletedAt: 1 }, { deletedAt: null }],
    [{ originPluginId: "other-plugin" }, { originPluginId: "pursue" }],
  ] satisfies [
    Partial<typeof threads.$inferInsert>,
    Partial<typeof threads.$inferInsert>,
  ][])(
    "reacquires permanently for the old receipt after thread changes %j",
    (first, second) => {
      const { db, environment, release, updateThread } = setup();
      expect(release()).toBe("released");
      updateThread(first);
      updateThread({ ...second, environmentId: environment.id });
      expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
      expect(release()).toBe("stale");
      expect(
        db.select().from(pluginThreadWorkspaceReleases).get()?.active,
      ).toBe(false);
    },
  );

  it("reacquires on queued work and does not resurrect the receipt when the queue drains", () => {
    const { db, environment, thread, release, request, candidates } = setup();
    expect(release()).toBe("released");
    queueTestMessage(db, thread.id);
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(candidates()).toEqual([]);
    expect(release()).toBe("busy");
    db.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, thread.id))
      .run();
    expect(release()).toBe("stale");
    request(2);
    expect(release({ turnRequestSequence: 2 })).toBe("released");
  });

  it("refuses outstanding work before the first release", () => {
    const { db, release, wait, thread } = setup();
    wait();
    expect(release()).toBe("busy");
    db.update(threadWaits).set({ status: "closed" }).run();
    queueTestMessage(db, thread.id);
    expect(release()).toBe("busy");
    expect(db.select().from(pluginThreadWorkspaceReleases).all()).toEqual([]);
  });

  it("does not invalidate a release for its archive proposal", () => {
    const { db, thread, environment, release, wait } = setup();
    wait("closed");
    db.update(threadWaits)
      .set({ status: "proposed", proposalKind: "archive" })
      .run();
    expect(release()).toBe("released");
    db.update(threadWaits).set({ updatedAt: 2 }).run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
    expect(release()).toBe("already-released");
    expect(
      db.select().from(threads).where(eq(threads.id, thread.id)).get()?.status,
    ).toBe("idle");
  });

  it.each(["insert", "reopen"] as const)(
    "reacquires when another plugin's producer activates by %s",
    (operation) => {
      const { db, thread, environment, release } = setup();

      const insert = (status: "active" | "ended") =>
        db
          .insert(threadProducers)
          .values({
            id: "producer",
            threadId: thread.id,
            pluginId: "other-plugin",
            kind: "goal",
            label: "Task",
            status,
            createdAt: 1,
            updatedAt: 1,
          })
          .run();

      if (operation === "reopen") insert("ended");
      expect(release()).toBe("released");

      if (operation === "insert") insert("active");
      else db.update(threadProducers).set({ status: "active" }).run();
      expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
      db.update(threadProducers).set({ status: "ended" }).run();
      expect(release()).toBe("stale");
    },
  );

  it.each(["pending", "resolving"] as const)(
    "reacquires when an interaction is inserted or reopens as %s",
    (status) => {
      for (const operation of ["insert", "reopen"] as const) {
        const { db, thread, environment, release } = setup();

        const insert = (state: typeof status | "resolved") =>
          db
            .insert(pendingInteractions)
            .values({
              id: "interaction",
              threadId: thread.id,
              pluginId: "other-plugin",
              originKind: "plugin",
              status: state,
              payload: "{}",
              createdAt: 1,
              updatedAt: 1,
            })
            .run();

        if (operation === "reopen") insert("resolved");
        expect(release()).toBe("released");

        if (operation === "insert") insert(status);
        else db.update(pendingInteractions).set({ status }).run();
        expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
        db.update(pendingInteractions).set({ status: "resolved" }).run();
        expect(release()).toBe("stale");
      }
    },
  );

  it("does not reacquire for terminal producer and interaction records", () => {
    const { db, thread, environment, release } = setup();
    expect(release()).toBe("released");
    db.insert(threadProducers)
      .values({
        id: "ended",
        threadId: thread.id,
        pluginId: "other",
        kind: "goal",
        label: "Ended",
        status: "ended",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    db.insert(pendingInteractions)
      .values({
        id: "resolved",
        threadId: thread.id,
        status: "resolved",
        payload: "{}",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
    expect(release()).toBe("already-released");
  });

  it.each(["item/started", "item/backgroundTask/progress"] as const)(
    "reacquires for a late active background task %s",
    (type) => {
      const { db, thread, environment, release } = setup();
      insertEvents(db, noopNotifier, [
        makeEventInput(thread.id, 2, "item/backgroundTask/completed", {
          itemId: "task",
          itemKind: "backgroundTask",
          data: backgroundTaskDataJson({
            itemId: "task",
            taskStatus: "completed",
            itemStatus: "completed",
          }),
        }),
      ]);
      expect(release()).toBe("released");
      insertEvents(db, noopNotifier, [
        makeEventInput(thread.id, 3, type, {
          itemId: "task",
          itemKind: "backgroundTask",
          data: backgroundTaskDataJson({
            itemId: "task",
            taskStatus: "running",
          }),
        }),
      ]);
      expect(
        listActiveBackgroundTaskCountsByThreadIds(db, {
          threadIds: [thread.id],
        }),
      ).toHaveLength(1);
      expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    },
  );

  it("reacquires when an existing background task event becomes active", () => {
    const { db, thread, environment, release } = setup();
    insertEvents(db, noopNotifier, [
      makeEventInput(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task",
        itemKind: "backgroundTask",
        data: backgroundTaskDataJson({
          itemId: "task",
          taskStatus: "completed",
          itemStatus: "completed",
        }),
      }),
    ]);
    expect(release()).toBe("released");
    db.update(events)
      .set({
        data: backgroundTaskDataJson({ itemId: "task", taskStatus: "running" }),
      })
      .where(eq(events.sequence, 2))
      .run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
  });

  it.each(["terminal", "historical", "hidden"] as const)(
    "does not reacquire for %s background task events",
    (reason) => {
      const { db, thread, environment, release } = setup();
      insertEvents(db, noopNotifier, [
        makeEventInput(thread.id, 4, "item/backgroundTask/completed", {
          itemId: "task",
          itemKind: "backgroundTask",
          data: backgroundTaskDataJson({
            itemId: "task",
            taskStatus: "completed",
            itemStatus: "completed",
          }),
        }),
      ]);
      expect(release()).toBe("released");
      insertEvents(db, noopNotifier, [
        makeEventInput(
          thread.id,
          reason === "historical" ? 3 : 5,
          "item/backgroundTask/progress",
          {
            itemId: "task",
            itemKind: "backgroundTask",
            data: backgroundTaskDataJson({
              itemId: "task",
              taskStatus: reason === "terminal" ? "completed" : "running",
              itemStatus: reason === "terminal" ? "completed" : "pending",
              skipTranscript: reason === "hidden",
            }),
          },
        ),
      ]);
      expect(
        listActiveBackgroundTaskCountsByThreadIds(db, {
          threadIds: [thread.id],
        }),
      ).toEqual([]);
      expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
      expect(release()).toBe("already-released");
    },
  );

  it("refuses an incompatible active receipt instead of replacing it", () => {
    const { db, release, request } = setup();
    expect(release()).toBe("released");
    request(2);
    db.update(pluginThreadWorkspaceReleases).set({ active: true }).run();
    expect(release({ turnRequestSequence: 2 })).toBe("stale");
    expect(db.select().from(pluginThreadWorkspaceReleases).get()).toMatchObject(
      {
        turnRequestSequence: 1,
        active: true,
      },
    );
  });

  it.each([
    "client/turn/requested",
    "client/turn/start",
    "client/thread/start",
  ] as const)("reacquires for a new %s event", (type) => {
    const { db, environment, thread, release } = setup();
    expect(release()).toBe("released");
    insertEvents(db, noopNotifier, [
      makeEventInput(thread.id, 2, type, { data: { input: [] } }),
    ]);
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(release()).toBe("stale");
    expect(release({ turnRequestSequence: 2 })).toBe("released");
  });

  it("does not reacquire for historical request replay or unrelated events", () => {
    const { db, environment, thread, request, release } = setup();
    request(3);
    expect(release({ turnRequestSequence: 3 })).toBe("released");
    insertEvents(db, noopNotifier, [
      makeEventInput(thread.id, 2, "client/turn/requested"),
      makeEventInput(thread.id, 4, "client/thread/start"),
      makeEventInput(thread.id, 5, "turn/completed", { turnId: "turn" }),
    ]);
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
    expect(release({ turnRequestSequence: 3 })).toBe("already-released");
  });

  it("reacquires when an existing event becomes a newer turn request", () => {
    const { db, environment, thread, release } = setup();
    insertEvents(db, noopNotifier, [
      makeEventInput(thread.id, 2, "turn/completed", { turnId: "turn" }),
    ]);
    expect(release()).toBe("released");
    db.update(events)
      .set({ type: "client/turn/requested" })
      .where(eq(events.sequence, 2))
      .run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(release({ turnRequestSequence: 2 })).toBe("released");
  });

  it.each(["proposed", "live", "evaluating", "dispatched"] as const)(
    "refuses a %s wait and reacquires on newly inserted waits",
    (status) => {
      const { db, environment, release, wait } = setup();
      expect(release()).toBe("released");
      wait(status);
      expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
      expect(release()).toBe("busy");
      db.update(threadWaits).set({ status: "closed" }).run();
      expect(release()).toBe("stale");
    },
  );

  it("reacquires when a closed wait reopens", () => {
    const { db, environment, release, wait } = setup();
    wait("closed");
    expect(release()).toBe("released");
    db.update(threadWaits).set({ status: "live" }).run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(release()).toBe("busy");
  });

  it.each(["proposed", "live", "evaluating", "dispatched"] as const)(
    "reacquires when a %s callback names the worker as its source",
    (status) => {
      const { db, project, thread, environment, release, wait } = setup();

      const waiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status: "idle",
      });

      expect(release()).toBe("released");
      wait(status, waiter.id);
      db.insert(threadWaitConditions)
        .values({
          waitId: "wait",
          conditionKey: "source",
          kind: "chat",
          target: thread.id,
          label: "Result",
          state: "pending",
        })
        .run();
      expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
      expect(release()).toBe("busy");
      db.update(threadWaits).set({ status: "closed" }).run();
      expect(release()).toBe("stale");
    },
  );

  it("refuses an existing source callback until its wait closes, including met conditions", () => {
    const { db, project, thread, release, wait } = setup();

    const waiter = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    wait("live", waiter.id);
    db.insert(threadWaitConditions)
      .values({
        waitId: "wait",
        conditionKey: "source",
        kind: "chat",
        target: thread.id,
        label: "Result",
        state: "met",
      })
      .run();
    expect(release()).toBe("busy");
    db.update(threadWaits).set({ status: "closed" }).run();
    expect(release()).toBe("released");
  });

  it("reacquires when another thread's closed source wait reopens", () => {
    const { db, project, thread, environment, release, wait } = setup();

    const waiter = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });

    wait("closed", waiter.id);
    db.insert(threadWaitConditions)
      .values({
        waitId: "wait",
        conditionKey: "source",
        kind: "chat",
        target: thread.id,
        label: "Result",
        state: "pending",
      })
      .run();
    expect(release()).toBe("released");
    db.update(threadWaits).set({ status: "live" }).run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(release()).toBe("busy");
  });

  it.each(["closed-chat", "non-chat"] as const)(
    "does not keep the source workspace for a %s condition",
    (kind) => {
      const { db, project, thread, environment, release, wait } = setup();

      const waiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status: "idle",
      });

      expect(release()).toBe("released");
      wait(kind === "closed-chat" ? "closed" : "live", waiter.id);
      db.insert(threadWaitConditions)
        .values({
          waitId: "wait",
          conditionKey: "source",
          kind: kind === "closed-chat" ? "chat" : "event",
          target: thread.id,
          label: "Result",
          state: "pending",
        })
        .run();
      expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
      expect(release()).toBe("already-released");
    },
  );

  it("does not let a released worker weaken another thread's lease", () => {
    const { db, project, environment, release, candidates } = setup();
    expect(release()).toBe("released");

    const peer = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
      visibility: "hidden",
      status: "idle",
      originPluginId: "another-plugin",
    });

    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(candidates()).toEqual([]);
    db.update(threads)
      .set({ archivedAt: 1 })
      .where(eq(threads.id, peer.id))
      .run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
    db.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, peer.id))
      .run();
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(candidates()).toEqual([]);
  });

  it("keeps another environment's protection when a released worker rebinds", () => {
    const { db, project, host, release, updateThread, thread, request } =
      setup();

    const other = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/other-checkout",
      providerOwnsPath: true,
      status: "ready",
    });

    expect(release()).toBe("released");
    updateThread({ environmentId: other.id });
    expect(environmentHasLiveThreads(db, other.id)).toBe(true);
    expect(release({ environmentId: other.id })).toBe("stale");
    expect(
      db.select().from(threads).where(eq(threads.id, thread.id)).get()
        ?.environmentId,
    ).toBe(other.id);
    request(2);
    expect(release({ environmentId: other.id, turnRequestSequence: 2 })).toBe(
      "released",
    );
    expect(environmentHasLiveThreads(db, other.id)).toBe(false);
  });

  it("does not block queued work, finalization or archive on a removed workspace", () => {
    const { db, environment, thread, release, updateThread } = setup();
    expect(release()).toBe("released");
    db.update(environments)
      .set({ status: "destroyed", teardownStatus: "removed", retireAt: 1 })
      .run();
    expect(() => queueTestMessage(db, thread.id)).not.toThrow();
    expect(() => updateThread({ status: "idle", archivedAt: 1 })).not.toThrow();
    expect(db.select().from(pluginThreadWorkspaceReleases).get()?.active).toBe(
      false,
    );
    expect(
      db.select().from(threads).where(eq(threads.id, thread.id)).get()
        ?.environmentId,
    ).toBe(environment.id);
  });

  it("rolls back the release and reacquisition with the caller's transaction", () => {
    const { db, environment, thread, release } = setup();
    expect(() =>
      db.transaction(
        (tx) => {
          expect(
            recordPluginThreadWorkspaceRelease(tx, {
              threadId: thread.id,
              environmentId: environment.id,
              pluginId: "pursue",
              turnRequestSequence: 1,
            }),
          ).toBe("released");
          throw new Error("abort");
        },
        { behavior: "immediate" },
      ),
    ).toThrow("abort");
    expect(environmentHasLiveThreads(db, environment.id)).toBe(true);
    expect(release()).toBe("released");
    expect(() =>
      db.transaction(
        (tx) => {
          tx.update(threads)
            .set({ visibility: "visible" })
            .where(eq(threads.id, thread.id))
            .run();
          throw new Error("abort");
        },
        { behavior: "immediate" },
      ),
    ).toThrow("abort");
    expect(release()).toBe("already-released");
  });

  it("retains release and invalidation semantics across connection restart", () => {
    const { db, thread, environment, release } = setup();
    expect(release()).toBe("released");
    const reopened = createConnection(db.$client.serialize());
    onTestFinished(() => {
      reopened.$client.close();
    });
    expect(environmentHasLiveThreads(reopened, environment.id)).toBe(false);
    queueTestMessage(reopened, thread.id);
    expect(environmentHasLiveThreads(reopened, environment.id)).toBe(true);
    expect(environmentHasLiveThreads(db, environment.id)).toBe(false);
  });
});
