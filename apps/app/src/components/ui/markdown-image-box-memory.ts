import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { requestBrowserIdle } from "@/lib/plugin-frontend-boot-schedule";

/** Intrinsic pixel dimensions recorded for a decoded markdown image. */
export interface MarkdownImageBox {
  width: number;
  height: number;
}

const IMAGE_LIMIT = 500;

const MEMORY_IMAGE_LIMIT = 512;

const boxSchema = z.object({
  seen: z.number(),
  width: z.number(),
  height: z.number(),
});

const cache = createLastKnownCache({
  prefix: "omnyo.markdown-image-boxes",
  version: "1",
  schema: boxSchema,
});

const boxesByUrl = new Map<string, MarkdownImageBox>();

function setMemoryImageBox(key: string, box: MarkdownImageBox): void {
  boxesByUrl.delete(key);
  boxesByUrl.set(key, box);

  while (boxesByUrl.size > MEMORY_IMAGE_LIMIT) {
    const oldestKey = boxesByUrl.keys().next().value;

    if (oldestKey === undefined) break;
    boxesByUrl.delete(oldestKey);
  }
}

let trimScheduled = false;

function canonicalImageKey(src: string): string | null {
  if (!src) return null;

  try {
    const parsed = new URL(src, "http://omnyo.local");
    parsed.searchParams.delete("thumbnailWidth");
    parsed.searchParams.delete("thumbnailMode");
    parsed.searchParams.sort();

    return src.startsWith("/") && !src.startsWith("//")
      ? `${parsed.pathname}${parsed.search}`
      : parsed.toString();
  } catch {
    return src;
  }
}

function scheduleTrim(): void {
  if (trimScheduled) return;
  trimScheduled = true;
  requestBrowserIdle(() => {
    trimScheduled = false;
    const keys = cache.keys();

    if (keys.length <= IMAGE_LIMIT) return;

    const oldestFirst = keys
      .map((key) => ({ key, seen: cache.read(key)?.seen ?? 0 }))
      .sort((left, right) => left.seen - right.seen);

    for (const { key } of oldestFirst.slice(0, keys.length - IMAGE_LIMIT)) {
      cache.remove(key);
    }
  });
}

/** Recalls the last decoded intrinsic dimensions for a markdown image URL. */
export function recallMarkdownImageBox(src: string): MarkdownImageBox | null {
  const key = canonicalImageKey(src);

  if (key === null) return null;
  const known = boxesByUrl.get(key);

  if (known !== undefined) {
    boxesByUrl.delete(key);
    boxesByUrl.set(key, known);

    return known;
  }

  const stored = cache.read(cache.key(key));

  if (stored === null) return null;
  const box = { width: stored.width, height: stored.height };
  setMemoryImageBox(key, box);

  return box;
}

/** Seeds known intrinsic image dimensions into memory without writing localStorage. */
export function seedMarkdownImageBoxes(
  dimensions: Readonly<Record<string, MarkdownImageBox>> | undefined,
): void {
  if (!dimensions) return;

  for (const [src, box] of Object.entries(dimensions)) {
    const key = canonicalImageKey(src);

    if (
      key === null ||
      !Number.isFinite(box.width) ||
      !Number.isFinite(box.height) ||
      box.width <= 0 ||
      box.height <= 0
    ) {
      continue;
    }

    const normalized = {
      width: Math.round(box.width),
      height: Math.round(box.height),
    };

    const existing = boxesByUrl.get(key);

    if (
      existing !== undefined &&
      existing.width === normalized.width &&
      existing.height === normalized.height
    ) {
      continue;
    }

    setMemoryImageBox(key, normalized);
  }
}

/** Records a markdown image's decoded intrinsic dimensions in memory and localStorage. */
export function rememberMarkdownImageBox(
  src: string,
  width: number,
  height: number,
): void {
  const key = canonicalImageKey(src);

  if (
    key === null ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return;
  }

  const normalized = { width: Math.round(width), height: Math.round(height) };
  const existing = boxesByUrl.get(key);

  if (
    existing !== undefined &&
    existing.width === normalized.width &&
    existing.height === normalized.height
  ) {
    return;
  }

  setMemoryImageBox(key, normalized);
  cache.write(cache.key(key), { seen: Date.now(), ...normalized });
  scheduleTrim();
}

/** Clears in-memory and localStorage markdown image box caches for tests. */
export function resetMarkdownImageBoxMemoryForTest(): void {
  boxesByUrl.clear();
  trimScheduled = false;
  cache.clear();
}
