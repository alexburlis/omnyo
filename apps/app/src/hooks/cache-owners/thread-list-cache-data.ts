import type {
  InfiniteData,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import type { ThreadListEntry } from "@omnyo/domain";
import { patchCachedQueryData } from "./cache-effect-utils";

export type ThreadListCacheData =
  | ThreadListEntry[]
  | InfiniteData<ThreadListEntry[]>;

function isThreadListEntryArray(value: unknown): value is ThreadListEntry[] {
  return Array.isArray(value);
}

function isInfiniteThreadListData(
  value: unknown,
): value is InfiniteData<ThreadListEntry[]> {
  return (
    typeof value === "object" &&
    value !== null &&
    "pages" in value &&
    Array.isArray((value as { pages: unknown }).pages)
  );
}

export function* iterateThreadListCacheEntries(
  data: ThreadListCacheData | undefined,
): Iterable<ThreadListEntry> {
  if (!data) {
    return;
  }

  if (isThreadListEntryArray(data)) {
    for (const entry of data) {
      yield entry;
    }

    return;
  }

  for (const page of data.pages) {
    for (const entry of page) {
      yield entry;
    }
  }
}

function haveSameArrayElements<T>(
  previous: readonly T[],
  next: readonly T[],
): boolean {
  if (previous === next) return true;

  if (previous.length !== next.length) return false;

  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }

  return true;
}

function mapThreadListCacheData<T extends ThreadListCacheData>(
  data: T,
  mapper: (list: ThreadListEntry[], pageIndex: number) => ThreadListEntry[],
): T {
  if (isThreadListEntryArray(data)) {
    const nextList = mapper(data, 0);

    return (haveSameArrayElements(data, nextList) ? data : nextList) as T;
  }

  let pagesChanged = false;

  const nextPages = data.pages.map((page, pageIndex) => {
    const nextPage = mapper(page, pageIndex);

    if (haveSameArrayElements(page, nextPage)) {
      return page;
    }

    pagesChanged = true;

    return nextPage;
  });

  return pagesChanged ? ({ ...data, pages: nextPages } as T) : data;
}

function isThreadListCacheData(value: unknown): value is ThreadListCacheData {
  return isThreadListEntryArray(value) || isInfiniteThreadListData(value);
}

interface CachedThreadList {
  queryKey: QueryKey;
  data: ThreadListCacheData;
}

export type CachedThreadListSnapshot = CachedThreadList[];

interface ThreadListCacheQueryOptions {
  queryKey: QueryKey;
}

interface ApplyToCachedThreadListsOptions extends ThreadListCacheQueryOptions {
  mapper: (list: ThreadListEntry[]) => ThreadListEntry[];
}

export function getCachedThreadLists(
  queryClient: QueryClient,
  options: ThreadListCacheQueryOptions,
): CachedThreadList[] {
  const result: CachedThreadList[] = [];

  for (const [queryKey, data] of queryClient.getQueriesData({
    queryKey: options.queryKey,
  })) {
    if (!isThreadListCacheData(data)) {
      continue;
    }

    result.push({ queryKey, data });
  }

  return result;
}

export function restoreCachedThreadLists(
  queryClient: QueryClient,
  snapshot: CachedThreadListSnapshot,
  threadIds?: ReadonlySet<string>,
): void {
  for (const { queryKey, data } of snapshot) {
    if (threadIds === undefined) {
      patchCachedQueryData(queryClient, queryKey, data);
      continue;
    }

    patchCachedQueryData<ThreadListCacheData>(
      queryClient,
      queryKey,
      (current) => {
        if (!current) return current;
        const pages = isThreadListEntryArray(data) ? [data] : data.pages;

        return mapThreadListCacheData(current, (list, pageIndex) =>
          restoreRemovedThreadEntries(list, pages[pageIndex] ?? [], threadIds),
        );
      },
    );
  }
}

export function restoreRemovedThreadEntries(
  current: ThreadListEntry[],
  previous: ThreadListEntry[],
  threadIds: ReadonlySet<string>,
): ThreadListEntry[] {
  const restored = [...current];
  const firstSelected = previous.findIndex(({ id }) => threadIds.has(id));

  if (firstSelected < 0) return restored;

  const present = new Set(current.map(({ id }) => id));
  let successorId: string | undefined;
  let insertionIndex = restored.length;

  for (let index = previous.length - 1; index >= firstSelected; index--) {
    const thread = previous[index]!;

    if (present.has(thread.id)) {
      successorId = thread.id;
      continue;
    }

    if (!threadIds.has(thread.id)) continue;

    if (successorId !== undefined) {
      insertionIndex = restored.findIndex((entry) => entry.id === successorId);
      successorId = undefined;
    }

    restored.splice(insertionIndex, 0, thread);
    present.add(thread.id);
  }

  return restored;
}

export function applyToCachedThreadLists(
  queryClient: QueryClient,
  options: ApplyToCachedThreadListsOptions,
): void {
  for (const { queryKey, data } of getCachedThreadLists(queryClient, {
    queryKey: options.queryKey,
  })) {
    const next = mapThreadListCacheData(data, options.mapper);

    if (next !== data) {
      patchCachedQueryData(queryClient, queryKey, next);
    }
  }
}
