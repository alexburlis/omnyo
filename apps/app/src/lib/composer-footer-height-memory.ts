import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { requestBrowserIdle } from "@/lib/plugin-frontend-boot-schedule";

/** Layout bucket matching composer placeholder breakpoints in app.css and composer-panels.css. */
export interface ComposerLayoutBucket {
  compact: boolean;
  coarse: boolean;
  roomy: boolean;
}

const THREAD_LIMIT = 300;

const MIN_VALID_HEIGHT_PX = 1;

const MAX_VALID_HEIGHT_PX = 1200;

const MAX_DEFAULT_PANELS_HEIGHT_PX = 48;

const entrySchema = z.object({
  seen: z.number(),
  height: z.number(),
});

const threadCache = createLastKnownCache({
  prefix: "omnyo.composer-heights",
  version: "1",
  schema: entrySchema,
});

const defaultCache = createLastKnownCache({
  prefix: "omnyo.composer-default-heights",
  version: "1",
  schema: entrySchema,
});

const threadHeights = new Map<string, number>();

const defaultHeights = new Map<string, number>();

const pendingThreadWrites = new Map<string, { seen: number; height: number }>();

const pendingDefaultWrites = new Map<
  string,
  { seen: number; height: number }
>();

let flushScheduled = false;

let trimScheduled = false;

function bucketKey(bucket: ComposerLayoutBucket): string {
  return `${bucket.compact ? "c" : "d"}-${bucket.coarse ? "t" : "f"}-${bucket.roomy ? "r" : "n"}`;
}

function normalizeHeight(height: number): number | null {
  if (!Number.isFinite(height)) return null;
  const rounded = Math.round(height * 10) / 10;

  if (rounded < MIN_VALID_HEIGHT_PX || rounded > MAX_VALID_HEIGHT_PX) {
    return null;
  }

  return rounded;
}

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  requestBrowserIdle(() => {
    flushScheduled = false;

    for (const [scope, entry] of pendingThreadWrites) {
      threadCache.write(threadCache.key(scope), entry);
    }

    pendingThreadWrites.clear();

    for (const [key, entry] of pendingDefaultWrites) {
      defaultCache.write(defaultCache.key(key), entry);
    }

    pendingDefaultWrites.clear();

    if (trimScheduled) {
      trimScheduled = false;
      const keys = threadCache.keys();

      if (keys.length <= THREAD_LIMIT) return;

      const oldestFirst = keys
        .map((key) => ({ key, seen: threadCache.read(key)?.seen ?? 0 }))
        .sort((left, right) => left.seen - right.seen);

      for (const { key } of oldestFirst.slice(0, keys.length - THREAD_LIMIT)) {
        threadCache.remove(key);
      }

      const retainedScopes = new Set(
        oldestFirst
          .slice(keys.length - THREAD_LIMIT)
          .map(({ key }) => key.slice(threadCache.key("").length)),
      );

      for (const scope of threadHeights.keys()) {
        if (!retainedScopes.has(scope) && !pendingThreadWrites.has(scope)) {
          threadHeights.delete(scope);
        }
      }
    }
  });
}

function scheduleTrim(): void {
  trimScheduled = true;
  scheduleFlush();
}

function readThreadHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
  kind: "composer" | "footer" | "panels" | "inline-companion",
): number | null {
  const scope = `${threadId}.${bucketKey(bucket)}.${kind}`;
  const inMemory = threadHeights.get(scope);

  if (inMemory !== undefined) return inMemory;

  const stored = threadCache.read(threadCache.key(scope))?.height ?? null;

  if (stored !== null) {
    threadHeights.set(scope, stored);
  }

  return stored;
}

function readDefaultHeight(
  bucket: ComposerLayoutBucket,
  kind: "composer" | "panels" = "composer",
): number | null {
  const key = `${bucketKey(bucket)}.${kind}`;
  const inMemory = defaultHeights.get(key);

  if (inMemory !== undefined) {
    return kind === "panels" && inMemory > MAX_DEFAULT_PANELS_HEIGHT_PX
      ? null
      : inMemory;
  }

  const stored = defaultCache.read(defaultCache.key(key))?.height ?? null;

  if (stored !== null) {
    if (kind === "panels" && stored > MAX_DEFAULT_PANELS_HEIGHT_PX) {
      return null;
    }

    defaultHeights.set(key, stored);
  }

  return stored;
}

/** Recalls the last settled composer body height, including the shared Archive/panel strip on compact screens. */
export function recallComposerBoxHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
): number | null {
  return (
    readThreadHeight(threadId, bucket, "composer") ?? readDefaultHeight(bucket)
  );
}

/** Recalls the last settled `[data-composer-panels]` height for a thread. */
export function recallComposerPanelsHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
): number | null {
  return (
    readThreadHeight(threadId, bucket, "panels") ??
    readDefaultHeight(bucket, "panels")
  );
}

/** Recalls the last settled footer height for non-composer (archived / read-only) chats. */
export function recallReadOnlyFooterHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
): number | null {
  return readThreadHeight(threadId, bucket, "footer");
}

/** Recalls the last settled inline companion height strictly per thread. */
export function recallInlineCompanionHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
): number | null {
  return readThreadHeight(threadId, bucket, "inline-companion");
}

/** Records a settled inline companion height strictly per thread (no bucket fallback). */
export function rememberInlineCompanionHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
  height: number,
): void {
  const normalized = normalizeHeight(height);

  if (!threadId || normalized === null) return;
  const scope = `${threadId}.${bucketKey(bucket)}.inline-companion`;

  if (threadHeights.get(scope) === normalized) return;
  threadHeights.set(scope, normalized);
  pendingThreadWrites.set(scope, {
    seen: Date.now(),
    height: normalized,
  });
  scheduleTrim();
}

/** Records a settled `[data-composer-panels]` height (including `0` when no panel renders). */
export function rememberComposerPanelsHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
  height: number,
): void {
  if (!threadId || !Number.isFinite(height) || height < 0) return;
  const rounded = Math.round(height * 10) / 10;

  if (rounded > MAX_VALID_HEIGHT_PX) return;
  const scope = `${threadId}.${bucketKey(bucket)}.panels`;

  if (threadHeights.get(scope) === rounded) return;
  threadHeights.set(scope, rounded);
  pendingThreadWrites.set(scope, {
    seen: Date.now(),
    height: rounded,
  });
  scheduleTrim();

  if (rounded > 0 && rounded <= MAX_DEFAULT_PANELS_HEIGHT_PX) {
    const defaultKey = `${bucketKey(bucket)}.panels`;

    if (defaultHeights.get(defaultKey) !== rounded) {
      defaultHeights.set(defaultKey, rounded);
      pendingDefaultWrites.set(defaultKey, {
        seen: Date.now(),
        height: rounded,
      });
      scheduleFlush();
    }
  }
}

/** Records a settled composer body height for a thread, excluding separate desktop panel toggles. */
export function rememberComposerBoxHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
  height: number,
): void {
  const normalized = normalizeHeight(height);

  if (!threadId || normalized === null) return;
  const scope = `${threadId}.${bucketKey(bucket)}.composer`;

  if (threadHeights.get(scope) === normalized) return;
  threadHeights.set(scope, normalized);
  pendingThreadWrites.set(scope, {
    seen: Date.now(),
    height: normalized,
  });
  scheduleTrim();
}

/** Records a settled footer height for a non-composer (archived / read-only) thread. */
export function rememberReadOnlyFooterHeight(
  threadId: string,
  bucket: ComposerLayoutBucket,
  height: number,
): void {
  const normalized = normalizeHeight(height);

  if (!threadId || normalized === null) return;
  const scope = `${threadId}.${bucketKey(bucket)}.footer`;

  if (threadHeights.get(scope) === normalized) return;
  threadHeights.set(scope, normalized);
  pendingThreadWrites.set(scope, {
    seen: Date.now(),
    height: normalized,
  });
  scheduleTrim();
}

/** Records the resting baseline height of an empty composer for a layout bucket. */
export function rememberDefaultComposerBoxHeight(
  bucket: ComposerLayoutBucket,
  height: number,
): void {
  const normalized = normalizeHeight(height);

  if (normalized === null) return;
  const key = `${bucketKey(bucket)}.composer`;

  if (defaultHeights.get(key) === normalized) return;
  defaultHeights.set(key, normalized);
  pendingDefaultWrites.set(key, {
    seen: Date.now(),
    height: normalized,
  });
  scheduleFlush();
}

/** Clears in-memory and localStorage composer height caches for tests. */
export function resetComposerFooterHeightMemoryForTest(): void {
  threadHeights.clear();
  defaultHeights.clear();
  pendingThreadWrites.clear();
  pendingDefaultWrites.clear();
  flushScheduled = false;
  trimScheduled = false;
  threadCache.clear();
  defaultCache.clear();
}
