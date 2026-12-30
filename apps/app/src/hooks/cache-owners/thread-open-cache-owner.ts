import type { QueryClient } from "@tanstack/react-query";
import type {
  ThreadTimelineResponse,
  ThreadWithIncludesResponse,
  TimelinePaginationCursor,
  TimelineRow,
  TimelineTurnSummaryDetailsResponse,
} from "@omnyo/server-contract";
import { areTimelineHistorySnapshotsCompatible } from "@omnyo/client-core";
import { getMediaQuerySnapshot } from "@omnyo/shared-ui/hooks/use-media-query";
import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { isThreadViewKept } from "@/lib/kept-thread-views";
import { clearThreadUiState } from "@/lib/thread-ui-state-cleanup";
import { OmnyoHttpError, sdk } from "@/lib/sdk";
import { serializedByteLength } from "./serialized-byte-length";
import {
  allThreadDetailBootstrapQueryKeyPrefix,
  allThreadPluginBootstrapQueryKeyPrefix,
  allThreadTimelineQueryKeyPrefix,
  allThreadTimelineTurnSummaryDetailsQueryKeyPrefix,
  threadDetailBootstrapQueryKey,
  threadPluginBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
  threadTimelineQueryKeyPrefix,
  threadTimelineTurnSummaryDetailsQueryKey,
  threadTimelineTurnSummaryDetailsQueryKeyPrefix,
  type ThreadTimelineTurnSummaryDetailsQueryIdentity,
} from "../queries/query-keys";

export const THREAD_OPEN_CACHE_GC_MS = 5 * 60_000;

export const THREAD_OPEN_CACHE_MAX_THREADS = 12;

export const COARSE_POINTER_THREAD_OPEN_CACHE_MAX_THREADS = 4;

export const THREAD_TIMELINE_DISPLAY_CACHE_MAX_AGE_MS = 24 * 60 * 60_000;

export const THREAD_TIMELINE_DEFER_CONTENT = "false";

export const THREAD_TIMELINE_PAGE_CACHE_MAX_PAGES = 5;

export const THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES = 512 * 1024;

export const THREAD_TIMELINE_DETAIL_CACHE_MAX_BYTES_PER_QUERY = 16 * 1024;

export const THREAD_TIMELINE_DETAIL_CACHE_MAX_BYTES_PER_THREAD = 128 * 1024;

export const THREAD_TIMELINE_DETAIL_CACHE_MAX_QUERIES_PER_THREAD = 8;

export interface ThreadTimelineVisitedPage {
  rows: TimelineRow[];
  olderCursor: TimelinePaginationCursor | null;
}

export interface ThreadTimelineHistoryGeneration {
  readonly value: symbol;
}

export interface ThreadTimelineVisitedPages {
  historySnapshot?: string;
  latestWindowEndSequence: number | null;
  pages: ThreadTimelineVisitedPage[];
  surfaceKey: string;
}

interface ThreadTimelineVisitedPagesCacheEntry extends ThreadTimelineVisitedPages {
  accessedAt: number;
  bytes: number;
  historyGeneration: ThreadTimelineHistoryGeneration;
}

interface CompletedThreadTimelineDetailCacheEntry {
  accessedAt: number;
  bytes: number;
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity;
  response: TimelineTurnSummaryDetailsResponse;
}

const threadOpenCacheTouchesByClient = new WeakMap<QueryClient, Set<string>>();

const threadOpenPreloadTargetsByClient = new WeakMap<
  QueryClient,
  ReadonlySet<string>
>();

const visitedPagesByClient = new WeakMap<
  QueryClient,
  Map<string, ThreadTimelineVisitedPagesCacheEntry>
>();

const completedDetailsByClient = new WeakMap<
  QueryClient,
  Map<string, Map<string, CompletedThreadTimelineDetailCacheEntry>>
>();

const timelineRuntimeIdsByClient = new WeakMap<
  QueryClient,
  Map<string, string>
>();

const historyGenerationsByClient = new WeakMap<
  QueryClient,
  Map<string, ThreadTimelineHistoryGeneration>
>();

const runtimeIdsByClient = new WeakMap<QueryClient, string>();

const runtimeChangedClients = new WeakSet<QueryClient>();

const historySnapshotsByClient = new WeakMap<
  QueryClient,
  Map<string, string | undefined>
>();

function resolveThreadOpenCacheMaxThreads(): number {
  return getMediaQuerySnapshot(POINTER_COARSE_QUERY)
    ? COARSE_POINTER_THREAD_OPEN_CACHE_MAX_THREADS
    : THREAD_OPEN_CACHE_MAX_THREADS;
}

function rememberBounded<T>(
  queryClient: QueryClient,
  entries: Map<string, T>,
  key: string,
  value: T,
): void {
  entries.delete(key);
  entries.set(key, value);

  const retained = threadOpenPreloadTargetsByClient.get(queryClient);
  const maxEntries = resolveThreadOpenCacheMaxThreads() + (retained?.size ?? 0);

  for (const candidate of entries.keys()) {
    if (entries.size <= maxEntries) break;

    if (!retained?.has(candidate)) entries.delete(candidate);
  }
}

function utf8Bytes(value: unknown): number {
  return serializedByteLength(JSON.stringify(value));
}

export function hasThreadOpenDisplay(
  queryClient: QueryClient,
  projectId: string,
  threadId: string,
): boolean {
  const bootstrap = queryClient.getQueryState<ThreadWithIncludesResponse>(
    threadDetailBootstrapQueryKey(threadId),
  );

  const timeline = queryClient.getQueryState<ThreadTimelineResponse>(
    threadTimelineQueryKey(threadId),
  );

  if (
    bootstrap?.data?.id !== threadId ||
    bootstrap.data.projectId !== projectId ||
    [bootstrap.error, timeline?.error].some(
      (error) => error instanceof OmnyoHttpError && error.status === 404,
    )
  )
    return false;

  const knownRuntimeId = getThreadOpenRuntimeId(queryClient);

  const runtimeId =
    queryClient.getQueryData<string>(threadOpenRuntimeIdentityQueryKey()) ??
    knownRuntimeId ??
    getThreadTimelineRuntimeId(queryClient, threadId);

  return (
    runtimeId !== undefined &&
    timeline?.data?.runtimeId === runtimeId &&
    (knownRuntimeId === undefined || knownRuntimeId === runtimeId) &&
    isThreadTimelineForRuntimeCurrent(queryClient, threadId, runtimeId)
  );
}

export function admitThreadTimelineHistory(
  queryClient: QueryClient,
  threadId: string,
  response: ThreadTimelineResponse,
): void {
  let snapshots = historySnapshotsByClient.get(queryClient);

  if (!snapshots) {
    snapshots = new Map();
    historySnapshotsByClient.set(queryClient, snapshots);
  }

  const snapshot = response.timelinePage.historySnapshot;

  if (
    snapshots.has(threadId) &&
    !areTimelineHistorySnapshotsCompatible(snapshots.get(threadId), snapshot)
  ) {
    purgeThreadOpenHistoryCache(queryClient, threadId);
  }

  rememberBounded(queryClient, snapshots, threadId, snapshot);
}

export function pruneExpiredThreadPayloadCaches(
  queryClient: QueryClient,
  now: number = Date.now(),
): number {
  let evictedCount = 0;
  const visitedEntries = visitedPagesByClient.get(queryClient);

  if (visitedEntries) {
    for (const [threadId, entry] of visitedEntries) {
      if (
        now - entry.accessedAt > THREAD_OPEN_CACHE_GC_MS &&
        !isThreadOpenCacheActive(queryClient, threadId)
      ) {
        visitedEntries.delete(threadId);
        evictedCount += 1;
      }
    }
  }

  const detailsByThread = completedDetailsByClient.get(queryClient);

  if (detailsByThread) {
    for (const [threadId, detailEntries] of detailsByThread) {
      if (isThreadOpenCacheActive(queryClient, threadId)) continue;

      for (const [key, entry] of detailEntries) {
        if (now - entry.accessedAt > THREAD_OPEN_CACHE_GC_MS) {
          detailEntries.delete(key);
          evictedCount += 1;
        }
      }

      if (detailEntries.size === 0) {
        detailsByThread.delete(threadId);
      }
    }
  }

  return evictedCount;
}

export function evictInactiveThreadPayloadCaches(
  queryClient: QueryClient,
  threadId: string,
): void {
  if (isThreadOpenCacheActive(queryClient, threadId)) return;

  visitedPagesByClient.get(queryClient)?.delete(threadId);
  completedDetailsByClient.get(queryClient)?.delete(threadId);
  queryClient.removeQueries({
    queryKey: threadTimelineQueryKey(threadId),
    exact: true,
    type: "inactive",
  });
  queryClient.removeQueries({
    queryKey: threadDetailBootstrapQueryKey(threadId),
    exact: true,
    type: "inactive",
  });
  queryClient.removeQueries({
    queryKey: threadPluginBootstrapQueryKey(threadId),
    exact: true,
    type: "inactive",
  });
  queryClient.removeQueries({
    queryKey: threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId),
    type: "inactive",
  });
}

function createThreadTimelineHistoryGeneration(): ThreadTimelineHistoryGeneration {
  return { value: Symbol() };
}

function historyGenerationsForClient(
  queryClient: QueryClient,
): Map<string, ThreadTimelineHistoryGeneration> {
  let generations = historyGenerationsByClient.get(queryClient);

  if (!generations) {
    generations = new Map();
    historyGenerationsByClient.set(queryClient, generations);
  }

  return generations;
}

export function getThreadTimelineHistoryGeneration(
  queryClient: QueryClient,
  threadId: string,
): ThreadTimelineHistoryGeneration {
  const generations = historyGenerationsForClient(queryClient);
  const current = generations.get(threadId);

  if (current) {
    rememberBounded(queryClient, generations, threadId, current);

    return current;
  }

  const generation = createThreadTimelineHistoryGeneration();
  rememberBounded(queryClient, generations, threadId, generation);

  return generation;
}

function advanceThreadTimelineHistoryGeneration(
  queryClient: QueryClient,
  threadId: string,
): void {
  rememberBounded(
    queryClient,
    historyGenerationsForClient(queryClient),
    threadId,
    createThreadTimelineHistoryGeneration(),
  );
}

export function getThreadTimelineRuntimeId(
  queryClient: QueryClient,
  threadId: string,
): string | undefined {
  return timelineRuntimeIdsByClient.get(queryClient)?.get(threadId);
}

export function isThreadTimelineForRuntimeCurrent(
  queryClient: QueryClient,
  threadId: string,
  runtimeId?: string,
): boolean {
  const timelineRuntimeId = getThreadTimelineRuntimeId(queryClient, threadId);
  const knownRuntimeId = getThreadOpenRuntimeId(queryClient);

  if (runtimeId !== undefined) {
    return (
      timelineRuntimeId === runtimeId ||
      (timelineRuntimeId === undefined &&
        !runtimeChangedClients.has(queryClient))
    );
  }

  return (
    !runtimeChangedClients.has(queryClient) &&
    (timelineRuntimeId === undefined ||
      knownRuntimeId === undefined ||
      timelineRuntimeId === knownRuntimeId)
  );
}

export function rememberThreadTimelineRuntimeId(
  queryClient: QueryClient,
  threadId: string,
  runtimeId: string,
): void {
  let runtimeIds = timelineRuntimeIdsByClient.get(queryClient);

  if (!runtimeIds) {
    runtimeIds = new Map();
    timelineRuntimeIdsByClient.set(queryClient, runtimeIds);
  }

  rememberBounded(queryClient, runtimeIds, threadId, runtimeId);
}

export function rememberThreadOpenRuntimeId(
  queryClient: QueryClient,
  runtimeId: string,
): void {
  if (!runtimeIdsByClient.has(queryClient)) {
    runtimeIdsByClient.set(queryClient, runtimeId);
  }
}

export function getThreadOpenRuntimeId(
  queryClient: QueryClient,
): string | undefined {
  return runtimeIdsByClient.get(queryClient);
}

function isThreadOpenCacheActive(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  const queryCache = queryClient.getQueryCache();

  return (
    queryCache
      .get(
        queryClient.defaultQueryOptions({
          queryKey: threadTimelineQueryKey(threadId),
        }).queryHash,
      )
      ?.isActive() === true ||
    queryCache
      .get(
        queryClient.defaultQueryOptions({
          queryKey: threadDetailBootstrapQueryKey(threadId),
        }).queryHash,
      )
      ?.isActive() === true
  );
}

function removeThreadOpenMemoryCaches(
  queryClient: QueryClient,
  threadId: string,
): void {
  visitedPagesByClient.get(queryClient)?.delete(threadId);
  completedDetailsByClient.get(queryClient)?.delete(threadId);
}

function evictThreadOpenCache(
  queryClient: QueryClient,
  touched: Set<string>,
): void {
  const retained = threadOpenPreloadTargetsByClient.get(queryClient);
  const maxThreads = resolveThreadOpenCacheMaxThreads() + (retained?.size ?? 0);

  for (const threadId of touched) {
    if (touched.size <= maxThreads) return;

    if (
      retained?.has(threadId) ||
      isThreadOpenCacheActive(queryClient, threadId) ||
      isThreadViewKept(threadId)
    )
      continue;

    queryClient.removeQueries({
      queryKey: threadTimelineQueryKeyPrefix(threadId),
      type: "inactive",
    });
    queryClient.removeQueries({
      queryKey: threadDetailBootstrapQueryKey(threadId),
      exact: true,
      type: "inactive",
    });
    queryClient.removeQueries({
      queryKey: threadPluginBootstrapQueryKey(threadId),
      exact: true,
      type: "inactive",
    });
    queryClient.removeQueries({
      queryKey: threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId),
      type: "inactive",
    });
    removeThreadOpenMemoryCaches(queryClient, threadId);
    touched.delete(threadId);
  }
}

export function retainThreadOpenPreloadTargets(
  queryClient: QueryClient,
  threadIds: ReadonlySet<string>,
): void {
  threadOpenPreloadTargetsByClient.set(queryClient, threadIds);
  pruneExpiredThreadPayloadCaches(queryClient);
  const touched = threadOpenCacheTouchesByClient.get(queryClient);

  if (touched) evictThreadOpenCache(queryClient, touched);
}

export function touchThreadOpenCache(
  queryClient: QueryClient,
  threadId: string,
): void {
  let touched = threadOpenCacheTouchesByClient.get(queryClient);

  if (touched === undefined) {
    touched = new Set();
    threadOpenCacheTouchesByClient.set(queryClient, touched);
  }

  touched.delete(threadId);
  touched.add(threadId);
  evictThreadOpenCache(queryClient, touched);

  const retained = threadOpenPreloadTargetsByClient.get(queryClient);
  const maxThreads = resolveThreadOpenCacheMaxThreads() + (retained?.size ?? 0);

  for (const entries of [
    visitedPagesByClient.get(queryClient),
    completedDetailsByClient.get(queryClient),
  ]) {
    if (!entries) continue;

    for (const candidate of entries.keys()) {
      if (entries.size <= maxThreads) break;

      if (
        !retained?.has(candidate) &&
        !isThreadOpenCacheActive(queryClient, candidate) &&
        !isThreadViewKept(candidate)
      ) {
        entries.delete(candidate);
      }
    }
  }
}

export function normalizeThreadTimelineVisitedPages(
  pages: readonly ThreadTimelineVisitedPage[],
): { bytes: number; pages: ThreadTimelineVisitedPage[] } | null {
  const retained: ThreadTimelineVisitedPage[] = [];
  let bytes = 0;

  for (const page of pages.slice(0, THREAD_TIMELINE_PAGE_CACHE_MAX_PAGES)) {
    const pageBytes = utf8Bytes(page);

    if (
      retained.length === 0 &&
      pageBytes > THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES
    ) {
      return null;
    }

    if (bytes + pageBytes > THREAD_TIMELINE_PAGE_CACHE_MAX_BYTES) break;
    retained.push({ rows: [...page.rows], olderCursor: page.olderCursor });
    bytes += pageBytes;
  }

  return retained.length === 0 ? null : { bytes, pages: retained };
}

function areVisitedPagesEquivalent(
  left: readonly ThreadTimelineVisitedPage[],
  right: readonly ThreadTimelineVisitedPage[],
): boolean {
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    const leftPage = left[index];
    const rightPage = right[index];

    if (
      !leftPage ||
      !rightPage ||
      leftPage.olderCursor?.anchorSeq !== rightPage.olderCursor?.anchorSeq ||
      leftPage.olderCursor?.anchorId !== rightPage.olderCursor?.anchorId ||
      leftPage.rows.length !== rightPage.rows.length
    ) {
      return false;
    }

    for (let rowIndex = 0; rowIndex < leftPage.rows.length; rowIndex += 1) {
      if (leftPage.rows[rowIndex] !== rightPage.rows[rowIndex]) {
        return false;
      }
    }
  }

  return true;
}

export function rememberThreadTimelineVisitedPages(
  queryClient: QueryClient,
  threadId: string,
  pages: ThreadTimelineVisitedPages & {
    historyGeneration: ThreadTimelineHistoryGeneration;
  },
): void {
  if (
    getThreadTimelineHistoryGeneration(queryClient, threadId) !==
    pages.historyGeneration
  ) {
    return;
  }

  let entries = visitedPagesByClient.get(queryClient);
  const existing = entries?.get(threadId);

  if (
    existing !== undefined &&
    existing.historyGeneration === pages.historyGeneration &&
    existing.surfaceKey === pages.surfaceKey &&
    existing.historySnapshot === pages.historySnapshot &&
    existing.latestWindowEndSequence === pages.latestWindowEndSequence &&
    areVisitedPagesEquivalent(existing.pages, pages.pages)
  ) {
    entries?.delete(threadId);
    entries?.set(threadId, { ...existing, accessedAt: Date.now() });
    touchThreadOpenCache(queryClient, threadId);

    return;
  }

  const normalized = normalizeThreadTimelineVisitedPages(pages.pages);

  if (!entries) {
    entries = new Map();
    visitedPagesByClient.set(queryClient, entries);
  }

  if (!normalized) {
    entries.delete(threadId);

    return;
  }

  rememberBounded(queryClient, entries, threadId, {
    ...pages,
    pages: normalized.pages,
    accessedAt: Date.now(),
    bytes: normalized.bytes,
    historyGeneration: pages.historyGeneration,
  });
  touchThreadOpenCache(queryClient, threadId);
}

export function restoreThreadTimelineVisitedPages(
  queryClient: QueryClient,
  threadId: string,
  { surfaceKey }: { surfaceKey: string },
): ThreadTimelineVisitedPages | null {
  const entries = visitedPagesByClient.get(queryClient);
  const entry = entries?.get(threadId);

  if (!entry) return null;

  if (
    Date.now() - entry.accessedAt > THREAD_OPEN_CACHE_GC_MS ||
    entry.surfaceKey !== surfaceKey ||
    entry.historyGeneration !==
      getThreadTimelineHistoryGeneration(queryClient, threadId)
  ) {
    entries?.delete(threadId);

    return null;
  }

  entries?.delete(threadId);
  entries?.set(threadId, { ...entry, accessedAt: Date.now() });

  return {
    historySnapshot: entry.historySnapshot,
    latestWindowEndSequence: entry.latestWindowEndSequence,
    pages: entry.pages,
    surfaceKey: entry.surfaceKey,
  };
}

function detailIdentityKey(
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity,
): string {
  return JSON.stringify([
    identity.turnId,
    identity.sourceSeqStart,
    identity.sourceSeqEnd,
    identity.itemId,
  ]);
}

function isCompletedDetailRow(row: TimelineRow): boolean {
  if ("contentDeferred" in row && row.contentDeferred === true) return false;

  switch (row.kind) {
    case "conversation":
      return row.turnRequest === null;
    case "system":
    case "work":
      return row.status === "completed";
    case "turn":
      return (
        row.status === "completed" &&
        (row.children === null || row.children.every(isCompletedDetailRow))
      );
    default:
      return false;
  }
}

function isCompletedImmutableDetailResponse(
  response: TimelineTurnSummaryDetailsResponse,
): boolean {
  return response.rows.length > 0 && response.rows.every(isCompletedDetailRow);
}

function detailEntriesForThread(
  queryClient: QueryClient,
  threadId: string,
  create: boolean,
): Map<string, CompletedThreadTimelineDetailCacheEntry> | undefined {
  let byThread = completedDetailsByClient.get(queryClient);

  if (!byThread && create) {
    byThread = new Map();
    completedDetailsByClient.set(queryClient, byThread);
  }

  let entries = byThread?.get(threadId);

  if (!entries && create) {
    entries = new Map();
    rememberBounded(queryClient, byThread!, threadId, entries);
  } else if (entries && byThread) {
    rememberBounded(queryClient, byThread, threadId, entries);
  }

  return entries;
}

export function rememberCompletedThreadTimelineDetails({
  identity,
  queryClient,
  response,
}: {
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity;
  queryClient: QueryClient;
  response: TimelineTurnSummaryDetailsResponse;
}): void {
  if (!isCompletedImmutableDetailResponse(response)) return;
  const bytes = utf8Bytes(response);

  if (bytes > THREAD_TIMELINE_DETAIL_CACHE_MAX_BYTES_PER_QUERY) return;
  const entries = detailEntriesForThread(queryClient, identity.threadId, true);

  if (!entries) return;
  const key = detailIdentityKey(identity);
  entries.delete(key);
  entries.set(key, { accessedAt: Date.now(), bytes, identity, response });

  let totalBytes = Array.from(entries.values()).reduce(
    (total, entry) => total + entry.bytes,
    0,
  );

  while (
    entries.size > THREAD_TIMELINE_DETAIL_CACHE_MAX_QUERIES_PER_THREAD ||
    totalBytes > THREAD_TIMELINE_DETAIL_CACHE_MAX_BYTES_PER_THREAD
  ) {
    const oldestEntry = entries.entries().next().value;

    if (!oldestEntry || oldestEntry[0] === key) break;
    const [oldestKey, oldest] = oldestEntry;
    totalBytes -= oldest.bytes;
    entries.delete(oldestKey);
    queryClient.removeQueries({
      queryKey: threadTimelineTurnSummaryDetailsQueryKey(oldest.identity),
      exact: true,
      type: "inactive",
    });
  }
}

export function getCompletedThreadTimelineDetails({
  identity,
  queryClient,
}: {
  identity: ThreadTimelineTurnSummaryDetailsQueryIdentity;
  queryClient: QueryClient;
}): {
  dataUpdatedAt: number;
  response: TimelineTurnSummaryDetailsResponse;
} | null {
  const entries = detailEntriesForThread(queryClient, identity.threadId, false);
  const key = detailIdentityKey(identity);
  const entry = entries?.get(key);

  if (!entry) return null;

  if (Date.now() - entry.accessedAt > THREAD_OPEN_CACHE_GC_MS) {
    entries?.delete(key);

    return null;
  }

  entries?.delete(key);
  entries?.set(key, { ...entry, accessedAt: Date.now() });

  return { dataUpdatedAt: entry.accessedAt, response: entry.response };
}

export function purgeThreadOpenHistoryCache(
  queryClient: QueryClient,
  threadId: string,
  { removeTimeline = false }: { removeTimeline?: boolean } = {},
): void {
  advanceThreadTimelineHistoryGeneration(queryClient, threadId);
  removeThreadOpenMemoryCaches(queryClient, threadId);
  queryClient.removeQueries({
    queryKey: threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId),
  });

  if (removeTimeline) {
    timelineRuntimeIdsByClient.get(queryClient)?.delete(threadId);
    queryClient.removeQueries({
      queryKey: threadTimelineQueryKeyPrefix(threadId),
    });
    queryClient.removeQueries({
      queryKey: threadDetailBootstrapQueryKey(threadId),
      exact: true,
    });
    queryClient.removeQueries({
      queryKey: threadPluginBootstrapQueryKey(threadId),
      exact: true,
    });
  }
}

export function clearThreadOpenCachesForRuntimeChange(
  queryClient: QueryClient,
  runtimeId: string,
): void {
  if (runtimeIdsByClient.get(queryClient) === runtimeId) return;

  runtimeIdsByClient.set(queryClient, runtimeId);
  runtimeChangedClients.add(queryClient);
  historySnapshotsByClient.delete(queryClient);
  threadOpenCacheTouchesByClient.delete(queryClient);
  visitedPagesByClient.delete(queryClient);
  completedDetailsByClient.delete(queryClient);
  historyGenerationsByClient.delete(queryClient);
  void queryClient.resetQueries({
    queryKey: allThreadTimelineQueryKeyPrefix(),
  });
  void queryClient.resetQueries({
    queryKey: allThreadDetailBootstrapQueryKeyPrefix(),
  });
  void queryClient.resetQueries({
    queryKey: allThreadPluginBootstrapQueryKeyPrefix(),
  });
  void queryClient.resetQueries({
    queryKey: allThreadTimelineTurnSummaryDetailsQueryKeyPrefix(),
  });
}

export function forgetThreadOpenCache(
  queryClient: QueryClient,
  threadId: string,
): void {
  clearThreadUiState(threadId);
  threadOpenCacheTouchesByClient.get(queryClient)?.delete(threadId);
  purgeThreadOpenHistoryCache(queryClient, threadId, { removeTimeline: true });
  queryClient.removeQueries({
    queryKey: threadDetailBootstrapQueryKey(threadId),
    exact: true,
  });
  queryClient.removeQueries({
    queryKey: threadPluginBootstrapQueryKey(threadId),
    exact: true,
  });
}

export function prewarmThreadOlderPage(
  queryClient: QueryClient,
  threadId: string,
  latest: ThreadTimelineResponse,
  signal: AbortSignal,
): Promise<void> {
  const cursor = latest.timelinePage.olderCursor;

  if (cursor === null || signal.aborted) return Promise.resolve();
  const queryKey = ["threadTimelineOlderPrewarm", threadId];

  const cancel = () => {
    void queryClient.cancelQueries({ queryKey, exact: true });
  };

  signal.addEventListener("abort", cancel, { once: true });

  return queryClient
    .prefetchQuery({
      queryKey,
      queryFn: async ({ signal: requestSignal }) => {
        await sdk.threads.timeline({
          threadId,
          beforeAnchorSeq: String(cursor.anchorSeq),
          beforeAnchorId: cursor.anchorId,
          segmentLimit: String(latest.timelinePage.segmentLimit),
          runtimeIdentity: "server-v1",
          deferContent: THREAD_TIMELINE_DEFER_CONTENT,
          priority: "background",
          signal: requestSignal,
        });

        return null;
      },
      staleTime: 0,
      gcTime: 0,
      retry: false,
    })
    .finally(() => signal.removeEventListener("abort", cancel));
}
