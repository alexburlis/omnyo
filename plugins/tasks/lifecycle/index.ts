import type { PluginApi } from "@omnyo/plugin-sdk";
import { systemActor, type WorkActor } from "../access";
import { publishCommentsChanged, type TasksApiStore } from "../api";
import type { TaskThread, TaskThreadLiveStatus } from "../db";
import { createSystemComment, publishThreadsChanged } from "../delegate";
import { mapWithConcurrency } from "../shared/concurrency";
import { errorMessage } from "../shared/errors";

const TERMINAL_LIVE_STATUSES = new Set<TaskThreadLiveStatus>(["completed"]);

type SdkThread = Awaited<ReturnType<PluginApi["sdk"]["threads"]["get"]>>;

function liveStatusFromThread(thread: SdkThread): TaskThreadLiveStatus {
  if (thread.status === "error") return "failed";

  if (thread.deletedAt !== null) return "completed";

  switch (thread.status) {
    case "pending":
    case "starting":
      return "starting";
    case "active":
    case "stopping":
      return "working";
    case "idle":
      return "idle";
  }
}

function trackedThreads(store: TasksApiStore): TaskThread[] {
  const tracked: TaskThread[] = [];

  for (const task of store.tasks.listTasks()) {
    for (const thread of store.tasks.listTaskThreads(task.id)) {
      tracked.push(thread);
    }
  }

  return tracked;
}

function statusCommentBody(
  thread: TaskThread,
  liveStatus: Extract<TaskThreadLiveStatus, "completed" | "failed">,
): string {
  const outcome =
    liveStatus === "completed" ? "completed — final message posted" : "failed";

  return `Thread "${thread.title}" ${outcome} · ${thread.threadId}`;
}

function sdkErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }

  return typeof error.code === "string" ? error.code : undefined;
}

function transitionThread(
  api: PluginApi,
  store: TasksApiStore,
  thread: TaskThread,
  liveStatus: TaskThreadLiveStatus,
): void {
  if (
    thread.liveStatus === liveStatus ||
    TERMINAL_LIVE_STATUSES.has(thread.liveStatus)
  ) {
    return;
  }

  store.transaction(() => {
    store.tasks.updateTaskThreadStatus(thread.id, liveStatus);

    if (liveStatus === "completed" || liveStatus === "failed") {
      createSystemComment(store.tasks, {
        taskId: thread.taskId,
        presetName: thread.presetName,
        threadId: thread.threadId,
        body: statusCommentBody(thread, liveStatus),
      });
    }
  });

  publishThreadsChanged(api, thread.taskId);
  publishCommentsChanged(api, thread.taskId);
}

type ReconcileWork = (
  taskId: string,
  cause: string,
  actor: WorkActor,
) => boolean;

function transitionTrackedThread(
  api: PluginApi,
  store: TasksApiStore,
  eventThread: SdkThread,
  liveStatus: TaskThreadLiveStatus,
  reconcile?: ReconcileWork,
): void {
  const at = new Date().toISOString();

  for (const thread of store.tasks.listTaskThreadsByThreadId(eventThread.id)) {
    store.tasks.updateTaskThreadEvidence(thread.id, {
      ownerUserId:
        thread.ownerUserId === null
          ? api.experimental_team?.getThreadOwnerUserId(eventThread.id)
          : undefined,
      providerId: eventThread.providerId,
      title: eventThread.title ?? undefined,
      statusReportedAt: at,
    });
    transitionThread(api, store, thread, liveStatus);

    if (liveStatus === "working")
      reconcile?.(thread.taskId, "chat running", systemActor());
  }
}

async function reconcileTrackedThread(
  api: PluginApi,
  store: TasksApiStore,
  trackedThread: TaskThread,
): Promise<void> {
  const ownerUserId = api.experimental_team
    ? api.experimental_team.getThreadOwnerUserId(trackedThread.threadId)
    : trackedThread.ownerUserId;

  if (ownerUserId === null) {
    transitionThread(api, store, trackedThread, "completed");

    return;
  }

  if (ownerUserId !== "local-owner") return;

  try {
    const thread = await api.sdk.threads.get({
      threadId: trackedThread.threadId,
    });

    transitionThread(api, store, trackedThread, liveStatusFromThread(thread));
  } catch (error) {
    if (sdkErrorCode(error) === "thread_not_found") {
      transitionThread(api, store, trackedThread, "completed");

      return;
    }

    api.log.warn(
      `Could not reconcile task thread ${trackedThread.threadId}: ${errorMessage(
        error,
      )}`,
    );
  }
}

async function reconcileTrackedThreads(
  api: PluginApi,
  store: TasksApiStore,
): Promise<void> {
  const team = api.experimental_team;

  if (team) {
    const missing = store.database
      .prepare<[], { id: string }>(`
      SELECT DISTINCT t.thread_id AS id FROM task_threads t
      WHERE t.live_status <> 'completed'
      AND NOT EXISTS (SELECT 1 FROM task_bot_attempts a WHERE a.thread_id=t.thread_id)
      AND NOT work_thread_visible(t.thread_id)`)
      .all()
      .filter(({ id }) => team.getThreadOwnerUserId(id) === null)
      .map(({ id }) => id);

    if (missing.length) {
      store.database
        .prepare(`UPDATE task_threads SET live_status='completed', updated_at=?
        WHERE live_status <> 'completed' AND thread_id IN (SELECT value FROM json_each(?))`)
        .run(new Date().toISOString(), JSON.stringify(missing));
    }
  }

  const nonTerminalThreads = trackedThreads(store).filter(
    (thread) => !TERMINAL_LIVE_STATUSES.has(thread.liveStatus),
  );

  await mapWithConcurrency(nonTerminalThreads, 4, (thread) =>
    reconcileTrackedThread(api, store, thread),
  );
}

export async function registerLifecycle(
  api: PluginApi,
  store: TasksApiStore,
  reconcile?: ReconcileWork,
): Promise<void> {
  api.events.on("thread.created", ({ thread }) => {
    transitionTrackedThread(
      api,
      store,
      thread,
      liveStatusFromThread(thread),
      reconcile,
    );
  });
  api.events.on("thread.active", ({ thread }) => {
    transitionTrackedThread(api, store, thread, "working", reconcile);
  });
  api.events.on("thread.idle", ({ thread }) => {
    transitionTrackedThread(api, store, thread, "idle");
  });
  api.events.on("thread.failed", ({ thread }) => {
    transitionTrackedThread(api, store, thread, "failed");
  });
  api.events.on("thread.deleted", ({ thread }) => {
    transitionTrackedThread(api, store, thread, "completed");
  });

  await reconcileTrackedThreads(api, store);
}
