import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import type { z } from "zod";
import {
  TASK_STATUSES,
  tasksRpcContract,
  type TasksRpcContract,
} from "../shared/contract.js";
import type { Task, TaskPriority, TaskStatus } from "../shared/contract.js";
import { errorMessage } from "../shared/errors.js";
import { TASKS_PAGE_MAX_LIMIT, type TaskSort } from "../shared/pagination.js";
import type { MentionItem } from "../editor/extensions.js";
import {
  claimQuerySnapshotRevision,
  readQuerySnapshot,
  writeQuerySnapshot,
} from "./query-snapshot.js";
import { useTasksRefresh } from "./refresh.js";

export function useTasksRpc() {
  return useRpc<TasksRpcContract>();
}

export type TasksRpc = ReturnType<typeof useTasksRpc>;

interface TaskListQuery {
  projectId?: string;
  statuses?: TaskStatus[];
  priorities?: TaskPriority[];
  labelIds?: string[];
  activeOnly?: boolean;
  parentTaskId?: string | null;
  search?: string;
  sort?: TaskSort;
}

export async function listAllTasks(
  rpc: TasksRpc,
  input: TaskListQuery = {},
): Promise<Task[]> {
  const tasks: Task[] = [];
  let cursor: string | undefined;

  do {
    const page = await rpc.call("listTasks", {
      ...input,
      limit: TASKS_PAGE_MAX_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });

    tasks.push(...page.tasks);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);

  return tasks;
}

export const OPEN_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => status !== "done" && status !== "canceled",
);

const CLOSED_TASK_STATUSES: readonly TaskStatus[] = ["done", "canceled"];

export async function listTasksOpenFirst(
  rpc: TasksRpc,
  input: Omit<TaskListQuery, "statuses">,
  publish: (open: Task[]) => void,
): Promise<Task[]> {
  const openRequest = listAllTasks(rpc, {
    ...input,
    statuses: [...OPEN_TASK_STATUSES],
  }).then((open) => {
    publish(open);

    return open;
  });

  const closedRequest = listAllTasks(rpc, {
    ...input,
    statuses: [...CLOSED_TASK_STATUSES],
  });

  const [open, closed] = await Promise.all([openRequest, closedRequest]);
  const byId = new Map<string, Task>();

  for (const task of open) byId.set(task.id, task);

  for (const task of closed) byId.set(task.id, task);

  return [...byId.values()];
}

export async function patchTasks(
  rpc: TasksRpc,
  current: readonly Task[],
  taskIds: readonly string[],
  belongs: (task: Task) => boolean,
): Promise<Task[]> {
  if (taskIds.length === 0) return [...current];

  const fetched = await Promise.all(
    taskIds.map(async (taskId) => {
      const { task } = await rpc.call("getTask", { taskId });

      return [taskId, task] as const;
    }),
  );

  const updates = new Map(fetched);
  const next: Task[] = [];

  for (const task of current) {
    if (!updates.has(task.id)) {
      next.push(task);
      continue;
    }

    const updated = updates.get(task.id) ?? null;
    updates.delete(task.id);

    if (updated !== null && belongs(updated)) next.push(updated);
  }

  for (const task of updates.values()) {
    if (task !== null && belongs(task)) next.push(task);
  }

  return next;
}

const INVALIDATION_CHANNELS = [
  "tasks:changed",
  "projects:changed",
  "comments:changed",
  "threads:changed",
  "work:changed",
] as const;

type InvalidationChannel = (typeof INVALIDATION_CHANNELS)[number];

export interface TaskSignal {
  channel: InvalidationChannel;
  taskId: string | null;
}

const SIGNAL_BATCH_MS = 50;

function signalTaskId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const taskId: unknown = Reflect.get(payload, "taskId");

  return typeof taskId === "string" ? taskId : null;
}

export function signalTaskIds(
  signals: readonly TaskSignal[],
  channel: InvalidationChannel,
): string[] {
  const ids = new Set<string>();

  for (const signal of signals) {
    if (signal.channel === channel && signal.taskId !== null) {
      ids.add(signal.taskId);
    }
  }

  return [...ids];
}

function useSignalBatches(
  channels: readonly InvalidationChannel[],
  relevantTaskIds: readonly string[] | undefined,
  onBatch: (signals: TaskSignal[]) => void,
): void {
  const ref = useRef({ channels, relevantTaskIds, onBatch });
  ref.current = { channels, relevantTaskIds, onBatch };
  const pending = useRef(new Map<string, TaskSignal>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;

    if (document.visibilityState === "hidden") return;
    const batch = [...pending.current.values()];
    pending.current = new Map();

    if (batch.length > 0) ref.current.onBatch(batch);
  }, []);

  useEffect(() => {
    document.addEventListener("visibilitychange", flush);

    return () => {
      document.removeEventListener("visibilitychange", flush);

      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      pending.current = new Map();
    };
  }, [flush]);

  const push = useCallback(
    (channel: InvalidationChannel, payload: unknown) => {
      if (!ref.current.channels.includes(channel)) return;
      const taskId = signalTaskId(payload);
      const relevant = ref.current.relevantTaskIds;

      if (
        relevant !== undefined &&
        taskId !== null &&
        !relevant.includes(taskId)
      ) {
        return;
      }

      pending.current.set(`${channel}\n${taskId ?? ""}`, { channel, taskId });

      if (timer.current !== null) return;
      timer.current = setTimeout(flush, SIGNAL_BATCH_MS);
    },
    [flush],
  );

  useRealtime("tasks:changed", (payload) => push("tasks:changed", payload));
  useRealtime("projects:changed", (payload) =>
    push("projects:changed", payload),
  );
  useRealtime("comments:changed", (payload) =>
    push("comments:changed", payload),
  );
  useRealtime("threads:changed", (payload) => push("threads:changed", payload));
  useRealtime("work:changed", (payload) => push("work:changed", payload));
}

export interface TasksQuery<T> {
  data: T | undefined;
  error: string | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
  mutate: (updater: (current: T | undefined) => T | undefined) => void;
  beginMutation: () => number;
  endMutation: () => void;
  currentMutationGen: () => number;
}

interface TasksQuerySnapshot<T> {
  name: string;
  schema: z.ZodType<T>;
}

type ApplySignals<T> = (
  rpc: TasksRpc,
  current: T,
  signals: readonly TaskSignal[],
) => Promise<T | null>;

export function useTasksQuery<T>(
  fetcher: (rpc: TasksRpc, publish: (partial: T) => void) => Promise<T>,
  channels: readonly InvalidationChannel[],
  deps: readonly unknown[] = [],
  options: {
    snapshot?: TasksQuerySnapshot<T>;
    applySignals?: ApplySignals<T>;
    relevantTaskIds?: readonly string[];
    enabled?: boolean;
  } = {},
): TasksQuery<T> {
  const rpc = useTasksRpc();
  const enabled = options.enabled !== false;

  const { generation, beginGenerationWork, endGenerationWork } =
    useTasksRefresh();

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const snapshotRef = useRef(options.snapshot);
  snapshotRef.current = options.snapshot;
  const applySignalsRef = useRef(options.applySignals);
  applySignalsRef.current = options.applySignals;

  const [state, setState] = useState<{
    data: T | undefined;
    error: string | null;
    isLoading: boolean;
  }>(() => ({
    data:
      options.snapshot === undefined
        ? undefined
        : readQuerySnapshot(options.snapshot.name, options.snapshot.schema),
    error: null,
    isLoading: true,
  }));

  const seqRef = useRef(0);
  const dataRef = useRef(state.data);
  const inFlightRef = useRef(0);
  const latestFetchRef = useRef<Promise<void>>(Promise.resolve());
  const refetchQueuedRef = useRef(false);
  const mutationGenRef = useRef(0);
  const inFlightMutationsRef = useRef(0);
  const refetchAfterMutationRef = useRef(false);
  const mountedRef = useRef(true);
  const refreshRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const patchChainRef = useRef<Promise<void>>(Promise.resolve());
  const previousGenerationRef = useRef(generation);
  const depsKey = JSON.stringify(deps);
  const dataDepsKeyRef = useRef(depsKey);
  const dataRpcRef = useRef(rpc);

  const refresh = useCallback(() => {
    if (!enabled) return Promise.resolve();
    const seq = ++seqRef.current;
    const startedGen = mutationGenRef.current;
    const snapshot = snapshotRef.current;

    const snapshotRevision =
      snapshot === undefined ? 0 : claimQuerySnapshotRevision(snapshot.name);

    const publish = (partial: T) => {
      if (
        seq !== seqRef.current ||
        inFlightMutationsRef.current > 0 ||
        mutationGenRef.current !== startedGen
      ) {
        return;
      }

      dataDepsKeyRef.current = depsKey;
      dataRpcRef.current = rpc;
      dataRef.current = partial;
      setState({ data: partial, error: null, isLoading: true });
    };

    inFlightRef.current += 1;

    const fetching = fetcherRef
      .current(rpc, publish)
      .then(
        (data) => {
          if (
            inFlightMutationsRef.current > 0 ||
            mutationGenRef.current !== startedGen
          ) {
            refetchAfterMutationRef.current = true;

            return;
          }

          if (snapshot !== undefined) {
            writeQuerySnapshot(snapshot.name, data, snapshotRevision);
          }

          if (seq !== seqRef.current) return;
          dataDepsKeyRef.current = depsKey;
          dataRpcRef.current = rpc;
          dataRef.current = data;
          setState({ data, error: null, isLoading: false });
        },
        (error: unknown) => {
          if (seq !== seqRef.current) return;

          const keepsData =
            dataDepsKeyRef.current === depsKey && dataRpcRef.current === rpc;

          dataDepsKeyRef.current = depsKey;
          dataRpcRef.current = rpc;

          if (!keepsData) dataRef.current = undefined;
          setState((current) => ({
            data: keepsData ? current.data : undefined,
            error: errorMessage(error),
            isLoading: false,
          }));
        },
      )
      .finally(() => {
        inFlightRef.current -= 1;

        if (inFlightRef.current > 0 || !refetchQueuedRef.current) return;
        refetchQueuedRef.current = false;

        if (mountedRef.current) void refreshRef.current();
      });

    latestFetchRef.current = fetching;

    return fetching;
  }, [rpc, depsKey, enabled]);

  const mutate = useCallback(
    (updater: (current: T | undefined) => T | undefined) => {
      setState((current) => {
        const next = updater(current.data);

        if (next === current.data) return current;
        dataDepsKeyRef.current = depsKey;
        dataRpcRef.current = rpc;
        dataRef.current = next;

        if (snapshotRef.current !== undefined && next !== undefined) {
          const revision = claimQuerySnapshotRevision(snapshotRef.current.name);

          writeQuerySnapshot(snapshotRef.current.name, next, revision);
        }

        return {
          ...current,
          data: next,
          error: null,
          isLoading: next === undefined ? current.isLoading : false,
        };
      });
    },
    [depsKey, rpc],
  );

  const beginMutation = useCallback(() => {
    inFlightMutationsRef.current += 1;

    return (mutationGenRef.current += 1);
  }, []);

  const endMutation = useCallback(() => {
    inFlightMutationsRef.current = Math.max(
      0,
      inFlightMutationsRef.current - 1,
    );

    if (
      inFlightMutationsRef.current === 0 &&
      (refetchAfterMutationRef.current || inFlightRef.current > 0) &&
      mountedRef.current
    ) {
      refetchAfterMutationRef.current = false;
      void refreshRef.current();
    }
  }, []);

  const currentMutationGen = useCallback(() => mutationGenRef.current, []);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled) {
      ++seqRef.current;
      previousGenerationRef.current = generation;

      return;
    }

    const generationBumped = previousGenerationRef.current !== generation;
    previousGenerationRef.current = generation;
    setState((current) => ({ ...current, isLoading: true }));

    if (generationBumped) beginGenerationWork();
    let settled = false;

    const finish = () => {
      if (!generationBumped || settled) return;
      settled = true;
      endGenerationWork();
    };

    void refresh().finally(finish);

    return () => {
      finish();
    };
  }, [refresh, enabled, generation, beginGenerationWork, endGenerationWork]);

  const onSignals = useCallback(
    (signals: TaskSignal[]) => {
      if (!enabled) return;
      const apply = applySignalsRef.current;

      if (inFlightMutationsRef.current > 0) {
        refetchAfterMutationRef.current = true;

        return;
      }

      if (
        apply === undefined ||
        signals.some((signal) => signal.taskId === null)
      ) {
        if (inFlightRef.current > 0) {
          refetchQueuedRef.current = true;
        } else {
          void refresh();
        }

        return;
      }

      const seq = seqRef.current;
      const startedGen = mutationGenRef.current;
      const fetchInFlight = latestFetchRef.current;
      patchChainRef.current = patchChainRef.current.then(async () => {
        await fetchInFlight.catch(() => undefined);
        const current = dataRef.current;

        if (
          seq !== seqRef.current ||
          inFlightMutationsRef.current > 0 ||
          mutationGenRef.current !== startedGen ||
          current === undefined
        ) {
          return;
        }

        let next: T | null;

        try {
          next = await apply(rpc, current, signals);
        } catch {
          next = null;
        }

        if (
          seq !== seqRef.current ||
          inFlightMutationsRef.current > 0 ||
          mutationGenRef.current !== startedGen
        ) {
          return;
        }

        if (next === null) {
          void refresh();

          return;
        }

        if (next === current) return;
        dataRef.current = next;
        setState((previous) => ({ ...previous, data: next }));
      });
    },
    [refresh, rpc, enabled],
  );

  useSignalBatches(enabled ? channels : [], options.relevantTaskIds, onSignals);

  return {
    ...(enabled
      ? dataDepsKeyRef.current === depsKey && dataRpcRef.current === rpc
        ? state
        : { data: undefined, error: null, isLoading: true }
      : { data: undefined, error: null, isLoading: false }),
    refresh,
    mutate,
    beginMutation,
    endMutation,
    currentMutationGen,
  };
}

const foldersSnapshot = {
  name: "folders",
  schema: tasksRpcContract.listFolders.output.shape.folders,
};

export function useFolders() {
  return useTasksQuery(
    async (rpc) => (await rpc.call("listFolders")).folders,
    ["projects:changed"],
    [],
    { snapshot: foldersSnapshot },
  );
}

const projectsSnapshot = {
  name: "projects",
  schema: tasksRpcContract.listProjects.output.shape.projects,
};

export function useProjects() {
  return useTasksQuery(
    async (rpc) =>
      (await rpc.call("listProjects", {}, { pageLoad: true })).projects,
    ["projects:changed"],
    [],
    { snapshot: projectsSnapshot },
  );
}

export function useProjectMilestones(projectId: string | null) {
  return useTasksQuery(
    async (rpc) =>
      projectId === null
        ? []
        : (await rpc.call("listMilestones", { projectId })).milestones,
    ["projects:changed"],
    [projectId],
    { enabled: projectId !== null },
  );
}

export function usePresets(options: { enabled?: boolean } = {}) {
  return useTasksQuery(
    async (rpc) => (await rpc.call("listPresets")).presets,
    ["projects:changed"],
    [],
    options,
  );
}

export function useWorkSession() {
  return useTasksQuery(
    async (rpc) => rpc.call("workSession", undefined, { pageLoad: true }),
    [],
  );
}

const sidebarSummarySnapshot = {
  name: "sidebar-summary",
  schema: tasksRpcContract.sidebarSummary.output.shape.projects,
};

export function useSidebarSummary() {
  return useTasksQuery(
    async (rpc) => (await rpc.call("sidebarSummary")).projects,
    ["tasks:changed", "projects:changed", "threads:changed"],
    [],
    { snapshot: sidebarSummarySnapshot },
  );
}

export function useMentionItems() {
  const rpc = useTasksRpc();

  const canSearchThreads =
    useWorkSession().data?.capabilities.manageProjects === true;

  return useCallback(
    async (query: string): Promise<MentionItem[]> => {
      const trimmed = query.trim();

      const [taskResult, threadResult] = await Promise.all([
        rpc.call("listTasks", {
          ...(trimmed ? { search: trimmed } : {}),
          limit: 8,
        }),
        canSearchThreads
          ? rpc
              .call("searchThreads", { query: trimmed, limit: 5 })
              .catch(() => ({ threads: [] }))
          : Promise.resolve({ threads: [] }),
      ]);

      return [
        ...taskResult.tasks.slice(0, 8).map((task) => ({
          type: "task" as const,
          id: task.id,
          key: task.key,
          title: task.title,
        })),
        ...threadResult.threads.map((thread) => ({
          type: "thread" as const,
          id: thread.id,
          title: thread.title,
        })),
      ];
    },
    [rpc, canSearchThreads],
  );
}

export function useActiveTasks() {
  return useTasksQuery(
    async (rpc) => listAllTasks(rpc, { activeOnly: true }),
    ["tasks:changed", "threads:changed"],
  );
}
