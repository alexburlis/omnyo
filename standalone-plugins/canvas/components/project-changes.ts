import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Board } from "../contract";
import type { ProjectCanvas } from "../project-contract";
import { useProjectHistory } from "./project-history";

type Preview = Partial<Pick<ProjectCanvas, "homeViewId" | "sections" | "views">>;

type Change =
  | { kind: "idle" }
  | { kind: "saving"; revision: number | undefined; preview?: Preview; message: string }
  | { kind: "recording" };

export function useProjectChanges(projectId: string, report: (error: string | null) => void) {
  const [confirmed, setConfirmed] = useState<ProjectCanvas | null>(null);
  const [change, setChange] = useState<Change>({ kind: "idle" });
  const active = useRef(false);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const accept = useCallback(
    (value: ProjectCanvas) => {
      if (!mounted.current || value.projectId !== projectId) return;
      setConfirmed((current) => (current && current.revision > value.revision ? current : value));
    },
    [projectId],
  );

  const remember = useProjectHistory(accept);
  const revision = confirmed?.revision;

  const run = useCallback(
    async (
      start: () => Promise<ProjectCanvas>,
      {
        preview,
        history = true,
        message = "Saving changes…",
      }: { preview?: Preview; history?: boolean; message?: string } = {},
    ) => {
      if (!mounted.current || active.current) return null;
      active.current = true;
      report(null);
      setChange({ kind: "saving", revision, preview, message });
      let saved: ProjectCanvas | null = null;

      try {
        saved = await start();

        if (!mounted.current) return null;

        if (history) {
          setChange({ kind: "recording" });
          await remember(saved);
        } else {
          accept(saved);
        }
      } catch (reason) {
        if (mounted.current)
          report(
            reason instanceof Error
              ? reason.message
              : saved
                ? "Change saved, but Undo could not be prepared."
                : "The change could not be saved.",
          );
      } finally {
        active.current = false;

        if (mounted.current) setChange({ kind: "idle" });
      }

      return saved;
    },
    [accept, remember, report, revision],
  );

  const project = useMemo(
    () =>
      confirmed &&
      change.kind === "saving" &&
      change.preview &&
      change.revision === confirmed.revision
        ? { ...confirmed, ...change.preview }
        : confirmed,
    [change, confirmed],
  );

  const pending =
    change.kind === "saving"
      ? change.message
      : change.kind === "recording"
        ? "Preparing Undo…"
        : null;

  return { project, accept, run, pending };
}

type LayerPreview = Partial<Pick<Board, "nodes" | "composition">>;

type LayerMove = { revision: number; preview: LayerPreview };

export function useSectionBoards(report: (error: string | null) => void) {
  const [confirmed, setConfirmed] = useState<ReadonlyMap<string, Board>>(new Map());
  const active = useRef(new Map<string, LayerMove>());
  const [moving, setMoving] = useState<ReadonlyMap<string, LayerMove>>(new Map());

  const acceptBoard = useCallback((id: string, board: Board | null) => {
    setConfirmed((current) => {
      const previous = current.get(id);

      if (board && previous && previous.revision > board.revision) return current;
      const next = new Map(current);

      if (board) next.set(id, board);
      else next.delete(id);

      return next;
    });
  }, []);

  const move = useCallback(
    async (id: string, preview: LayerPreview, save: () => Promise<{ revision: number }>) => {
      const board = confirmed.get(id);

      if (!board || active.current.has(id)) return false;
      active.current.set(id, { revision: board.revision, preview });
      setMoving(new Map(active.current));
      report(null);

      try {
        const { revision } = await save();

        if (revision === board.revision + 1) {
          setConfirmed((current) => {
            const latest = current.get(id);

            if (latest?.revision !== board.revision) return current;

            return new Map(current).set(id, { ...latest, ...preview, revision });
          });
        }

        return true;
      } catch (reason) {
        report(reason instanceof Error ? reason.message : "The position could not be saved.");

        return false;
      } finally {
        active.current.delete(id);
        setMoving(new Map(active.current));
      }
    },
    [confirmed, report],
  );

  const boards = useMemo(() => {
    if (!moving.size) return confirmed;
    const visible = new Map(confirmed);

    for (const [id, value] of moving) {
      const board = confirmed.get(id);

      if (board && board.revision === value.revision)
        visible.set(id, { ...board, ...value.preview });
    }

    return visible;
  }, [confirmed, moving]);

  return { boards, acceptBoard, moving, move };
}
