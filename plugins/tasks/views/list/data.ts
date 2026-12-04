import { useCallback, useMemo } from "react";
import {
  listAllTasks,
  listTasksOpenFirst,
  patchTasks,
  signalTaskIds,
  useTasksQuery,
  type TaskSignal,
  type TasksRpc,
} from "../../shell/data.js";
import type { Label, Task, TaskThread } from "../../shared/contract.js";
import { isActiveThread } from "../detail/meta.js";

const NO_TASKS: readonly Task[] = [];

function mergeById(...lists: readonly (readonly Task[] | undefined)[]) {
  const byId = new Map<string, Task>();

  for (const list of lists) {
    for (const task of list ?? []) byId.set(task.id, task);
  }

  return [...byId.values()];
}

export function useListTasks(projectId: string | null, activeOnly: boolean) {
  const scope = projectId === null ? {} : { projectId };

  const tasksQuery = useTasksQuery<Task[]>(
    async (rpc, publish) => listTasksOpenFirst(rpc, scope, publish),
    ["tasks:changed"],
    [projectId],
    {
      applySignals: (rpc, current, signals) =>
        patchTasks(
          rpc,
          current,
          signalTaskIds(signals, "tasks:changed"),
          (task) => projectId === null || task.projectId === projectId,
        ),
    },
  );

  const activeQuery = useTasksQuery<Task[]>(
    async (rpc) =>
      activeOnly ? listAllTasks(rpc, { ...scope, activeOnly: true }) : [],
    activeOnly ? ["tasks:changed", "threads:changed"] : [],
    [projectId, activeOnly],
  );

  const activeTasks = activeOnly ? activeQuery.data : NO_TASKS;

  const data = useMemo(
    () =>
      tasksQuery.data === undefined || activeTasks === undefined
        ? undefined
        : activeOnly
          ? mergeById(activeTasks, tasksQuery.data)
          : tasksQuery.data,
    [tasksQuery.data, activeTasks, activeOnly],
  );

  const activeIds = useMemo(
    (): ReadonlySet<string> | null =>
      activeOnly ? new Set((activeTasks ?? []).map((task) => task.id)) : null,
    [activeOnly, activeTasks],
  );

  const { refresh: refreshAll } = tasksQuery;
  const { refresh: refreshActive } = activeQuery;

  const refresh = useCallback(() => {
    refreshAll();

    if (activeOnly) refreshActive();
  }, [refreshAll, refreshActive, activeOnly]);

  return {
    data,
    activeIds,
    error: tasksQuery.error ?? (activeOnly ? activeQuery.error : null),
    isLoading: tasksQuery.isLoading || (activeOnly && activeQuery.isLoading),
    refresh,
    mutate: tasksQuery.mutate,
    beginMutation: tasksQuery.beginMutation,
    endMutation: tasksQuery.endMutation,
    currentMutationGen: tasksQuery.currentMutationGen,
  };
}

export function useLabels(projectIds: readonly string[]) {
  return useTasksQuery<Label[]>(
    async (rpc) => {
      const results = await Promise.all(
        projectIds.map((projectId) => rpc.call("listLabels", { projectId })),
      );

      return results.flatMap((result) => result.labels);
    },
    ["projects:changed"],
    [projectIds.join()],
  );
}

export interface TaskRowMeta {
  activeThreads: TaskThread[];
}

async function activeThreadsFor(
  rpc: TasksRpc,
  taskId: string,
): Promise<TaskThread[]> {
  const { taskThreads } = await rpc.call("listTaskThreads", { taskId });

  return taskThreads.filter(isActiveThread);
}

async function patchListMeta(
  rpc: TasksRpc,
  current: ReadonlyMap<string, TaskRowMeta>,
  signals: readonly TaskSignal[],
): Promise<Map<string, TaskRowMeta>> {
  const taskIds = new Set([
    ...signalTaskIds(signals, "threads:changed"),
    ...signalTaskIds(signals, "tasks:changed"),
  ]);

  const next = new Map(current);
  await Promise.all(
    [...taskIds].map(async (taskId) => {
      const activeThreads = await activeThreadsFor(rpc, taskId);

      if (activeThreads.length > 0) next.set(taskId, { activeThreads });
      else next.delete(taskId);
    }),
  );

  return next;
}

export function useTaskListMeta(projectId: string | null) {
  return useTasksQuery<Map<string, TaskRowMeta>>(
    async (rpc) => {
      const activeTasks = await listAllTasks(rpc, {
        ...(projectId === null ? {} : { projectId }),
        activeOnly: true,
      });

      const entries = await Promise.all(
        activeTasks.map(
          async (task) =>
            [
              task.id,
              { activeThreads: await activeThreadsFor(rpc, task.id) },
            ] as const,
        ),
      );

      return new Map(
        entries.filter(([, meta]) => meta.activeThreads.length > 0),
      );
    },
    ["threads:changed", "tasks:changed"],
    [projectId],
    { applySignals: patchListMeta },
  );
}
