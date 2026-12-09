import { createContext, createElement, useContext, useState, type ReactNode } from "react";
import type { useRpc } from "@omnyo/plugin-sdk/app";
import type { Board, CanvasRpcContract } from "../contract";
import type { MediaManifest } from "../media-contract";
import type { SourceState } from "../source-contract";
import { supportsCanvas2d } from "./grid-canvas";

export type CanvasRpcClient = ReturnType<typeof useRpc<CanvasRpcContract>>;

export function createCanvasCache() {
  return {
    boards: new Map<string, Board>(),
    sources: new Map<string, readonly SourceState[]>(),
    manifests: new Map<string, Promise<MediaManifest>>(),
    resolvedManifests: new Map<string, MediaManifest>(),
    warmedImages: new Set<string>(),
  };
}

export type CanvasCache = ReturnType<typeof createCanvasCache>;

export const CanvasCacheContext = createContext<CanvasCache | null>(null);

export function CanvasCacheBoundary({ children }: { children: ReactNode }) {
  const [cache] = useState(createCanvasCache);

  return createElement(CanvasCacheContext.Provider, { value: cache }, children);
}

export function useCanvasCache() {
  const shared = useContext(CanvasCacheContext);
  const [local] = useState(() => shared ?? createCanvasCache());

  return shared ?? local;
}

const batchUnsupported = new WeakSet<CanvasRpcClient>();

export function rememberResolvedManifest(
  { resolvedManifests }: CanvasCache,
  url: string,
  manifest: MediaManifest,
) {
  if (resolvedManifests.has(url)) resolvedManifests.delete(url);
  resolvedManifests.set(url, manifest);

  while (resolvedManifests.size > 256) {
    const oldest = resolvedManifests.keys().next().value;

    if (oldest === undefined) break;
    resolvedManifests.delete(oldest);
  }
}

function warmDecodeImage({ warmedImages }: CanvasCache, url: string): void {
  if (!supportsCanvas2d() || typeof Image === "undefined" || warmedImages.has(url)) return;
  warmedImages.add(url);

  if (warmedImages.size > 256) {
    const oldest = warmedImages.values().next().value;

    if (oldest !== undefined) warmedImages.delete(oldest);
  }

  const img = new Image();
  img.decoding = "async";
  img.src = url;
}

export function seedMediaManifest(cache: CanvasCache, url: string, manifest: MediaManifest): void {
  const { manifests } = cache;
  rememberResolvedManifest(cache, url, manifest);

  if (!manifests.has(url)) {
    manifests.set(url, Promise.resolve(manifest));

    while (manifests.size > 128) {
      const oldest = manifests.keys().next().value;

      if (oldest === undefined) break;
      manifests.delete(oldest);
    }
  }

  const preview =
    manifest.variants.find((variant) => variant.width >= 1280) ?? manifest.variants[0];

  warmDecodeImage(cache, preview?.url ?? manifest.originalUrl);
}

const BATCH_CHUNK_SIZE = 32;

export async function fetchBoardsBatch(
  cache: CanvasCache,
  rpc: CanvasRpcClient,
  sectionIds: readonly string[],
  pluginId: string,
): Promise<Map<string, Board | null>> {
  const uniqueIds = [...new Set(sectionIds)];
  const results = new Map<string, Board | null>();

  if (uniqueIds.length === 0) return results;

  for (let start = 0; start < uniqueIds.length; start += BATCH_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + BATCH_CHUNK_SIZE);

    if (!batchUnsupported.has(rpc)) {
      try {
        const response = await rpc.call(
          "board.batch",
          {
            boards: chunk.map((sectionId) => ({ sectionId })),
            includeSources: true,
            includeMedia: true,
          },
          { pageLoad: true },
        );

        for (const item of response.media) {
          seedMediaManifest(
            cache,
            `/api/v1/plugins/${pluginId}/http/asset-info?id=${item.assetId}`,
            item.manifest,
          );
        }

        for (const entry of response.entries) {
          if (entry.board !== null) {
            cache.boards.set(entry.key, entry.board);

            if (entry.sources !== undefined) cache.sources.set(entry.key, entry.sources);
            else cache.sources.delete(entry.key);
          } else {
            cache.boards.delete(entry.key);
            cache.sources.delete(entry.key);
          }

          results.set(entry.key, entry.board);
        }

        continue;
      } catch (error) {
        if (error instanceof Error && error.message.includes("no rpc handler for")) {
          batchUnsupported.add(rpc);
        } else {
          throw error;
        }
      }
    }

    const fallback = await Promise.all(
      chunk.map((sectionId) =>
        rpc.call("board.get", { board: { sectionId } }, { pageLoad: true }).then((value) => ({
          sectionId,
          board: value.board,
        })),
      ),
    );

    for (const entry of fallback) {
      if (entry.board !== null) cache.boards.set(entry.sectionId, entry.board);
      else cache.boards.delete(entry.sectionId);

      results.set(entry.sectionId, entry.board);
    }
  }

  return results;
}
