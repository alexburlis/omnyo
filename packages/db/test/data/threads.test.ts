import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { isRawThreadId, LOCAL_BASH_TASK_TYPE, turnScope } from "@omnyo/domain";
import { createConnection } from "../../src/connection.js";
import { noopNotifier } from "../../src/notifier.js";
import type { DbNotifier } from "../../src/notifier.js";
import { events, threadHistoryEpochs, threads } from "../../src/schema.js";
import {
  createThread,
  countLiveThreadsInEnvironment,
  countNonDeletedAssignedChildThreads,
  getThread,
  getThreadExecutionOverride,
  hasActiveThreadAttention,
  setThreadExecutionOverride,
  listRuntimeHostThreadIds,
  listActiveVisiblePinnedThreadRoots,
  listThreadMentionRowsByIds,
  listThreadEnvironmentAssignmentsOnHost,
  listThreadsWithPendingInteractionStateForProjects,
  listThreadsWithPendingInteractionState,
  updateThread,
  deleteThread,
  archiveThread,
  markThreadDeleted,
  pinThread,
  reorderPinnedThread,
  unpinThread,
  unarchiveThread,
  applyThreadLifecycleEvent,
  requireThreadLifecycleEventApplied,
} from "../../src/data/threads.js";
import {
  hasThreadUpdateBackgroundWork,
  listThreadsWithUpdateActivity,
} from "../../src/data/background-work.js";
import { insertEvents } from "../../src/data/events.js";
import { createPendingInteraction } from "../../src/data/pending-interactions.js";
import {
  createThreadSection,
  deleteThreadSection,
  listThreadSections,
  renameThreadSection,
} from "../../src/data/thread-sections.js";
import { createEnvironment } from "../../src/data/environments.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject, markProjectDeleted } from "../../src/data/projects.js";
import { createDbHostAndProject as setup } from "../helpers/event-fixtures.js";

function newThread(
  db: ReturnType<typeof createConnection>,
  projectId: string,
  overrides: Partial<
    Omit<Parameters<typeof createThread>[2], "projectId">
  > = {},
) {
  return createThread(db, noopNotifier, {
    projectId,
    providerId: "codex",
    ...overrides,
  });
}

function mustCreateThreadSection(
  db: ReturnType<typeof createConnection>,
  name: string,
) {
  const result = createThreadSection(db, noopNotifier, { name });

  if (result.status !== "created") {
    throw new Error(`Expected section "${name}" to be created`);
  }

  return result.section;
}

function setupUpdateWork() {
  const { db, host, project } = setup();

  const environment = createEnvironment(db, noopNotifier, {
    providerOwnsPath: false,
    projectId: project.id,
    hostId: host.id,
    isGitRepo: true,
    branchName: "main",
  });

  const idleThread = () => {
    const thread = newThread(db, project.id, { environmentId: environment.id });

    db.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, thread.id))
      .run();

    return thread.id;
  };

  const backgroundTask = (
    threadId: string,
    sequence: number,
    status: "pending" | "completed",
  ) =>
    insertEvents(db, noopNotifier, [
      {
        threadId,
        sequence,
        type:
          status === "pending"
            ? "item/started"
            : "item/backgroundTask/completed",
        scope: turnScope("turn-1"),
        itemId: "task-1",
        itemKind: "backgroundTask",
        parentToolCallId: null,
        providerThreadId: "provider-thread",
        data: JSON.stringify({
          providerThreadId: "provider-thread",
          item: {
            type: "backgroundTask",
            id: "task-1",
            taskType: LOCAL_BASH_TASK_TYPE,
            status,
            taskStatus: status === "pending" ? "running" : "completed",
            description: "Background command",
            skipTranscript: false,
          },
        }),
      },
    ]);

  return { db, idleThread, backgroundTask };
}

function withFakeTimers(run: () => void): void {
  vi.useFakeTimers();

  try {
    run();
  } finally {
    vi.useRealTimers();
  }
}

describe("threads", () => {
  it("follows open work through every thread change without a stale count", () => {
    const { db, idleThread, backgroundTask } = setupUpdateWork();
    const first = idleThread();
    const second = idleThread();

    const activity = () =>
      listThreadsWithUpdateActivity(db).map(({ id }) => id);

    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    backgroundTask(first, 1, "pending");
    expect(activity()).toEqual([first]);
    expect(listThreadsWithUpdateActivity(db).length).toBe(1);
    backgroundTask(first, 2, "completed");
    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    backgroundTask(first, 3, "pending");
    db.update(threads)
      .set({ status: "active" })
      .where(eq(threads.id, second))
      .run();
    expect(activity().sort()).toEqual([first, second].sort());
    archiveThread(db, noopNotifier, first);
    expect(activity()).toEqual([second]);
    unarchiveThread(db, noopNotifier, first);
    expect(listThreadsWithUpdateActivity(db).length).toBe(2);
    db.update(threads)
      .set({ environmentId: null })
      .where(eq(threads.id, first))
      .run();
    expect(activity()).toEqual([second]);
    db.$client.close();
  });

  it("notices deleted events on a thread that had open work", () => {
    const { db, idleThread, backgroundTask } = setupUpdateWork();
    const thread = idleThread();

    backgroundTask(thread, 1, "pending");
    expect(listThreadsWithUpdateActivity(db).length).toBe(1);
    db.delete(events).where(eq(events.threadId, thread)).run();
    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    db.$client.close();
  });

  it("rebuilds update blockers from the latest task status after long histories are rewritten", () => {
    const { db, idleThread } = setupUpdateWork();
    const thread = idleThread();

    insertEvents(
      db,
      noopNotifier,
      Array.from({ length: 1000 }, (_, index) => ({
        threadId: thread,
        sequence: index + 1,
        type:
          index % 2 === 0
            ? ("item/backgroundTask/progress" as const)
            : ("item/delegation/progress" as const),
        scope: turnScope("turn-1"),
        itemId: "shared-id",
        itemKind:
          index % 2 === 0
            ? ("backgroundTask" as const)
            : ("delegation" as const),
        parentToolCallId: null,
        providerThreadId: "provider-thread",
        data: JSON.stringify({
          item: {
            id: "shared-id",
            status: index >= 998 ? "completed" : "pending",
          },
        }),
      })),
    );

    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    db.update(events)
      .set({
        data: JSON.stringify({ item: { id: "shared-id", status: "pending" } }),
      })
      .where(eq(events.sequence, 999))
      .run();
    expect(listThreadsWithUpdateActivity(db).length).toBe(1);
    db.delete(events).where(eq(events.sequence, 999)).run();
    expect(listThreadsWithUpdateActivity(db).length).toBe(1);
    db.update(events)
      .set({
        data: JSON.stringify({
          item: { id: "shared-id", status: "completed" },
        }),
      })
      .where(eq(events.sequence, 997))
      .run();
    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    db.$client.close();
  });

  it("matches the full scan after every appended event", () => {
    const { db, idleThread } = setupUpdateWork();
    const thread = idleThread();
    let seed = 7;

    const pick = (size: number) => {
      seed = (seed * 48271) % 2147483647;

      return seed % size;
    };

    const event = (sequence: number) => {
      const action = pick(12);
      const itemId = `item-${pick(2)}`;
      const turnId = `turn-${pick(2)}`;

      const item = (
        itemKind: "backgroundTask" | "delegation",
        type:
          | "item/started"
          | "item/completed"
          | "item/backgroundTask/progress"
          | "item/backgroundTask/completed"
          | "item/delegation/progress"
          | "item/delegation/completed",
        status: "pending" | "completed",
      ) => ({
        threadId: thread,
        sequence,
        type,
        scope: turnScope(turnId),
        itemId,
        itemKind,
        parentToolCallId: null,
        providerThreadId: "provider-thread",
        data: JSON.stringify({ item: { id: itemId, status } }),
      });

      const turn = (
        type: "turn/started" | "turn/completed",
        parentToolCallId: string | null,
      ) => ({
        threadId: thread,
        sequence,
        type,
        scope: turnScope(turnId),
        itemId: null,
        itemKind: null,
        parentToolCallId,
        providerThreadId: "provider-thread",
        data: JSON.stringify({}),
      });

      switch (action) {
        case 0:
          return item("backgroundTask", "item/started", "pending");
        case 1:
          return item(
            "backgroundTask",
            "item/backgroundTask/progress",
            "pending",
          );
        case 2:
        case 3:
          return item(
            "backgroundTask",
            "item/backgroundTask/completed",
            "completed",
          );
        case 4:
          return item("delegation", "item/started", "pending");
        case 5:
        case 6:
          return item("delegation", "item/delegation/completed", "completed");
        case 7:
          return turn("turn/started", "tool-call");
        case 8:
          return turn("turn/started", null);
        default:
          return turn("turn/completed", null);
      }
    };

    const itemStatus = new Map<string, string>();
    const childTurnStartedAt = new Map<string, number>();
    const turnCompletedAt = new Map<string, number>();

    const modelHasOpenWork = () =>
      [...itemStatus.values()].includes("pending") ||
      [...childTurnStartedAt].some(
        ([turnId, startedAt]) => startedAt > (turnCompletedAt.get(turnId) ?? 0),
      );

    let sawOpen = false;
    let sawClosed = false;

    for (let sequence = 1; sequence <= 300; sequence += 1) {
      const appended = event(sequence);
      insertEvents(db, noopNotifier, [appended]);

      const turnId =
        appended.scope.kind === "turn" ? appended.scope.turnId : "";

      if (appended.itemKind !== null) {
        const status: string = JSON.parse(appended.data).item.status;
        itemStatus.set(`${appended.itemKind}:${appended.itemId}`, status);
      } else if (appended.type === "turn/started") {
        if (appended.parentToolCallId !== null)
          childTurnStartedAt.set(turnId, sequence);
      } else {
        turnCompletedAt.set(turnId, sequence);
      }

      const expected = modelHasOpenWork();

      sawOpen ||= expected;
      sawClosed ||= !expected;
      expect(hasThreadUpdateBackgroundWork(db, thread)).toBe(expected);
      expect(listThreadsWithUpdateActivity(db).length).toBe(expected ? 1 : 0);
    }

    expect(sawOpen && sawClosed).toBe(true);
    db.$client.close();
  });

  it("checks one thread's background work from its event stamp", () => {
    const { db, idleThread, backgroundTask } = setupUpdateWork();
    const thread = idleThread();

    expect(hasThreadUpdateBackgroundWork(db, thread)).toBe(false);
    db.$client.exec("DROP TRIGGER timeline_history_event_insert");
    backgroundTask(thread, 1, "pending");
    expect(hasThreadUpdateBackgroundWork(db, thread)).toBe(false);
    db.update(threadHistoryEpochs)
      .set({ highWaterSequence: 1 })
      .where(eq(threadHistoryEpochs.threadId, thread))
      .run();
    expect(hasThreadUpdateBackgroundWork(db, thread)).toBe(true);
    db.$client.close();
  });

  it("does not rescan a thread whose event stamp is unchanged", () => {
    const { db, idleThread, backgroundTask } = setupUpdateWork();
    const thread = idleThread();

    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    db.$client.exec("DROP TRIGGER timeline_history_event_insert");
    backgroundTask(thread, 1, "pending");
    expect(listThreadsWithUpdateActivity(db).length).toBe(0);
    db.update(threadHistoryEpochs)
      .set({ highWaterSequence: 1 })
      .where(eq(threadHistoryEpochs.threadId, thread))
      .run();
    expect(listThreadsWithUpdateActivity(db).length).toBe(1);
    db.$client.close();
  });

  it("counts hidden and archived stopping work before an update can restart", () => {
    const { db, project } = setup();

    for (const status of ["starting", "active", "stopping", "idle"] as const) {
      const thread = newThread(db, project.id);

      db.update(threads)
        .set({ status, visibility: "hidden", archivedAt: 1 })
        .where(eq(threads.id, thread.id))
        .run();
    }

    expect(listThreadsWithUpdateActivity(db).length).toBe(3);
    db.$client.close();
  });
  it("creates pinned threads in order and retains their section after unpinning", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "Managers");

    const first = newThread(db, project.id, { pinned: true });

    const second = newThread(db, project.id, {
      sectionId: section.id,
      pinned: true,
    });

    expect(second.pinnedAt).not.toBeNull();
    expect(second.pinSortKey).not.toBeNull();
    expect(second.pinSortKey! < first.pinSortKey!).toBe(true);
    const unpinned = unpinThread(db, noopNotifier, { threadId: second.id });
    expect(unpinned).toMatchObject({
      sectionId: section.id,
      pinnedAt: null,
      pinSortKey: null,
    });
    db.$client.close();
  });

  it("summarizes favicon attention for active sidebar threads", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const thread = newThread(db, project.id);

      expect(hasActiveThreadAttention(db)).toBe(false);

      vi.setSystemTime(2_000);
      db.update(threads)
        .set({ latestAttentionAt: Date.now() })
        .where(eq(threads.id, thread.id))
        .run();
      expect(hasActiveThreadAttention(db)).toBe(true);

      updateThread(db, noopNotifier, thread.id, { lastReadAt: 2_000 });
      expect(hasActiveThreadAttention(db)).toBe(false);

      createPendingInteraction(db, {
        payload: "{}",
        providerId: "codex",
        providerRequestId: "request-1",
        providerThreadId: "provider-thread-1",
        threadId: thread.id,
        turnId: "turn-1",
      });
      expect(hasActiveThreadAttention(db)).toBe(true);

      archiveThread(db, noopNotifier, thread.id);
      expect(hasActiveThreadAttention(db)).toBe(false);

      const sideChat = newThread(db, project.id, {
        originKind: "fork",
        originPluginId: "side-chat",
        sourceThreadId: thread.id,
        visibility: "hidden",
      });

      vi.setSystemTime(3_000);
      db.update(threads)
        .set({ latestAttentionAt: Date.now() })
        .where(eq(threads.id, sideChat.id))
        .run();
      expect(hasActiveThreadAttention(db)).toBe(false);
    });
  });

  it("creates and retrieves a thread", () => {
    const { db, project } = setup();

    const thread = newThread(db, project.id);

    expect(isRawThreadId(thread.id)).toBe(true);
    expect(thread.status).toBe("starting");
    expect(thread.projectId).toBe(project.id);
    expect(thread.deletedAt).toBeNull();
    expect(thread.lastReadAt).toBe(thread.latestAttentionAt);
    expect(thread.visibility).toBe("visible");

    const fetched = getThread(db, thread.id);
    expect(fetched?.visibility).toBe("visible");
    expect(fetched).toMatchObject({ id: thread.id });
  });

  it("resolves only exact non-deleted mention thread rows", () => {
    const { db, project } = setup();

    const visible = newThread(db, project.id, {
      title: "Visible title",
      titleFallback: "Visible fallback",
    });

    const deleted = newThread(db, project.id, { title: "Deleted title" });

    markThreadDeleted(db, noopNotifier, { threadId: deleted.id });

    expect(
      listThreadMentionRowsByIds(db, [
        visible.id,
        deleted.id,
        "thr_2222222222",
      ]),
    ).toEqual([
      {
        id: visible.id,
        projectId: project.id,
        title: "Visible title",
        titleFallback: "Visible fallback",
      },
    ]);
    expect(listThreadMentionRowsByIds(db, [])).toEqual([]);

    markProjectDeleted(db, noopNotifier, { projectId: project.id });
    expect(listThreadMentionRowsByIds(db, [visible.id])).toEqual([]);
  });

  it("supports an explicit visible-only list with a hidden opt-in", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const visible = newThread(db, project.id, { parentThreadId: parent.id });

    const hidden = newThread(db, project.id, {
      parentThreadId: parent.id,
      visibility: "hidden",
    });

    pinThread(db, noopNotifier, { threadId: hidden.id });
    db.update(threads)
      .set({ latestAttentionAt: Date.now() })
      .where(eq(threads.id, hidden.id))
      .run();
    createPendingInteraction(db, {
      payload: "{}",
      providerId: "codex",
      providerRequestId: "hidden-request",
      providerThreadId: "hidden-provider-thread",
      threadId: hidden.id,
      turnId: "hidden-turn",
    });

    expect(getThread(db, hidden.id)?.visibility).toBe("hidden");
    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        includeHidden: false,
      }).map((thread) => thread.id),
    ).not.toContain(hidden.id);
    expect(
      listThreadsWithPendingInteractionState(db, { projectId: project.id }).map(
        (thread) => thread.id,
      ),
    ).not.toContain(hidden.id);
    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        includeHidden: true,
      })
        .map((thread) => thread.id)
        .sort(),
    ).toEqual([hidden.id, visible.id, parent.id].sort());
    expect(
      listThreadsWithPendingInteractionStateForProjects(db, {
        projectIds: [project.id],
      }).map((thread) => thread.id),
    ).not.toContain(hidden.id);
    expect(
      listActiveVisiblePinnedThreadRoots(db).map((thread) => thread.id),
    ).not.toContain(hidden.id);
    expect(hasActiveThreadAttention(db)).toBe(false);
    expect(
      countNonDeletedAssignedChildThreads(db, {
        parentThreadId: parent.id,
      }),
    ).toBe(2);
  });

  it("allows hidden threads to belong to sections", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "Work");

    const createdInSection = newThread(db, project.id, {
      sectionId: section.id,
      visibility: "hidden",
    });

    expect(createdInSection.sectionId).toBe(section.id);

    const movedIntoSection = newThread(db, project.id, {
      visibility: "hidden",
    });

    updateThread(db, noopNotifier, movedIntoSection.id, {
      sectionId: section.id,
    });
    expect(getThread(db, movedIntoSection.id)?.sectionId).toBe(section.id);
  });

  it("persists, reads, and clears the thread execution override", () => {
    const { db, project } = setup();

    const thread = newThread(db, project.id, { providerId: "claude-code" });

    expect(getThreadExecutionOverride(db, thread.id)).toEqual({
      modelOverride: null,
      reasoningLevelOverride: null,
    });

    setThreadExecutionOverride(db, {
      threadId: thread.id,
      modelOverride: "claude-opus-4-8",
      reasoningLevelOverride: "high",
    });
    expect(getThreadExecutionOverride(db, thread.id)).toEqual({
      modelOverride: "claude-opus-4-8",
      reasoningLevelOverride: "high",
    });

    setThreadExecutionOverride(db, {
      threadId: thread.id,
      reasoningLevelOverride: "max",
    });
    expect(getThreadExecutionOverride(db, thread.id)).toEqual({
      modelOverride: "claude-opus-4-8",
      reasoningLevelOverride: "max",
    });

    setThreadExecutionOverride(db, {
      threadId: thread.id,
      modelOverride: null,
      reasoningLevelOverride: null,
    });
    expect(getThreadExecutionOverride(db, thread.id)).toEqual({
      modelOverride: null,
      reasoningLevelOverride: null,
    });
  });

  it("pins and unpins threads with durable pin order keys", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const spy: DbNotifier = {
        notifyThread: vi.fn(),
        notifyEnvironment: vi.fn(),
        notifyHost: vi.fn(),
        notifyProject: vi.fn(),
        notifySystem: vi.fn(),
      };

      const thread = newThread(db, project.id);

      const pinned = pinThread(db, spy, {
        pinnedAt: 2_000,
        threadId: thread.id,
      });

      expect(pinned?.pinnedAt).toBe(2_000);
      expect(pinned?.pinSortKey).not.toBeNull();
      expect(spy.notifyThread).toHaveBeenCalledWith(
        thread.id,
        ["pin-state-changed"],
        { kind: "resource", resourceKind: "thread", resourceId: thread.id },
        { projectId: project.id },
      );

      const pinnedAgain = pinThread(db, spy, { threadId: thread.id });
      expect(pinnedAgain?.pinSortKey).toBe(pinned?.pinSortKey);
      expect(spy.notifyThread).toHaveBeenCalledTimes(1);

      const unpinned = unpinThread(db, spy, { threadId: thread.id });
      expect(unpinned?.pinnedAt).toBeNull();
      expect(unpinned?.pinSortKey).toBeNull();
      expect(spy.notifyThread).toHaveBeenCalledTimes(2);

      unpinThread(db, spy, { threadId: thread.id });
      expect(spy.notifyThread).toHaveBeenCalledTimes(2);
    });
  });

  it("orders pinned threads before unpinned siblings", () => {
    withFakeTimers(() => {
      const { db, project } = setup();
      vi.setSystemTime(1_000);

      const first = newThread(db, project.id);

      vi.setSystemTime(2_000);

      const second = newThread(db, project.id);

      vi.setSystemTime(3_000);

      const third = newThread(db, project.id);

      vi.setSystemTime(4_000);

      const fourth = newThread(db, project.id);

      pinThread(db, noopNotifier, { threadId: first.id });
      pinThread(db, noopNotifier, { threadId: third.id });

      expect(
        listThreadsWithPendingInteractionState(db, {
          projectId: project.id,
        }).map((thread) => thread.id),
      ).toEqual([third.id, first.id, fourth.id, second.id]);
    });
  });

  it("reorders active visible pinned roots globally", () => {
    const { db, host, project } = setup();

    const { project: otherProject } = createProject(db, noopNotifier, {
      name: "other-project",
      source: { type: "local_path", hostId: host.id, path: "/tmp/other" },
    });

    const first = newThread(db, project.id);

    const second = newThread(db, project.id);

    const third = newThread(db, project.id);

    const otherProjectThread = newThread(db, otherProject.id);

    pinThread(db, noopNotifier, { threadId: first.id });
    pinThread(db, noopNotifier, { threadId: second.id });
    pinThread(db, noopNotifier, { threadId: third.id });
    pinThread(db, noopNotifier, { threadId: otherProjectThread.id });

    expect(
      listActiveVisiblePinnedThreadRoots(db).map((thread) => thread.id),
    ).toEqual([otherProjectThread.id, third.id, second.id, first.id]);

    const result = reorderPinnedThread({
      db,
      notifier: noopNotifier,
      threadId: first.id,
      previousThreadId: null,
      nextThreadId: otherProjectThread.id,
    });

    expect(result.kind).toBe("reordered");
    expect(
      listActiveVisiblePinnedThreadRoots(db).map((thread) => thread.id),
    ).toEqual([first.id, otherProjectThread.id, third.id, second.id]);
  });

  it("rejects pinned reorder for unpinned threads, stale neighbors, and hidden child pins", () => {
    const { db, project } = setup();

    const pinned = newThread(db, project.id);

    const unpinned = newThread(db, project.id);

    const pinnedParent = newThread(db, project.id);

    const pinnedChild = newThread(db, project.id, {
      parentThreadId: pinnedParent.id,
    });

    pinThread(db, noopNotifier, { threadId: pinned.id });
    pinThread(db, noopNotifier, { threadId: pinnedParent.id });
    pinThread(db, noopNotifier, { threadId: pinnedChild.id });

    const reorderKind = (
      threadId: string,
      previousThreadId: string | null,
      nextThreadId: string | null,
    ) =>
      reorderPinnedThread({
        db,
        notifier: noopNotifier,
        threadId,
        previousThreadId,
        nextThreadId,
      }).kind;

    expect(reorderKind(unpinned.id, null, pinned.id)).toBe("not_pinned");
    expect(reorderKind(pinned.id, unpinned.id, null)).toBe("stale_neighbor");
    expect(reorderKind(pinned.id, pinnedChild.id, null)).toBe("stale_neighbor");
    expect(reorderKind(pinnedChild.id, null, pinned.id)).toBe("stale_neighbor");
  });

  it("filters archived threads by section id", () => {
    const { db, project } = setup();
    const workSection = mustCreateThreadSection(db, "work");
    const playSection = mustCreateThreadSection(db, "play");

    const archivedInWork = newThread(db, project.id, {
      sectionId: workSection.id,
    });

    const otherArchivedInWork = newThread(db, project.id, {
      sectionId: workSection.id,
    });

    const archivedInPlay = newThread(db, project.id, {
      sectionId: playSection.id,
    });

    newThread(db, project.id, { sectionId: workSection.id });
    archiveThread(db, noopNotifier, archivedInWork.id);
    archiveThread(db, noopNotifier, otherArchivedInWork.id);
    archiveThread(db, noopNotifier, archivedInPlay.id);

    const workArchived = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      archived: true,
      sectionId: workSection.id,
    });

    expect(workArchived.map((thread) => thread.id).sort()).toEqual(
      [archivedInWork.id, otherArchivedInWork.id].sort(),
    );

    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        archived: true,
        sectionId: playSection.id,
      }),
    ).toHaveLength(1);
  });

  it("filters archived threads to loose (unsectioned) only", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "work");

    const looseArchived = newThread(db, project.id);

    const sectioned = newThread(db, project.id, { sectionId: section.id });

    archiveThread(db, noopNotifier, looseArchived.id);
    archiveThread(db, noopNotifier, sectioned.id);

    const unsectionedArchived = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      archived: true,
      unsectioned: true,
    });

    expect(unsectionedArchived.map((thread) => thread.id)).toEqual([
      looseArchived.id,
    ]);
  });

  it("isolates threads by project", () => {
    const { db, host, project } = setup();

    const { project: otherProject } = createProject(db, noopNotifier, {
      name: "other-project",
      source: { type: "local_path", hostId: host.id, path: "/tmp/other" },
    });

    newThread(db, project.id);
    newThread(db, otherProject.id);

    expect(
      listThreadsWithPendingInteractionState(db, { projectId: project.id }),
    ).toHaveLength(1);
    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: otherProject.id,
      }),
    ).toHaveLength(1);
  });

  it("filters threads by parent thread and archived state", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const child = newThread(db, project.id, { parentThreadId: parent.id });

    newThread(db, project.id);
    archiveThread(db, noopNotifier, child.id);

    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        parentThreadId: parent.id,
      }),
    ).toHaveLength(1);
    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        archived: true,
      }),
    ).toHaveLength(1);
    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        archived: false,
      }),
    ).toHaveLength(2);
  });

  it("narrows the list to the requested thread IDs, leaving out unknown and deleted ones", () => {
    const { db, project } = setup();

    const [kept, archived, deleted, other] = Array.from({ length: 4 }, () =>
      newThread(db, project.id),
    );

    archiveThread(db, noopNotifier, archived!.id);
    markThreadDeleted(db, noopNotifier, { threadId: deleted!.id });
    const threadIds = [kept!.id, archived!.id, deleted!.id, "thr_unknown"];

    expect(
      listThreadsWithPendingInteractionState(db, { threadIds })
        .map((thread) => thread.id)
        .sort(),
    ).toEqual([kept!.id, archived!.id].sort());
    expect(
      listThreadsWithPendingInteractionState(db, {
        threadIds,
        archived: true,
      }).map((thread) => thread.id),
    ).toEqual([archived!.id]);
    expect(
      listThreadsWithPendingInteractionState(db, { threadIds: [] }),
    ).toEqual([]);
    expect(
      listThreadsWithPendingInteractionState(db, {}).map((thread) => thread.id),
    ).toContain(other!.id);
  });

  it("filters threads by parent presence", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const child = newThread(db, project.id, { parentThreadId: parent.id });

    newThread(db, project.id);

    const childThreads = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      hasParent: true,
    });

    expect(childThreads).toHaveLength(1);
    expect(childThreads[0]?.id).toBe(child.id);

    const rootThreads = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      hasParent: false,
    });

    expect(rootThreads).toHaveLength(2);
    expect(rootThreads.map((thread) => thread.id)).toContain(parent.id);
  });

  it("paginates archived threads ordered by archive recency", async () => {
    const { db, project } = setup();
    const created: { id: string }[] = [];

    for (let index = 0; index < 5; index += 1) {
      const thread = newThread(db, project.id);

      created.push(thread);
    }

    for (const thread of created) {
      archiveThread(db, noopNotifier, thread.id);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    const archivedFirstPage = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      archived: true,
      limit: 3,
    });

    expect(archivedFirstPage.map((thread) => thread.id)).toEqual([
      created[4]?.id,
      created[3]?.id,
      created[2]?.id,
    ]);

    const archivedSecondPage = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      archived: true,
      limit: 3,
      offset: 3,
    });

    expect(archivedSecondPage.map((thread) => thread.id)).toEqual([
      created[1]?.id,
      created[0]?.id,
    ]);
  });

  it("counts archived assigned child threads", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const archivedChild = newThread(db, project.id, {
      parentThreadId: parent.id,
    });

    archiveThread(db, noopNotifier, archivedChild.id);

    expect(
      countNonDeletedAssignedChildThreads(db, {
        parentThreadId: parent.id,
      }),
    ).toBe(1);
  });

  it("excludes deleted assigned child threads", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const deletedChild = newThread(db, project.id, {
      parentThreadId: parent.id,
    });

    markThreadDeleted(db, noopNotifier, { threadId: deletedChild.id });

    expect(
      countNonDeletedAssignedChildThreads(db, {
        parentThreadId: parent.id,
      }),
    ).toBe(0);
  });

  it("excludes assigned child threads under a different parent", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const otherParent = newThread(db, project.id);

    newThread(db, project.id, { parentThreadId: otherParent.id });

    expect(
      countNonDeletedAssignedChildThreads(db, {
        parentThreadId: parent.id,
      }),
    ).toBe(0);
  });

  it("lists each thread's environment identity without per-thread lookups", () => {
    const { db, host, project } = setup();

    const directEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      isGitRepo: true,
      branchName: "main",
    });

    const worktreeEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      name: "Review workspace",
      branchName: "omnyo/worktree",
      environmentProvider: {
        environmentProviderId: "git-worktree",
        instanceKey: null,
        selection: {
          machine: { type: "existing", hostId: host.id },
          inputs: { branch: { kind: "default" } },
        },
      },
    });

    const directThread = newThread(db, project.id, {
      environmentId: directEnvironment.id,
    });

    const worktreeThread = newThread(db, project.id, {
      environmentId: worktreeEnvironment.id,
    });

    const environmentIdentityByThreadId = new Map(
      listThreadsWithPendingInteractionState(db, { projectId: project.id }).map(
        (thread) => [
          thread.id,
          {
            environmentBranchName: thread.environmentBranchName,
            environmentProviderId: thread.environmentProviderId,
            environmentHostId: thread.environmentHostId,
            environmentName: thread.environmentName,
          },
        ],
      ),
    );

    expect(environmentIdentityByThreadId.get(directThread.id)).toEqual({
      environmentBranchName: "main",
      environmentProviderId: null,
      environmentHostId: host.id,
      environmentName: null,
    });
    expect(environmentIdentityByThreadId.get(worktreeThread.id)).toEqual({
      environmentBranchName: "omnyo/worktree",
      environmentProviderId: "git-worktree",
      environmentHostId: host.id,
      environmentName: "Review workspace",
    });
  });

  it("updates thread section id", () => {
    const { db, project } = setup();

    const spy: DbNotifier = {
      notifyThread: vi.fn(),
      notifyEnvironment: vi.fn(),
      notifyHost: vi.fn(),
      notifyProject: vi.fn(),
      notifySystem: vi.fn(),
    };

    const thread = newThread(db, project.id);

    const section = mustCreateThreadSection(db, "Work/Q3");

    const updated = updateThread(db, spy, thread.id, {
      sectionId: section.id,
    });

    expect(updated?.sectionId).toBe(section.id);
    expect(spy.notifyThread).toHaveBeenCalledWith(
      thread.id,
      ["title-changed"],
      { kind: "resource", resourceKind: "thread", resourceId: thread.id },
      { projectId: project.id },
    );
  });

  it("creates explicit thread sections with literal slash names", () => {
    const { db } = setup();

    const result = createThreadSection(db, noopNotifier, {
      name: " Work / Q3 ",
    });

    expect(result.status).toBe("created");

    if (result.status !== "created") return;
    expect(result.section.name).toBe("Work / Q3");
    expect(listThreadSections(db).map((entry) => entry.name)).toEqual([
      "Work / Q3",
    ]);
  });

  it("returns duplicate when creating a section with an existing name", () => {
    const { db } = setup();
    const existing = mustCreateThreadSection(db, "Work");

    const result = createThreadSection(db, noopNotifier, {
      name: "Work",
    });

    expect(result).toEqual({ status: "duplicate", section: existing });
  });

  it("renames a section by id without changing member thread ids", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "Work");

    const thread = newThread(db, project.id, { sectionId: section.id });

    const result = renameThreadSection(db, noopNotifier, {
      id: section.id,
      name: "Archive",
    });

    expect(result).toEqual({
      status: "renamed",
      result: { id: section.id, name: "Archive", updatedThreadCount: 0 },
    });
    expect(getThread(db, thread.id)?.sectionId).toBe(section.id);
    expect(listThreadSections(db).map((entry) => entry.name)).toEqual([
      "Archive",
    ]);
  });

  it("returns duplicate when renaming a section to an existing name", () => {
    const { db } = setup();
    const work = mustCreateThreadSection(db, "Work");
    const archive = mustCreateThreadSection(db, "Archive");

    const result = renameThreadSection(db, noopNotifier, {
      id: work.id,
      name: "Archive",
    });

    expect(result).toEqual({ status: "duplicate", section: archive });
    expect(listThreadSections(db).map((entry) => entry.name)).toEqual([
      "Archive",
      "Work",
    ]);
  });

  it("returns not_found when renaming a missing section id", () => {
    const { db } = setup();

    const result = renameThreadSection(db, noopNotifier, {
      id: "sec_missing",
      name: "Archive",
    });

    expect(result).toEqual({ status: "not_found" });
  });

  it("removes a section and clears direct member thread section ids", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "Work");
    const siblingSection = mustCreateThreadSection(db, "Work / Q3");

    const thread = newThread(db, project.id, { sectionId: section.id });

    const siblingThread = newThread(db, project.id, {
      sectionId: siblingSection.id,
    });

    const result = deleteThreadSection(db, noopNotifier, { id: section.id });

    expect(result).toEqual({
      id: section.id,
      name: "Work",
      updatedThreadCount: 1,
    });
    expect(getThread(db, thread.id)?.sectionId).toBeNull();
    expect(getThread(db, siblingThread.id)?.sectionId).toBe(siblingSection.id);
    expect(listThreadSections(db).map((entry) => entry.name)).toEqual([
      "Work / Q3",
    ]);
  });

  it("includes hidden members in section lists and deletion counts", () => {
    const { db, project } = setup();
    const section = mustCreateThreadSection(db, "Work");

    const visible = newThread(db, project.id, { sectionId: section.id });

    const hidden = newThread(db, project.id, {
      sectionId: section.id,
      visibility: "hidden",
    });

    expect(
      listThreadsWithPendingInteractionState(db, {
        projectId: project.id,
        sectionId: section.id,
        includeHidden: true,
      })
        .map((thread) => thread.id)
        .sort(),
    ).toEqual([visible.id, hidden.id].sort());

    expect(deleteThreadSection(db, noopNotifier, { id: section.id })).toEqual({
      id: section.id,
      name: "Work",
      updatedThreadCount: 2,
    });
    expect(getThread(db, visible.id)?.sectionId).toBeNull();
    expect(getThread(db, hidden.id)?.sectionId).toBeNull();
  });

  it("removes a section for threads across every project", () => {
    const { db, host, project } = setup();

    const { project: otherProject } = createProject(db, noopNotifier, {
      name: "other-project",
      source: { type: "local_path", hostId: host.id, path: "/tmp/other" },
    });

    const section = mustCreateThreadSection(db, "Work");

    const projectThread = newThread(db, project.id, { sectionId: section.id });

    const otherProjectThread = newThread(db, otherProject.id, {
      sectionId: section.id,
    });

    const result = deleteThreadSection(db, noopNotifier, { id: section.id });

    expect(result).toEqual({
      id: section.id,
      name: "Work",
      updatedThreadCount: 2,
    });
    expect(getThread(db, projectThread.id)?.sectionId).toBeNull();
    expect(getThread(db, otherProjectThread.id)?.sectionId).toBeNull();
    expect(listThreadSections(db)).toEqual([]);
  });

  it("notifies when a thread parent changes", () => {
    const { db, project } = setup();

    const spy: DbNotifier = {
      notifyThread: vi.fn(),
      notifyEnvironment: vi.fn(),
      notifyHost: vi.fn(),
      notifyProject: vi.fn(),
      notifySystem: vi.fn(),
    };

    const parentThread = newThread(db, project.id);

    const childThread = newThread(db, project.id);

    updateThread(db, spy, childThread.id, {
      parentThreadId: parentThread.id,
    });

    expect(spy.notifyThread).toHaveBeenCalledWith(
      childThread.id,
      ["parent-changed"],
      { kind: "resource", resourceKind: "thread", resourceId: childThread.id },
      { projectId: project.id },
    );
  });

  it("notifies when a thread environment changes", () => {
    const { db, host, project } = setup();

    const spy: DbNotifier = {
      notifyThread: vi.fn(),
      notifyEnvironment: vi.fn(),
      notifyHost: vi.fn(),
      notifyProject: vi.fn(),
      notifySystem: vi.fn(),
    };

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/test-workspace",
      status: "ready",
    });

    const thread = newThread(db, project.id);

    updateThread(db, spy, thread.id, {
      environmentId: environment.id,
    });

    expect(spy.notifyThread).toHaveBeenCalledWith(
      thread.id,
      ["environment-changed"],
      { kind: "resource", resourceKind: "thread", resourceId: thread.id },
      { projectId: project.id },
    );
  });

  it("preserves read state when renaming a read thread", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const thread = newThread(db, project.id);

      updateThread(db, noopNotifier, thread.id, {
        lastReadAt: thread.latestAttentionAt,
      });

      vi.setSystemTime(2_000);

      const updated = updateThread(db, noopNotifier, thread.id, {
        title: "New title",
      });

      expect(updated?.title).toBe("New title");
      expect(updated?.updatedAt).toBe(2_000);
      expect(updated?.lastReadAt).toBe(1_000);
      expect(updated?.latestAttentionAt).toBe(1_000);
    });
  });

  it("keeps unread threads unread when renaming", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const thread = newThread(db, project.id);

      updateThread(db, noopNotifier, thread.id, {
        lastReadAt: null,
      });

      vi.setSystemTime(2_000);

      const updated = updateThread(db, noopNotifier, thread.id, {
        title: "New title",
      });

      expect(updated?.updatedAt).toBe(2_000);
      expect(updated?.lastReadAt).toBeNull();
      expect(updated?.latestAttentionAt).toBe(1_000);
    });
  });

  it("deletes a thread", () => {
    const { db, project } = setup();

    const thread = newThread(db, project.id);

    expect(deleteThread(db, noopNotifier, thread.id)).toBe(true);
    expect(getThread(db, thread.id)).toBeNull();
    expect(deleteThread(db, noopNotifier, thread.id)).toBe(false);
  });

  it("marks a thread deleted and hides it from public list queries", () => {
    const { db, project } = setup();

    const thread = newThread(db, project.id);

    const deleted = markThreadDeleted(db, noopNotifier, {
      threadId: thread.id,
    });

    expect(deleted?.deletedAt).toBeTypeOf("number");
    expect(getThread(db, thread.id)?.deletedAt).toBeTypeOf("number");
    expect(
      listThreadsWithPendingInteractionState(db, { projectId: project.id }),
    ).toHaveLength(0);
  });

  it("unarchives a thread", () => {
    const { db, project } = setup();

    const thread = newThread(db, project.id);

    archiveThread(db, noopNotifier, thread.id);

    const unarchived = unarchiveThread(db, noopNotifier, thread.id);
    expect(unarchived?.archivedAt).toBeNull();
    expect(unarchived?.latestAttentionAt).toBe(thread.latestAttentionAt);
  });

  it("counts only non-archived, non-deleted threads as live", () => {
    const { db, project, host } = setup();

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/thread-live-count",
      status: "ready",
    });

    const liveThread = newThread(db, project.id, {
      environmentId: environment.id,
      status: "idle",
    });

    const archivedThread = newThread(db, project.id, {
      environmentId: environment.id,
      status: "idle",
    });

    const deletedThread = newThread(db, project.id, {
      environmentId: environment.id,
      status: "idle",
    });

    archiveThread(db, noopNotifier, archivedThread.id);
    markThreadDeleted(db, noopNotifier, { threadId: deletedThread.id });

    expect(
      countLiveThreadsInEnvironment(db, { environmentId: environment.id }),
    ).toBe(1);
    expect(
      countLiveThreadsInEnvironment(db, {
        environmentId: environment.id,
        excludeThreadId: liveThread.id,
      }),
    ).toBe(0);
  });

  it("lists canonical thread environments for a host", () => {
    const { db, project, host } = setup();

    const otherHost = upsertHost(db, noopNotifier, {
      name: "other-host",
    });

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/thread-host-match",
      status: "ready",
    });

    const otherEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: otherHost.id,
      path: "/tmp/thread-host-other",
      status: "ready",
    });

    const matchingThread = newThread(db, project.id, {
      environmentId: environment.id,
    });

    const otherThread = newThread(db, project.id, {
      environmentId: otherEnvironment.id,
    });

    expect(
      listThreadEnvironmentAssignmentsOnHost(db, {
        hostId: host.id,
        threadIds: [matchingThread.id, otherThread.id],
      }),
    ).toEqual([
      {
        threadId: matchingThread.id,
        environmentId: environment.id,
      },
    ]);
  });

  it("lists host thread ids only for environments on that host", () => {
    const { db, project, host } = setup();

    const otherHost = upsertHost(db, noopNotifier, {
      name: "other-host",
    });

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/thread-host-match",
      status: "ready",
    });

    const otherEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: otherHost.id,
      path: "/tmp/thread-host-other",
      status: "ready",
    });

    const activeThread = newThread(db, project.id, {
      environmentId: environment.id,
    });

    const stoppingThread = newThread(db, project.id, {
      environmentId: environment.id,
    });

    newThread(db, project.id, { environmentId: otherEnvironment.id });
    requireThreadLifecycleEventApplied(
      applyThreadLifecycleEvent(db, noopNotifier, {
        event: { type: "stop.requested" },
        threadId: stoppingThread.id,
      }),
    );
    expect(getThread(db, stoppingThread.id)?.status).toBe("stopping");

    expect(listRuntimeHostThreadIds(db, { hostId: host.id })).toEqual(
      [activeThread.id, stoppingThread.id].sort(),
    );
  });

  it("lists a host's live and active or stopping threads, excluding archived idle, deleted, and other-host threads", () => {
    const { db, project, host } = setup();
    const otherHost = upsertHost(db, noopNotifier, { name: "other-host" });

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/thread-storage-targets",
      status: "ready",
    });

    const destroyedEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/destroyed-thread-storage-targets",
      status: "destroyed",
    });

    const otherEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: otherHost.id,
      path: "/tmp/other-thread-storage-targets",
      status: "ready",
    });

    const createHostThread = (
      environmentId: string,
      status: "idle" | "active" | "stopping" | "error",
      state: "live" | "archived" | "deleted",
    ) => {
      const thread = newThread(db, project.id, { environmentId });
      db.update(threads).set({ status }).where(eq(threads.id, thread.id)).run();

      if (state === "archived") archiveThread(db, noopNotifier, thread.id);

      if (state === "deleted") {
        markThreadDeleted(db, noopNotifier, { threadId: thread.id });
      }

      return thread.id;
    };

    const liveIdle = createHostThread(environment.id, "idle", "live");
    const liveActive = createHostThread(environment.id, "active", "live");

    const liveOnDestroyedEnvironment = createHostThread(
      destroyedEnvironment.id,
      "idle",
      "live",
    );

    const archivedActive = createHostThread(
      environment.id,
      "active",
      "archived",
    );

    const archivedStopping = createHostThread(
      environment.id,
      "stopping",
      "archived",
    );

    createHostThread(environment.id, "idle", "archived");
    createHostThread(environment.id, "error", "archived");
    createHostThread(environment.id, "active", "deleted");
    createHostThread(otherEnvironment.id, "active", "live");

    expect(listRuntimeHostThreadIds(db, { hostId: host.id })).toEqual(
      [
        liveIdle,
        liveActive,
        liveOnDestroyedEnvironment,
        archivedActive,
        archivedStopping,
      ].sort(),
    );
  });
});

describe("thread lifecycle transitions and read state", () => {
  it("a status transition never makes a read thread unread", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const activeThread = newThread(db, project.id, { status: "active" });

      updateThread(db, noopNotifier, activeThread.id, {
        lastReadAt: activeThread.latestAttentionAt,
      });

      vi.setSystemTime(2_000);

      const idleThread = requireThreadLifecycleEventApplied(
        applyThreadLifecycleEvent(db, noopNotifier, {
          event: { type: "run.succeeded" },
          threadId: activeThread.id,
        }),
      );

      expect(idleThread.status).toBe("idle");
      expect(idleThread.updatedAt).toBe(2_000);
      expect(idleThread.latestAttentionAt).toBe(1_000);
      expect(idleThread.lastReadAt).toBe(1_000);

      updateThread(db, noopNotifier, activeThread.id, {
        lastReadAt: idleThread.latestAttentionAt,
      });
      vi.setSystemTime(3_000);

      const activeAgainThread = requireThreadLifecycleEventApplied(
        applyThreadLifecycleEvent(db, noopNotifier, {
          event: { type: "run.started" },
          threadId: activeThread.id,
        }),
      );

      expect(activeAgainThread.status).toBe("active");
      expect(activeAgainThread.updatedAt).toBe(3_000);
      expect(activeAgainThread.latestAttentionAt).toBe(1_000);
      expect(activeAgainThread.lastReadAt).toBe(1_000);
    });
  });

  it("preserves read state for non-attention error transitions", () => {
    withFakeTimers(() => {
      vi.setSystemTime(1_000);
      const { db, project } = setup();

      const stoppingThread = newThread(db, project.id, { status: "stopping" });

      updateThread(db, noopNotifier, stoppingThread.id, {
        lastReadAt: stoppingThread.latestAttentionAt,
      });

      vi.setSystemTime(2_000);

      const erroredThread = requireThreadLifecycleEventApplied(
        applyThreadLifecycleEvent(db, noopNotifier, {
          event: { type: "run.failed" },
          threadId: stoppingThread.id,
        }),
      );

      expect(erroredThread.status).toBe("error");
      expect(erroredThread.updatedAt).toBe(2_000);
      expect(erroredThread.latestAttentionAt).toBe(1_000);
      expect(erroredThread.lastReadAt).toBe(1_000);
    });
  });
});

describe("thread originKind", () => {
  it("persists and filters by originKind", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const fork = newThread(db, project.id, {
      parentThreadId: parent.id,
      originKind: "fork",
    });

    expect(getThread(db, fork.id)).toMatchObject({
      originKind: "fork",
    });

    const forks = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      originKind: "fork",
    });

    expect(forks.map((thread) => thread.id)).toEqual([fork.id]);

    const all = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
    });

    expect(all.map((thread) => thread.id).sort()).toEqual(
      [parent.id, fork.id].sort(),
    );
  });

  it("filters listings by originPluginId", () => {
    const { db, project } = setup();

    const parent = newThread(db, project.id);

    const ownFork = newThread(db, project.id, {
      parentThreadId: parent.id,
      originKind: "fork",
      originPluginId: "side-chat",
    });

    newThread(db, project.id, {
      parentThreadId: parent.id,
      originKind: "fork",
      originPluginId: "some-other-plugin",
    });

    const own = listThreadsWithPendingInteractionState(db, {
      projectId: project.id,
      originKind: "fork",
      originPluginId: "side-chat",
    });

    expect(own.map((thread) => thread.id)).toEqual([ownFork.id]);
  });
});
