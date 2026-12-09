import { useSyncExternalStore } from "react";
import { getThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import { getEnrolledChatReadScope } from "./enrolled-chat-read-scope";

const MAX_ENTRIES = 12;

const MAX_BYTES = 4 * 1024 * 1024;

export const MAX_THUMBNAIL_BYTES = 512 * 1024;

const HOST_LIFETIME_MS = 5 * 60_000;

const ATTACHMENT_LIFETIME_MS = 24 * 60 * 60_000;

export interface StoredThreadThumbnail {
  src: string;
  blob: Blob;
  expiresAt: number;
  capturedAt?: number;
  rowIds?: string[];
  viewedAt?: number;
}

function lifetime(src: string): number {
  return src.startsWith("/api/v1/projects/")
    ? ATTACHMENT_LIFETIME_MS
    : HOST_LIFETIME_MS;
}

interface Thumbnail extends StoredThreadThumbnail {
  threadId: string;
  url: string;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

const thumbnails = new Map<string, Thumbnail>();

const listeners = new Set<() => void>();

let scope: string | null = null;

let catalog: ReadonlySet<string> = new Set();

let total = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

function remove(key: string): void {
  const item = thumbnails.get(key);

  if (!item) return;
  thumbnails.delete(key);
  clearTimeout(item.timer);
  URL.revokeObjectURL(item.url);
  total -= item.bytes;
}

export function retainEnrolledChatThumbnails(
  next: string | null,
  ids: ReadonlySet<string>,
): void {
  for (const [key, item] of thumbnails) {
    if (next === null || scope !== next || !ids.has(item.threadId)) {
      remove(key);
      continue;
    }

    if (getThreadOpenReadAuthority(item.threadId)?.source !== "grant") {
      item.expiresAt = Math.min(
        item.expiresAt,
        (item.capturedAt ?? 0) + lifetime(item.src),
      );
      clearTimeout(item.timer);

      if (item.expiresAt <= Date.now()) remove(key);
      else
        item.timer = setTimeout(() => {
          remove(key);
          notify();
        }, item.expiresAt - Date.now());
    }
  }

  scope = next;
  catalog = new Set(ids);
  notify();
}

export function canStoreThreadThumbnail(
  enrollment: string,
  threadId: string,
): boolean {
  return (
    scope === enrollment &&
    getEnrolledChatReadScope() === enrollment &&
    catalog.has(threadId)
  );
}

export function readThreadThumbnail(
  threadId: string | undefined,
  src: string | undefined,
): string | null {
  if (!threadId || !src || !scope || !canStoreThreadThumbnail(scope, threadId))
    return null;

  const item = thumbnails.get(JSON.stringify([threadId, src]));

  if (!item) return null;
  const authority = getThreadOpenReadAuthority(threadId);

  const until =
    authority?.source === "grant"
      ? Math.min(item.expiresAt, authority.expiresAt ?? 0)
      : Math.min(item.expiresAt, (item.capturedAt ?? 0) + lifetime(src));

  return until > Date.now() ? item.url : null;
}

export function storeThreadThumbnail(
  enrollment: string,
  threadId: string,
  src: string,
  blob: Blob,
  expiresAt = Date.now() + lifetime(src),
  capturedAt = Date.now(),
  rowIds?: string[],
  viewedAt?: number,
): void {
  const authority = getThreadOpenReadAuthority(threadId);

  const allowedLifetime =
    authority?.source === "grant" ? ATTACHMENT_LIFETIME_MS : lifetime(src);

  expiresAt = Math.min(
    expiresAt,
    capturedAt + allowedLifetime,
    authority?.expiresAt ?? Infinity,
  );

  if (
    !canStoreThreadThumbnail(enrollment, threadId) ||
    expiresAt <= Date.now() ||
    !blob.size ||
    blob.size > MAX_THUMBNAIL_BYTES
  )
    return;
  const key = JSON.stringify([threadId, src]);
  remove(key);

  while (thumbnails.size >= MAX_ENTRIES || total + blob.size > MAX_BYTES) {
    const oldest = [...thumbnails.entries()].sort(
      (a, b) => (a[1].viewedAt ?? 0) - (b[1].viewedAt ?? 0),
    )[0];

    if (!oldest) break;

    if (!viewedAt && oldest[1].viewedAt) return;
    remove(oldest[0]);
  }

  const timer = setTimeout(() => {
    remove(key);
    notify();
  }, expiresAt - Date.now());

  thumbnails.set(key, {
    threadId,
    src,
    blob,
    expiresAt,
    capturedAt,
    rowIds,
    viewedAt,
    bytes: blob.size,
    url: URL.createObjectURL(blob),
    timer,
  });
  total += blob.size;
  notify();
}

export function captureThreadThumbnails(
  threadId: string,
): StoredThreadThumbnail[] {
  if (!scope || !canStoreThreadThumbnail(scope, threadId)) return [];

  return Array.from(thumbnails.values())
    .filter((item) => item.threadId === threadId && item.expiresAt > Date.now())
    .sort((a, b) => (b.viewedAt ?? 0) - (a.viewedAt ?? 0))
    .map(({ src, blob, capturedAt, expiresAt, rowIds, viewedAt }) => ({
      viewedAt,
      src,
      blob,
      capturedAt,
      rowIds: rowIds?.slice(),
      expiresAt:
        (capturedAt ?? expiresAt - lifetime(src)) + ATTACHMENT_LIFETIME_MS,
    }));
}

export function restoreThreadThumbnails(
  threadId: string,
  value: unknown,
): void {
  if (
    !scope ||
    !canStoreThreadThumbnail(scope, threadId) ||
    !Array.isArray(value)
  )
    return;
  const now = Date.now();

  for (const item of value.slice(0, MAX_ENTRIES)) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.src !== "string" ||
      !item.src.startsWith("/api/v1/") ||
      !item.src.includes("thumbnailWidth=") ||
      item.src.length > 8192 ||
      !(item.blob instanceof Blob) ||
      !["image/webp", "image/jpeg", "image/png", "image/avif"].includes(
        item.blob.type,
      ) ||
      typeof item.expiresAt !== "number" ||
      !Number.isFinite(item.expiresAt) ||
      item.expiresAt <= now ||
      item.expiresAt > now + ATTACHMENT_LIFETIME_MS ||
      (item.rowIds !== undefined &&
        (!Array.isArray(item.rowIds) ||
          item.rowIds.length > 64 ||
          !item.rowIds.every(
            (id: unknown) =>
              typeof id === "string" && id.length > 0 && id.length <= 512,
          ))) ||
      readThreadThumbnail(threadId, item.src)
    )
      continue;

    const capturedAt =
      typeof item.capturedAt === "number"
        ? item.capturedAt
        : item.expiresAt - lifetime(item.src);

    if (
      !Number.isFinite(capturedAt) ||
      capturedAt > now ||
      item.expiresAt > capturedAt + ATTACHMENT_LIFETIME_MS
    )
      continue;
    storeThreadThumbnail(
      scope,
      threadId,
      item.src,
      item.blob,
      item.expiresAt,
      capturedAt,
      item.rowIds,
      item.viewedAt,
    );

    if (typeof item.viewedAt === "number" && item.viewedAt <= now) {
      const stored = thumbnails.get(JSON.stringify([threadId, item.src]));

      if (stored) stored.viewedAt = item.viewedAt;
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useThreadThumbnail(
  threadId: string | undefined,
  src: string | undefined,
): string | null {
  return useSyncExternalStore(
    subscribe,
    () => readThreadThumbnail(threadId, src),
    () => null,
  );
}

export function associateThreadThumbnailRows(
  threadId: string,
  src: string,
  rowIds: readonly string[],
): void {
  if (!scope || !canStoreThreadThumbnail(scope, threadId)) return;
  const item = thumbnails.get(JSON.stringify([threadId, src]));

  if (item)
    item.rowIds = [...new Set([...(item.rowIds ?? []), ...rowIds])].slice(
      0,
      64,
    );
}

export function markThreadThumbnailViewed(threadId: string, src: string): void {
  if (!scope || !canStoreThreadThumbnail(scope, threadId)) return;
  const item = thumbnails.get(JSON.stringify([threadId, src]));

  if (item) item.viewedAt = Date.now();
}
