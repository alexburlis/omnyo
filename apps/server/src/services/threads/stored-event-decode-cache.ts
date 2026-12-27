import type { DbConnection, StoredEventRow } from "@omnyo/db";
import type { ThreadEvent } from "@omnyo/domain";
import { parseStoredEvent } from "./thread-data.js";
import { ThreadHistoryCacheRegistry } from "./thread-history-cache-registry.js";

interface StoredEventDecodeEntry {
  data: string;
  event: ThreadEvent;
  providerThreadId: string | null;
  scopeKind: StoredEventRow["scopeKind"];
  threadId: string;
  turnId: string | null;
  type: StoredEventRow["type"];
}

interface DecodeGeneration {
  threads: Map<
    string,
    { entries: Map<string, StoredEventDecodeEntry>; dataChars: number }
  >;
  dataChars: number;
  entryCount: number;
}

function emptyGeneration(): DecodeGeneration {
  return { threads: new Map(), dataChars: 0, entryCount: 0 };
}

interface StoredEventDecodeCache {
  current: DecodeGeneration;
  previous: DecodeGeneration;
}

export const STORED_EVENT_DECODE_CACHE_MAX_ENTRIES = 100_000;

export const STORED_EVENT_DECODE_CACHE_MAX_DATA_CHARS = 8_000_000;

const decodeCaches = new ThreadHistoryCacheRegistry<StoredEventDecodeCache>(
  () => ({
    current: emptyGeneration(),
    previous: emptyGeneration(),
  }),
);

let freezeDecodedEvents = false;

export function setStoredEventDecodeCacheFreezeForTesting(
  enabled: boolean,
): void {
  freezeDecodedEvents = enabled;
}

export function clearStoredEventDecodeCache(db: DbConnection): void {
  decodeCaches.delete(db);
}

export function forgetStoredEventDecodes(
  db: DbConnection,
  threadId: string,
): void {
  const cache = decodeCaches.get(db);

  if (cache === undefined) return;

  for (const generation of [cache.current, cache.previous]) {
    const thread = generation.threads.get(threadId);

    if (thread === undefined) continue;
    generation.threads.delete(threadId);
    generation.dataChars -= thread.dataChars;
    generation.entryCount -= thread.entries.size;
  }
}

export function readStoredEventDecodeCacheSize(db: DbConnection): {
  dataChars: number;
  entryCount: number;
} {
  const cache = decodeCaches.get(db);

  if (cache === undefined) {
    return { dataChars: 0, entryCount: 0 };
  }

  return {
    dataChars: cache.current.dataChars + cache.previous.dataChars,
    entryCount: cache.current.entryCount + cache.previous.entryCount,
  };
}

function deepFreeze(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return;
  }

  Object.freeze(value);

  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
}

function entryMatchesRow(
  entry: StoredEventDecodeEntry,
  row: StoredEventRow,
): boolean {
  return (
    entry.type === row.type &&
    entry.threadId === row.threadId &&
    entry.providerThreadId === row.providerThreadId &&
    entry.scopeKind === row.scopeKind &&
    entry.turnId === row.turnId &&
    entry.data === row.data
  );
}

function getDecodeCache(db: DbConnection): StoredEventDecodeCache {
  return decodeCaches.getOrCreate(db);
}

function rememberEntry(
  cache: StoredEventDecodeCache,
  rowId: string,
  entry: StoredEventDecodeEntry,
): void {
  const generationEntryLimit = STORED_EVENT_DECODE_CACHE_MAX_ENTRIES / 2;
  const generationDataCharLimit = STORED_EVENT_DECODE_CACHE_MAX_DATA_CHARS / 2;

  if (entry.data.length > generationDataCharLimit) {
    return;
  }

  let thread = cache.current.threads.get(entry.threadId);
  const replaced = thread?.entries.get(rowId);

  if (thread !== undefined && replaced !== undefined) {
    thread.entries.delete(rowId);
    thread.dataChars -= replaced.data.length;
    cache.current.dataChars -= replaced.data.length;
    cache.current.entryCount--;
  }

  if (
    cache.current.entryCount >= generationEntryLimit ||
    cache.current.dataChars + entry.data.length > generationDataCharLimit
  ) {
    cache.previous = cache.current;
    cache.current = emptyGeneration();
    thread = undefined;
  }

  if (thread === undefined) {
    thread = { entries: new Map(), dataChars: 0 };
    cache.current.threads.set(entry.threadId, thread);
  }

  thread.entries.set(rowId, entry);
  thread.dataChars += entry.data.length;
  cache.current.dataChars += entry.data.length;
  cache.current.entryCount++;
}

export function decodeStoredEventRowCached(
  db: DbConnection,
  row: StoredEventRow,
): ThreadEvent {
  const cache = getDecodeCache(db);
  const current = cache.current.threads.get(row.threadId)?.entries.get(row.id);

  if (current !== undefined && entryMatchesRow(current, row)) {
    return current.event;
  }

  const previous = cache.previous.threads
    .get(row.threadId)
    ?.entries.get(row.id);

  if (previous !== undefined && entryMatchesRow(previous, row)) {
    rememberEntry(cache, row.id, previous);

    return previous.event;
  }

  const event = parseStoredEvent(row);

  if (freezeDecodedEvents) {
    deepFreeze(event);
  }

  const entry: StoredEventDecodeEntry = {
    data: row.data,
    event,
    providerThreadId: row.providerThreadId,
    scopeKind: row.scopeKind,
    threadId: row.threadId,
    turnId: row.turnId,
    type: row.type,
  };

  rememberEntry(cache, row.id, entry);

  return event;
}
