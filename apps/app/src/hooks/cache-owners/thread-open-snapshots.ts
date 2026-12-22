import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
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
import { ingestThreadDetailBootstrap } from "./thread-detail-cache-owner";
import {
  admitThreadTimelineHistory,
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

const SNAPSHOT_SCHEMA_VERSION = 2;

interface SnapshotRecord {
  schema: typeof SNAPSHOT_SCHEMA_VERSION;
  key: string;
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
          const request = indexedDB.open(
            THREAD_OPEN_SNAPSHOT_DATABASE,
            THREAD_OPEN_SNAPSHOT_DATABASE_VERSION,
          );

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

let snapshotsPromise: Promise<Map<string, SnapshotRecord>> | null = null;

let startupLoadCompleted = false;

let activeStartupSeeders = 0;

const attemptedSeedIdsByClient = new WeakMap<QueryClient, Set<string>>();

export function resetThreadOpenSnapshotsForTest(): void {
  databasePromise = null;
  snapshotsPromise = null;
  startupLoadCompleted = false;
  activeStartupSeeders = 0;
}

export function loadThreadOpenSnapshots(): Promise<
  Map<string, SnapshotRecord>
> {
  if (snapshotsPromise !== null) return snapshotsPromise;
  const origin = currentOrigin();

  snapshotsPromise = openDatabase().then(async (database) => {
    const snapshots = new Map<string, SnapshotRecord>();

    if (database === null || origin === null) return snapshots;

    try {
      const records = await requestResult(
        database
          .transaction(THREAD_OPEN_SNAPSHOT_STORE, "readonly")
          .objectStore(THREAD_OPEN_SNAPSHOT_STORE)
          .getAll(),
      );

      for (const value of records) {
        const parsed = parseSnapshotRecord(value);

        if (parsed !== null && parsed.origin === origin)
          snapshots.set(parsed.threadId, parsed);
      }
    } catch {
      return snapshots;
    }

    return snapshots;
  });

  return snapshotsPromise;
}

export async function readThreadOpenSnapshot(
  threadId: string,
): Promise<SnapshotRecord | null> {
  const origin = currentOrigin();

  if (origin === null) return null;

  if (snapshotsPromise !== null) {
    const snapshots = await snapshotsPromise;

    return snapshots.get(threadId) ?? null;
  }

  const database = await openDatabase();

  if (database === null) return null;

  try {
    const value = await requestResult(
      database
        .transaction(THREAD_OPEN_SNAPSHOT_STORE, "readonly")
        .objectStore(THREAD_OPEN_SNAPSHOT_STORE)
        .get(snapshotKey(origin, threadId)),
    );

    const parsed = parseSnapshotRecord(value);

    return parsed !== null && parsed.origin === origin ? parsed : null;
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
    return JSON.stringify(value).length * 2;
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

    const committed = await new Promise<boolean>((resolve) => {
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
    });

    if (committed && snapshotsPromise !== null) {
      const pendingSnapshots = snapshotsPromise;
      const origin = currentOrigin();

      void pendingSnapshots.then((snapshots) => {
        if (snapshotsPromise !== pendingSnapshots || origin === null) return;

        for (const key of deletedKeys) {
          const prefix = `${origin}\u0000`;

          if (key.startsWith(prefix))
            snapshots.delete(key.slice(prefix.length));
        }

        for (const record of records) {
          if (record.origin === origin) snapshots.set(record.threadId, record);
        }
      });
    }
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
  const pending = new Set<string>();
  const deleted = new Set<string>();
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

      for (const threadId of pending) {
        if (!targets.has(threadId)) continue;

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
          getThreadTimelineRuntimeId(queryClient, threadId) !== runtimeId ||
          measureBytes(timeline) > THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES
        )
          continue;

        records.push({
          schema: SNAPSHOT_SCHEMA_VERSION,
          key: snapshotKey(origin, threadId),
          origin,
          threadId,
          runtimeId,
          savedAt: Date.now(),
          bootstrap,
          timeline,
        });
      }

      pending.clear();

      const deletedKeys = [...deleted].map((threadId) =>
        snapshotKey(origin, threadId),
      );

      deleted.clear();

      if (records.length > 0 || deletedKeys.length > 0)
        void writeRecords(records, deletedKeys);
    });
  };

  const schedule = (threadId: string) => {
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
  const attempted = attemptedSeedIds(queryClient);

  if (startupLoadCompleted && snapshotsPromise === null) {
    const queue = threadIds.filter(
      (threadId) =>
        !attempted.has(threadId) &&
        queryClient.getQueryData(threadDetailBootstrapQueryKey(threadId)) ===
          undefined &&
        queryClient.getQueryData(threadTimelineQueryKey(threadId)) ===
          undefined,
    );

    while (queue.length > 0 && isCurrent()) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, THREAD_OPEN_SNAPSHOT_SEED_STEP_MS),
      );

      if (isForegroundThreadOpenBusy()) {
        await whenForegroundThreadIdle();

        if (!isCurrent()) return;
      }

      const batch = queue.splice(0, THREAD_OPEN_SNAPSHOT_SEED_BATCH);

      const records = await Promise.all(
        batch.map(async (threadId) => ({
          threadId,
          record: await readThreadOpenSnapshot(threadId),
        })),
      );

      for (const { threadId, record } of records) {
        if (!isCurrent()) return;
        attempted.add(threadId);

        if (record !== null)
          seedThreadOpenSnapshot(queryClient, threadId, record);
      }
    }

    return;
  }

  activeStartupSeeders += 1;

  try {
    const snapshots = await loadThreadOpenSnapshots();

    const queue = threadIds.filter((threadId) => {
      if (snapshots.has(threadId)) return true;
      attempted.add(threadId);

      return false;
    });

    while (queue.length > 0 && isCurrent()) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, THREAD_OPEN_SNAPSHOT_SEED_STEP_MS),
      );

      if (isForegroundThreadOpenBusy()) {
        await whenForegroundThreadIdle();

        if (!isCurrent()) return;
      }

      for (const threadId of queue.splice(0, THREAD_OPEN_SNAPSHOT_SEED_BATCH)) {
        const record = snapshots.get(threadId);

        if (record !== undefined && isCurrent()) {
          attempted.add(threadId);
          seedThreadOpenSnapshot(queryClient, threadId, record);
        }
      }
    }
  } finally {
    activeStartupSeeders -= 1;

    if (activeStartupSeeders === 0) {
      startupLoadCompleted = true;
      snapshotsPromise = null;
    }
  }
}
