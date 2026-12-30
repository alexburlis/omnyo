import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useRealtime } from "@omnyo/plugin-sdk/app";
import type { Board, CanvasNode } from "../contract";
import type { ProjectSection } from "../project-contract";
import type { IslandFrame, Rect } from "../lib/layout";
import type { SemanticDetail } from "../lib/semantic";
import { boundSourceSignature } from "../lib/node-rendering";
import { BoardLayer, useBoardLayer } from "./board-layer";
import type { NodeWorkspace } from "./node";
import { readCachedWorkspace } from "./shared-rpc";
import { rememberSources, useCanvasCache } from "./canvas-cache";
import { sourceRealtimeChannel, type SourceState } from "../source-contract";
import { z } from "zod";
import { useCanvasAccessState, useCanvasRpc } from "./access-data";

export type ProjectLayerModel = ReturnType<typeof useBoardLayer>;

const projectNodeActions = {
  choose: async () => {
    throw new Error("Open a canvas chat to choose an option.");
  },
};

type SectionSourcesState =
  | { kind: "empty" }
  | { kind: "loading"; bound: string; sources: readonly SourceState[] }
  | { kind: "ready"; bound: string; sources: readonly SourceState[] }
  | { kind: "error"; bound: string; sources: readonly SourceState[]; message: string };

export const ProjectSectionLayer = memo(function ProjectSectionLayer({
  section,
  board,
  inView,
  zoom,
  detail,
  viewportWindow = null,
  cullWindow = null,
  interacting = false,
  showContentAtAnyZoom = false,
  selected,
  workspace,
  sources,
  onSelect,
  onSelectIsland,
  onGeometry,
  onMoveNode,
  onMoveIsland,
  onSources,
  worldOffset,
}: {
  section: ProjectSection;
  board: Board;
  inView: boolean;
  zoom: number;
  detail: SemanticDetail;
  viewportWindow?: Rect | null;
  cullWindow?: Rect | null;
  interacting?: boolean;
  showContentAtAnyZoom?: boolean;
  selected: string | null;
  workspace: NodeWorkspace;
  sources: readonly SourceState[];
  worldOffset?: { x: number; y: number };
  onSelect(sectionId: string, node: CanvasNode): void;
  onSelectIsland(sectionId: string, islandId: string): void;
  onGeometry(sectionId: string, layer: ProjectLayerModel): void;
  onSources(sectionId: string, sources: readonly SourceState[]): void;
  onMoveNode?(sectionId: string, id: string, position: { x: number; y: number }): void;
  onMoveIsland?(sectionId: string, id: string, position: { x: number; y: number }): void;
}) {
  const rpc = useCanvasRpc();
  const cache = useCanvasCache();
  const access = useCanvasAccessState();
  const canMarkSeen = access === null || access.access?.level === "owner";
  const [sectionWorkspace, setSectionWorkspace] = useState(workspace);
  const bound = boundSourceSignature(board.nodes);

  const [sourcesState, setSourcesState] = useState<SectionSourcesState>(() => {
    if (bound !== "") {
      const cached = cache.sources.get(section.id);

      if (cached !== undefined) return { kind: "ready", bound, sources: cached };
    }

    return { kind: "empty" };
  });

  const [actionError, setActionError] = useState<string | null>(null);
  const [sourceRevision, setSourceRevision] = useState(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  useRealtime(sourceRealtimeChannel, (payload) => {
    const event = z.object({ threadId: z.string() }).safeParse(payload);

    if (event.success && event.data.threadId === section.id)
      setSourceRevision((revision) => revision + 1);
  });

  const loaded =
    bound === "" ||
    ((sourcesState.kind === "ready" || sourcesState.kind === "error") &&
      sourcesState.bound === bound);

  const sectionSources = sourcesState.kind === "empty" ? sources : sourcesState.sources;

  const effectiveSources = sources.length > 0 ? sources : sectionSources;

  useEffect(() => {
    if (loaded) onSources(section.id, effectiveSources);
  }, [section.id, effectiveSources, onSources, loaded]);

  useEffect(() => {
    let active = true;

    if (!canMarkSeen || !section.originThreadId) {
      setSectionWorkspace({ environmentId: workspace.environmentId, hostId: workspace.hostId });

      return;
    }

    void readCachedWorkspace(rpc, section.originThreadId).then(
      (value) => {
        if (active) setSectionWorkspace(value);
      },
      (reason) => {
        if (active)
          setActionError(
            reason instanceof Error ? reason.message : "The section workspace could not load.",
          );
      },
    );

    return () => {
      active = false;
    };
  }, [rpc, section.originThreadId, workspace.environmentId, workspace.hostId, canMarkSeen]);

  const cachedSourcesHit =
    bound !== "" &&
    sourceRevision === 0 &&
    cache.sources.get(section.id) !== undefined &&
    sourcesState.kind === "ready" &&
    sourcesState.bound === bound;

  useEffect(() => {
    if (bound === "") {
      setSourcesState({ kind: "empty" });

      return;
    }

    if (cachedSourcesHit) return;

    let active = true;
    setSourcesState((current) => ({
      kind: "loading",
      bound,
      sources: current.kind === "empty" ? [] : current.sources,
    }));

    void rpc.call("source.list", { board: { sectionId: section.id } }).then(
      (value) => {
        if (active) {
          rememberSources(cache, section.id, value.sources);
          setSourcesState({ kind: "ready", bound, sources: value.sources });
          setActionError(null);
        }
      },
      (reason) => {
        if (active) {
          const message =
            reason instanceof Error ? reason.message : "Section sources could not load.";

          setSourcesState((current) => ({
            kind: "error",
            bound,
            sources: current.kind === "empty" ? [] : current.sources,
            message,
          }));
        }
      },
    );

    return () => {
      active = false;
    };
  }, [cache, rpc, section.id, board.revision, sourceRevision, bound, cachedSourcesHit]);

  const tilesOnly = detail === "map";

  useEffect(() => {
    if (!canMarkSeen || !inView || tilesOnly || board.revision <= board.seenRevision) return;
    let active = true;

    void rpc
      .call("board.markSeen", { board: { sectionId: section.id }, revision: board.revision })
      .catch((reason) => {
        if (active)
          setActionError(
            reason instanceof Error ? reason.message : "The section could not be marked as read.",
          );
      });

    return () => {
      active = false;
    };
  }, [rpc, section.id, board.revision, board.seenRevision, inView, tilesOnly, canMarkSeen]);

  const layer = useBoardLayer({ board, origin: { x: section.x, y: section.y } });

  useEffect(
    () => onGeometry(section.id, layer),
    [section.id, layer.layout, layer.ordered, layer.measured, onGeometry],
  );

  function drag(event: React.PointerEvent<HTMLElement>, id: string, rect: Rect, island: boolean) {
    if (event.button !== 0) return;
    event.stopPropagation();
    dragCleanupRef.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);

    const cleanupDrag = () => {
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", cancel);
      target.removeEventListener("lostpointercapture", cancel);
      dragCleanupRef.current = null;
    };

    const cancel = (next: PointerEvent) => {
      if (next.pointerId === event.pointerId) cleanupDrag();
    };

    const finish = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      cleanupDrag();
      const x = Math.round(rect.x + (next.clientX - start.x) / zoom);
      const y = Math.round(rect.y + (next.clientY - start.y) / zoom);

      if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < 4) return;

      if (island) onMoveIsland?.(section.id, id, { x, y });
      else onMoveNode?.(section.id, id, { x: x - section.x, y: y - section.y });
    };

    dragCleanupRef.current = cleanupDrag;
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", cancel);
    target.addEventListener("lostpointercapture", cancel);
  }

  const callbacksRef = useRef({
    boardNodes: board.nodes,
    layoutNodes: layer.layout.nodes,
    drag,
    onSelect,
    onSelectIsland,
    onMoveNode,
    onMoveIsland,
  });

  callbacksRef.current = {
    boardNodes: board.nodes,
    layoutNodes: layer.layout.nodes,
    drag,
    onSelect,
    onSelectIsland,
    onMoveNode,
    onMoveIsland,
  };

  const handleSelectIsland = useCallback(
    (id: string | null) => {
      if (id !== null) callbacksRef.current.onSelectIsland(section.id, id);
    },
    [section.id],
  );

  const handleSelectNode = useCallback(
    (id: string | null) => {
      const node = callbacksRef.current.boardNodes.find((entry) => entry.id === id);

      if (node) callbacksRef.current.onSelect(section.id, node);
    },
    [section.id],
  );

  const handleNodePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, id: string) => {
      const rect = callbacksRef.current.layoutNodes.get(id);

      if (rect && callbacksRef.current.onMoveNode)
        callbacksRef.current.drag(event, id, rect, false);
    },
    [],
  );

  const handleIslandPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>, frame: IslandFrame) => {
      if (callbacksRef.current.onMoveIsland)
        callbacksRef.current.drag(
          event,
          frame.id,
          { ...frame.rect, ...(frame.island.offset ?? { x: 0, y: 0 }) },
          true,
        );
    },
    [],
  );

  if (zoom <= 0.12 && !showContentAtAnyZoom) return null;

  const loadError = sourcesState.kind === "error" ? sourcesState.message : actionError;

  return (
    <>
      {loadError ? (
        <div
          className="absolute z-[4] p-2 bg-card text-destructive-text"
          role="alert"
          style={{ left: section.x, top: section.y }}
        >
          {loadError}
        </div>
      ) : null}
      <BoardLayer
        board={board}
        baseline={board.seenRevision}
        workspace={sectionWorkspace}
        actions={projectNodeActions}
        selected={selected}
        layer={layer}
        zoom={zoom}
        detail={detail}
        viewportWindow={viewportWindow}
        cullWindow={cullWindow}
        interacting={interacting}
        showContentAtAnyZoom={showContentAtAnyZoom}
        sources={effectiveSources}
        sourcesLoaded={loaded}
        worldOffset={worldOffset}
        onSelectIsland={handleSelectIsland}
        onSelect={handleSelectNode}
        onNodePointerDown={handleNodePointerDown}
        onIslandPointerDown={handleIslandPointerDown}
      />
    </>
  );
});
