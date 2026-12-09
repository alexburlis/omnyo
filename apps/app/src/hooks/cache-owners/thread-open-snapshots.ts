import { z } from "zod";
import {
  setThreadOpenProjection,
  pruneThreadOpenProjections,
} from "./thread-open-projection";
import {
  captureThreadThumbnails,
  restoreThreadThumbnails,
} from "@/lib/enrolled-thumbnail-store";
import { getThreadOpenReadAuthority } from "./thread-open-read-authority";
import {
  threadWithIncludesResponseSchema,
  timelineRowSchema,
  threadTimelineResponseSchema,
} from "@omnyo/server-contract";
import type { QueryClient } from "@tanstack/react-query";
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

const SNAPSHOT_SCHEMA_VERSION = 3;

export const THREAD_OPEN_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60_000;

export const THREAD_OPEN_SNAPSHOT_MAX_RECORDS = 20;

export const THREAD_OPEN_SNAPSHOT_MAX_SAVED_THREADS = 200;

export const THREAD_OPEN_PROJECTION_MAX_TEXT_BYTES = 64 * 1024;

export const THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

export interface SnapshotRecord {
  coverage?: "first-screen";
  priority?: number;
  omittedThumbnails?: number;
  schema: typeof SNAPSHOT_SCHEMA_VERSION;
  key: string;
  origin: string;
  scope: string;
  threadId: string;
  runtimeId: string;
  savedAt: number;
  bootstrap: unknown;
  timeline: unknown;
  thumbnails?: unknown;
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
    typeof value.scope !== "string" ||
    value.scope.length === 0 ||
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
    ...(value.coverage === "first-screen"
      ? { coverage: "first-screen" as const }
      : {}),
    ...(typeof value.priority === "number" ? { priority: value.priority } : {}),
    key: value.key,
    origin: value.origin,
    scope: value.scope,
    threadId: value.threadId,
    runtimeId: value.runtimeId,
    savedAt: value.savedAt,
    bootstrap: value.bootstrap,
    timeline: value.timeline,
    thumbnails: value.thumbnails,
  };
}

function snapshotKey(origin: string, threadId: string): string {
  return `${origin}\u0000${getThreadOpenReadAuthority()?.key ?? ""}\u0000${threadId}`;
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

let snapshotsScope: string | null = null;

function snapshotCoverage(record: SnapshotRecord) {
  return {
    scope: record.scope,
    threadId: record.threadId,
    coverage: record.coverage ?? "full",
    savedAt: record.savedAt,
    thumbnailCount: Array.isArray(record.thumbnails)
      ? record.thumbnails.length
      : 0,
  };
}

let savedCoverage: ReturnType<typeof snapshotCoverage>[] = [];

export function getThreadOpenSavedCoverage() {
  return savedCoverage.filter(
    (record) =>
      record.scope === getThreadOpenReadAuthority(record.threadId)?.key,
  );
}

export function loadThreadOpenSnapshots(): Promise<
  Map<string, SnapshotRecord>
> {
  const authority = getThreadOpenReadAuthority();

  if (authority === null) return Promise.resolve(new Map());

  if (snapshotsPromise !== null && snapshotsScope === authority.key)
    return snapshotsPromise;
  snapshotsScope = authority.key;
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

      let totalBytes = 0;

      for (const value of records) {
        const parsed = parseSnapshotRecord(value);

        if (
          parsed !== null &&
          parsed.origin === origin &&
          parsed.scope === authority.key &&
          parsed.runtimeId === authority.runtimeId &&
          authority.threadIds.has(parsed.threadId) &&
          Date.now() - parsed.savedAt <= THREAD_OPEN_SNAPSHOT_MAX_AGE_MS &&
          measureThreadOpenSnapshotBytes(parsed) <=
            THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES &&
          snapshots.size < THREAD_OPEN_SNAPSHOT_MAX_SAVED_THREADS &&
          totalBytes + measureThreadOpenSnapshotBytes(parsed) <=
            THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES
        ) {
          totalBytes += measureThreadOpenSnapshotBytes(parsed);
          snapshots.set(parsed.threadId, parsed);
        }
      }
    } catch {
      return snapshots;
    }

    savedCoverage = [...snapshots.values()].map(snapshotCoverage);

    return snapshots;
  });

  return snapshotsPromise;
}

export async function readThreadOpenSnapshot(
  threadId: string,
): Promise<SnapshotRecord | null> {
  const origin = currentOrigin();

  const authority = getThreadOpenReadAuthority(threadId);

  if (origin === null || authority === null) return null;

  if (snapshotsPromise !== null && snapshotsScope === authority.key) {
    const snapshots = await snapshotsPromise;

    const record = snapshots.get(threadId);

    return record && record.scope === getThreadOpenReadAuthority(threadId)?.key
      ? record
      : null;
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

    return parsed !== null &&
      parsed.origin === origin &&
      parsed.scope === getThreadOpenReadAuthority(threadId)?.key &&
      parsed.runtimeId === authority.runtimeId &&
      Date.now() - parsed.savedAt <= THREAD_OPEN_SNAPSHOT_MAX_AGE_MS &&
      measureThreadOpenSnapshotBytes(parsed) <=
        THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function parseSnapshot(record: SnapshotRecord): ThreadOpenSnapshot | null {
  const bootstrap = threadWithIncludesResponseSchema.safeParse(
    record.bootstrap,
  );

  const timeline = threadTimelineResponseSchema.safeParse(record.timeline);

  if (
    !bootstrap.success ||
    !timeline.success ||
    bootstrap.data.id !== record.threadId ||
    bootstrap.data.archivedAt !== null ||
    bootstrap.data.deletedAt !== null ||
    timeline.data.runtimeId !== record.runtimeId ||
    timeline.data.delta !== undefined
  ) {
    return null;
  }

  return {
    bootstrap: bootstrap.data,
    runtimeId: record.runtimeId,
    savedAt: record.savedAt,
    timeline: timeline.data,
  };
}

const projectionBootstrapSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string().nullable(),
  archivedAt: z.null(),
  deletedAt: z.null(),
  visibility: z.literal("visible"),
});

const projectionTimelineSchema = z.object({
  runtimeId: z.string(),
  rows: z.array(timelineRowSchema),
});

export function compactThreadOpenSnapshot(
  record: SnapshotRecord,
): SnapshotRecord | null {
  const bootstrap = projectionBootstrapSchema.safeParse(record.bootstrap);
  const timeline = projectionTimelineSchema.safeParse(record.timeline);

  if (!bootstrap.success || !timeline.success) return null;
  const candidates = [...timeline.data.rows];
  const rows: import("@omnyo/server-contract").TimelineRow[] = [];

  while (candidates.length && rows.length < 24) {
    const row = candidates.pop()!;

    if (row.kind === "turn" && row.children) {
      candidates.push(...row.children);
      continue;
    }

    if (row.kind !== "conversation" || row.threadId !== record.threadId)
      continue;

    const text =
      row.text.length > 8000 ? "…" + row.text.slice(-8000) : row.text;

    const attachments = row.attachments
      ? {
          ...row.attachments,
          localImagePaths: row.attachments.localImagePaths.slice(0, 4),
          imageUrls: row.attachments.imageUrls.slice(0, 4),
          localFilePaths: [],
          localFileDetails: [],
          localFiles: 0,
        }
      : null;

    rows.unshift(
      row.role === "assistant"
        ? { ...row, text, attachments, turnGit: null }
        : { ...row, text, attachments, mentions: [] },
    );
  }

  if (!rows.length && timeline.data.rows.length > 0) return null;

  const value: SnapshotRecord = {
    ...record,
    coverage: "first-screen",
    bootstrap: bootstrap.data,
    timeline: { runtimeId: timeline.data.runtimeId, rows },
    thumbnails: undefined,
  };

  while (
    measureThreadOpenSnapshotBytes(value) >
      THREAD_OPEN_PROJECTION_MAX_TEXT_BYTES &&
    rows.length > 1
  )
    rows.shift();

  if (
    measureThreadOpenSnapshotBytes(value) >
    THREAD_OPEN_PROJECTION_MAX_TEXT_BYTES
  )
    return null;

  return value;
}

export function selectThreadOpenSnapshots(
  records: readonly SnapshotRecord[],
): SnapshotRecord[] {
  const ordered = [...records]
    .sort(
      (a, b) =>
        (a.priority ?? Infinity) - (b.priority ?? Infinity) ||
        b.savedAt - a.savedAt,
    )
    .slice(0, THREAD_OPEN_SNAPSHOT_MAX_SAVED_THREADS);

  const selected: SnapshotRecord[] = [];
  let bytes = 0;

  for (const record of ordered) {
    const compact = compactThreadOpenSnapshot(record);

    if (
      !compact ||
      bytes + measureThreadOpenSnapshotBytes(compact) >
        THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES
    )
      continue;
    selected.push(compact);
    bytes += measureThreadOpenSnapshotBytes(compact);
  }

  let fullCount = 0;

  for (let index = 0; index < selected.length; index++) {
    const compact = selected[index]!;
    const original = ordered.find((record) => record.key === compact.key)!;
    const fullSize = measureThreadOpenSnapshotBytes(original);
    const compactSize = measureThreadOpenSnapshotBytes(compact);

    if (
      original.coverage !== "first-screen" &&
      fullCount < THREAD_OPEN_SNAPSHOT_MAX_RECORDS &&
      fullSize <= THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES &&
      bytes - compactSize + fullSize <= THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES
    ) {
      selected[index] = original;
      bytes += fullSize - compactSize;
      fullCount++;
      continue;
    }

    const withImages = { ...compact, thumbnails: original.thumbnails };
    const imageSize = measureThreadOpenSnapshotBytes(withImages);

    if (
      imageSize <= THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES &&
      bytes - compactSize + imageSize <= THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES
    ) {
      selected[index] = withImages;
      bytes += imageSize - compactSize;
    } else if (Array.isArray(original.thumbnails))
      selected[index] = {
        ...compact,
        omittedThumbnails: original.thumbnails.length,
      };
  }

  return selected;
}

export function seedThreadOpenSnapshot(
  queryClient: QueryClient,
  threadId: string,
  record: SnapshotRecord,
): boolean {
  const authority = getThreadOpenReadAuthority(threadId);

  if (
    authority === null ||
    record.scope !== authority.key ||
    record.origin !== currentOrigin() ||
    record.runtimeId !== authority.runtimeId ||
    Date.now() - record.savedAt > THREAD_OPEN_SNAPSHOT_MAX_AGE_MS ||
    record.savedAt > Date.now() + 1000 ||
    measureThreadOpenSnapshotBytes(record) >
      THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES
  )
    return false;

  if (record.coverage === "first-screen") {
    if (
      measureThreadOpenSnapshotBytes({ ...record, thumbnails: undefined }) >
      THREAD_OPEN_PROJECTION_MAX_TEXT_BYTES
    )
      return false;
    const bootstrap = projectionBootstrapSchema.safeParse(record.bootstrap);
    const timeline = projectionTimelineSchema.safeParse(record.timeline);

    if (
      !bootstrap.success ||
      !timeline.success ||
      bootstrap.data.id !== threadId ||
      !authority.projectIds.has(bootstrap.data.projectId) ||
      timeline.data.rows.some((row) => row.threadId !== threadId) ||
      timeline.data.runtimeId !== authority.runtimeId
    )
      return false;
    restoreThreadThumbnails(threadId, record.thumbnails);
    setThreadOpenProjection(threadId, {
      scope: authority.key,
      threadId,
      projectId: bootstrap.data.projectId,
      savedAt: record.savedAt,
      rows: timeline.data.rows,
    });

    return true;
  }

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

  if (
    snapshot === null ||
    !authority.projectIds.has(snapshot.bootstrap.projectId)
  )
    return false;

  restoreThreadThumbnails(threadId, record.thumbnails);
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
  void queryClient.invalidateQueries(
    { queryKey: threadDetailBootstrapQueryKey(threadId), exact: true },
    { cancelRefetch: false },
  );
  void queryClient.invalidateQueries(
    { queryKey: threadTimelineQueryKey(threadId), exact: true },
    { cancelRefetch: false },
  );

  return true;
}

export function measureThreadOpenSnapshotBytes(value: unknown): number {
  try {
    const thumbnails =
      isPlainObject(value) && Array.isArray(value.thumbnails)
        ? value.thumbnails
        : [];

    const blobBytes = thumbnails.reduce(
      (total, item) =>
        total +
        (isPlainObject(item) && item.blob instanceof Blob ? item.blob.size : 0),
      0,
    );

    return JSON.stringify(value).length * 2 + blobBytes;
  } catch {
    return Infinity;
  }
}

async function writeRecords(
  records: readonly SnapshotRecord[],
  deletedKeys: readonly string[],
): Promise<void> {
  const authority = getThreadOpenReadAuthority();
  const database = await openDatabase();

  if (
    database === null ||
    authority === null ||
    authority.key !== getThreadOpenReadAuthority()?.key
  )
    return;

  try {
    const transaction = database.transaction(
      THREAD_OPEN_SNAPSHOT_STORE,
      "readwrite",
    );

    const store = transaction.objectStore(THREAD_OPEN_SNAPSHOT_STORE);

    const existing = await requestResult(store.getAll());

    if (authority.key !== getThreadOpenReadAuthority()?.key) {
      transaction.abort();

      return;
    }

    const retained = new Map<string, SnapshotRecord>();

    for (const value of existing) {
      const record = parseSnapshotRecord(value);

      if (
        record &&
        record.scope === authority.key &&
        authority.threadIds.has(record.threadId) &&
        record.runtimeId === authority.runtimeId &&
        Date.now() - record.savedAt <= THREAD_OPEN_SNAPSHOT_MAX_AGE_MS
      )
        retained.set(record.key, record);
    }

    for (const record of records)
      if (
        record.scope === authority.key &&
        authority.threadIds.has(record.threadId)
      )
        retained.set(record.key, record);
    store.clear();
    const selected = selectThreadOpenSnapshots([...retained.values()]);

    for (const record of selected) store.put(record);

    snapshotsPromise = null;

    for (const key of deletedKeys) store.delete(key);

    await new Promise<void>((resolve) => {
      transaction.oncomplete = () => {
        savedCoverage = selected.map(snapshotCoverage);
        resolve();
      };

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
  const pending = new Map<string, SnapshotRecord>();
  let fullTargets: ReadonlySet<string> = new Set();
  let pendingBytes = 0;
  const deleted = new Set<string>();
  let targets: ReadonlySet<string> = new Set();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = () => {
    timer = null;

    if (disposed) return;
    whenIdle(() => {
      const origin = currentOrigin();

      const authority = getThreadOpenReadAuthority();

      if (
        disposed ||
        origin === null ||
        authority === null ||
        authority.source === "grant"
      )
        return;

      const records = [...pending.values()].filter(
        (record) =>
          targets.has(record.threadId) && record.scope === authority.key,
      );

      pending.clear();
      pendingBytes = 0;

      const deletedKeys = [...deleted].map((threadId) =>
        snapshotKey(origin, threadId),
      );

      deleted.clear();

      if (records.length > 0 || deletedKeys.length > 0)
        void writeRecords(records, deletedKeys);
    });
  };

  const schedule = (threadId: string) => {
    const authority = getThreadOpenReadAuthority(threadId);
    const origin = currentOrigin();

    const bootstrap = queryClient.getQueryData<ThreadWithIncludesResponse>(
      threadDetailBootstrapQueryKey(threadId),
    );

    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey(threadId),
    );

    if (
      !authority ||
      authority.source === "grant" ||
      !origin ||
      !targets.has(threadId) ||
      !bootstrap ||
      !timeline ||
      timeline.delta !== undefined ||
      timeline.runtimeId !== authority.runtimeId ||
      !authority.projectIds.has(bootstrap.projectId) ||
      queryClient.getQueryState(threadDetailBootstrapQueryKey(threadId))
        ?.isInvalidated ||
      queryClient.getQueryState(threadTimelineQueryKey(threadId))?.isInvalidated
    )
      return;

    const active =
      queryClient
        .getQueryCache()
        .find({ queryKey: threadTimelineQueryKey(threadId), exact: true })
        ?.isActive() === true;

    const record: SnapshotRecord = {
      schema: SNAPSHOT_SCHEMA_VERSION,
      key: snapshotKey(origin, threadId),
      origin,
      scope: authority.key,
      threadId,
      runtimeId: authority.runtimeId,
      savedAt: Date.now(),
      priority: active ? -1 : [...targets].indexOf(threadId),
      bootstrap,
      timeline,
      thumbnails: captureThreadThumbnails(threadId),
    };

    const saved =
      (fullTargets.has(threadId) || active) &&
      measureThreadOpenSnapshotBytes(record) <=
        THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES
        ? record
        : compactThreadOpenSnapshot(record);

    if (saved) {
      const previous = pending.get(threadId);

      if (previous) pendingBytes -= measureThreadOpenSnapshotBytes(previous);

      const next =
        saved.coverage === "first-screen"
          ? { ...saved, thumbnails: record.thumbnails }
          : saved;

      pending.set(threadId, next);
      pendingBytes += measureThreadOpenSnapshotBytes(next);

      if (pendingBytes > THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES) {
        const bounded = selectThreadOpenSnapshots([...pending.values()]);
        pending.clear();
        pendingBytes = 0;

        for (const item of bounded) {
          pending.set(item.threadId, item);
          pendingBytes += measureThreadOpenSnapshotBytes(item);
        }
      }
    }

    setThreadOpenProjection(threadId, null);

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
    schedule,
    setTargets(next: ReadonlySet<string>, full: ReadonlySet<string> = next) {
      fullTargets = full;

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

export async function seedThreadOpenSnapshots(
  queryClient: QueryClient,
  threadIds: readonly string[],
  isCurrent: () => boolean,
): Promise<void> {
  const snapshots = await loadThreadOpenSnapshots();
  const queue = threadIds.filter((threadId) => snapshots.has(threadId));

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

      if (record !== undefined && isCurrent())
        seedThreadOpenSnapshot(queryClient, threadId, record);
    }
  }
}

export async function clearThreadOpenSnapshots(): Promise<void> {
  pruneThreadOpenProjections();
  savedCoverage = savedCoverage.filter(
    (record) =>
      record.scope === getThreadOpenReadAuthority(record.threadId)?.key,
  );
  snapshotsPromise = null;
  snapshotsScope = null;
  const database = await openDatabase();

  if (!database) return;

  const transaction = database.transaction(
    THREAD_OPEN_SNAPSHOT_STORE,
    "readwrite",
  );

  const store = transaction.objectStore(THREAD_OPEN_SNAPSHOT_STORE);
  const records = await requestResult(store.getAll());
  const authority = getThreadOpenReadAuthority();

  for (const value of records) {
    const record = parseSnapshotRecord(value);

    if (
      !record ||
      !authority ||
      record.scope !== authority.key ||
      !authority.threadIds.has(record.threadId)
    )
      if (isPlainObject(value) && typeof value.key === "string")
        store.delete(value.key);
  }

  await new Promise<void>((resolve) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}
