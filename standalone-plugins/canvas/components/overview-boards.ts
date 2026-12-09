import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_usePluginId, useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { realtimeChannel, realtimePayloadSchema, type CanvasRpcContract } from "../contract";
import { fetchBoardsBatch, useCanvasCache } from "./canvas-cache";
import type { OverviewBoard } from "./overview-layout";

type SectionRequestState =
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "reloading"; promise: Promise<void> };

export function useOverviewBoards(sectionIds: readonly string[]) {
  const rpc = useRpc<CanvasRpcContract>();
  const cache = useCanvasCache();
  const pluginId = experimental_usePluginId();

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

      const promise = rpc
        .call("board.get", { board: { sectionId } }, { pageLoad: true })
        .then(({ board }) => {
          if (board === null) throw new Error("Section board is unavailable");
          cache.boards.set(sectionId, board);

          return { kind: "ready", board } satisfies OverviewBoard;
        })
        .catch((): OverviewBoard => ({ kind: "error" }))
        .then((result) => {
          if (!mountedRef.current || !activeIdsRef.current.has(sectionId)) return;

          setBoards((current) => {
            const previous = current.get(sectionId);

            if (
              previous?.kind === "ready" &&
              result.kind === "ready" &&
              previous.board.revision === result.board.revision &&
              previous.board.seenRevision === result.board.seenRevision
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
    [cache, rpc],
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
      for (let start = 0; start < missingIds.length && !stopped; start += 32) {
        const chunk = missingIds.slice(start, start + 32);
        const activeChunk = chunk.filter((id) => !requests.current.has(id));

        if (activeChunk.length === 0) continue;

        const chunkPromise = fetchBoardsBatch(cache, rpc, activeChunk, pluginId)
          .then((batchResult) => {
            if (!mountedRef.current) return;

            setBoards((current) => {
              let next: Map<string, OverviewBoard> | null = null;

              for (const id of activeChunk) {
                if (!activeIdsRef.current.has(id)) continue;
                const board = batchResult.get(id) ?? null;

                const row: OverviewBoard =
                  board !== null ? { kind: "ready", board } : { kind: "error" };

                const previous = current.get(id);

                if (
                  previous?.kind === "ready" &&
                  row.kind === "ready" &&
                  previous.board.revision === row.board.revision &&
                  previous.board.seenRevision === row.board.seenRevision
                )
                  continue;

                next ??= new Map(current);
                next.set(id, row);
              }

              return next ?? current;
            });
          })
          .catch(() => {
            if (!mountedRef.current) return;

            setBoards((current) => {
              const next = new Map(current);

              for (const id of activeChunk) {
                if (activeIdsRef.current.has(id) && !next.has(id)) next.set(id, { kind: "error" });
              }

              return next;
            });
          })
          .finally(() => {
            for (const id of activeChunk) {
              const current = requests.current.get(id);
              requests.current.delete(id);

              if (
                current?.kind === "reloading" &&
                mountedRef.current &&
                activeIdsRef.current.has(id)
              )
                void loadSection(id, false);
            }
          });

        for (const id of activeChunk) {
          requests.current.set(id, { kind: "loading", promise: chunkPromise });
        }

        await chunkPromise;
      }
    })();

    return () => {
      stopped = true;
    };
  }, [cache, sectionIds, rpc, pluginId]);

  useRealtime(realtimeChannel, (payload) => {
    const event = realtimePayloadSchema.safeParse(payload);

    if (event.success && activeIdsRef.current.has(event.data.threadId))
      void loadSection(event.data.threadId, true);
  });

  return { boards, load };
}
