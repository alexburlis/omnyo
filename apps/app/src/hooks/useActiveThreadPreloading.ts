import { clearThreadOpenProjections } from "./cache-owners/thread-open-projection";
import {
  getNativeReadGrant,
  clearNativeReadGrant,
  refreshNativeReadGrant,
} from "@/lib/native-read-grant";
import { validateEnrolledReadGrant } from "@/lib/enrolled-read-grant";
import { getUiPreferenceDefault } from "@omnyo/domain";
import type { UiPreferencesResponse } from "@omnyo/server-contract";
import {
  readCachedSidebarBootstrap,
  rememberCachedThreadListProvider,
} from "@/lib/sidebar-bootstrap-cache";
import { seedThreadOpenSnapshot } from "./cache-owners/thread-open-snapshots";
import { OmnyoHttpError } from "@/lib/sdk";
import { z } from "zod";
import {
  sidebarBootstrapResponseSchema,
  type ThreadWithIncludesResponse,
} from "@omnyo/server-contract";
import {
  getEnrolledChatReadScope,
  getEnrolledChatReadScopeStatus,
  subscribeEnrolledChatReadScope,
} from "@/lib/enrolled-chat-read-scope";
import { retainEnrolledChatThumbnails } from "@/lib/enrolled-thumbnail-store";
import { fetchWithAppSurface } from "@/lib/app-surface";
import {
  writeCachedSidebarBootstrap,
  clearCachedSidebarBootstrap,
} from "@/lib/sidebar-bootstrap-cache";
import {
  getThreadOpenReadAuthority,
  setThreadOpenReadAuthority,
} from "./cache-owners/thread-open-read-authority";
import {
  clearPersistedThreadTimelineDisplays,
  prunePersistedThreadTimelineDisplays,
} from "./cache-owners/thread-open-cache-owner";
import { clearThreadOpenSnapshots } from "./cache-owners/thread-open-snapshots";
import { sidebarNavigationQueryKey } from "./queries/query-keys";
import { teamMeQueryKey } from "./cache-owners/team-cache-owner";
import {
  QueryObserver,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import type { ThreadListEntry } from "@omnyo/domain";
import { COMPACT_VIEWPORT_QUERY } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { getMediaQuerySnapshot } from "@omnyo/shared-ui/hooks/use-media-query";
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
import { prefetchThreadOpen } from "./queries/thread-queries";
import {
  allThreadDetailBootstrapQueryKeyPrefix,
  allThreadPluginBootstrapQueryKeyPrefix,
  allThreadQueryKeyPrefix,
  allThreadTimelineQueryKeyPrefix,
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
  uiPreferencesQueryKey,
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
  previouslyOpenedThreadIds,
} from "./cache-owners/thread-open-cache-owner";

import {
  createThreadOpenSnapshotWriter,
  loadThreadOpenSnapshots,
  seedThreadOpenSnapshots,
} from "./cache-owners/thread-open-snapshots";
import {
  getThreadTimelineUnseenSequence,
  hasThreadTimelineUnseenEvents,
  subscribeThreadTimelineUnseenEvents,
} from "./cache-owners/thread-timeline-unseen-events";

const BACKGROUND_CONCURRENCY = 2;

const MOBILE_BACKGROUND_CONCURRENCY = 1;

const MOBILE_BACKGROUND_PRELOAD_LIMIT = 6;

const DESKTOP_OLDER_PAGE_PRELOAD_LIMIT = 12;

const BACKGROUND_REFRESH_INTERVAL_MS = 1_000;

const FOREGROUND_IDLE_COOLDOWN_MS = 350;

function isMobileViewportOrShell(): boolean {
  return isInsideNativeShell() || getMediaQuerySnapshot(COMPACT_VIEWPORT_QUERY);
}

function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") return false;

  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;

  return connection?.saveData === true;
}

export function shouldPreloadOtherChats(): boolean {
  return getEnrolledChatReadScope() !== null && !isSaveDataEnabled();
}

function isForegroundThreadFetching(queryClient: QueryClient): boolean {
  if (isForegroundThreadOpenBusy()) return true;

  const timelinePrefix = allThreadTimelineQueryKeyPrefix()[0];
  const bootstrapPrefix = allThreadDetailBootstrapQueryKeyPrefix()[0];
  const pluginBootstrapPrefix = allThreadPluginBootstrapQueryKeyPrefix()[0];

  for (const query of queryClient.getQueryCache().getAll()) {
    const kind = query.queryKey[0];

    if (
      (kind === timelinePrefix ||
        kind === bootstrapPrefix ||
        kind === pluginBootstrapPrefix) &&
      query.isActive() &&
      query.state.fetchStatus === "fetching"
    ) {
      return true;
    }
  }

  return false;
}

export function createActiveThreadPreloader(queryClient: QueryClient) {
  const flights = new Map<string, AbortController>();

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
  let hotTargets = new Set<string>();
  let olderTargets = new Set<string>();
  const seededTargets = new Set<string>();
  void loadThreadOpenSnapshots();
  const snapshotWriter = createThreadOpenSnapshotWriter(queryClient);
  const retainedObservers = new Map<string, (() => void)[]>();

  const synchronizeRead = async (threadId: string, signal: AbortSignal) => {
    const authority = getThreadOpenReadAuthority(threadId);

    const bootstrap = queryClient.getQueryData<ThreadWithIncludesResponse>(
      threadDetailBootstrapQueryKey(threadId),
    );

    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey(threadId),
    );

    const detailState = queryClient.getQueryState(
      threadDetailBootstrapQueryKey(threadId),
    );

    const timelineState = queryClient.getQueryState(
      threadTimelineQueryKey(threadId),
    );

    if (
      signal.aborted ||
      !targets.has(threadId) ||
      !authority ||
      !bootstrap ||
      !authority.projectIds.has(bootstrap.projectId) ||
      timeline?.runtimeId !== authority.runtimeId ||
      detailState?.status !== "success" ||
      timelineState?.status !== "success" ||
      detailState.isInvalidated ||
      timelineState.isInvalidated
    )
      return;
    snapshotWriter.schedule(threadId);
    readReceipts.set(threadId, {
      threadId,
      memberId: authority.memberId,
      runtimeId: authority.runtimeId,
      scope: authority.enrollment,
      completedAt: Date.now(),
    });

    if (!shouldPreloadOtherChats()) return;

    const { synchronizeThreadThumbnails } =
      await import("@/lib/enrolled-chat-thumbnails");

    if (
      signal.aborted ||
      getThreadOpenReadAuthority(threadId)?.key !== authority.key
    )
      return;
    await synchronizeThreadThumbnails({
      threadId,
      projectId: bootstrap.projectId,
      ...(bootstrap.environment?.path
        ? { workspaceRootPath: bootstrap.environment.path }
        : {}),
      rows: timeline.rows,
      scope: authority.enrollment,
      signal,
    });

    if (
      !signal.aborted &&
      getThreadOpenReadAuthority(threadId)?.key === authority.key &&
      targets.has(threadId)
    )
      snapshotWriter.schedule(threadId);
  };

  const captureForegroundRead = (threadId: string) => {
    if (flights.has(threadId)) return;
    const controller = new AbortController();
    flights.set(threadId, controller);
    void synchronizeRead(threadId, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (flights.get(threadId) === controller) flights.delete(threadId);
      });
  };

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

    const at = Date.now() + delay;

    if (scheduler.kind === "scheduled") {
      if (scheduler.at <= at) return;
      clearTimeout(scheduler.timer);
    } else if (scheduler.kind === "waiting-startup") {
      scheduler.unsubscribe();
    }

    scheduler = {
      kind: "scheduled",
      timer: setTimeout(drain, delay),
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
      (hotTargets.has(threadId) &&
        isThreadOpenBudgetCold(queryClient, threadId))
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
      isForegroundThreadFetching(queryClient) ||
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

    if (
      isDisposed() ||
      running.size >= concurrency ||
      !shouldPreloadOtherChats()
    )
      return;

    if (isForegroundThreadFetching(queryClient)) {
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

      const controller = new AbortController();
      flights.set(threadId, controller);
      void prefetchThreadOpen(
        queryClient,
        threadId,
        refreshDetail || !readReceipts.has(threadId),
        "background",
        refreshTimeline || !readReceipts.has(threadId),
        controller.signal,
      )
        .then(() => synchronizeRead(threadId, controller.signal))
        .catch(() => {})
        .finally(() => {
          flights.delete(threadId);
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

      if (!isTimelineActive(event.threadId)) enqueue(event.threadId);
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

  const unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    const [kind] = event.query.queryKey;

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
      event.type === "updated" &&
      event.action.type === "success" &&
      event.action.manual !== true &&
      event.query.isActive() &&
      (kind === allThreadTimelineQueryKeyPrefix()[0] ||
        kind === allThreadDetailBootstrapQueryKeyPrefix()[0])
    ) {
      const threadId = event.query.queryKey[1];

      if (typeof threadId === "string") captureForegroundRead(threadId);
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
      if (olderTargets.has(threadId)) olderQueued.add(threadId);
      const state = queryClient.getQueryState(threadTimelineQueryKey(threadId));

      if (
        state?.data === undefined ||
        state.isInvalidated ||
        state.status === "error"
      ) {
        activateThreadOpenCache(queryClient, threadId);
        enqueue(threadId);
      }
    }

    schedule();
  });

  const unsubscribeForeground = subscribeForegroundThreadPriority(() => {
    if (isForegroundThreadOpenBusy()) {
      cancelOlder();

      return;
    }

    if (queued.size > 0 || olderQueued.size > 0) {
      schedule(FOREGROUND_IDLE_COOLDOWN_MS);
    }
  });

  return {
    update: (
      threads: readonly ThreadListEntry[],
      refresh: boolean | ReadonlySet<string> = false,
    ) => {
      const eligible = threads.filter(
        (thread) =>
          thread.archivedAt === null &&
          thread.deletedAt === null &&
          thread.visibility !== "hidden",
      );

      const opened = new Map(
        previouslyOpenedThreadIds().map((id, rank) => [id, rank]),
      );

      eligible.sort(
        (a, b) =>
          (opened.get(a.id) ?? Infinity) - (opened.get(b.id) ?? Infinity) ||
          b.latestAttentionAt - a.latestAttentionAt,
      );
      eligible.splice(200);
      const isMobile = isMobileViewportOrShell();
      targets = shouldPreloadOtherChats()
        ? new Set(eligible.map((thread) => thread.id))
        : new Set();
      hotTargets = new Set(
        [...targets].slice(0, isMobile ? MOBILE_BACKGROUND_PRELOAD_LIMIT : 20),
      );
      const snapshotTargets = new Set(eligible.map((thread) => thread.id));

      olderTargets =
        !shouldPreloadOtherChats() || isMobile
          ? new Set()
          : new Set(
              eligible
                .slice(0, DESKTOP_OLDER_PAGE_PRELOAD_LIMIT)
                .map((thread) => thread.id),
            );

      for (const threadId of olderAttempted.keys()) {
        if (!olderTargets.has(threadId)) olderAttempted.delete(threadId);
      }

      for (const threadId of olderQueued) {
        if (!olderTargets.has(threadId)) olderQueued.delete(threadId);
      }

      if (olderFlight !== null && !olderTargets.has(olderFlight.threadId)) {
        cancelOlder(olderFlight.threadId);
      }

      for (const id of readReceipts.keys())
        if (!targets.has(id)) readReceipts.delete(id);
      retainThreadOpenPreloadTargets(queryClient, hotTargets);

      for (const [threadId, unsubscribe] of retainedObservers) {
        if (hotTargets.has(threadId)) continue;

        if (!targets.has(threadId)) flights.get(threadId)?.abort();
        retainedObservers.delete(threadId);
        queued.delete(threadId);
        lastStarted.delete(threadId);
        olderQueued.delete(threadId);
        olderAttempted.delete(threadId);
        cancelOlder(threadId);

        for (const release of unsubscribe) release();
      }

      snapshotWriter.setTargets(snapshotTargets, hotTargets);

      for (const threadId of targets) {
        if (
          isTimelineActive(threadId) &&
          (!readReceipts.has(threadId) ||
            refresh === true ||
            (refresh !== false && refresh.has(threadId)))
        )
          captureForegroundRead(threadId);

        if (retainedObservers.has(threadId)) {
          if (refresh === true || (refresh !== false && refresh.has(threadId)))
            enqueue(threadId, true, true);
          continue;
        }

        if (hotTargets.has(threadId)) {
          if (isThreadOpenBudgetCold(queryClient, threadId)) continue;
          retain(threadId);
        }

        if (
          !readReceipts.has(threadId) ||
          refresh === true ||
          (refresh !== false && refresh.has(threadId))
        )
          enqueue(
            threadId,
            refresh === true || (refresh !== false && refresh.has(threadId)),
            refresh === true || (refresh !== false && refresh.has(threadId)),
          );
      }

      const targetsToSeed = [...hotTargets].filter(
        (threadId) =>
          !seededTargets.has(threadId) &&
          queryClient.getQueryData(threadDetailBootstrapQueryKey(threadId)) ===
            undefined &&
          queryClient.getQueryData(threadTimelineQueryKey(threadId)) ===
            undefined,
      );

      if (targetsToSeed.length > 0) {
        for (const threadId of targetsToSeed) seededTargets.add(threadId);
        void seedThreadOpenSnapshots(
          queryClient,
          targetsToSeed,
          () => !isDisposed(),
        );
      }
    },
    dispose: () => {
      seededTargets.clear();

      if (scheduler.kind === "scheduled") {
        clearTimeout(scheduler.timer);
      } else if (scheduler.kind === "waiting-startup") {
        scheduler.unsubscribe();
      }

      scheduler = { kind: "disposed" };

      for (const controller of flights.values()) controller.abort();
      flights.clear();
      snapshotWriter.dispose();
      cancelOlder();
      unsubscribeCache();
      unsubscribeVisibility();
      unsubscribeBudget();
      unsubscribeUnseen();
      unsubscribeForeground();

      for (const unsubscribe of retainedObservers.values()) {
        for (const release of unsubscribe) release();
      }

      retainThreadOpenPreloadTargets(queryClient, new Set());
    },
  };
}

export type EnrolledChatSyncStatus =
  | { phase: "idle" | "validating" | "unavailable" }
  | {
      phase: "authorized";
      scope: string;
      memberId: string;
      runtimeId: string;
      principalSource: "sidebar-bootstrap" | "legacy-team-me";
      lastSyncedAt: number;
    };

const readReceipts = new Map<
  string,
  {
    threadId: string;
    memberId: string;
    runtimeId: string;
    scope: string;
    completedAt: number;
  }
>();

export function getEnrolledChatReadReceipts() {
  return [...readReceipts.values()];
}

let syncStatus: EnrolledChatSyncStatus = { phase: "idle" };

function publishSyncStatus(status: EnrolledChatSyncStatus) {
  syncStatus = status;
}

export function getEnrolledChatSyncStatus() {
  return syncStatus;
}

const membershipSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["owner", "admin", "member"]),
  hasExecutionHost: z.boolean(),
});

const runtimeSchema = z.object({ runtimeId: z.string().min(1) });

export const ENROLLED_CHAT_REFRESH_MS = 60_000;

/** Establish permission from live responses before restoring any persisted content. */
function createEnrolledChatSynchronization(queryClient: QueryClient) {
  for (const key of [
    threadOpenRuntimeIdentityQueryKey(),
    sidebarNavigationQueryKey(),
    teamMeQueryKey(),
  ]) {
    const existingDefaults = queryClient.getQueryDefaults(key);

    if (existingDefaults.gcTime === undefined) {
      queryClient.setQueryDefaults(key, {
        ...existingDefaults,
        gcTime: Number.POSITIVE_INFINITY,
      });
    }
  }

  const isTeamMeQueryKey = (queryKey: readonly unknown[]) =>
    queryKey[0] === teamMeQueryKey()[0] && queryKey[1] === teamMeQueryKey()[1];

  let controller: AbortController | null = null;
  let preloader: ReturnType<typeof createActiveThreadPreloader> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let grantTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let publishing = false;
  let hadAuthority = false;
  let refreshing = false;
  let lastAuthorityKey: string | null = null;
  let fingerprints = new Map<string, string>();

  const rememberThreadListPreference = () => {
    const response = queryClient.getQueryData<UiPreferencesResponse>(
      uiPreferencesQueryKey(),
    );

    if (response !== undefined)
      rememberCachedThreadListProvider(
        response.preferences["sidebar.threadListProvider"]?.value ??
          getUiPreferenceDefault("sidebar.threadListProvider"),
      );
  };

  const changedTargets = (threads: readonly ThreadListEntry[]) => {
    const next = new Map(
      threads.map((thread) => [
        thread.id,
        JSON.stringify([
          thread.updatedAt,
          thread.latestAttentionAt,
          thread.lastMessageAt,
          thread.status,
          thread.work?.revision,
        ]),
      ]),
    );

    const changed = new Set(
      threads
        .filter(
          (thread) =>
            fingerprints.has(thread.id) &&
            fingerprints.get(thread.id) !== next.get(thread.id),
        )
        .map((thread) => thread.id),
    );

    fingerprints = next;

    return changed;
  };

  const narrowAuthority = (
    authority: NonNullable<ReturnType<typeof getThreadOpenReadAuthority>>,
    nextProjectIds: ReadonlySet<string>,
    nextThreadIds: ReadonlySet<string>,
    removedThreadIds: ReadonlySet<string>,
  ) => {
    void clearNativeReadGrant().catch(() => {});
    setThreadOpenReadAuthority({
      ...authority,
      projectIds: nextProjectIds,
      threadIds: nextThreadIds,
    });
    evictThreadReads(removedThreadIds);
    retainEnrolledChatThumbnails(authority.enrollment, nextThreadIds);
    void clearThreadOpenSnapshots();
    prunePersistedThreadTimelineDisplays();
  };

  let epoch = 0;

  const evictThreadReads = (threadIds?: ReadonlySet<string>) => {
    if (threadIds !== undefined && threadIds.size === 0) return;

    for (const queryKey of [
      allThreadQueryKeyPrefix(),
      allThreadDetailBootstrapQueryKeyPrefix(),
      allThreadPluginBootstrapQueryKeyPrefix(),
      allThreadTimelineQueryKeyPrefix(),
    ]) {
      const filters = {
        queryKey,
        predicate: (query: { queryKey: readonly unknown[] }) =>
          threadIds === undefined ||
          (typeof query.queryKey[1] === "string" &&
            threadIds.has(query.queryKey[1])),
      };

      void queryClient.cancelQueries(filters);

      for (const query of queryClient.getQueryCache().findAll(filters))
        query.reset();
      queryClient.removeQueries(filters);
    }
  };

  const reset = (purge = true) => {
    if (purge && (hadAuthority || lastAuthorityKey !== null))
      window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
    epoch += 1;
    refreshing = false;
    readReceipts.clear();
    fingerprints.clear();
    controller?.abort();
    controller = null;
    preloader?.dispose();
    preloader = null;

    if (timer !== null) clearTimeout(timer);
    timer = null;
    setThreadOpenReadAuthority(null);
    clearThreadOpenProjections();
    retainEnrolledChatThumbnails(null, new Set());

    if (hadAuthority) {
      const sidebarQuery = queryClient
        .getQueryCache()
        .find({ queryKey: sidebarNavigationQueryKey(), exact: true });

      sidebarQuery?.reset();
      queryClient.removeQueries({
        queryKey: sidebarNavigationQueryKey(),
        exact: true,
      });

      evictThreadReads();
      hadAuthority = false;
    }

    if (grantTimer !== null) clearTimeout(grantTimer);
    grantTimer = null;

    if (purge) {
      void clearNativeReadGrant().catch(() => {});
      clearPersistedThreadTimelineDisplays();
      clearCachedSidebarBootstrap();
      lastAuthorityKey = null;
    }

    publishSyncStatus({ phase: "idle" });
  };

  const refresh = async () => {
    if (disposed || !isDocumentVisible() || refreshing) return;
    const enrollment = getEnrolledChatReadScope();

    if (enrollment === null) {
      const denied = getEnrolledChatReadScopeStatus() === "denied";
      reset(denied);

      if (denied) void clearThreadOpenSnapshots();

      return;
    }

    if (timer !== null) clearTimeout(timer);
    timer = null;
    publishSyncStatus({ phase: "validating" });
    const generation = epoch;
    const flight = new AbortController();
    controller?.abort();
    controller = flight;
    refreshing = true;

    let denied = false;

    const json = async (path: string) => {
      const response = await fetchWithAppSurface(path, {
        signal: flight.signal,
      });

      if (!response.ok) {
        denied ||= response.status === 401 || response.status === 403;
        throw new Error("Chat read authorization unavailable");
      }

      return response.json();
    };

    try {
      const [rawCatalog, runtime] = await Promise.all([
        json("/api/v1/sidebar-bootstrap"),
        json("/api/v1/server/runtime").then((value) =>
          runtimeSchema.parse(value),
        ),
      ]);

      const catalog = sidebarBootstrapResponseSchema.parse(rawCatalog);

      const principal = z
        .object({ readPrincipal: membershipSchema.optional() })
        .parse(rawCatalog).readPrincipal;

      const membership =
        principal ?? membershipSchema.parse(await json("/api/v1/team/me"));

      const principalSource =
        principal === undefined
          ? ("legacy-team-me" as const)
          : ("sidebar-bootstrap" as const);

      if (
        flight.signal.aborted ||
        disposed ||
        epoch !== generation ||
        getEnrolledChatReadScope() !== enrollment
      )
        return;

      if (membership.role !== "owner" && !membership.hasExecutionHost) {
        reset();
        void clearThreadOpenSnapshots();

        return;
      }

      const threads = [...catalog.projects, catalog.personalProject]
        .flatMap((project) => project.threads)
        .filter(
          (thread) =>
            thread.visibility === "visible" &&
            thread.deletedAt === null &&
            thread.archivedAt === null,
        );

      const previous = getThreadOpenReadAuthority();

      const key = JSON.stringify([
        enrollment,
        membership.userId,
        runtime.runtimeId,
      ]);

      const nextProjectIds = new Set(
        [...catalog.projects, catalog.personalProject].map(
          (project) => project.id,
        ),
      );

      const nextThreadIds = new Set(threads.map((thread) => thread.id));

      const removedThreadIds =
        previous === null
          ? new Set<string>()
          : new Set(
              [...previous.threadIds].filter((id) => !nextThreadIds.has(id)),
            );

      const removedProject =
        previous !== null &&
        [...previous.projectIds].some((id) => !nextProjectIds.has(id));

      const authorityChanged =
        (previous !== null && previous.key !== key) ||
        (lastAuthorityKey !== null && lastAuthorityKey !== key);

      if (removedThreadIds.size > 0 || removedProject)
        void clearNativeReadGrant().catch(() => {});

      if (authorityChanged) reset();

      if (
        getThreadOpenRuntimeId(queryClient) !== undefined &&
        getThreadOpenRuntimeId(queryClient) !== runtime.runtimeId
      ) {
        clearThreadOpenCachesForRuntimeChange(queryClient, runtime.runtimeId);
      } else {
        rememberThreadOpenRuntimeId(queryClient, runtime.runtimeId);
      }

      setThreadOpenReadAuthority({
        source: "live",
        enrollment,
        memberId: membership.userId,
        runtimeId: runtime.runtimeId,
        projectIds: nextProjectIds,
        threadIds: nextThreadIds,
      });

      if (removedThreadIds.size > 0) evictThreadReads(removedThreadIds);
      retainEnrolledChatThumbnails(enrollment, nextThreadIds);

      if (
        previous === null ||
        previous.source !== "live" ||
        authorityChanged ||
        removedThreadIds.size > 0 ||
        removedProject
      ) {
        void clearThreadOpenSnapshots();
        prunePersistedThreadTimelineDisplays();
      }

      hadAuthority = true;
      lastAuthorityKey = key;
      publishSyncStatus({
        phase: "authorized",
        principalSource,
        scope: enrollment,
        memberId: membership.userId,
        runtimeId: runtime.runtimeId,
        lastSyncedAt: Date.now(),
      });
      publishing = true;

      try {
        queryClient.setQueryData(sidebarNavigationQueryKey(), catalog);
        queryClient.setQueryData(
          threadOpenRuntimeIdentityQueryKey(),
          runtime.runtimeId,
        );
        writeCachedSidebarBootstrap(catalog);
        rememberThreadListPreference();
      } finally {
        publishing = false;
      }

      preloader ??= createActiveThreadPreloader(queryClient);
      preloader.update(threads, changedTargets(threads));
      void refreshNativeReadGrant().catch(() => {});
    } catch {
      if (!flight.signal.aborted && generation === epoch) {
        const wasLive = getThreadOpenReadAuthority()?.source === "live";

        if (denied || getThreadOpenReadAuthority()?.source !== "grant")
          reset(denied);

        if (denied) void clearThreadOpenSnapshots();
        else if (wasLive) await restoreGrant();
        publishSyncStatus({ phase: "unavailable" });
      }
    } finally {
      if (controller === flight || controller === null) refreshing = false;

      if (
        !disposed &&
        (controller === flight || controller === null) &&
        getEnrolledChatReadScope() !== null
      )
        timer = setTimeout(() => {
          void refresh();
        }, ENROLLED_CHAT_REFRESH_MS);
    }
  };

  const revoke = (confirmed = true) => {
    reset(confirmed);

    if (confirmed) void clearThreadOpenSnapshots();

    if (!disposed) void refresh();
  };

  const restoreGrant = async () => {
    const enrollment = getEnrolledChatReadScope();
    const generation = epoch;

    if (enrollment === null) return;
    let raw: unknown;

    try {
      raw = await getNativeReadGrant();
    } catch {
      return;
    }

    if (
      disposed ||
      generation !== epoch ||
      enrollment !== getEnrolledChatReadScope()
    )
      return;
    const grant = validateEnrolledReadGrant(raw, enrollment);

    if (!grant || getThreadOpenReadAuthority()?.source === "live") return;
    const key = JSON.stringify([enrollment, grant.memberId, grant.runtimeId]);

    if (lastAuthorityKey !== null && lastAuthorityKey !== key) reset();
    setThreadOpenReadAuthority({
      source: "grant",
      expiresAt: grant.expiresAt,
      enrollment,
      memberId: grant.memberId,
      runtimeId: grant.runtimeId,
      projectIds: new Set(grant.projectIds),
      threadIds: new Set(grant.threadIds),
    });
    hadAuthority = true;
    lastAuthorityKey = key;

    if (
      getThreadOpenRuntimeId(queryClient) !== undefined &&
      getThreadOpenRuntimeId(queryClient) !== grant.runtimeId
    )
      clearThreadOpenCachesForRuntimeChange(queryClient, grant.runtimeId);
    else rememberThreadOpenRuntimeId(queryClient, grant.runtimeId);
    retainEnrolledChatThumbnails(enrollment, new Set(grant.threadIds));

    if (grantTimer !== null) clearTimeout(grantTimer);
    grantTimer = setTimeout(
      () => {
        if (getThreadOpenReadAuthority()?.source === "live") return;
        reset();
        void clearThreadOpenSnapshots();
      },
      Math.max(0, grant.expiresAt - Date.now()),
    );
    publishing = true;

    try {
      const catalog = readCachedSidebarBootstrap();

      if (catalog)
        queryClient.setQueryData(sidebarNavigationQueryKey(), catalog);
      queryClient.setQueryData(
        threadOpenRuntimeIdentityQueryKey(),
        grant.runtimeId,
      );
    } finally {
      publishing = false;
    }

    const snapshots = await loadThreadOpenSnapshots();

    if (
      disposed ||
      generation !== epoch ||
      getThreadOpenReadAuthority()?.key !== key
    )
      return;
    let lastSyncedAt: number | undefined;

    for (const [threadId, record] of snapshots) {
      if (
        getThreadOpenReadAuthority(threadId)?.key === key &&
        seedThreadOpenSnapshot(queryClient, threadId, record)
      )
        lastSyncedAt = Math.min(lastSyncedAt ?? record.savedAt, record.savedAt);
    }

    const authority = getThreadOpenReadAuthority();

    if (
      authority?.key === key &&
      authority.source === "grant" &&
      lastSyncedAt !== undefined
    )
      setThreadOpenReadAuthority({ ...authority, lastSyncedAt });
  };

  const startReads = () => {
    void restoreGrant()
      .catch(() => {})
      .finally(() => {
        if (!disposed) void refresh();
      });
  };

  const unsubscribeScope = subscribeEnrolledChatReadScope(() => {
    const status = getEnrolledChatReadScopeStatus();
    const enrollment = getEnrolledChatReadScope();

    if (status === "authorized" && enrollment !== null) {
      const current = getThreadOpenReadAuthority();

      if (current !== null && current.enrollment === enrollment) return;

      if (hadAuthority || controller !== null || current !== null) reset(false);

      if (!disposed) startReads();

      return;
    }

    reset(status === "denied");

    if (status === "denied") void clearThreadOpenSnapshots();
  });

  const unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    if (publishing) return;
    const kind = event.query.queryKey[0];

    if (
      event.type === "removed" &&
      (isTeamMeQueryKey(event.query.queryKey) ||
        kind === sidebarNavigationQueryKey()[0] ||
        kind === threadOpenRuntimeIdentityQueryKey()[0])
    ) {
      if (getThreadOpenReadAuthority()) revoke(false);

      return;
    }

    if (event.type !== "updated") return;
    const authority = getThreadOpenReadAuthority();

    if (!authority) return;

    if (kind === uiPreferencesQueryKey()[0] && event.action.type === "success")
      rememberThreadListPreference();

    if (
      event.action.type === "error" &&
      event.query.state.error instanceof OmnyoHttpError
    ) {
      const status = event.query.state.error.status;

      const isThreadRead =
        kind === allThreadTimelineQueryKeyPrefix()[0] ||
        kind === allThreadDetailBootstrapQueryKeyPrefix()[0];

      const isAuthorityRead =
        isTeamMeQueryKey(event.query.queryKey) ||
        kind === sidebarNavigationQueryKey()[0] ||
        kind === threadOpenRuntimeIdentityQueryKey()[0];

      if (
        (status === 401 ||
          status === 403 ||
          (status === 404 && isAuthorityRead)) &&
        (isThreadRead || isAuthorityRead)
      ) {
        revoke();

        return;
      }

      if (status === 404 && isThreadRead) {
        const threadId = event.query.queryKey[1];

        if (typeof threadId === "string" && authority.threadIds.has(threadId)) {
          const nextThreadIds = new Set(authority.threadIds);
          nextThreadIds.delete(threadId);
          narrowAuthority(
            authority,
            authority.projectIds,
            nextThreadIds,
            new Set([threadId]),
          );
        }

        return;
      }
    }

    if (isTeamMeQueryKey(event.query.queryKey)) {
      if (event.action.type !== "success") return;
      const membership = membershipSchema.safeParse(event.query.state.data);

      if (
        membership.success &&
        (membership.data.userId !== authority.memberId ||
          (membership.data.role !== "owner" &&
            !membership.data.hasExecutionHost))
      )
        revoke();
    } else if (
      event.query.queryKey[0] === sidebarNavigationQueryKey()[0] &&
      event.action.type === "success"
    ) {
      const catalog = sidebarBootstrapResponseSchema.safeParse(
        event.query.state.data,
      );

      if (catalog.success) {
        const principal = z
          .object({ readPrincipal: membershipSchema.optional() })
          .safeParse(event.query.state.data);

        if (
          principal.success &&
          principal.data.readPrincipal &&
          (principal.data.readPrincipal.userId !== authority.memberId ||
            (principal.data.readPrincipal.role !== "owner" &&
              !principal.data.readPrincipal.hasExecutionHost))
        ) {
          revoke();

          return;
        }

        const threads = [...catalog.data.projects, catalog.data.personalProject]
          .flatMap((project) => project.threads)
          .filter(
            (thread) =>
              thread.visibility === "visible" &&
              thread.deletedAt === null &&
              thread.archivedAt === null,
          );

        const expanded = threads.some(
          (thread) => !authority.threadIds.has(thread.id),
        );

        const verifiedThreads = threads.filter((thread) =>
          authority.threadIds.has(thread.id),
        );

        const nextProjectIds = new Set(
          [...catalog.data.projects, catalog.data.personalProject]
            .map((project) => project.id)
            .filter((id) => authority.projectIds.has(id)),
        );

        const nextThreadIds = new Set(
          verifiedThreads.map((thread) => thread.id),
        );

        const removedThreadIds = new Set(
          [...authority.threadIds].filter((id) => !nextThreadIds.has(id)),
        );

        const removedProject = [...authority.projectIds].some(
          (id) => !nextProjectIds.has(id),
        );

        const narrowed = removedThreadIds.size > 0 || removedProject;

        if (narrowed) {
          if (event.action.manual !== true)
            window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
          narrowAuthority(
            authority,
            nextProjectIds,
            nextThreadIds,
            removedThreadIds,
          );
        }

        writeCachedSidebarBootstrap(catalog.data);
        preloader?.update(
          verifiedThreads,
          event.action.manual === true
            ? false
            : changedTargets(verifiedThreads),
        );

        if (expanded)
          queueMicrotask(() => {
            void refresh();
          });
      }
    } else if (
      event.query.queryKey[0] === threadOpenRuntimeIdentityQueryKey()[0] &&
      event.action.type === "success" &&
      event.query.state.data !== authority.runtimeId
    )
      revoke();
  });

  const unsubscribeVisibility = subscribeToDocumentVisibility(() => {
    if (isDocumentVisible()) void refresh();
  });

  startReads();

  return () => {
    disposed = true;
    reset(false);
    unsubscribeScope();
    unsubscribeCache();
    unsubscribeVisibility();
  };
}

export function useActiveThreadPreloading(
  _threads: readonly ThreadListEntry[],
): void {
  const queryClient = useQueryClient();
  useEffect(() => startEnrolledChatSynchronization(queryClient), [queryClient]);
}

const synchronizationOwners = new WeakMap<
  QueryClient,
  { users: number; dispose: () => void }
>();

export function startEnrolledChatSynchronization(
  queryClient: QueryClient,
): () => void {
  let owner = synchronizationOwners.get(queryClient);

  if (!owner) {
    owner = {
      users: 0,
      dispose: createEnrolledChatSynchronization(queryClient),
    };
    synchronizationOwners.set(queryClient, owner);
  }

  owner.users += 1;
  let released = false;

  return () => {
    if (released) return;
    released = true;
    owner.users -= 1;

    if (owner.users === 0) {
      owner.dispose();
      synchronizationOwners.delete(queryClient);
    }
  };
}
