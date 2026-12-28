import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import {
  experimental_useSidebarThreads,
  experimental_useThreadWork,
  useRealtimeConnectionState,
  useSdk,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { useInboxStates, type ServerView } from "./inbox-views";
import { archiveOverview } from "./overview";
import { serverStatus } from "./presentation";

export type Readiness = "loading" | "unavailable" | "absent" | "ready" | "not-ready";

export function archiveReadiness(
  readiness: Readiness,
  work: PluginSidebarThread["experimental_work"],
  view: ServerView | null,
): Readiness {
  if (readiness !== "ready") return readiness;

  if (work && work.primary.label !== "ready-to-archive") return "not-ready";

  if (view && serverStatus(view, work) !== "finished") return "not-ready";

  return "ready";
}

export const READINESS_EVENT = "omnyo-tidy:readiness";

export const READINESS_REQUEST_EVENT = "omnyo-tidy:readiness-request";

export const READINESS_ENDED_EVENT = "omnyo-tidy:readiness-ended";

const readyIdsSchema = z.object({
  threadIds: z.array(z.string()),
  revision: z.number().int(),
  stale: z.boolean().optional(),
});

const missingSourceSchema = z.object({ status: z.literal(404) });

type ReadyIds = z.infer<typeof readyIdsSchema>;

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type ReadinessData =
  | { status: "loading"; ids: ReadonlySet<string>; revision: number }
  | { status: "loaded"; ids: ReadonlySet<string>; revision: number }
  | { status: "unavailable"; ids: ReadonlySet<string>; revision: number }
  | { status: "absent"; ids: ReadonlySet<string>; revision: number };

type RunnerPhase =
  | { kind: "stopped"; generation: number }
  | { kind: "idle"; generation: number }
  | { kind: "fetching"; generation: number; queued: boolean };

const initialData: ReadinessData = { status: "loading", ids: new Set(), revision: -1 };

const unavailableData: ReadinessData = { status: "unavailable", ids: new Set(), revision: -1 };

const absentData: ReadinessData = { status: "absent", ids: new Set(), revision: -1 };

export function createTidyReadiness(target: EventTarget, load: () => Promise<ReadyIds>) {
  let data: ReadinessData = initialData;
  let runner: RunnerPhase = { kind: "stopped", generation: 0 };
  const listeners = new Set<() => void>();
  let heard = 0;

  const emit = (next: ReadinessData) => {
    data = next;

    for (const listener of listeners) listener();
  };

  const accept = (value: ReadyIds) => {
    if (runner.kind === "stopped" || value.revision < data.revision) return;
    emit({
      status: value.stale === true ? "unavailable" : "loaded",
      ids: new Set(value.threadIds),
      revision: value.revision,
    });
  };

  const onReadiness = (event: Event) => {
    const parsed = readyIdsSchema.safeParse(event instanceof CustomEvent ? event.detail : null);

    if (!parsed.success) return;
    heard += 1;
    accept(parsed.data);
  };

  const onEnded = () => {
    switch (runner.kind) {
      case "stopped":
        return;
      case "idle":
      case "fetching":
        runner = { kind: "idle", generation: runner.generation + 1 };
        emit(unavailableData);

        return;
      default:
        assertNever(runner);
    }
  };

  const requestSnapshot = () => {
    const before = heard;
    target.dispatchEvent(new Event(READINESS_REQUEST_EVENT));

    return heard > before;
  };

  const refresh = (): Promise<void> => {
    switch (runner.kind) {
      case "stopped":
        return Promise.resolve();
      case "fetching":
        runner = { kind: "fetching", generation: runner.generation, queued: true };

        return Promise.resolve();
      case "idle": {
        const requested = runner.generation;
        runner = { kind: "fetching", generation: requested, queued: false };

        return Promise.resolve()
          .then(load)
          .then(
            (result) => {
              if (runner.kind === "fetching" && runner.generation === requested)
                accept(readyIdsSchema.parse(result));
            },
            (error) => {
              if (
                runner.kind !== "fetching" ||
                runner.generation !== requested ||
                requestSnapshot()
              )
                return;
              emit(missingSourceSchema.safeParse(error).success ? absentData : unavailableData);
            },
          )
          .finally(() => {
            if (runner.kind !== "fetching" || runner.generation !== requested) return;
            const shouldResync = runner.queued;
            runner = { kind: "idle", generation: runner.generation };

            if (shouldResync) void refresh();
          });
      }

      default:
        assertNever(runner);
    }
  };

  return {
    getSnapshot: () => data,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    resync() {
      if (runner.kind === "stopped") return Promise.resolve();
      requestSnapshot();

      return refresh();
    },
    start() {
      if (runner.kind === "stopped") {
        runner = { kind: "idle", generation: runner.generation + 1 };
        target.addEventListener(READINESS_EVENT, onReadiness);
        target.addEventListener(READINESS_ENDED_EVENT, onEnded);
      }

      return this.resync();
    },
    stop() {
      if (runner.kind === "stopped") return;
      target.removeEventListener(READINESS_EVENT, onReadiness);
      target.removeEventListener(READINESS_ENDED_EVENT, onEnded);
      runner = { kind: "stopped", generation: runner.generation + 1 };
      emit(initialData);
    },
  };
}

type Sdk = ReturnType<typeof useSdk>;

let client: Sdk | null = null;

let consumers = 0;

let shared: ReturnType<typeof createTidyReadiness> | null = null;

function readiness() {
  shared ??= createTidyReadiness(window, () => {
    if (client === null) return Promise.reject(new Error("Glance has no SDK client"));

    return client.plugins.callRpc({
      pluginId: "tidy",
      method: "ready_ids",
      input: null,
      outputSchema: readyIdsSchema,
    });
  });

  return shared;
}

function subscribe(listener: () => void) {
  return readiness().subscribe(listener);
}

function snapshot() {
  return readiness().getSnapshot();
}

function resyncVisible() {
  if (document.visibilityState === "visible") void readiness().resync();
}

export function useReadinessSource() {
  const sdk = useSdk();
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);

  useEffect(() => {
    client = sdk;
    consumers += 1;

    if (consumers === 1) {
      document.addEventListener("visibilitychange", resyncVisible);
      void readiness().start();
    }

    return () => {
      consumers -= 1;

      if (consumers === 0) {
        document.removeEventListener("visibilitychange", resyncVisible);
        readiness().stop();
      }
    };
  }, [sdk]);

  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") void readiness().resync();
    previous.current = connection;
  }, [connection]);
}

export function hasOpenWork(thread: PluginSidebarThread | undefined) {
  return (
    thread !== undefined &&
    (thread.status !== "idle" ||
      thread.runtimeStatus !== "idle" ||
      thread.queuedWork !== "none" ||
      thread.hasPendingInteraction ||
      (thread.experimental_attention !== undefined &&
        thread.experimental_attention.kind !== "none") ||
      Object.values(thread.activity).some((count) => count > 0))
  );
}

function readinessOf(current: ReadinessData, ready: boolean): Readiness {
  if (current.status !== "loaded") return current.status;

  return ready ? "ready" : "not-ready";
}

export function useThreadReadiness(threadId: string) {
  useReadinessSource();
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((entry) => entry.id === threadId);

  const work = experimental_useThreadWork(threadId);
  const serverView = useInboxStates().get(threadId) ?? null;
  const tidy = readinessOf(current, current.ids.has(threadId) && !hasOpenWork(thread));
  const readiness = archiveReadiness(tidy, work, serverView);

  const overview =
    readiness === "ready" && thread && !thread.isArchived
      ? archiveOverview({
          summary: work?.assessment.recap ?? serverView?.recap,
          reason: work?.primary.reason.text ?? serverView?.reason.text,
        })
      : null;

  return { thread, work, serverView, readiness, overview };
}

export function useReadinessMap(threads: ReadonlyMap<string, PluginSidebarThread>) {
  useReadinessSource();
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);

  return useCallback(
    (threadId: string) =>
      readinessOf(current, current.ids.has(threadId) && !hasOpenWork(threads.get(threadId))),
    [current, threads],
  );
}

const refreshReadiness = () => readiness().resync();

/**
 * Thread-action data must keep its identity between renders: the host republishes
 * the action registry whenever it changes, so a fresh object per render loops into
 * a render storm that starves route transitions while a chat is running.
 */
export function useNotReadyAction() {
  useReadinessSource();
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const { threads } = experimental_useSidebarThreads();
  const threadsByIdRef = useRef<Map<string, PluginSidebarThread>>(new Map());

  useLayoutEffect(() => {
    threadsByIdRef.current = new Map(threads.map((thread) => [thread.id, thread]));
  }, [threads]);

  const ready = useCallback(
    (threadId: string) =>
      readinessOf(
        current,
        current.ids.has(threadId) && !hasOpenWork(threadsByIdRef.current.get(threadId)),
      ),
    [current],
  );

  return useMemo(() => ({ ready, refresh: refreshReadiness }), [ready]);
}
