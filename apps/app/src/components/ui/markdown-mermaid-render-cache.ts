import type { RenderResult } from "mermaid";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { requestBrowserIdle } from "@/lib/plugin-frontend-boot-schedule";
import type { Theme } from "@/hooks/useTheme";

export interface RenderedMermaidDiagram {
  bindFunctions: RenderResult["bindFunctions"];
  svg: string;
}

interface MermaidRenderCacheKeyArgs {
  appThemeEpoch: number;
  preferredTheme: Theme;
  source: string;
}

export const MERMAID_SOURCE_RENDER_DEBOUNCE_MS = 300;

const MERMAID_VIEWPORT_ROOT_MARGIN = "256px 0px";

export const MERMAID_RENDER_CACHE_LIMIT = 32;

const MERMAID_HEIGHT_LIMIT = 300;

const MERMAID_HEIGHT_MEMORY_LIMIT = 256;

const mermaidHeightCache = createLastKnownCache({
  prefix: "omnyo.mermaid-heights",
  version: "1",
  schema: z.object({
    seen: z.number(),
    height: z.number(),
  }),
});

const mermaidHeights = new Map<string, number>();

function setMemoryMermaidHeight(scope: string, height: number): void {
  mermaidHeights.delete(scope);
  mermaidHeights.set(scope, height);

  while (mermaidHeights.size > MERMAID_HEIGHT_MEMORY_LIMIT) {
    const oldestKey = mermaidHeights.keys().next().value;

    if (oldestKey === undefined) break;
    mermaidHeights.delete(oldestKey);
  }
}

let mermaidTrimScheduled = false;

function hashMermaidSource(source: string): string {
  let hash = 2166136261;

  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return `${(hash >>> 0).toString(36)}-${source.length}`;
}

function mermaidHeightScope(source: string, width: number): string {
  const widthBucket = Math.max(100, Math.round(width / 40) * 40);

  return `${hashMermaidSource(source)}.${widthBucket}`;
}

export function recallMermaidDiagramHeight(
  source: string,
  width: number,
): number | null {
  const scope = mermaidHeightScope(source, width);
  const inMemory = mermaidHeights.get(scope);

  if (inMemory !== undefined) {
    mermaidHeights.delete(scope);
    mermaidHeights.set(scope, inMemory);

    return inMemory;
  }

  const stored =
    mermaidHeightCache.read(mermaidHeightCache.key(scope))?.height ?? null;

  if (stored !== null) setMemoryMermaidHeight(scope, stored);

  return stored;
}

export function hasRememberedMermaidDiagramHeight(source: string): boolean {
  const prefix = `${hashMermaidSource(source)}.`;

  for (const key of mermaidHeights.keys()) {
    if (key.startsWith(prefix)) return true;
  }

  const storagePrefix = mermaidHeightCache.key(prefix);

  return mermaidHeightCache.keys().some((key) => key.startsWith(storagePrefix));
}

export function rememberMermaidDiagramHeight(
  source: string,
  width: number,
  height: number,
): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return;
  }

  const normalized = Math.round(height * 10) / 10;
  const scope = mermaidHeightScope(source, width);

  if (mermaidHeights.get(scope) === normalized) return;
  setMemoryMermaidHeight(scope, normalized);
  mermaidHeightCache.write(mermaidHeightCache.key(scope), {
    seen: Date.now(),
    height: normalized,
  });

  if (mermaidTrimScheduled) return;
  mermaidTrimScheduled = true;
  requestBrowserIdle(() => {
    mermaidTrimScheduled = false;
    const keys = mermaidHeightCache.keys();

    if (keys.length <= MERMAID_HEIGHT_LIMIT) return;

    const oldestFirst = keys
      .map((key) => ({ key, seen: mermaidHeightCache.read(key)?.seen ?? 0 }))
      .sort((left, right) => left.seen - right.seen);

    for (const { key } of oldestFirst.slice(
      0,
      keys.length - MERMAID_HEIGHT_LIMIT,
    )) {
      mermaidHeightCache.remove(key);
    }
  });
}

export function clearMermaidHeightMemoryForTest(): void {
  mermaidHeights.clear();
  mermaidTrimScheduled = false;
  mermaidHeightCache.clear();
}

const renderCache = new Map<string, RenderedMermaidDiagram>();

export function buildMermaidRenderCacheKey({
  appThemeEpoch,
  preferredTheme,
  source,
}: MermaidRenderCacheKeyArgs): string {
  return `${preferredTheme}\u0000${appThemeEpoch}\u0000${source}`;
}

export function peekMermaidRenderCache(
  key: string,
): RenderedMermaidDiagram | null {
  return renderCache.get(key) ?? null;
}

export function readMermaidRenderCache(
  key: string,
): RenderedMermaidDiagram | null {
  const cached = renderCache.get(key);

  if (cached === undefined) {
    return null;
  }

  renderCache.delete(key);
  renderCache.set(key, cached);

  return cached;
}

export function storeMermaidRenderCache(
  key: string,
  diagram: RenderedMermaidDiagram,
): void {
  renderCache.delete(key);
  renderCache.set(key, diagram);

  while (renderCache.size > MERMAID_RENDER_CACHE_LIMIT) {
    const oldestKey = renderCache.keys().next().value;

    if (oldestKey === undefined) {
      break;
    }

    renderCache.delete(oldestKey);
  }
}

export function clearMermaidRenderCache(): void {
  renderCache.clear();
}

export function getMermaidRenderCacheSize(): number {
  return renderCache.size;
}

type ViewportEntryCallback = () => void;

let sharedViewportObserver: IntersectionObserver | null = null;

const viewportEntryCallbacks = new Map<Element, ViewportEntryCallback>();

function getSharedViewportObserver(): IntersectionObserver {
  sharedViewportObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue;
        }

        const callback = viewportEntryCallbacks.get(entry.target);

        if (callback === undefined) {
          continue;
        }

        viewportEntryCallbacks.delete(entry.target);
        sharedViewportObserver?.unobserve(entry.target);
        callback();
      }

      releaseSharedViewportObserverIfIdle();
    },
    { rootMargin: MERMAID_VIEWPORT_ROOT_MARGIN },
  );

  return sharedViewportObserver;
}

function releaseSharedViewportObserverIfIdle(): void {
  if (viewportEntryCallbacks.size === 0 && sharedViewportObserver !== null) {
    sharedViewportObserver.disconnect();
    sharedViewportObserver = null;
  }
}

export function observeMermaidViewportEntry(
  element: Element,
  onEnter: ViewportEntryCallback,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onEnter();

    return () => {};
  }

  viewportEntryCallbacks.set(element, onEnter);
  getSharedViewportObserver().observe(element);

  return () => {
    if (viewportEntryCallbacks.delete(element)) {
      sharedViewportObserver?.unobserve(element);
    }

    releaseSharedViewportObserverIfIdle();
  };
}
