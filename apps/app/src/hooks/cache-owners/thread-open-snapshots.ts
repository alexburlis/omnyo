import { allowedThreadThumbnailUrl } from "@/lib/enrolled-thumbnail-url";
import { z } from "zod";
import {
  pruneThreadOpenProjections,
  readThreadOpenProjection,
  setThreadOpenProjection,
} from "./thread-open-projection";
import {
  captureThreadThumbnails,
  restoreThreadThumbnails,
} from "@/lib/enrolled-thumbnail-store";
import {
  captureThreadOpenReadCleanup,
  getThreadOpenReadAuthority,
  type ThreadOpenReadAuthority,
} from "./thread-open-read-authority";
import {
  threadWithIncludesResponseSchema,
  timelineRowSchema,
  threadTimelineResponseSchema,
} from "@omnyo/server-contract";
import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";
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
  encounteredRows?: unknown;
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
    ...(Number.isSafeInteger(value.omittedThumbnails) &&
    Number(value.omittedThumbnails) >= 0
      ? { omittedThumbnails: Number(value.omittedThumbnails) }
      : {}),
    key: value.key,
    origin: value.origin,
    scope: value.scope,
    threadId: value.threadId,
    runtimeId: value.runtimeId,
    savedAt: value.savedAt,
    bootstrap: value.bootstrap,
    timeline: value.timeline,
    thumbnails: value.thumbnails,
    encounteredRows: value.encounteredRows,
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
    encounteredRows: savedEncounteredRows(record),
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

export function mergeEncounteredRows(
  threadId: string,
  ...values: unknown[]
): import("@omnyo/server-contract").TimelineConversationRow[] {
  const rows = new Map<
    string,
    import("@omnyo/server-contract").TimelineConversationRow
  >();

  let bytes = 0;

  for (const value of values.reverse()) {
    if (!Array.isArray(value)) continue;

    for (const candidate of [...value].reverse()) {
      const parsed = timelineRowSchema.safeParse(candidate);

      if (
        !parsed.success ||
        parsed.data.kind !== "conversation" ||
        parsed.data.threadId !== threadId ||
        rows.has(parsed.data.id)
      )
        continue;
      const size = JSON.stringify(parsed.data).length * 2;

      if (rows.size >= 8 || bytes + size > 16 * 1024) continue;
      rows.set(parsed.data.id, parsed.data);
      bytes += size;
    }
  }

  return [...rows.values()].sort(
    (a, b) =>
      a.sourceSeqStart - b.sourceSeqStart ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id),
  );
}

function validSavedImages(
  record: SnapshotRecord,
): import("@/lib/enrolled-thumbnail-store").StoredThreadThumbnail[] {
  if (
    !Array.isArray(record.thumbnails) ||
    !isPlainObject(record.bootstrap) ||
    typeof record.bootstrap.projectId !== "string"
  )
    return [];
  const projectId = record.bootstrap.projectId;

  return record.thumbnails.filter(
    (
      item,
    ): item is import("@/lib/enrolled-thumbnail-store").StoredThreadThumbnail => {
      if (
        !item ||
        typeof item.src !== "string" ||
        !(item.blob instanceof Blob) ||
        !/^image\/(?:png|jpeg|webp|avif)$/iu.test(item.blob.type) ||
        item.blob.size === 0 ||
        item.blob.size > 512 * 1024 ||
        typeof item.expiresAt !== "number" ||
        item.expiresAt <= Date.now() ||
        (item.rowIds !== undefined &&
          (!Array.isArray(item.rowIds) ||
            item.rowIds.length > 64 ||
            !item.rowIds.every(
              (id: unknown) =>
                typeof id === "string" && id.length > 0 && id.length <= 512,
            )))
      )
        return false;

      const capturedAt =
        item.capturedAt ?? item.expiresAt - THREAD_OPEN_SNAPSHOT_MAX_AGE_MS;

      return (
        Number.isFinite(capturedAt) &&
        capturedAt <= Date.now() &&
        item.expiresAt <= capturedAt + THREAD_OPEN_SNAPSHOT_MAX_AGE_MS &&
        allowedThreadThumbnailUrl(
          item.src,
          record.threadId,
          projectId,
        )?.searchParams.has("thumbnailWidth") === true
      );
    },
  );
}

export function savedEncounteredRows(
  record: SnapshotRecord,
): import("@omnyo/server-contract").TimelineConversationRow[] {
  const images = validSavedImages(record);

  return mergeEncounteredRows(record.threadId, record.encounteredRows).filter(
    (row) => images.some((image) => image.rowIds?.includes(row.id)),
  );
}

function encounteredExpiry(record: SnapshotRecord): Record<string, number> {
  const expiry: Record<string, number> = {};

  for (const image of validSavedImages(record))
    for (const id of image.rowIds ?? [])
      expiry[id] = Math.max(expiry[id] ?? 0, image.expiresAt);

  return expiry;
}

function mergeSavedMedia(
  previous: SnapshotRecord | undefined,
  record: SnapshotRecord,
): SnapshotRecord {
  const images = new Map<
    string,
    import("@/lib/enrolled-thumbnail-store").StoredThreadThumbnail
  >();

  for (const item of [
    ...(previous ? validSavedImages(previous) : []),
    ...validSavedImages(record),
  ]) {
    const old = images.get(item.src);

    if (old && (old.capturedAt ?? 0) > (item.capturedAt ?? 0)) continue;
    images.set(
      item.src,
      old && old.capturedAt === item.capturedAt
        ? {
            ...item,
            viewedAt: Math.max(old.viewedAt ?? 0, item.viewedAt ?? 0),
            rowIds: [
              ...new Set([...(old.rowIds ?? []), ...(item.rowIds ?? [])]),
            ].slice(0, 64),
          }
        : item,
    );
  }

  const body =
    previous && previous.savedAt > record.savedAt ? previous : record;

  const merged = {
    ...body,
    encounteredRows: mergeEncounteredRows(
      record.threadId,
      previous?.encounteredRows,
      record.encounteredRows,
    ),
    omittedThumbnails: Math.max(
      previous?.omittedThumbnails ?? 0,
      record.omittedThumbnails ?? 0,
      images.size - 4,
    ),
    thumbnails: [...images.values()]
      .sort((a, b) => (b.viewedAt ?? 0) - (a.viewedAt ?? 0))
      .slice(0, 4),
  };

  return { ...merged, encounteredRows: savedEncounteredRows(merged) };
}

export function applyViewedSnapshotPatch(
  latest: SnapshotRecord | undefined,
  fallback: SnapshotRecord,
  thumbnails: unknown,
  rows: unknown,
): SnapshotRecord {
  const body = latest ?? fallback;

  return mergeSavedMedia(body, { ...body, thumbnails, encounteredRows: rows });
}

export function selectThreadOpenSnapshots(
  records: readonly SnapshotRecord[],
): SnapshotRecord[] {
  const ordered = records
    .map((record) => ({
      ...record,
      thumbnails:
        record.thumbnails === undefined ? undefined : validSavedImages(record),
      encounteredRows: savedEncounteredRows(record),
    }))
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

    if (!compact) continue;
    const compactBytes = measureThreadOpenSnapshotBytes(compact);

    if (bytes + compactBytes > THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES) continue;
    selected.push(compact);
    bytes += compactBytes;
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

    const withImages: SnapshotRecord = { ...compact, thumbnails: [] };
    let imageSize = compactSize;

    const images = Array.isArray(original.thumbnails)
      ? original.thumbnails
      : [];

    for (const image of images) {
      const candidate = {
        ...withImages,
        thumbnails: [...(withImages.thumbnails as unknown[]), image],
      };

      const size = measureThreadOpenSnapshotBytes(candidate);

      if (
        size > THREAD_OPEN_SNAPSHOT_MAX_RECORD_BYTES ||
        bytes - compactSize + size > THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES
      )
        continue;
      withImages.thumbnails = candidate.thumbnails;
      imageSize = size;
    }

    if (!(withImages.thumbnails as unknown[]).length)
      withImages.thumbnails = undefined;
    withImages.omittedThumbnails =
      (original.omittedThumbnails ?? 0) +
      images.length -
      ((withImages.thumbnails as unknown[] | undefined)?.length ?? 0);
    withImages.encounteredRows = savedEncounteredRows(withImages);
    selected[index] = withImages;
    bytes += imageSize - compactSize;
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
      encounteredRows: savedEncounteredRows(record),
      encounteredUntil: encounteredExpiry(record),
    });

    return true;
  }

  const snapshot = parseSnapshot(record);

  if (
    snapshot === null ||
    !authority.projectIds.has(snapshot.bootstrap.projectId)
  )
    return false;

  restoreThreadThumbnails(threadId, record.thumbnails);
  setThreadOpenProjection(threadId, {
    scope: authority.key,
    threadId,
    projectId: snapshot.bootstrap.projectId,
    savedAt: record.savedAt,
    rows: [],
    encounteredRows: savedEncounteredRows(record),
    encounteredUntil: encounteredExpiry(record),
  });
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
  viewed: {
    fallback: SnapshotRecord;
    thumbnails: unknown;
    rows: unknown;
  }[] = [],
): Promise<void> {
  let authority = getThreadOpenReadAuthority();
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

    const currentAuthority = getThreadOpenReadAuthority();

    if (!currentAuthority || authority.key !== currentAuthority.key) {
      transaction.abort();

      return;
    }

    authority = currentAuthority;
    const persisted = new Map<IDBValidKey, unknown>();
    const retained = new Map<string, SnapshotRecord>();

    for (const value of existing) {
      persisted.set(value.key, value);
      const record = parseSnapshotRecord(value);

      if (
        record &&
        record.scope === authority.key &&
        authority.threadIds.has(record.threadId) &&
        isPlainObject(record.bootstrap) &&
        typeof record.bootstrap.projectId === "string" &&
        authority.projectIds.has(record.bootstrap.projectId) &&
        record.runtimeId === authority.runtimeId &&
        Date.now() - record.savedAt <= THREAD_OPEN_SNAPSHOT_MAX_AGE_MS
      )
        retained.set(record.key, record);
    }

    for (const record of records)
      if (
        record.scope === authority.key &&
        authority.threadIds.has(record.threadId) &&
        isPlainObject(record.bootstrap) &&
        typeof record.bootstrap.projectId === "string" &&
        authority.projectIds.has(record.bootstrap.projectId)
      )
        retained.set(
          record.key,
          mergeSavedMedia(retained.get(record.key), record),
        );

    for (const patch of viewed) {
      const record = patch.fallback;

      if (
        record.scope !== authority.key ||
        record.runtimeId !== authority.runtimeId ||
        !authority.threadIds.has(record.threadId) ||
        !isPlainObject(record.bootstrap) ||
        typeof record.bootstrap.projectId !== "string" ||
        !authority.projectIds.has(record.bootstrap.projectId)
      )
        continue;
      retained.set(
        record.key,
        applyViewedSnapshotPatch(
          retained.get(record.key),
          record,
          patch.thumbnails,
          patch.rows,
        ),
      );
    }

    const selected = selectThreadOpenSnapshots([...retained.values()]);

    for (const record of selected) {
      const previous = persisted.get(record.key);

      if (
        previous === undefined ||
        replaceEqualDeep(previous, record) !== previous
      )
        store.put(record);
      persisted.delete(record.key);
    }

    for (const key of persisted.keys()) store.delete(key);

    snapshotsPromise = null;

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

export async function persistViewedThreadThumbnail(
  queryClient: QueryClient,
  threadId: string,
  row: import("@omnyo/server-contract").TimelineRow,
): Promise<void> {
  const authority = getThreadOpenReadAuthority(threadId);
  const origin = currentOrigin();

  if (
    !authority ||
    !origin ||
    row.threadId !== threadId ||
    row.kind !== "conversation"
  )
    return;
  const existing = await readThreadOpenSnapshot(threadId);

  if (getThreadOpenReadAuthority(threadId)?.key !== authority.key) return;
  let record = existing;

  if (!record && authority.source !== "grant") {
    const bootstrap = queryClient.getQueryData<ThreadWithIncludesResponse>(
      threadDetailBootstrapQueryKey(threadId),
    );

    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey(threadId),
    );

    if (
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
    record = {
      schema: SNAPSHOT_SCHEMA_VERSION,
      key: snapshotKey(origin, threadId),
      origin,
      scope: authority.key,
      runtimeId: authority.runtimeId,
      threadId,
      savedAt: Math.min(
        queryClient.getQueryState(threadDetailBootstrapQueryKey(threadId))!
          .dataUpdatedAt,
        queryClient.getQueryState(threadTimelineQueryKey(threadId))!
          .dataUpdatedAt,
      ),
      bootstrap,
      timeline,
    };
  }

  if (
    !record ||
    !isPlainObject(record.bootstrap) ||
    typeof record.bootstrap.projectId !== "string" ||
    !getThreadOpenReadAuthority(threadId)?.projectIds.has(
      record.bootstrap.projectId,
    )
  )
    return;
  await writeRecords(
    [],
    [
      {
        fallback: record,
        thumbnails: captureThreadThumbnails(threadId),
        rows: [row],
      },
    ],
  );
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
  let ranks = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = () => {
    if (disposed) return;

    if (isForegroundThreadOpenBusy()) {
      void whenForegroundThreadIdle().then(() => whenIdle(flush));

      return;
    }

    timer = null;
    const origin = currentOrigin();
    const authority = getThreadOpenReadAuthority();
    const records: SnapshotRecord[] = [];

    for (const record of pending.values()) {
      if (
        !authority ||
        authority.source === "grant" ||
        record.origin !== origin ||
        record.scope !== authority.key ||
        !ranks.has(record.threadId) ||
        !authority.threadIds.has(record.threadId) ||
        !isPlainObject(record.bootstrap) ||
        typeof record.bootstrap.projectId !== "string" ||
        !authority.projectIds.has(record.bootstrap.projectId)
      )
        continue;
      const thumbnails = captureThreadThumbnails(record.threadId);

      if (fullTargets.has(record.threadId) || record.priority === -1) {
        records.push({ ...record, thumbnails });
      } else {
        const compact = compactThreadOpenSnapshot(record);

        if (compact) records.push({ ...compact, thumbnails });
      }
    }

    pending.clear();

    if (records.length) void writeRecords(records);
  };

  const schedule = (threadId: string) => {
    const authority = getThreadOpenReadAuthority(threadId);
    const origin = currentOrigin();

    const detail = queryClient.getQueryState<ThreadWithIncludesResponse>(
      threadDetailBootstrapQueryKey(threadId),
    );

    const timelineKey = threadTimelineQueryKey(threadId);

    const timelineQuery = queryClient
      .getQueryCache()
      .get<ThreadTimelineResponse>(
        queryClient.defaultQueryOptions({ queryKey: timelineKey }).queryHash,
      );

    const bootstrap = detail?.data;
    const timeline = timelineQuery?.state.data;
    const rank = ranks.get(threadId);

    if (
      !authority ||
      authority.source === "grant" ||
      !origin ||
      rank === undefined ||
      !bootstrap ||
      !timeline ||
      timeline.delta !== undefined ||
      timeline.runtimeId !== authority.runtimeId ||
      !authority.projectIds.has(bootstrap.projectId) ||
      detail.isInvalidated ||
      timelineQuery.state.isInvalidated
    )
      return;

    const record: SnapshotRecord = {
      schema: SNAPSHOT_SCHEMA_VERSION,
      key: snapshotKey(origin, threadId),
      origin,
      scope: authority.key,
      threadId,
      runtimeId: authority.runtimeId,
      savedAt: Date.now(),
      priority: timelineQuery.isActive() ? -1 : rank,
      bootstrap,
      timeline,
    };

    if (
      pending.size >= THREAD_OPEN_SNAPSHOT_MAX_SAVED_THREADS &&
      !pending.has(threadId)
    ) {
      for (const id of pending.keys()) {
        if (!ranks.has(id)) pending.delete(id);
      }
    }

    pending.set(threadId, record);

    setThreadOpenProjection(threadId, null);

    if (timer === null)
      timer = setTimeout(
        () => whenIdle(flush),
        THREAD_OPEN_SNAPSHOT_WRITE_DELAY_MS,
      );
  };

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.action.manual === true
    )
      return;
    const [kind, threadId] = event.query.queryKey;

    if (typeof threadId !== "string") return;

    if (
      kind === threadTimelineQueryKey(threadId)[0] &&
      getThreadOpenReadAuthority(threadId)?.source !== "grant" &&
      !event.query.state.isInvalidated &&
      readThreadOpenProjection(threadId) !== null
    )
      setThreadOpenProjection(threadId, null);

    if (!ranks.has(threadId)) return;

    if (
      kind === threadTimelineQueryKey(threadId)[0] ||
      kind === threadDetailBootstrapQueryKey(threadId)[0]
    )
      schedule(threadId);
  });

  return {
    schedule,
    setTargets(next: ReadonlySet<string>, full: ReadonlySet<string> = next) {
      fullTargets = new Set(full);
      ranks = new Map(
        Array.from(next)
          .slice(0, THREAD_OPEN_SNAPSHOT_MAX_SAVED_THREADS)
          .map((id, index) => [id, index]),
      );
    },
    dispose() {
      disposed = true;
      pending.clear();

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
  const cleanup = captureThreadOpenReadCleanup();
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
  const current = getThreadOpenReadAuthority();

  const permits = (
    record: SnapshotRecord | null,
    authority: ThreadOpenReadAuthority,
  ) =>
    record !== null &&
    record.scope === authority.key &&
    record.origin === currentOrigin() &&
    record.runtimeId === authority.runtimeId &&
    authority.threadIds.has(record.threadId) &&
    isPlainObject(record.bootstrap) &&
    typeof record.bootstrap.projectId === "string" &&
    authority.projectIds.has(record.bootstrap.projectId);

  for (const value of records) {
    if (!isPlainObject(value) || typeof value.key !== "string") continue;
    const record = parseSnapshotRecord(value);

    if (cleanup.kind === "purge") {
      const replacement = current?.key !== cleanup.scope ? current : null;

      if (!replacement || !permits(record, replacement))
        store.delete(value.key);
      continue;
    }

    const authority = current ?? cleanup.authority;

    // INVARIANT: A suspended scope only prunes its own records; absence is never revocation.
    if (!current && value.scope !== authority.key) continue;

    if (!permits(record, authority)) store.delete(value.key);
  }

  await new Promise<void>((resolve) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}
