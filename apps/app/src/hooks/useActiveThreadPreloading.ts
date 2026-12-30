import {
  QueryObserver,
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { ThreadListEntry } from "@omnyo/domain";
import { COMPACT_VIEWPORT_QUERY } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { getMediaQuerySnapshot } from "@omnyo/shared-ui/hooks/use-media-query";
import {
  canPreloadLocalContent,
  isSaveDataEnabled,
} from "@/lib/background-transfer";
import { isInsideNativeShell } from "@/lib/native-shell";
import {
  isForegroundThreadOpenBusy,
  subscribeForegroundThreadPriority,
} from "@/lib/foreground-thread-priority";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  isStartupSettled,
  subscribeStartupSettled,
} from "@/lib/startup-settled";
import { areTimelineHistorySnapshotsCompatible } from "@omnyo/client-core";
import type { ThreadTimelineResponse } from "@omnyo/server-contract";
import { teamMeQueryKey } from "./cache-owners/team-cache-owner";
import { prefetchThreadOpen } from "./queries/thread-queries";
import {
  allThreadDetailBootstrapQueryKeyPrefix,
  allThreadPluginBootstrapQueryKeyPrefix,
  allThreadTimelineQueryKeyPrefix,
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
} from "./queries/query-keys";
import {
  prewarmThreadOlderPage,
  clearThreadOpenCachesForRuntimeChange,
  getThreadOpenRuntimeId,
  getThreadTimelineRuntimeId,
  rememberThreadOpenRuntimeId,
  retainThreadOpenPreloadTargets,
  subscribeThreadOpenBudget,
  isThreadOpenBudgetCold,
  activateThreadOpenCache,
  THREAD_OPEN_CACHE_GC_MS,
} from "./cache-owners/thread-open-cache-owner";

import {
  createThreadOpenSnapshotWriter,
  seedThreadOpenSnapshots,
} from "./cache-owners/thread-open-snapshots";
import {
  getThreadTimelineUnseenSequence,
  hasThreadTimelineUnseenEvents,
  subscribeThreadTimelineUnseenEvents,
} from "./cache-owners/thread-timeline-unseen-events";

const BACKGROUND_CONCURRENCY = 2;

const MOBILE_BACKGROUND_CONCURRENCY = 1;

const MOBILE_BACKGROUND_PRELOAD_LIMIT = 4;

export const DESKTOP_BACKGROUND_PRELOAD_LIMIT = 6;

export const DESKTOP_OLDER_PAGE_PRELOAD_LIMIT = 2;

const BACKGROUND_REFRESH_INTERVAL_MS = 1_000;

const FOREGROUND_IDLE_COOLDOWN_MS = 350;

const INTERACTION_EVENTS = [
  "keydown",
  "input",
  "pointerdown",
  "wheel",
  "touchmove",
  "scroll",
] as const;

function isMobileViewportOrShell(): boolean {
  return isInsideNativeShell() || getMediaQuerySnapshot(COMPACT_VIEWPORT_QUERY);
}

export function shouldPreloadOtherChats(): boolean {
  return !isSaveDataEnabled();
}

function createActiveThreadPreloader(queryClient: QueryClient) {
  const timelinePrefix = allThreadTimelineQueryKeyPrefix()[0];
  const bootstrapPrefix = allThreadDetailBootstrapQueryKeyPrefix()[0];
  const pluginBootstrapPrefix = allThreadPluginBootstrapQueryKeyPrefix()[0];
  const activeForegroundQueryHashes = new Set<string>();

  const isForegroundThreadKind = (kind: unknown): boolean =>
    kind === timelinePrefix ||
    kind === bootstrapPrefix ||
    kind === pluginBootstrapPrefix;

  const syncForegroundQuery = (query: Query, removed = false): void => {
    if (!isForegroundThreadKind(query.queryKey[0])) return;

    if (
      !removed &&
      query.isActive() &&
      query.state.fetchStatus === "fetching"
    ) {
      activeForegroundQueryHashes.add(query.queryHash);
    } else {
      activeForegroundQueryHashes.delete(query.queryHash);
    }
  };

  for (const query of queryClient.getQueryCache().getAll()) {
    syncForegroundQuery(query);
  }

  const isForegroundThreadFetchingNow = (): boolean =>
    isForegroundThreadOpenBusy() || activeForegroundQueryHashes.size > 0;

  function isTimelineActive(threadId: string): boolean {
    return (
      queryClient
        .getQueryCache()
        .get(
          queryClient.defaultQueryOptions({
            queryKey: threadTimelineQueryKey(threadId),
          }).queryHash,
        )
        ?.isActive() === true
    );
  }

  let targets = new Set<string>();
  let olderTargets = new Set<string>();
  let seedGeneration = 0;
  const snapshotWriter = createThreadOpenSnapshotWriter(queryClient);
  const retainedObservers = new Map<string, (() => void)[]>();

  const queryOwners = new Map<
    string,
    {
      threadId: string;
      refreshDetail: boolean;
      sequenceAtReadStart: number;
      reattach: () => void;
    }
  >();

  const queued = new Map<
    string,
    { refreshDetail: boolean; refreshTimeline: boolean }
  >();

  const running = new Set<string>();
  const lastStarted = new Map<string, number>();
  const olderQueued = new Set<string>();
  const olderAttempted = new Map<string, string>();
  let lastReadWasCatchUp = false;

  let olderFlight: {
    threadId: string;
    latest: ThreadTimelineResponse;
    controller: AbortController;
  } | null = null;

  const cancelOlder = (threadId?: string) => {
    if (
      olderFlight !== null &&
      (threadId === undefined || olderFlight.threadId === threadId)
    )
      olderFlight.controller.abort();
  };

  type SchedulerState =
    | { kind: "idle" }
    | { kind: "waiting-startup"; unsubscribe: () => void }
    | {
        kind: "scheduled";
        timer: ReturnType<typeof setTimeout>;
        at: number;
      }
    | { kind: "disposed" };

  let scheduler: SchedulerState = { kind: "idle" };

  const isDisposed = () => scheduler.kind === "disposed";

  let resumeAt = 0;

  const pause = () => {
    resumeAt = Date.now() + FOREGROUND_IDLE_COOLDOWN_MS;

    if (olderFlight !== null && !olderFlight.controller.signal.aborted) {
      olderAttempted.delete(olderFlight.threadId);
      olderQueued.add(olderFlight.threadId);
      cancelOlder();
    }
  };

  const schedule = (delay = 0) => {
    if (
      scheduler.kind === "disposed" ||
      (queued.size === 0 && olderQueued.size === 0)
    )
      return;

    if (!isStartupSettled()) {
      if (scheduler.kind === "idle") {
        const unsubscribe = subscribeStartupSettled(() => {
          if (scheduler.kind === "waiting-startup") {
            scheduler = { kind: "idle" };
          }

          unsubscribe();
          schedule();
        });

        scheduler = { kind: "waiting-startup", unsubscribe };
      }

      return;
    }

    const now = Date.now();
    const at = Math.max(now + delay, resumeAt);

    if (scheduler.kind === "scheduled") {
      if (scheduler.at <= at) return;
      clearTimeout(scheduler.timer);
    } else if (scheduler.kind === "waiting-startup") {
      scheduler.unsubscribe();
    }

    scheduler = {
      kind: "scheduled",
      timer: setTimeout(drain, at - now),
      at,
    };
  };

  const enqueue = (
    threadId: string,
    refreshDetail = false,
    refreshTimeline = false,
  ) => {
    if (
      !shouldPreloadOtherChats() ||
      !targets.has(threadId) ||
      isThreadOpenBudgetCold(queryClient, threadId)
    )
      return;
    const previous = queued.get(threadId);
    queued.set(threadId, {
      refreshDetail: refreshDetail || previous?.refreshDetail === true,
      refreshTimeline: refreshTimeline || previous?.refreshTimeline === true,
    });
    schedule();
  };

  function drainOlder() {
    if (
      isDisposed() ||
      !shouldPreloadOtherChats() ||
      isMobileViewportOrShell() ||
      !isDocumentVisible() ||
      isForegroundThreadFetchingNow() ||
      queued.size > 0 ||
      running.size > 0 ||
      olderFlight !== null
    )
      return;

    for (const threadId of olderQueued) {
      olderQueued.delete(threadId);

      if (
        !olderTargets.has(threadId) ||
        isThreadOpenBudgetCold(queryClient, threadId)
      )
        continue;

      const state = queryClient.getQueryState<ThreadTimelineResponse>(
        threadTimelineQueryKey(threadId),
      );

      const latest = state?.data;

      if (
        state?.status !== "success" ||
        latest?.runtimeId === undefined ||
        latest.runtimeId !==
          getThreadTimelineRuntimeId(queryClient, threadId) ||
        latest.timelinePage.olderCursor === null
      )
        continue;

      const identity = JSON.stringify([
        latest.runtimeId,
        latest.timelinePage.historySnapshot,
        latest.timelinePage.olderCursor,
      ]);

      if (olderAttempted.get(threadId) === identity) continue;
      olderAttempted.set(threadId, identity);
      const flight = { threadId, latest, controller: new AbortController() };
      olderFlight = flight;
      void prewarmThreadOlderPage(
        queryClient,
        threadId,
        latest,
        flight.controller.signal,
      ).finally(() => {
        if (olderFlight === flight) olderFlight = null;
        schedule();
      });
      break;
    }
  }

  function drain() {
    if (scheduler.kind === "scheduled") {
      scheduler = { kind: "idle" };
    }

    const concurrency = isMobileViewportOrShell()
      ? MOBILE_BACKGROUND_CONCURRENCY
      : BACKGROUND_CONCURRENCY;

    if (isDisposed() || running.size >= concurrency) return;

    if (Date.now() < resumeAt) {
      schedule();

      return;
    }

    if (isForegroundThreadFetchingNow()) {
      cancelOlder();

      return;
    }

    let nextDelay = Infinity;

    const catchUpPriority = lastReadWasCatchUp ? -1 : 1;

    const pending = [...queued].sort(
      ([left, leftRefresh], [right, rightRefresh]) =>
        catchUpPriority *
        (Number(
          rightRefresh.refreshTimeline ||
            hasThreadTimelineUnseenEvents(queryClient, right),
        ) -
          Number(
            leftRefresh.refreshTimeline ||
              hasThreadTimelineUnseenEvents(queryClient, left),
          )),
    );

    for (const [threadId, { refreshDetail, refreshTimeline }] of pending) {
      if (running.size >= concurrency) break;

      if (running.has(threadId)) continue;

      if (isTimelineActive(threadId)) {
        queued.delete(threadId);

        continue;
      }

      const delay =
        (lastStarted.get(threadId) ?? -Infinity) +
        BACKGROUND_REFRESH_INTERVAL_MS -
        Date.now();

      if (delay > 0) {
        nextDelay = Math.min(nextDelay, delay);
        continue;
      }

      queued.delete(threadId);
      running.add(threadId);
      lastStarted.set(threadId, Date.now());
      lastReadWasCatchUp =
        refreshTimeline || hasThreadTimelineUnseenEvents(queryClient, threadId);

      void prefetchThreadOpen(queryClient, threadId, refreshDetail, {
        priority: "background",
        refreshTimeline,
        admit: (stage) => {
          if (
            isDisposed() ||
            !targets.has(threadId) ||
            isThreadOpenBudgetCold(queryClient, threadId) ||
            isTimelineActive(threadId)
          )
            return false;

          if (Date.now() >= resumeAt) return true;

          lastStarted.delete(threadId);
          enqueue(
            threadId,
            stage === "detail" && refreshDetail,
            refreshTimeline,
          );

          return false;
        },
      }).finally(() => {
        running.delete(threadId);

        if (olderTargets.has(threadId)) {
          olderQueued.add(threadId);
        }

        schedule();
      });
    }

    if (nextDelay < Infinity && running.size < concurrency) {
      schedule(nextDelay);
    }

    drainOlder();
  }

  const retain = (threadId: string) => {
    if (retainedObservers.has(threadId)) return;
    retainedObservers.set(
      threadId,
      [
        threadTimelineQueryKey(threadId),
        threadDetailBootstrapQueryKey(threadId),
      ].map((queryKey) => {
        const observer = new QueryObserver(queryClient, {
          queryKey,
          enabled: false,
          gcTime: THREAD_OPEN_CACHE_GC_MS,
        });

        const queryHash = observer.getCurrentQuery().queryHash;
        queryOwners.set(queryHash, {
          threadId,
          refreshDetail:
            queryKey[0] === threadDetailBootstrapQueryKey(threadId)[0],
          sequenceAtReadStart:
            getThreadTimelineUnseenSequence(queryClient, threadId) ?? 0,
          reattach: () => observer.setOptions(observer.options),
        });
        const unsubscribe = observer.subscribe(() => {});

        return () => {
          queryOwners.delete(queryHash);
          unsubscribe();
        };
      }),
    );
  };

  const unsubscribeBudget = subscribeThreadOpenBudget(queryClient, (event) => {
    if (!targets.has(event.threadId)) return;

    if (event.kind === "cold") {
      queued.delete(event.threadId);
      olderQueued.delete(event.threadId);
      cancelOlder(event.threadId);

      for (const release of retainedObservers.get(event.threadId) ?? [])
        release();
      retainedObservers.delete(event.threadId);
    } else {
      retain(event.threadId);

      const refreshDetail =
        queryClient.getQueryData(
          threadDetailBootstrapQueryKey(event.threadId),
        ) === undefined;

      if (!isTimelineActive(event.threadId))
        enqueue(event.threadId, refreshDetail);
    }
  });

  const unsubscribeUnseen = subscribeThreadTimelineUnseenEvents(
    queryClient,
    (threadId, sequence, turnMayHaveCompleted) => {
      if (!targets.has(threadId)) return;
      activateThreadOpenCache(queryClient, threadId, sequence);

      if (turnMayHaveCompleted && !isTimelineActive(threadId))
        enqueue(threadId, false, true);
    },
  );

  const accountQueryHash = queryClient.defaultQueryOptions({
    queryKey: teamMeQueryKey(),
  }).queryHash;

  const seedSnapshots = () => {
    seedGeneration += 1;
    const generation = seedGeneration;
    void seedThreadOpenSnapshots(
      queryClient,
      [...targets],
      () => !isDisposed() && generation === seedGeneration,
    );
  };

  const unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "observerAdded" ||
      event.type === "observerOptionsUpdated" ||
      event.type === "observerResultsUpdated"
    ) {
      return;
    }

    if (
      event.query.queryHash === accountQueryHash &&
      event.type === "updated" &&
      event.action.type === "success"
    ) {
      seedSnapshots();

      return;
    }

    const [kind] = event.query.queryKey;
    syncForegroundQuery(event.query, event.type === "removed");

    if (
      kind === threadOpenRuntimeIdentityQueryKey()[0] &&
      event.type === "updated" &&
      event.action.type === "success"
    ) {
      const runtimeId = queryClient.getQueryData<string>(
        threadOpenRuntimeIdentityQueryKey(),
      );

      const previousRuntimeId = getThreadOpenRuntimeId(queryClient);

      if (
        runtimeId !== undefined &&
        previousRuntimeId !== undefined &&
        runtimeId !== previousRuntimeId
      ) {
        cancelOlder();
        olderAttempted.clear();
        clearThreadOpenCachesForRuntimeChange(queryClient, runtimeId);
      } else if (runtimeId !== undefined) {
        rememberThreadOpenRuntimeId(queryClient, runtimeId);
      }

      return;
    }

    if (
      (kind === allThreadTimelineQueryKeyPrefix()[0] ||
        kind === allThreadDetailBootstrapQueryKeyPrefix()[0] ||
        kind === allThreadPluginBootstrapQueryKeyPrefix()[0]) &&
      event.type === "updated"
    ) {
      if (event.query.isActive() && event.action.type === "fetch") {
        cancelOlder();
      } else if (
        (event.action.type === "success" || event.action.type === "error") &&
        (queued.size > 0 || olderQueued.size > 0)
      ) {
        schedule();
      }
    }

    const owner = queryOwners.get(event.query.queryHash);

    if (!owner) return;

    if (!owner.refreshDetail) {
      if (event.type === "updated" && event.action.type === "fetch")
        owner.sequenceAtReadStart =
          getThreadTimelineUnseenSequence(queryClient, owner.threadId) ?? 0;

      if (
        (event.type === "observerRemoved" ||
          (event.type === "updated" && event.action.type === "success")) &&
        !event.query.isActive() &&
        event.query.state.status === "success" &&
        (getThreadTimelineUnseenSequence(queryClient, owner.threadId) ?? 0) >
          owner.sequenceAtReadStart &&
        hasThreadTimelineUnseenEvents(queryClient, owner.threadId)
      )
        enqueue(owner.threadId, false, true);
    }

    if (event.type === "removed") {
      if (!owner.refreshDetail) {
        cancelOlder(owner.threadId);
        olderQueued.delete(owner.threadId);
      }

      owner.reattach();
      enqueue(owner.threadId, owner.refreshDetail, !owner.refreshDetail);

      return;
    }

    if (
      !owner.refreshDetail &&
      event.type === "updated" &&
      event.action.type === "success"
    ) {
      const latest = queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey(owner.threadId),
      );

      if (
        olderFlight?.threadId === owner.threadId &&
        (!latest ||
          latest.runtimeId !== olderFlight.latest.runtimeId ||
          !areTimelineHistorySnapshotsCompatible(
            latest.timelinePage.historySnapshot,
            olderFlight.latest.timelinePage.historySnapshot,
          ))
      )
        cancelOlder(owner.threadId);

      if (olderTargets.has(owner.threadId)) {
        olderQueued.add(owner.threadId);
      }

      schedule();
    }

    if (event.query.isActive()) return;

    if (
      event.type === "updated" &&
      (event.action.type === "invalidate" ||
        (event.action.type === "setState" &&
          event.query.state.data === undefined))
    ) {
      enqueue(owner.threadId, owner.refreshDetail, !owner.refreshDetail);
    }
  });

  const unsubscribeVisibility = subscribeToDocumentVisibility(() => {
    if (!isDocumentVisible()) {
      if (olderFlight !== null) olderAttempted.delete(olderFlight.threadId);
      cancelOlder();

      return;
    }

    for (const threadId of targets) {
      if (isThreadOpenBudgetCold(queryClient, threadId)) continue;

      if (olderTargets.has(threadId)) olderQueued.add(threadId);
      const state = queryClient.getQueryState(threadTimelineQueryKey(threadId));

      if (
        state?.data !== undefined &&
        (state.isInvalidated || state.status === "error")
      ) {
        enqueue(threadId);
      }
    }

    schedule();
  });

  const unsubscribeForeground = subscribeForegroundThreadPriority(() => {
    pause();

    if (!isForegroundThreadOpenBusy()) schedule();
  });

  for (const event of INTERACTION_EVENTS)
    window.addEventListener(event, pause, { capture: true, passive: true });

  return {
    pause,
    update: (threads: readonly ThreadListEntry[]) => {
      const eligible = threads.filter(
        (thread) =>
          thread.archivedAt === null &&
          thread.deletedAt === null &&
          thread.visibility !== "hidden" &&
          (thread.status !== "active" || isTimelineActive(thread.id)),
      );

      eligible.sort((a, b) => b.latestAttentionAt - a.latestAttentionAt);

      const isMobile = isMobileViewportOrShell();

      const targetLimit = isMobile
        ? MOBILE_BACKGROUND_PRELOAD_LIMIT
        : DESKTOP_BACKGROUND_PRELOAD_LIMIT;

      const nextTargets = !shouldPreloadOtherChats()
        ? new Set<string>()
        : new Set(eligible.slice(0, targetLimit).map((thread) => thread.id));

      const nextOlderTargets =
        !canPreloadLocalContent() || isMobile
          ? new Set<string>()
          : new Set(
              eligible
                .slice(0, DESKTOP_OLDER_PAGE_PRELOAD_LIMIT)
                .map((thread) => thread.id),
            );

      const sameSet = (
        left: ReadonlySet<string>,
        right: ReadonlySet<string>,
      ): boolean => {
        if (left.size !== right.size) return false;

        for (const value of left) {
          if (!right.has(value)) return false;
        }

        return true;
      };

      const targetsUnchanged = sameSet(targets, nextTargets);
      const olderTargetsUnchanged = sameSet(olderTargets, nextOlderTargets);

      if (targetsUnchanged && olderTargetsUnchanged) {
        return;
      }

      targets = nextTargets;
      olderTargets = nextOlderTargets;

      if (!olderTargetsUnchanged) {
        for (const threadId of olderAttempted.keys()) {
          if (!olderTargets.has(threadId)) olderAttempted.delete(threadId);
        }

        for (const threadId of olderQueued) {
          if (!olderTargets.has(threadId)) olderQueued.delete(threadId);
        }

        if (olderFlight !== null && !olderTargets.has(olderFlight.threadId)) {
          cancelOlder(olderFlight.threadId);
        }
      }

      if (targetsUnchanged) {
        return;
      }

      retainThreadOpenPreloadTargets(queryClient, targets);

      for (const [threadId, unsubscribe] of retainedObservers) {
        if (targets.has(threadId)) continue;
        retainedObservers.delete(threadId);
        queued.delete(threadId);
        lastStarted.delete(threadId);
        olderQueued.delete(threadId);
        olderAttempted.delete(threadId);
        cancelOlder(threadId);

        for (const release of unsubscribe) release();
      }

      for (const threadId of targets) {
        if (
          retainedObservers.has(threadId) ||
          isThreadOpenBudgetCold(queryClient, threadId)
        )
          continue;
        retain(threadId);
        enqueue(threadId);
      }

      snapshotWriter.setTargets(targets);
      seedSnapshots();
    },
    dispose: () => {
      if (scheduler.kind === "scheduled") {
        clearTimeout(scheduler.timer);
      } else if (scheduler.kind === "waiting-startup") {
        scheduler.unsubscribe();
      }

      scheduler = { kind: "disposed" };
      snapshotWriter.dispose();
      cancelOlder();
      unsubscribeCache();
      unsubscribeVisibility();
      unsubscribeBudget();
      unsubscribeUnseen();
      unsubscribeForeground();

      for (const event of INTERACTION_EVENTS)
        window.removeEventListener(event, pause, true);

      for (const unsubscribe of retainedObservers.values()) {
        for (const release of unsubscribe) release();
      }

      retainThreadOpenPreloadTargets(queryClient, new Set());
    },
  };
}

export function useActiveThreadPreloading(
  threads: readonly ThreadListEntry[],
  navigationKey?: string,
): void {
  const queryClient = useQueryClient();

  const owner = useRef<ReturnType<typeof createActiveThreadPreloader> | null>(
    null,
  );

  useEffect(() => {
    const preloader = createActiveThreadPreloader(queryClient);
    owner.current = preloader;

    return () => preloader.dispose();
  }, [queryClient]);

  useEffect(() => {
    if (navigationKey !== undefined) owner.current?.pause();
  }, [queryClient, navigationKey]);

  useEffect(() => {
    owner.current?.update(threads);
  }, [queryClient, threads]);
}
