import type {
  ThreadTimelineResponse,
  TimelineRow,
} from "@omnyo/server-contract";
import { timelineRowsEnvelopeByteLength } from "./timeline-row-bytes.js";

export const TIMELINE_PROJECTION_FORMAT_VERSION = 5;

const DEFAULT_MAX_ENTRIES = 128;

const DEFAULT_MAX_ENTRY_BYTES = 1024 * 1024;

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

interface ThreadTimelineCacheOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxBytes?: number;
}

interface ThreadTimelineCache {
  get(threadId: string, key: string): ThreadTimelineResponse | undefined;
  getOrBuild(
    threadId: string,
    key: string,
    build: () => ThreadTimelineResponse,
    paramsKey?: string,
    expiresAt?: number | null,
  ): ThreadTimelineResponse;
  invalidateThread(threadId: string): void;
  readonly size: number;
}

interface ThreadTimelineCacheEntry {
  createdAt: number;
  expiresAt: number | null;
  paramsKey: string;
  response: ThreadTimelineResponse;
  threadId: string;
  weight: number;
}

export function createThreadTimelineCache(
  options: ThreadTimelineCacheOptions = {},
): ThreadTimelineCache {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  const entries = new Map<string, ThreadTimelineCacheEntry>();
  let retainedBytes = 0;

  function removeEntry(key: string): void {
    const entry = entries.get(key);

    if (entry === undefined) {
      return;
    }

    entries.delete(key);
    retainedBytes -= entry.weight;
  }

  function retain(key: string, entry: ThreadTimelineCacheEntry): void {
    removeEntry(key);

    if (entry.weight > maxEntryBytes || entry.weight > maxBytes) return;
    entries.set(key, entry);
    retainedBytes += entry.weight;

    while (entries.size > maxEntries || retainedBytes > maxBytes) {
      const oldest = entries.keys().next().value;

      if (oldest === undefined) break;
      removeEntry(oldest);
    }
  }

  function get(
    threadId: string,
    key: string,
  ): ThreadTimelineResponse | undefined {
    const now = Date.now();
    const cached = entries.get(key);

    if (cached !== undefined) {
      if (cached.threadId !== threadId) return undefined;

      if (
        cached.createdAt <= now &&
        (cached.expiresAt === null || cached.expiresAt > now)
      ) {
        entries.delete(key);
        entries.set(key, cached);

        return cached.response;
      }

      removeEntry(key);
    }

    return undefined;
  }

  return {
    get,
    getOrBuild(threadId, key, build, paramsKey = key, expiresAt = null) {
      const cached = get(threadId, key);

      if (cached !== undefined) return cached;
      const value = build();
      const weight = timelineRowsEnvelopeByteLength(value);
      const createdAt = Date.now();

      for (const [previousKey, entry] of entries) {
        if (entry.threadId === threadId && entry.paramsKey === paramsKey)
          removeEntry(previousKey);
      }

      if (expiresAt !== null && expiresAt <= createdAt) return value;
      retain(key, {
        response: value,
        threadId,
        paramsKey,
        weight,
        createdAt,
        expiresAt,
      });

      return value;
    },
    invalidateThread(threadId) {
      for (const [key, entry] of entries) {
        if (entry.threadId === threadId) {
          removeEntry(key);
        }
      }
    },
    get size() {
      return entries.size;
    },
  };
}

interface TimelineLatestRows {
  maxSeq: number;
  revision?: string;
  rows: readonly TimelineRow[];
}

interface TimelineLatestRowsCache {
  get(
    threadId: string,
    paramsKey: string,
    maxSeq: number,
    revision?: string,
  ): TimelineLatestRows | undefined;
  invalidateThread(threadId: string): void;
  set(threadId: string, paramsKey: string, value: TimelineLatestRows): void;
  readonly size: number;
}

export function createTimelineLatestRowsCache(
  options: {
    maxEntries?: number;
    ringSize?: number;
    maxEntryBytes?: number;
    maxBytes?: number;
  } = {},
): TimelineLatestRowsCache {
  const maxEntries = options.maxEntries ?? 64;
  const ringSize = options.ringSize ?? 4;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  const entries = new Map<
    string,
    {
      ring: { value: TimelineLatestRows; weight: number }[];
      weight: number;
      threadId: string;
    }
  >();

  let retainedBytes = 0;

  const removeEntry = (paramsKey: string): void => {
    const entry = entries.get(paramsKey);

    if (entry === undefined) return;
    entries.delete(paramsKey);
    retainedBytes -= entry.weight;
  };

  const evict = (): void => {
    while (entries.size > maxEntries || retainedBytes > maxBytes) {
      const oldest = entries.keys().next().value;

      if (oldest === undefined) break;
      removeEntry(oldest);
    }
  };

  return {
    get(threadId, paramsKey, maxSeq, revision) {
      const entry = entries.get(paramsKey);

      if (entry === undefined || entry.threadId !== threadId) return undefined;
      entries.delete(paramsKey);
      entries.set(paramsKey, entry);

      return entry.ring.find(
        (snapshot) =>
          snapshot.value.maxSeq === maxSeq &&
          snapshot.value.revision === revision,
      )?.value;
    },
    invalidateThread(threadId) {
      for (const [paramsKey, entry] of entries) {
        if (entry.threadId === threadId) removeEntry(paramsKey);
      }
    },
    set(threadId, paramsKey, value) {
      const weight = timelineRowsEnvelopeByteLength(value);
      let entry = entries.get(paramsKey);

      if (entry !== undefined && entry.threadId !== threadId) {
        removeEntry(paramsKey);
        entry = undefined;
      }

      if (entry !== undefined) {
        const index = entry.ring.findIndex(
          (snapshot) =>
            snapshot.value.maxSeq === value.maxSeq &&
            snapshot.value.revision === value.revision,
        );

        if (index !== -1) {
          const [removed] = entry.ring.splice(index, 1);

          if (removed !== undefined) {
            entry.weight -= removed.weight;
            retainedBytes -= removed.weight;
          }
        }
      }

      if (weight > maxEntryBytes || weight > maxBytes) {
        if (entry !== undefined && entry.ring.length === 0)
          removeEntry(paramsKey);

        return;
      }

      if (entry === undefined) entry = { ring: [], weight: 0, threadId };

      if (ringSize <= 0) {
        entries.delete(paramsKey);
        entries.set(paramsKey, entry);
        evict();

        return;
      }

      while (entry.ring.length >= ringSize) {
        const [removed] = entry.ring.splice(0, 1);

        if (removed !== undefined) {
          entry.weight -= removed.weight;
          retainedBytes -= removed.weight;
        }
      }

      entry.ring.push({ value, weight });
      entry.weight += weight;
      retainedBytes += weight;
      entries.delete(paramsKey);
      entries.set(paramsKey, entry);
      evict();
    },
    get size() {
      return entries.size;
    },
  };
}
