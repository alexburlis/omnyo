import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { realtimeChannel, realtimePayloadSchema, type CanvasRpcContract } from "../contract";

import type { OverviewBoard } from "./overview-layout";

type SectionRequestState =
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "reloading"; promise: Promise<void> };

export function useOverviewBoards(sectionIds: readonly string[]) {
  const rpc = useRpc<CanvasRpcContract>();
  const [boards, setBoards] = useState<ReadonlyMap<string, OverviewBoard>>(new Map());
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
        .call("board.get", { board: { sectionId } })
        .then(({ board }) => {
          if (board === null) throw new Error("Section board is unavailable");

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
    [rpc],
  );

  const load = useCallback((sectionId: string) => loadSection(sectionId, false), [loadSection]);

  useEffect(() => {
    let stopped = false;
    let cursor = 0;
    const workers = Math.min(sectionIds.length, 4);
    setBoards((current) => {
      const active = new Map(
        sectionIds.flatMap((id) => {
          const row = current.get(id);

          return row ? [[id, row] as const] : [];
        }),
      );

      return active.size === current.size ? current : active;
    });

    for (let worker = 0; worker < workers; worker += 1)
      void (async () => {
        while (!stopped && cursor < sectionIds.length) {
          const id = sectionIds[cursor++];

          if (id !== undefined) await loadSection(id, false);
        }
      })();

    return () => {
      stopped = true;
    };
  }, [sectionIds, loadSection]);

  useRealtime(realtimeChannel, (payload) => {
    const event = realtimePayloadSchema.safeParse(payload);

    if (event.success && activeIdsRef.current.has(event.data.threadId))
      void loadSection(event.data.threadId, true);
  });

  return { boards, load };
}
