import { useMemo, useRef } from "react";
import type { Board } from "../contract";
import type { SourceState } from "../source-contract";
import { fitViewport, nodeChange, type Rect, type Viewport } from "../lib/layout";
import { bufferedWorldWindow } from "../lib/spatial";
import { nextSemanticDetail, type SemanticDetail } from "../lib/semantic";
import { BoardLayer, NO_CULL_NODE_THRESHOLD, useBoardLayer } from "./board-layer";
import type { NodeActions, NodeWorkspace } from "./node";
import { WorldSurface, type BoardCommands } from "./world";

export type { BoardCommands } from "./world";

export interface BoardCanvasProps {
  board: Board;
  baseline: number;
  workspace: NodeWorkspace;
  actions: NodeActions;
  selected: string | null;
  selectedIsland?: string | null;
  sources?: readonly SourceState[];
  sourcesLoaded?: boolean;
  onWidthChange?(id: string, width: number, trackUnit?: number): void;
  onSelect(id: string | null): void;
  onSelectIsland?(id: string | null): void;
  onMove(id: string, position: { x: number; y: number }): void;
  onIslandMove?(id: string, offset: { x: number; y: number }): void;
  onCommands(commands: BoardCommands): void;
  onCreatePrompt?(position: { x: number; y: number }): void;
  onInteractingChange?(interacting: boolean): void;
  topInset?: number;
}

function initialBoardViewport(bounds: Rect, width: number, height: number): Viewport {
  const initial = fitViewport(bounds, width, height);

  return initial.zoom < 0.6 ? { x: 40 - bounds.x * 0.75, y: 40, zoom: 0.75 } : initial;
}

export function BoardCanvas({
  board,
  baseline,
  workspace,
  actions,
  selected,
  selectedIsland = null,
  sources = [],
  sourcesLoaded = false,
  onWidthChange,
  onSelect,
  onSelectIsland,
  onMove,
  onIslandMove,
  onCommands,
  onCreatePrompt,
  onInteractingChange,
  topInset,
}: BoardCanvasProps) {
  const layer = useBoardLayer({ board });
  const detailRef = useRef<SemanticDetail>("evidence");

  const worldNodes = useMemo(
    () =>
      board.nodes.map((node) => ({
        id: node.id,
        updatedRevision: node.updatedRevision,
        change: nodeChange(node, baseline),
      })),
    [board.nodes, baseline],
  );

  return (
    <WorldSurface
      layout={layer.layout}
      nodes={worldNodes}
      initialFit={initialBoardViewport}
      empty={
        board.nodes.length === 0 ? (
          <div className="absolute inset-0 grid place-items-center text-muted-foreground pointer-events-none">
            The agent will build the board here.
          </div>
        ) : null
      }
      showMinimap={board.nodes.length > 0}
      selectedIsland={selectedIsland}
      onInteractingChange={onInteractingChange}
      onSelect={onSelect}
      onSelectIsland={onSelectIsland}
      onMove={onMove}
      onIslandMove={onIslandMove}
      onCommands={onCommands}
      onCreatePrompt={onCreatePrompt}
      topInset={topInset}
      render={(viewport, gestures, size) => {
        const nextDetail = nextSemanticDetail(detailRef.current, viewport.zoom);
        detailRef.current = nextDetail;
        const viewportWindow = bufferedWorldWindow(viewport, size, 1.5, 2400);

        const cullWindow =
          board.nodes.length <= NO_CULL_NODE_THRESHOLD
            ? null
            : bufferedWorldWindow(viewport, size, 3.0, 3600);

        return (
          <BoardLayer
            board={board}
            baseline={baseline}
            workspace={workspace}
            actions={actions}
            selected={selected}
            selectedIsland={selectedIsland}
            sources={sources}
            sourcesLoaded={sourcesLoaded}
            onWidthChange={onWidthChange}
            onSelect={onSelect}
            onSelectIsland={onSelectIsland}
            layer={layer}
            zoom={viewport.zoom}
            detail={nextDetail}
            viewportWindow={viewportWindow}
            cullWindow={cullWindow}
            onNodePointerDown={gestures.onNodePointerDown}
            onIslandPointerDown={gestures.onIslandPointerDown}
          />
        );
      }}
    />
  );
}
