import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  TeamMeResponse,
  ThreadTimelineResponse,
  ThreadWithIncludesResponse,
} from "@omnyo/server-contract";
import {
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  isForegroundThreadOpenBusy,
  whenForegroundThreadIdle,
} from "@/lib/foreground-thread-priority";
import { serializedByteLength } from "./serialized-byte-length";
import { teamMeQueryKey } from "./team-cache-owner";
import { ingestThreadDetailBootstrap } from "./thread-detail-cache-owner";
import {
  THREAD_TIMELINE_DISPLAY_CACHE_MAX_AGE_MS,
  admitThreadTimelineHistory,
  exceedsTimelineRowsTextBudget,
  getThreadOpenRuntimeId,
  getThreadTimelineRuntimeId,
  rememberThreadTimelineRuntimeId,
} from "./thread-open-cache-owner";

import {
  THREAD_OPEN_SNAPSHOT_DATABASE,
  THREAD_OPEN_SNAPSHOT_STORE,
  THREAD_OPEN_SNAPSHOT_DATABASE_VERSION,
} from "./thread-open-snapshot-storage-contract";

export {
  THREAD_OPEN_SNAPSHOT_DATABASE,
  THREAD_OPEN_SNAPSHOT_STORE,
} from "./thread-open-snapshot-storage-contract";

export const THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES = 2 * 1024 * 1024;

export const THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS = 2_000;

export const THREAD_OPEN_SNAPSHOT_WRITE_IDLE_TIMEOUT_MS = 5_000;

export const THREAD_OPEN_SNAPSHOT_ACTIVE_WRITE_INTERVAL_MS = 15_000;

const SNAPSHOT_SCHEMA_VERSION = 3;

function snapshotAccount(queryClient: QueryClient): string | null {
  const me = queryClient.getQueryState<TeamMeResponse>(teamMeQueryKey());

  if (me?.status !== "success" || me.isInvalidated || !me.data?.userId)
    return null;

  return JSON.stringify([me.data.userId, me.data.relayUserId, me.data.role]);
}

interface SnapshotRecord {
  schema: typeof SNAPSHOT_SCHEMA_VERSION;
  key: string;
  account: string;
  origin: string;
  threadId: string;
  runtimeId: string;
  savedAt: number;
  bootstrap: unknown;
  timeline: unknown;
}

interface ThreadOpenSnapshot {
  bootstrap: ThreadWithIncludesResponse;
  runtimeId: string;
  savedAt: number;
  timeline: ThreadTimelineResponse;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSnapshotRecord(value: unknown): SnapshotRecord | null {
  if (!isPlainObject(value)) return null;

  if (
    value.schema !== SNAPSHOT_SCHEMA_VERSION ||
    typeof value.account !== "string" ||
    typeof value.key !== "string" ||
    value.key.length === 0 ||
    typeof value.origin !== "string" ||
    value.origin.length === 0 ||
    typeof value.threadId !== "string" ||
    value.threadId.length === 0 ||
    typeof value.runtimeId !== "string" ||
    value.runtimeId.length === 0 ||
    typeof value.savedAt !== "number" ||
    !Number.isSafeInteger(value.savedAt) ||
    value.savedAt < 0
  ) {
    return null;
  }

  return {
    schema: SNAPSHOT_SCHEMA_VERSION,
    key: value.key,
    account: value.account,
    origin: value.origin,
    threadId: value.threadId,
    runtimeId: value.runtimeId,
    savedAt: value.savedAt,
    bootstrap: value.bootstrap,
    timeline: value.timeline,
  };
}

function snapshotKey(origin: string, threadId: string): string {
  return `${origin}\u0000${threadId}`;
}

function currentOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let databasePromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise !== null) return databasePromise;

  databasePromise =
    typeof indexedDB === "undefined"
      ? Promise.resolve(null)
      : new Promise<IDBDatabase | null>((resolve) => {
          let request: IDBOpenDBRequest;

          try {
            request = indexedDB.open(
              THREAD_OPEN_SNAPSHOT_DATABASE,
              THREAD_OPEN_SNAPSHOT_DATABASE_VERSION,
            );
          } catch {
            resolve(null);

            return;
          }

          request.onupgradeneeded = () => {
            if (
              !request.result.objectStoreNames.contains(
                THREAD_OPEN_SNAPSHOT_STORE,
              )
            )
              request.result.createObjectStore(THREAD_OPEN_SNAPSHOT_STORE, {
                keyPath: "key",
              });
          };

          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
          request.onblocked = () => resolve(null);
        });

  return databasePromise;
}

const pendingReads = new Map<string, Promise<SnapshotRecord | null>>();

const MAX_ATTEMPTED_SEED_IDS = 256;

const attemptedSeedIdsByClient = new WeakMap<QueryClient, Set<string>>();

export function resetThreadOpenSnapshotsForTest(): void {
  databasePromise = null;
  pendingReads.clear();
}

function readThreadOpenSnapshot(
  threadId: string,
): Promise<SnapshotRecord | null> {
  const origin = currentOrigin();

  if (origin === null) return Promise.resolve(null);

  const key = snapshotKey(origin, threadId);
  const existing = pendingReads.get(key);

  if (existing) return existing;

  const read = readRecord(key).finally(() => pendingReads.delete(key));
  pendingReads.set(key, read);

  return read;
}

async function readRecord(key: string): Promise<SnapshotRecord | null> {
  const database = await openDatabase();

  if (database === null) return null;

  try {
    const value = await requestResult(
      database
        .transaction(THREAD_OPEN_SNAPSHOT_STORE, "readonly")
        .objectStore(THREAD_OPEN_SNAPSHOT_STORE)
        .get(key),
    );

    return parseSnapshotRecord(value);
  } catch {
    return null;
  }
}

function hasValidRowEnvelopes(rows: unknown[]): boolean {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];

    if (
      !isPlainObject(row) ||
      typeof row.id !== "string" ||
      typeof row.kind !== "string"
    ) {
      return false;
    }
  }

  return true;
}

function isSnapshotBootstrap(
  value: unknown,
  threadId: string,
): value is ThreadWithIncludesResponse {
  return (
    isPlainObject(value) &&
    value.id === threadId &&
    typeof value.projectId === "string" &&
    value.archivedAt === null
  );
}

function isSnapshotTimeline(
  value: unknown,
  runtimeId: string,
): value is ThreadTimelineResponse {
  return (
    isPlainObject(value) &&
    value.runtimeId === runtimeId &&
    value.delta === undefined &&
    typeof value.maxSeq === "number" &&
    Number.isFinite(value.maxSeq) &&
    Array.isArray(value.rows) &&
    hasValidRowEnvelopes(value.rows) &&
    isPlainObject(value.timelinePage) &&
    (value.timelinePage.historySnapshot === undefined ||
      typeof value.timelinePage.historySnapshot === "string")
  );
}

function parseSnapshot(record: SnapshotRecord): ThreadOpenSnapshot | null {
  if (
    !isSnapshotBootstrap(record.bootstrap, record.threadId) ||
    !isSnapshotTimeline(record.timeline, record.runtimeId)
  ) {
    return null;
  }

  return {
    bootstrap: record.bootstrap,
    runtimeId: record.runtimeId,
    savedAt: record.savedAt,
    timeline: record.timeline,
  };
}

function invalidateSeededQuery(queryClient: QueryClient, queryKey: QueryKey) {
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  const query = queryClient.getQueryCache().get(queryHash);

  // INVARIANT: Preloaded chats retain disabled observers. Only active queries need a refetch.
  if (query?.isActive() === false) {
    query.invalidate();

    return;
  }

  void queryClient.invalidateQueries(
    { queryKey, exact: true },
    { cancelRefetch: false },
  );
}

export function seedThreadOpenSnapshot(
  queryClient: QueryClient,
  threadId: string,
  record: SnapshotRecord,
): boolean {
  const age = Date.now() - record.savedAt;

  if (
    record.threadId !== threadId ||
    record.origin !== currentOrigin() ||
    record.key !== snapshotKey(record.origin, threadId) ||
    record.account !== snapshotAccount(queryClient) ||
    age < 0 ||
    age > THREAD_TIMELINE_DISPLAY_CACHE_MAX_AGE_MS
  )
    return false;

  const knownRuntimeId =
    queryClient.getQueryData<string>(threadOpenRuntimeIdentityQueryKey()) ??
    getThreadOpenRuntimeId(queryClient);

  if (knownRuntimeId !== undefined && knownRuntimeId !== record.runtimeId)
    return false;

  if (
    queryClient.getQueryData(threadDetailBootstrapQueryKey(threadId)) !==
      undefined ||
    queryClient.getQueryData(threadTimelineQueryKey(threadId)) !== undefined
  )
    return false;

  const snapshot = parseSnapshot(record);

  if (snapshot === null) return false;

  rememberThreadTimelineRuntimeId(queryClient, threadId, snapshot.runtimeId);
  admitThreadTimelineHistory(queryClient, threadId, snapshot.timeline);
  ingestThreadDetailBootstrap({ queryClient, thread: snapshot.bootstrap });
  queryClient.setQueryData(
    threadDetailBootstrapQueryKey(threadId),
    snapshot.bootstrap,
    { updatedAt: snapshot.savedAt },
  );
  queryClient.setQueryData(
    threadTimelineQueryKey(threadId),
    snapshot.timeline,
    {
      updatedAt: snapshot.savedAt,
    },
  );
  invalidateSeededQuery(queryClient, threadDetailBootstrapQueryKey(threadId));
  invalidateSeededQuery(queryClient, threadTimelineQueryKey(threadId));

  return true;
}

function measureBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);

    return json.length > THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES
      ? Infinity
      : serializedByteLength(json);
  } catch {
    return Infinity;
  }
}

async function writeRecords(
  records: readonly SnapshotRecord[],
  deletedKeys: readonly string[],
): Promise<void> {
  const database = await openDatabase();

  if (database === null) return;

  try {
    const transaction = database.transaction(
      THREAD_OPEN_SNAPSHOT_STORE,
      "readwrite",
    );

    const store = transaction.objectStore(THREAD_OPEN_SNAPSHOT_STORE);

    for (const record of records) store.put(record);

    for (const key of deletedKeys) store.delete(key);

    await new Promise<void>((resolve) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    });
  } catch {
    return;
  }
}

function whenIdle(callback: () => void): void {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(callback, {
      timeout: THREAD_OPEN_SNAPSHOT_WRITE_IDLE_TIMEOUT_MS,
    });

    return;
  }

  setTimeout(callback, 0);
}

export function createThreadOpenSnapshotWriter(queryClient: QueryClient) {
  let writerAccount = snapshotAccount(queryClient);
  const pending = new Set<string>();
  const deleted = new Set<string>();

  const lastWrittenByThreadId = new Map<
    string,
    {
      account: string;
      runtimeId: string;
      savedAt: number;
      bootstrap: ThreadWithIncludesResponse;
      timeline: ThreadTimelineResponse;
    }
  >();

  let targets: ReadonlySet<string> = new Set();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = () => {
    if (disposed) return;
    whenIdle(() => {
      if (disposed) return;

      if (isForegroundThreadOpenBusy()) {
        void whenForegroundThreadIdle().then(flush);

        return;
      }

      timer = null;
      const origin = currentOrigin();

      if (origin === null) return;
      const records: SnapshotRecord[] = [];

      const account = snapshotAccount(queryClient);

      for (const threadId of pending) {
        if (
          !targets.has(threadId) ||
          account === null ||
          account !== writerAccount
        )
          continue;

        const bootstrap = queryClient.getQueryData<ThreadWithIncludesResponse>(
          threadDetailBootstrapQueryKey(threadId),
        );

        const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
          threadTimelineQueryKey(threadId),
        );

        const runtimeId = timeline?.runtimeId;

        if (
          bootstrap?.id !== threadId ||
          bootstrap.archivedAt !== null ||
          timeline === undefined ||
          timeline.delta !== undefined ||
          runtimeId === undefined ||
          getThreadTimelineRuntimeId(queryClient, threadId) !== runtimeId
        )
          continue;

        const previous = lastWrittenByThreadId.get(threadId);
        const now = Date.now();

        if (
          previous !== undefined &&
          previous.account === account &&
          previous.runtimeId === runtimeId &&
          previous.bootstrap === bootstrap &&
          previous.timeline === timeline
        ) {
          continue;
        }

        if (
          previous !== undefined &&
          previous.account === account &&
          previous.runtimeId === runtimeId &&
          bootstrap.status === "active" &&
          previous.bootstrap.status === "active" &&
          now - previous.savedAt < THREAD_OPEN_SNAPSHOT_ACTIVE_WRITE_INTERVAL_MS
        ) {
          continue;
        }

        if (
          exceedsTimelineRowsTextBudget(
            timeline.rows,
            THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES,
          )
        ) {
          lastWrittenByThreadId.delete(threadId);
          deleted.add(threadId);
          continue;
        }

        const record: SnapshotRecord = {
          account,
          schema: SNAPSHOT_SCHEMA_VERSION,
          key: snapshotKey(origin, threadId),
          origin,
          threadId,
          runtimeId,
          savedAt: now,
          bootstrap,
          timeline,
        };

        if (measureBytes(record) <= THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES) {
          records.push(record);
          lastWrittenByThreadId.set(threadId, {
            account,
            runtimeId,
            savedAt: now,
            bootstrap,
            timeline,
          });
        } else {
          lastWrittenByThreadId.delete(threadId);
          deleted.add(threadId);
        }
      }

      pending.clear();

      for (const threadId of deleted) {
        lastWrittenByThreadId.delete(threadId);
      }

      const deletedKeys = [...deleted].map((threadId) =>
        snapshotKey(origin, threadId),
      );

      deleted.clear();

      if (records.length > 0 || deletedKeys.length > 0)
        void writeRecords(records, deletedKeys);
    });
  };

  const schedule = (threadId: string) => {
    const account = snapshotAccount(queryClient);

    writerAccount ??= account;

    if (account === null || account !== writerAccount) return;
    pending.add(threadId);

    if (timer === null)
      timer = setTimeout(flush, THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
  };

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.action.manual === true
    )
      return;
    const [kind, threadId] = event.query.queryKey;

    if (typeof threadId !== "string" || !targets.has(threadId)) return;

    if (
      kind === threadTimelineQueryKey(threadId)[0] ||
      kind === threadDetailBootstrapQueryKey(threadId)[0]
    )
      schedule(threadId);
  });

  return {
    setTargets(next: ReadonlySet<string>) {
      for (const threadId of targets)
        if (!next.has(threadId)) deleted.add(threadId);

      for (const threadId of next) deleted.delete(threadId);
      targets = next;

      if (deleted.size > 0 && timer === null)
        timer = setTimeout(flush, THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS);
    },
    dispose() {
      disposed = true;
      unsubscribe();

      if (timer !== null) clearTimeout(timer);
    },
  };
}

export const THREAD_OPEN_SNAPSHOT_SEED_BATCH = 8;

export const THREAD_OPEN_SNAPSHOT_SEED_STEP_MS = 16;

function attemptedSeedIds(queryClient: QueryClient): Set<string> {
  let ids = attemptedSeedIdsByClient.get(queryClient);

  if (ids === undefined) {
    ids = new Set();
    attemptedSeedIdsByClient.set(queryClient, ids);
  }

  return ids;
}

export async function seedThreadOpenSnapshots(
  queryClient: QueryClient,
  threadIds: readonly string[],
  isCurrent: () => boolean,
): Promise<void> {
  const account = snapshotAccount(queryClient);

  if (account === null || !isCurrent()) return;

  const attempted = attemptedSeedIds(queryClient);

  for (const id of attempted) if (!threadIds.includes(id)) attempted.delete(id);

  while (attempted.size > MAX_ATTEMPTED_SEED_IDS) {
    const oldest = attempted.values().next().value;

    if (oldest === undefined) break;
    attempted.delete(oldest);
  }

  const queue = threadIds.filter(
    (threadId) =>
      !attempted.has(threadId) &&
      queryClient.getQueryData(threadDetailBootstrapQueryKey(threadId)) ===
        undefined &&
      queryClient.getQueryData(threadTimelineQueryKey(threadId)) === undefined,
  );

  while (queue.length > 0 && isCurrent()) {
    if (isForegroundThreadOpenBusy()) await whenForegroundThreadIdle();

    if (!isCurrent()) return;

    const batch = queue.splice(0, THREAD_OPEN_SNAPSHOT_SEED_BATCH);

    const records = await Promise.all(
      batch.map(async (threadId) => ({
        threadId,
        record: await readThreadOpenSnapshot(threadId),
      })),
    );

    for (const { threadId, record } of records) {
      if (!isCurrent() || account !== snapshotAccount(queryClient)) return;
      attempted.add(threadId);

      if (record !== null)
        seedThreadOpenSnapshot(queryClient, threadId, record);
    }

    if (queue.length > 0)
      await new Promise<void>((resolve) =>
        setTimeout(resolve, THREAD_OPEN_SNAPSHOT_SEED_STEP_MS),
      );
  }
}
