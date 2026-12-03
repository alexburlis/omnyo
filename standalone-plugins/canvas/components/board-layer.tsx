import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Board, CanvasNode } from "../contract";
import type { SourceState } from "../source-contract";
import { updateIsland } from "../lib/composition";
import {
  edgeGeometry,
  edgePath,
  islandHeaderKey,
  layoutBoard,
  nodeChange,
  nodeEmphases,
  orderedNodes,
  rectsIntersect,
  type IslandFrame,
  type Rect,
} from "../lib/layout";
import { mergeVisibleWithHysteresis } from "../lib/spatial";
import type { SemanticDetail } from "../lib/semantic";
import { rememberHeights, rememberedHeights, type MeasuredHeight } from "../lib/measured-heights";
import { frameCount, measureKey } from "../lib/node-rendering";
import { useEdgeLayerRegistrar } from "./edges-canvas";
import { supportsCanvas2d } from "./grid-canvas";
import { NodeCard, type NodeActions, type NodeWorkspace } from "./node";
import { observeResize } from "./observer-pool";

export const NO_CULL_NODE_THRESHOLD = 120;

export const measurementBudget = { frames: 6, total: 16 };

type LayerDrag = { id: string; x: number; y: number } | null;

export function useBoardLayer({
  board,
  dragging = null,
  islandDrag = null,
  origin = { x: 0, y: 0 },
}: {
  board: Board;
  dragging?: LayerDrag;
  islandDrag?: LayerDrag;
  origin?: { x: number; y: number };
}) {
  const [stored, setStored] = useState(() => ({
    boardId: board.threadId,
    heights: rememberedHeights(board.threadId),
  }));

  const measured =
    stored.boardId === board.threadId ? stored.heights : rememberedHeights(board.threadId);

  if (stored.boardId !== board.threadId) setStored({ boardId: board.threadId, heights: measured });

  useEffect(() => rememberHeights(stored.boardId, stored.heights), [stored]);

  const heights = useMemo(
    () => new Map([...measured].map(([id, entry]) => [id, entry.height])),
    [measured],
  );

  const ordered = useMemo(() => orderedNodes(board), [board]);
  const emphases = useMemo(() => nodeEmphases(board), [board]);

  const localLayout = useMemo(() => {
    const arranged =
      islandDrag === null || !board.composition
        ? board
        : {
            ...board,
            composition: updateIsland(board.composition, islandDrag.id, {
              offset: { x: islandDrag.x, y: islandDrag.y },
            }),
          };

    const base = layoutBoard(arranged, heights);

    if (dragging === null) return base;

    const nodes = new Map(base.nodes);
    const rect = nodes.get(dragging.id);

    if (rect !== undefined) nodes.set(dragging.id, { ...rect, x: dragging.x, y: dragging.y });

    return { ...base, nodes };
  }, [board, heights, dragging, islandDrag]);

  const layout = useMemo(() => {
    if (origin.x === 0 && origin.y === 0) return localLayout;

    const translate = <T extends { x: number; y: number }>(rect: T): T => ({
      ...rect,
      x: rect.x + origin.x,
      y: rect.y + origin.y,
    });

    return {
      ...localLayout,
      nodes: new Map([...localLayout.nodes].map(([id, rect]) => [id, translate(rect)])),
      islands: localLayout.islands.map((frame) => ({ ...frame, rect: translate(frame.rect) })),
      sections: localLayout.sections.map((section) => ({
        ...section,
        rect: translate(section.rect),
      })),
      bounds: translate(localLayout.bounds),
    };
  }, [localLayout, origin.x, origin.y]);

  const nodeIslands = useMemo(
    () =>
      new Map(layout.islands.flatMap((frame) => frame.members.map((id) => [id, frame] as const))),
    [layout.islands],
  );

  const measure = useCallback(
    (id: string, height: number, key: string) => {
      if (height <= 0) return;
      setStored((current) => {
        if (current.boardId !== board.threadId) return current;
        const previous = current.heights.get(id);

        if (previous?.height === height && previous.key === key) return current;

        const next = new Map<string, MeasuredHeight>(current.heights);

        next.set(id, { height, key });

        return { boardId: current.boardId, heights: next };
      });
    },
    [board.threadId],
  );

  const measureHeader = useCallback(
    (id: string, height: number) => measure(id, height, ""),
    [measure],
  );

  const [realizationState, setRealizationState] = useState(() => ({
    boardId: board.threadId,
    map: new Map<string, boolean>(),
  }));

  const realization: ReadonlyMap<string, boolean> =
    realizationState.boardId === board.threadId ? realizationState.map : new Map();

  if (realizationState.boardId !== board.threadId)
    setRealizationState({ boardId: board.threadId, map: new Map() });

  const observe = useCallback(
    (id: string, realized: boolean) =>
      setRealizationState((current) => {
        if (current.boardId !== board.threadId)
          return {
            boardId: board.threadId,
            map: realized ? new Map() : new Map([[id, false]]),
          };

        if (realized && current.map.get(id) !== false) return current;

        if (current.map.get(id) === realized) return current;

        const next = new Map(current.map);

        next.set(id, realized);

        return { boardId: current.boardId, map: next };
      }),
    [board.threadId],
  );

  return {
    layout,
    localLayout,
    origin,
    ordered,
    emphases,
    nodeIslands,
    measured,
    measure,
    measureHeader,
    realization,
    observe,
  };
}

type MeasurementLayer = Pick<
  ReturnType<typeof useBoardLayer>,
  "ordered" | "layout" | "emphases" | "nodeIslands" | "measured" | "realization"
>;

export interface MeasurementCandidate {
  id: string;
  cost: number;
}

function measurementCost(node: CanvasNode, threadId: string | undefined): number {
  const frames = frameCount(node, threadId);

  if (frames > 0) return frames;

  return !node.binding && (node.kind === "image" || node.kind === "video") && node.assetId !== null
    ? 1
    : 0;
}

export function measurementKeys(
  layer: MeasurementLayer,
  sources: readonly SourceState[] | null,
): ReadonlyMap<string, string | null> {
  return new Map(
    layer.ordered.map((node) => {
      const rect = layer.layout.nodes.get(node.id);

      return [
        node.id,
        rect === undefined
          ? null
          : measureKey(
              node,
              rect.width,
              layer.emphases.get(node.id),
              layer.nodeIslands.get(node.id)?.id,
              sources,
            ),
      ] as const;
    }),
  );
}

export function measurementCandidates(
  layer: MeasurementLayer,
  keys: ReadonlyMap<string, string | null>,
  threadId: string | undefined,
): MeasurementCandidate[] {
  return layer.ordered.flatMap((node) => {
    const key = keys.get(node.id);
    const cost = measurementCost(node, threadId);

    if (
      key == null ||
      layer.measured.get(node.id)?.key === key ||
      (node.conversation && threadId) ||
      layer.realization.get(node.id) !== false
    )
      return [];

    return [{ id: node.id, cost }];
  });
}

export function chooseMeasurements<Candidate extends { cost: number }>(
  candidates: readonly Candidate[],
): Candidate[] {
  const chosen: Candidate[] = [];
  let frames = measurementBudget.frames;

  for (const candidate of candidates) {
    if (chosen.length >= measurementBudget.total) break;

    if (candidate.cost > frames) continue;
    frames -= candidate.cost;
    chosen.push(candidate);
  }

  return chosen;
}

export interface BoardLayerProps {
  board: Board;
  baseline: number;
  workspace: NodeWorkspace;
  actions: NodeActions;
  selected: string | null;
  selectedIsland?: string | null;
  sources?: readonly SourceState[];
  onWidthChange?(id: string, width: number, trackUnit?: number): void;
  onSelect(id: string | null): void;
  onSelectIsland?(id: string | null): void;
  layer: ReturnType<typeof useBoardLayer>;
  zoom: number;
  detail?: SemanticDetail;
  viewportWindow?: Rect | null;
  cullWindow?: Rect | null;
  interacting?: boolean;
  showContentAtAnyZoom?: boolean;
  eager?: boolean;
  sourcesLoaded: boolean;
  worldOffset?: { x: number; y: number };
  onNodePointerDown(event: ReactPointerEvent<HTMLDivElement>, id: string): void;
  onIslandPointerDown(event: ReactPointerEvent<HTMLElement>, frame: IslandFrame): void;
}

const emptySourcesList: readonly SourceState[] = [];

export function BoardLayer({
  board,
  baseline,
  workspace,
  actions,
  selected,
  selectedIsland = null,
  sources = emptySourcesList,
  onWidthChange,
  onSelect,
  onSelectIsland,
  layer,
  zoom,
  detail,
  viewportWindow = null,
  cullWindow = null,
  interacting = false,
  showContentAtAnyZoom,
  eager = false,
  sourcesLoaded,
  worldOffset,
  onNodePointerDown,
  onIslandPointerDown,
}: BoardLayerProps) {
  const layerId = useId();
  const edgeRegistrar = useEdgeLayerRegistrar();
  const useCanvasEdges = supportsCanvas2d() && edgeRegistrar !== null;
  const visibleCullRef = useRef<ReadonlySet<string>>(new Set());

  const { layout, ordered, emphases, nodeIslands } = layer;
  const loadedSources = sourcesLoaded ? sources : null;
  const keys = useMemo(() => measurementKeys(layer, loadedSources), [layer, loadedSources]);

  const sourceById = useMemo(
    () => new Map(sources.map((entry) => [entry.source.definition.id, entry] as const)),
    [sources],
  );

  const pending = useMemo(
    () =>
      new Set(
        eager || interacting
          ? []
          : chooseMeasurements(measurementCandidates(layer, keys, board.threadId)).map(
              (candidate) => candidate.id,
            ),
      ),
    [eager, interacting, layer, keys, board.threadId],
  );

  const edgeGeometries = useMemo(
    () =>
      board.edges.flatMap((edge) => {
        const geom = edgeGeometry(edge, layout);

        return geom === null ? [] : [geom];
      }),
    [board.edges, layout],
  );

  useLayoutEffect(() => {
    if (!useCanvasEdges || edgeRegistrar === null) return;
    edgeRegistrar.setLayer(layerId, board.edges, layout, edgeGeometries, worldOffset);

    return () => edgeRegistrar.removeLayer(layerId);
  }, [useCanvasEdges, edgeRegistrar, layerId, board.edges, layout, edgeGeometries, worldOffset]);

  const edges = useMemo(
    () =>
      useCanvasEdges
        ? []
        : board.edges.flatMap((edge) => {
            const path = edgePath(edge, layout);

            return path === null ? [] : [{ edge, path }];
          }),
    [useCanvasEdges, board.edges, layout],
  );

  const visibleNodeIds = useMemo(() => {
    if (cullWindow === null || ordered.length <= NO_CULL_NODE_THRESHOLD) return null;

    const exitWindow: Rect = {
      x: cullWindow.x - cullWindow.width * 0.25,
      y: cullWindow.y - cullWindow.height * 0.25,
      width: cullWindow.width * 1.5,
      height: cullWindow.height * 1.5,
    };

    const next = mergeVisibleWithHysteresis(
      layout.nodes,
      cullWindow,
      exitWindow,
      visibleCullRef.current,
    );

    visibleCullRef.current = next;

    return next;
  }, [cullWindow, ordered.length, layout.nodes]);

  const imageZoomTier = zoom <= 0.65 ? 0.5 : zoom <= 1.35 ? 1 : 2;

  const noopSelect = useCallback(() => {}, []);

  return (
    <>
      {layout.sections.map((section) => (
        <div
          key={section.name}
          className="cnv-section"
          style={{
            left: section.rect.x,
            top: section.rect.y,
            width: section.rect.width,
            height: section.rect.height,
          }}
        >
          <span className="absolute -top-2.5 left-3.5 px-1.5 bg-surface-recessed text-muted-foreground text-xs font-semibold tracking-[0.04em] uppercase">
            {section.name}
          </span>
        </div>
      ))}
      {layout.islands.map((frame) => (
        <IslandSurface
          key={frame.id}
          frame={frame}
          selected={selectedIsland === frame.id}
          onMeasure={layer.measureHeader}
          onHeadPointerDown={onIslandPointerDown}
          onActivate={(entry) => onSelectIsland?.(entry.id)}
        />
      ))}
      {useCanvasEdges ? null : (
        <svg className="cnv-edges" width={1} height={1} aria-hidden="true">
          {edges.map(({ edge, path }) => (
            <g key={`${edge.from}-${edge.to}`} data-edge-from={edge.from} data-edge-to={edge.to}>
              <path d={path.d} />
              {edge.label === null ? null : (
                <text x={path.labelX} y={path.labelY} textAnchor="middle">
                  {edge.label}
                </text>
              )}
            </g>
          ))}
        </svg>
      )}
      {ordered.map((node) => {
        const rect = layout.nodes.get(node.id);
        const frame = nodeIslands.get(node.id);

        if (rect === undefined) return null;

        const key = keys.get(node.id) ?? null;
        const isPending = pending.has(node.id);

        const inCull =
          visibleNodeIds === null ||
          selected === node.id ||
          Boolean(node.conversation) ||
          isPending ||
          visibleNodeIds.has(node.id);

        if (!inCull) return null;

        const inViewport = viewportWindow === null ? true : rectsIntersect(rect, viewportWindow);
        const change = nodeChange(node, baseline);
        const emphasis = emphases.get(node.id);
        const trackUnit = layout.tracks.get(node.id);

        const copy = isPending ? (
          <NodeCard
            key="measure"
            node={node}
            threadId={board.threadId}
            accent={frame?.accent}
            island={frame?.id}
            trackUnit={trackUnit}
            emphasis={emphasis}
            canvasNavigation
            zoom={node.kind === "image" ? imageZoomTier : zoom}
            detail={detail}
            sourceById={sourceById}
            change={change}
            selected={false}
            workspace={workspace}
            actions={actions}
            left={rect.x}
            top={rect.y}
            width={rect.width}
            eager
            measuring
            measureKey={key}
            onSelect={noopSelect}
            onMeasure={layer.measure}
          />
        ) : null;

        return (
          <Fragment key={node.id}>
            <NodeCard
              key="card"
              node={node}
              threadId={board.threadId}
              accent={frame?.accent}
              island={frame?.id}
              slack={layout.slack.get(node.id)}
              trackUnit={trackUnit}
              estimatedHeight={rect.height}
              remembered={layer.measured.has(node.id)}
              eager={eager}
              inViewport={inViewport}
              interacting={interacting}
              emphasis={emphasis}
              canvasNavigation
              zoom={
                node.kind === "image"
                  ? imageZoomTier
                  : detail === undefined || node.kind === "video" || selected === node.id
                    ? zoom
                    : 1
              }
              detail={detail}
              showContentAtAnyZoom={showContentAtAnyZoom}
              sourceById={sourceById}
              onWidthChange={onWidthChange}
              change={change}
              selected={selected === node.id}
              workspace={workspace}
              actions={actions}
              left={rect.x}
              top={rect.y}
              width={rect.width}
              measureKey={key}
              onSelect={onSelect}
              onHeadPointerDown={onNodePointerDown}
              onMeasure={layer.measure}
              onRealization={layer.observe}
            />
            {copy}
          </Fragment>
        );
      })}
    </>
  );
}

const IslandSurface = memo(function IslandSurface({
  frame,
  selected,
  onMeasure,
  onHeadPointerDown,
  onActivate,
}: {
  frame: IslandFrame;
  selected: boolean;
  onMeasure(id: string, height: number): void;
  onHeadPointerDown(event: ReactPointerEvent<HTMLElement>, frame: IslandFrame): void;
  onActivate(frame: IslandFrame): void;
}) {
  const head = useRef<HTMLDivElement>(null);
  const key = islandHeaderKey(frame.id);

  useEffect(() => {
    const target = head.current;

    if (target === null) return;

    return observeResize(target, (entry) => {
      const size = entry?.borderBoxSize[0];

      if (size !== undefined && target.isConnected) onMeasure(key, Math.ceil(size.blockSize));
    });
  }, [key, onMeasure]);

  return (
    <section
      className="cnv-island"
      data-island-id={frame.id}
      data-accent={frame.accent}
      data-surface={frame.island.surface ?? "soft"}
      data-selected={selected}
      data-moved={frame.island.offset !== undefined}
      aria-label={`Island: ${frame.island.title}`}
      style={{
        left: frame.rect.x,
        top: frame.rect.y,
        width: frame.rect.width,
        height: frame.rect.height,
      }}
    >
      <div
        ref={head}
        className="cnv-island-head"
        data-question={frame.island.question !== undefined}
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`${frame.island.title} island`}
        onPointerDown={(event) => onHeadPointerDown(event, frame)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onActivate(frame);
        }}
      >
        <span className="cnv-island-pip" aria-hidden="true" />
        <span className="cnv-island-title">{frame.island.title}</span>
        <span className="cnv-island-grip" aria-hidden="true">
          ⠿
        </span>
        {frame.island.question === undefined ? null : (
          <span
            className="col-span-full text-foreground text-xl font-semibold leading-[1.28] tracking-[-0.022em] text-balance"
            role="heading"
            aria-level={2}
          >
            {frame.island.question}
          </span>
        )}
      </div>
    </section>
  );
});
