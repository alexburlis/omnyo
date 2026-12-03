import { useEffect } from "react";
import type { useRpc } from "@omnyo/plugin-sdk/app";
import type { Board, CanvasRpcContract } from "../contract";
import type { ProjectCanvas } from "../project-contract";
import type { SourceState } from "../source-contract";
import { seedMediaManifest } from "./media";

export type CanvasRpcClient = ReturnType<typeof useRpc<CanvasRpcContract>>;

const projectCache = new Map<string, ProjectCanvas>();

const boardCache = new Map<string, Board>();

const sourcesCache = new Map<string, readonly SourceState[]>();

const batchUnsupported = new WeakSet<CanvasRpcClient>();

let anchorCount = 0;

export function useCanvasCacheAnchor(): void {
  useEffect(() => {
    anchorCount += 1;

    return () => {
      anchorCount = Math.max(0, anchorCount - 1);

      if (anchorCount === 0) {
        projectCache.clear();
        boardCache.clear();
        sourcesCache.clear();
      }
    };
  }, []);
}

export function getCachedProject(projectId: string): ProjectCanvas | undefined {
  return projectCache.get(projectId);
}

export function setCachedProject(projectId: string, project: ProjectCanvas): void {
  projectCache.set(projectId, project);
}

export function getCachedBoard(sectionId: string): Board | undefined {
  return boardCache.get(sectionId);
}

export function setCachedBoard(sectionId: string, board: Board): void {
  boardCache.set(sectionId, board);
}

export function getCachedSources(sectionId: string): readonly SourceState[] | undefined {
  return sourcesCache.get(sectionId);
}

export function setCachedSources(sectionId: string, sources: readonly SourceState[]): void {
  sourcesCache.set(sectionId, sources);
}

const BATCH_CHUNK_SIZE = 32;

export async function fetchBoardsBatch(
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
        const response = await rpc.call("board.batch", {
          boards: chunk.map((sectionId) => ({ sectionId })),
          includeSources: true,
          includeMedia: true,
        });

        for (const item of response.media) {
          seedMediaManifest(
            `/api/v1/plugins/${pluginId}/http/asset-info?id=${item.assetId}`,
            item.manifest,
          );
        }

        for (const entry of response.entries) {
          if (entry.board !== null) {
            boardCache.set(entry.key, entry.board);

            if (entry.sources !== undefined) sourcesCache.set(entry.key, entry.sources);
          } else {
            boardCache.delete(entry.key);
            sourcesCache.delete(entry.key);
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
        rpc.call("board.get", { board: { sectionId } }).then((value) => ({
          sectionId,
          board: value.board,
        })),
      ),
    );

    for (const entry of fallback) {
      if (entry.board !== null) boardCache.set(entry.sectionId, entry.board);
      else boardCache.delete(entry.sectionId);

      results.set(entry.sectionId, entry.board);
    }
  }

  return results;
}
