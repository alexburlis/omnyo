import { experimental_errorMessage } from "@omnyo/plugin-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_useErrorReporter,
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { realtimeChannel, realtimePayloadSchema, type CanvasRpcContract } from "../contract";
import { fetchBoardsBatch, rememberBoard, useCanvasCache } from "./canvas-cache";
import type { OverviewBoard } from "./overview-layout";

type SectionRequestState =
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "reloading"; promise: Promise<void> };

export function useOverviewBoards(sectionIds: readonly string[]) {
  const rpc = useRpc<CanvasRpcContract>();
  const cache = useCanvasCache();
  const pluginId = experimental_usePluginId();
  const reportError = experimental_useErrorReporter();

  const [boards, setBoards] = useState<ReadonlyMap<string, OverviewBoard>>(() => {
    const initial = new Map<string, OverviewBoard>();

    for (const id of sectionIds) {
      const cached = cache.boards.get(id);

      if (cached !== undefined) initial.set(id, { kind: "ready", board: cached });
    }

    return initial;
  });

  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const requests = useRef(new Map<string, SectionRequestState>());
  const activeIdsRef = useRef(new Set(sectionIds));
  activeIdsRef.current = new Set(sectionIds);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSection = useCallback(
    (sectionId: string, force: boolean): Promise<void> => {
      const existing = requests.current.get(sectionId);

      if (existing !== undefined) {
        if (force && existing.kind === "loading")
          requests.current.set(sectionId, { kind: "reloading", promise: existing.promise });

        return existing.promise;
      }

      const promise = fetchBoardsBatch(cache, rpc, [sectionId], pluginId)
        .then((result): OverviewBoard => {
          const board = result.get(sectionId);

          if (board == null)
            return {
              kind: "error",
              error: reportError("Load canvas section", new Error("Section board is unavailable"))
                .message,
            };
          rememberBoard(cache, sectionId, board);

          return { kind: "ready", board } satisfies OverviewBoard;
        })
        .catch((reason): OverviewBoard => {
          const previous = boardsRef.current.get(sectionId);
          const error = experimental_errorMessage(reason);

          return previous?.kind === "ready" ? { ...previous, error } : { kind: "error", error };
        })
        .then((result) => {
          if (!mountedRef.current || !activeIdsRef.current.has(sectionId)) return;

          setBoards((current) => {
            const previous = current.get(sectionId);

            if (
              previous?.kind === "ready" &&
              result.kind === "ready" &&
              previous.board.revision === result.board.revision &&
              previous.board.seenRevision === result.board.seenRevision &&
              previous.error === result.error
            )
              return current;

            return new Map(current).set(sectionId, result);
          });
        })
        .finally(() => {
          const current = requests.current.get(sectionId);
          requests.current.delete(sectionId);

          if (
            current?.kind === "reloading" &&
            mountedRef.current &&
            activeIdsRef.current.has(sectionId)
          )
            void loadSection(sectionId, false);
        });

      requests.current.set(sectionId, { kind: "loading", promise });

      return promise;
    },
    [cache, rpc, pluginId, reportError],
  );

  const load = useCallback((sectionId: string) => loadSection(sectionId, false), [loadSection]);

  useEffect(() => {
    let stopped = false;

    setBoards((current) => {
      const active = new Map<string, OverviewBoard>();

      for (const id of sectionIds) {
        const existing = current.get(id);

        if (existing !== undefined) {
          active.set(id, existing);
          continue;
        }

        const cached = cache.boards.get(id);

        if (cached !== undefined) active.set(id, { kind: "ready", board: cached });
      }

      if (active.size === current.size && [...active.keys()].every((key) => current.has(key)))
        return current;

      return active;
    });

    const missingIds: string[] = [];

    for (const id of sectionIds) {
      const existing = boardsRef.current.get(id);

      if (existing === undefined && !requests.current.has(id) && cache.boards.get(id) === undefined)
        missingIds.push(id);
    }

    if (missingIds.length === 0) return;

    void (async () => {
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(8, missingIds.length) }, async () => {
          while (!stopped && cursor < missingIds.length) {
            const id = missingIds[cursor++];

            if (id !== undefined) await loadSection(id, false);
          }
        }),
      );
    })();

    return () => {
      stopped = true;
    };
  }, [cache, sectionIds, loadSection]);

  useRealtime(realtimeChannel, (payload) => {
    const event = realtimePayloadSchema.safeParse(payload);

    if (event.success && activeIdsRef.current.has(event.data.threadId))
      void loadSection(event.data.threadId, true);
  });

  return { boards, load };
}
