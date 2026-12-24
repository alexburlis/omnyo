import type {
  ThreadEvent,
  ThreadEventBackgroundTaskItem,
  ThreadEventDelegationItem,
} from "@omnyo/domain";
import {
  backgroundTaskItemStatus,
  requireThreadEventScopeTurnId,
  threadScope,
} from "@omnyo/domain";

export interface RuntimeOpenBackgroundWork {
  itemIds: string[];
  threadId: string;
}

export type RuntimeStoppedBackgroundTaskEvent = Extract<
  ThreadEvent,
  { type: "item/backgroundTask/completed" }
>;

export const DEFAULT_STALE_BACKGROUND_WORK_MS = 2 * 60 * 60_000;

type OpenTask =
  | {
      kind: "backgroundTask";
      item: ThreadEventBackgroundTaskItem;
      providerThreadId: string;
      openedAtMs: number;
      lastUpdatedAtMs: number;
    }
  | {
      kind: "turnOrDelegation";
      openedAtMs: number;
      lastUpdatedAtMs: number;
    };

export class RuntimeBackgroundWorkState {
  private readonly openTasksByThreadId = new Map<
    string,
    Map<string, OpenTask>
  >();

  constructor(private readonly now: () => number = Date.now) {}

  clear(): void {
    this.openTasksByThreadId.clear();
  }

  pruneStaleWork(
    nowMs = this.now(),
    maxStaleMs = DEFAULT_STALE_BACKGROUND_WORK_MS,
  ): number {
    let pruned = 0;

    for (const [threadId, openTasks] of this.openTasksByThreadId) {
      for (const [taskId, task] of openTasks) {
        if (nowMs - task.lastUpdatedAtMs >= maxStaleMs) {
          openTasks.delete(taskId);
          pruned += 1;
        }
      }

      if (openTasks.size === 0) {
        this.openTasksByThreadId.delete(threadId);
      }
    }

    return pruned;
  }

  clearThread(threadId: string): RuntimeStoppedBackgroundTaskEvent[] {
    const openTasks = this.openTasksByThreadId.get(threadId);
    this.openTasksByThreadId.delete(threadId);

    return [...(openTasks?.values() ?? [])].flatMap((task) =>
      task.kind === "backgroundTask"
        ? [
            {
              type: "item/backgroundTask/completed" as const,
              threadId,
              providerThreadId: task.providerThreadId,
              scope: threadScope(),
              item: {
                ...task.item,
                status: backgroundTaskItemStatus("stopped"),
                taskStatus: "stopped" as const,
              },
            },
          ]
        : [],
    );
  }

  hasOpenWork(): boolean {
    return this.openTasksByThreadId.size > 0;
  }

  listOpenWork(): RuntimeOpenBackgroundWork[] {
    return [...this.openTasksByThreadId].map(([threadId, openTasks]) => ({
      threadId,
      itemIds: [...openTasks.keys()],
    }));
  }

  hasOpenThreadWork(threadId: string): boolean {
    return (this.openTasksByThreadId.get(threadId)?.size ?? 0) > 0;
  }

  observe(event: ThreadEvent): void {
    if (event.type === "turn/started" || event.type === "turn/completed") {
      if (event.type === "turn/started" && !event.parentToolCallId) {
        return;
      }

      const turnId = requireThreadEventScopeTurnId({
        type: event.type,
        scope: event.scope,
      });

      const nowMs = this.now();

      this.setTask({
        openTask:
          event.type === "turn/started"
            ? {
                kind: "turnOrDelegation",
                openedAtMs: nowMs,
                lastUpdatedAtMs: nowMs,
              }
            : null,
        taskId: `turn:${turnId}`,
        threadId: event.threadId,
      });

      return;
    }

    if (event.type === "item/started" || event.type === "item/completed") {
      if (event.item.type === "backgroundTask") {
        this.observeBackgroundTask({
          item: event.item,
          providerThreadId: event.providerThreadId,
          threadId: event.threadId,
        });
      }

      if (event.item.type === "delegation") {
        this.observeDelegation(event, event.item);
      }

      return;
    }

    if (
      event.type === "item/backgroundTask/progress" ||
      event.type === "item/backgroundTask/completed"
    ) {
      this.observeBackgroundTask({
        item: event.item,
        providerThreadId: event.providerThreadId,
        threadId: event.threadId,
      });

      return;
    }

    if (
      event.type === "item/delegation/progress" ||
      event.type === "item/delegation/completed"
    ) {
      this.observeDelegation(event, event.item);
    }
  }

  private observeBackgroundTask(args: {
    item: ThreadEventBackgroundTaskItem;
    providerThreadId: string;
    threadId: string;
  }): void {
    const nowMs = this.now();

    this.setTask({
      openTask:
        args.item.status === "pending"
          ? {
              kind: "backgroundTask",
              item: args.item,
              providerThreadId: args.providerThreadId,
              openedAtMs: nowMs,
              lastUpdatedAtMs: nowMs,
            }
          : null,
      taskId: `task:${args.item.id}`,
      threadId: args.threadId,
    });
  }

  private observeDelegation(
    event: Pick<ThreadEvent, "threadId">,
    item: ThreadEventDelegationItem,
  ): void {
    const nowMs = this.now();

    this.setTask({
      openTask:
        item.status === "pending"
          ? {
              kind: "turnOrDelegation",
              openedAtMs: nowMs,
              lastUpdatedAtMs: nowMs,
            }
          : null,
      taskId: `task:${item.id}`,
      threadId: event.threadId,
    });
  }

  private setTask(args: {
    openTask: OpenTask | null;
    taskId: string;
    threadId: string;
  }): void {
    const openTasks = this.openTasksByThreadId.get(args.threadId);

    if (args.openTask === null) {
      if (!openTasks) {
        return;
      }

      openTasks.delete(args.taskId);

      if (openTasks.size === 0) {
        this.openTasksByThreadId.delete(args.threadId);
      }

      return;
    }

    if (openTasks) {
      const existing = openTasks.get(args.taskId);

      openTasks.set(
        args.taskId,
        existing
          ? { ...args.openTask, openedAtMs: existing.openedAtMs }
          : args.openTask,
      );

      return;
    }

    this.openTasksByThreadId.set(
      args.threadId,
      new Map([[args.taskId, args.openTask]]),
    );
  }
}
