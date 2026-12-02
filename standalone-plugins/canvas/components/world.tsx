import { z } from "zod";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { activeGridState } from "../lib/grid";
import {
  edgePath,
  fitViewport,
  minZoom,
  maxZoom,
  focusViewport,
  islandPadding,
  minimapProjection,
  minimapWorldPoint,
  wheelPanDelta,
  wheelZoomFactor,
  type IslandFrame,
  type BoardLayout,
  type MinimapProjection,
  type Rect,
  type Viewport,
  type NodeChange,
} from "../lib/layout";
import { nextSemanticDetail, type SemanticDetail } from "../lib/semantic";

const framePanDelta = z.object({ deltaX: z.number().finite(), deltaY: z.number().finite() });

export interface BoardCommands {
  fit(): void;
  latest(): void;
  focus(targets: readonly string[]): void;
  createPrompt(): void;
  capture(): Viewport;
  restore(viewport: Viewport): void;
}

export interface WorldNode {
  id: string;
  updatedRevision: number;
  change: NodeChange;
}

export type DragPosition = { id: string; x: number; y: number } | null;

export interface WorldSurfaceProps {
  layout: BoardLayout;
  nodes?: readonly WorldNode[];
  render(
    viewport: Viewport,
    gestures: {
      onNodePointerDown(event: ReactPointerEvent<HTMLDivElement>, id: string): void;
      onIslandPointerDown(event: ReactPointerEvent<HTMLElement>, frame: IslandFrame): void;
    },
  ): ReactNode;
  overlay?(viewport: Viewport, detail: SemanticDetail): ReactNode;
  minimumZoom?: number;
  initialViewport?: Viewport;
  fitOnMount?: boolean;
  fitBounds?(bounds: Rect, width: number, height: number): Viewport;
  initialFit?(bounds: Rect, width: number, height: number): Viewport;
  onViewportChange?(viewport: Viewport, size: { width: number; height: number }): void;
  onViewportLive?(viewport: Viewport, size: { width: number; height: number }): void;
  onInteractingChange?(interacting: boolean): void;
  transitionMs?: number;
  panBackground?: string;
  empty?: ReactNode;
  showMinimap?: boolean;
  showMinimapSections?: boolean;
  draggableMinimap?: boolean;
  selectedIsland?: string | null;
  dragging?: DragPosition;
  islandDrag?: DragPosition;
  onNodeDrag?(position: DragPosition): void;
  onIslandDrag?(position: DragPosition): void;
  onSelect(id: string | null): void;
  onSelectIsland?(id: string | null): void;
  onMove?(id: string, position: { x: number; y: number }): void;
  onIslandMove?(id: string, offset: { x: number; y: number }): void;
  onCommands(commands: BoardCommands): void;
  onCreatePrompt?(position: { x: number; y: number }): void;
  topInset?: number;
}

type Point = { x: number; y: number };

type GestureState =
  | { kind: "idle" }
  | { kind: "pinch"; origin: Viewport; center: Point; distance: number }
  | { kind: "pan"; pointerId: number; startX: number; startY: number; origin: Viewport }
  | {
      kind: "node";
      pointerId: number;
      id: string;
      startX: number;
      startY: number;
      origin: { x: number; y: number };
      position: { x: number; y: number } | null;
    }
  | {
      kind: "island";
      pointerId: number;
      id: string;
      startX: number;
      startY: number;
      origin: { x: number; y: number };
      position: { x: number; y: number } | null;
    };

type CameraMotion = { kind: "settled" } | { kind: "gliding"; timerId: number };

const minimapWidth = 160;

const minimapHeight = 100;

const minimapInset = 10;

const minimapReserve = minimapHeight + 20;

type ActiveDragDom = {
  nodes: Array<{ el: HTMLElement; origX: number; origY: number }>;
  island: { el: HTMLElement; origX: number; origY: number; origOffset: Point } | null;
  edges: Array<{
    from: string;
    to: string;
    pathEl: SVGPathElement | null;
    textEl: SVGTextElement | null;
    origD: string;
    origLabelX: string;
    origLabelY: string;
  }>;
  movedOrigRects: Map<string, Rect>;
  islandDx0: number;
  islandDy0: number;
};

type BoardStyle = CSSProperties & { "--cnv-zoom"?: number; "--cnv-label-size"?: string };

function zoomBucket(zoom: number): number {
  if (zoom <= 0.12) return 0;

  if (zoom < 0.35) return 1;

  if (zoom < 0.7) return 2;

  if (zoom < 1.25) return 3;

  return 4;
}

const labelQuestionBand = 64;

function latestNode(nodes: readonly WorldNode[]): WorldNode | null {
  return nodes.reduce<WorldNode | null>(
    (latest, node) =>
      latest === null || node.updatedRevision > latest.updatedRevision ? node : latest,
    null,
  );
}

export function WorldSurface({
  layout,
  nodes = [],
  render,
  overlay,
  minimumZoom = minZoom,
  initialViewport = { x: 40, y: 40, zoom: 0.8 },
  fitOnMount = false,
  fitBounds = fitViewport,
  initialFit,
  onViewportChange,
  onViewportLive,
  onInteractingChange,
  transitionMs = 180,
  panBackground,
  empty,
  showMinimap = true,
  showMinimapSections = false,
  draggableMinimap = false,
  selectedIsland = null,
  onNodeDrag,
  onIslandDrag,
  onSelect,
  onSelectIsland,
  onMove,
  onIslandMove,
  onCommands,
  onCreatePrompt,
  topInset = 0,
}: WorldSurfaceProps) {
  const surface = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomButtonRef = useRef<HTMLButtonElement>(null);
  const minimapViewportRef = useRef<HTMLSpanElement>(null);
  const islandLabelRefs = useRef(new Map<string, HTMLButtonElement>());
  const gestureRef = useRef<GestureState>({ kind: "idle" });
  const [draggingUi, setDraggingUi] = useState(false);

  const pointers = useRef(new Map<number, Point>());
  const placed = useRef(false);
  const [animate, setAnimate] = useState(false);
  const motionRef = useRef<CameraMotion>({ kind: "settled" });
  const previousRects = useRef(new Map<string, Rect>());

  const [viewport, setViewport] = useState<Viewport>(initialViewport);
  const viewportRef = useRef(initialViewport);
  const committedViewportRef = useRef(initialViewport);
  const appliedViewportRef = useRef<Viewport | null>(null);
  const gridPeriodRef = useRef(24);
  const lastZoomPctRef = useRef<number | null>(null);
  const lastMinimapSizeKeyRef = useRef("");
  const surfaceBoundsRef = useRef<DOMRect | null>(null);
  const wheelActiveRef = useRef(false);
  const wheelIdleTimerRef = useRef<number | undefined>(undefined);
  const virtualCommitTimerRef = useRef<number | undefined>(undefined);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const sizeRef = useRef(size);

  const [detail, setDetail] = useState<SemanticDetail>(() =>
    nextSemanticDetail("evidence", initialViewport.zoom),
  );

  const detailRef = useRef<SemanticDetail>(detail);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const onViewportLiveRef = useRef(onViewportLive);
  onViewportLiveRef.current = onViewportLive;
  const onInteractingChangeRef = useRef(onInteractingChange);
  onInteractingChangeRef.current = onInteractingChange;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onCreatePromptRef = useRef(onCreatePrompt);
  onCreatePromptRef.current = onCreatePrompt;
  const dragDomRef = useRef<ActiveDragDom | null>(null);

  const projection = useMemo(
    () =>
      minimapProjection(
        layout.bounds,
        { width: minimapWidth, height: minimapHeight },
        minimapInset,
      ),
    [layout.bounds],
  );

  const projectionRef = useRef(projection);
  projectionRef.current = projection;

  const setGesture = useCallback((next: GestureState) => {
    const wasDragging = gestureRef.current.kind !== "idle";
    const nowDragging = next.kind !== "idle";
    gestureRef.current = next;

    if (wasDragging !== nowDragging) {
      setDraggingUi(nowDragging);
      onInteractingChangeRef.current?.(nowDragging);
    }
  }, []);

  const applyDomDrag = useCallback(
    (
      drag:
        | { kind: "node"; id: string; x: number; y: number }
        | { kind: "island"; id: string; offset: Point },
    ) => {
      const world = worldRef.current;

      if (world === null) return;
      const currentLayout = layoutRef.current;
      let active = dragDomRef.current;

      if (active === null) {
        const movedOrigRects = new Map<string, Rect>();
        const nodes: ActiveDragDom["nodes"] = [];
        let island: ActiveDragDom["island"] = null;

        if (drag.kind === "node") {
          const rect = currentLayout.nodes.get(drag.id);

          if (rect === undefined) return;
          movedOrigRects.set(drag.id, rect);

          for (const el of world.querySelectorAll<HTMLElement>(".cnv-node[data-node-id]")) {
            if (el.dataset.nodeId === drag.id) {
              nodes.push({ el, origX: rect.x, origY: rect.y });
              break;
            }
          }
        } else {
          const frame = currentLayout.islands.find((entry) => entry.id === drag.id);

          if (frame === undefined) return;
          const origOffset = frame.island.offset ?? { x: 0, y: 0 };

          for (const el of world.querySelectorAll<HTMLElement>(".cnv-island[data-island-id]")) {
            if (el.dataset.islandId === drag.id) {
              island = { el, origX: frame.rect.x, origY: frame.rect.y, origOffset };
              break;
            }
          }

          const nodeElMap = new Map<string, HTMLElement>();

          for (const el of world.querySelectorAll<HTMLElement>(".cnv-node[data-node-id]")) {
            const nid = el.dataset.nodeId;

            if (nid !== undefined) nodeElMap.set(nid, el);
          }

          for (const memberId of frame.members) {
            const rect = currentLayout.nodes.get(memberId);

            if (rect === undefined) continue;
            const el = nodeElMap.get(memberId);

            if (el?.dataset.fixed === "true") continue;

            if (el !== undefined) nodes.push({ el, origX: rect.x, origY: rect.y });
            movedOrigRects.set(memberId, rect);
          }
        }

        const edges: ActiveDragDom["edges"] = [];

        if (movedOrigRects.size > 0) {
          for (const group of world.querySelectorAll<SVGGElement>(
            ".cnv-edges > g[data-edge-from]",
          )) {
            const from = group.dataset.edgeFrom;
            const to = group.dataset.edgeTo;

            if (
              from === undefined ||
              to === undefined ||
              (!movedOrigRects.has(from) && !movedOrigRects.has(to))
            )
              continue;
            const pathEl = group.querySelector<SVGPathElement>("path");
            const textEl = group.querySelector<SVGTextElement>("text");
            const origPath = edgePath({ from, to, label: null }, currentLayout);

            if (origPath === null) continue;
            edges.push({
              from,
              to,
              pathEl,
              textEl,
              origD: origPath.d,
              origLabelX: String(origPath.labelX),
              origLabelY: String(origPath.labelY),
            });
          }
        }

        active = {
          nodes,
          island,
          edges,
          movedOrigRects,
          islandDx0: 0,
          islandDy0: 0,
        };
        dragDomRef.current = active;
      }

      const dx =
        drag.kind === "island" && active.island !== null
          ? drag.offset.x - active.island.origOffset.x
          : 0;

      const dy =
        drag.kind === "island" && active.island !== null
          ? drag.offset.y - active.island.origOffset.y
          : 0;

      if (active.island !== null) {
        active.island.el.style.left = `${active.island.origX + dx}px`;
        active.island.el.style.top = `${active.island.origY + dy}px`;
      }

      for (const entry of active.nodes) {
        const nextX = drag.kind === "node" ? drag.x : entry.origX + dx;
        const nextY = drag.kind === "node" ? drag.y : entry.origY + dy;
        entry.el.style.left = `${nextX}px`;
        entry.el.style.top = `${nextY}px`;
      }

      if (active.edges.length > 0) {
        const edgeNodes = new Map(currentLayout.nodes);

        for (const [id, rect] of active.movedOrigRects) {
          edgeNodes.set(id, {
            ...rect,
            x: drag.kind === "node" ? drag.x : rect.x + dx,
            y: drag.kind === "node" ? drag.y : rect.y + dy,
          });
        }

        const overriddenLayout = { ...currentLayout, nodes: edgeNodes };

        for (const edge of active.edges) {
          const nextPath = edgePath(
            { from: edge.from, to: edge.to, label: null },
            overriddenLayout,
          );

          if (nextPath === null) continue;

          if (edge.pathEl !== null) edge.pathEl.setAttribute("d", nextPath.d);

          if (edge.textEl !== null) {
            edge.textEl.setAttribute("x", String(nextPath.labelX));
            edge.textEl.setAttribute("y", String(nextPath.labelY));
          }
        }
      }
    },
    [],
  );

  const restoreDomDrag = useCallback(() => {
    const active = dragDomRef.current;
    dragDomRef.current = null;

    if (active === null) return;

    if (active.island !== null) {
      active.island.el.style.left = `${active.island.origX}px`;
      active.island.el.style.top = `${active.island.origY}px`;
    }

    for (const entry of active.nodes) {
      entry.el.style.left = `${entry.origX}px`;
      entry.el.style.top = `${entry.origY}px`;
    }

    for (const edge of active.edges) {
      if (edge.pathEl !== null) edge.pathEl.setAttribute("d", edge.origD);

      if (edge.textEl !== null) {
        edge.textEl.setAttribute("x", edge.origLabelX);
        edge.textEl.setAttribute("y", edge.origLabelY);
      }
    }
  }, []);

  const applyViewportToDom = useCallback((next: Viewport, force = false) => {
    const prev = appliedViewportRef.current;
    const zoomChanged = prev === null || next.zoom !== prev.zoom;
    const posChanged = prev === null || next.x !== prev.x || next.y !== prev.y;
    appliedViewportRef.current = next;

    const world = worldRef.current;
    const board = surface.current;
    const grid = gridRef.current;

    if (world !== null) {
      if (force || zoomChanged || posChanged)
        world.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;

      if (force || zoomChanged) world.style.setProperty("--cnv-zoom", String(next.zoom));
    }

    if (board !== null && (force || zoomChanged))
      board.style.setProperty("--cnv-zoom", String(next.zoom));

    if (grid !== null) {
      if (zoomChanged || (force && grid.style.backgroundImage === "")) {
        const state = activeGridState(next);
        gridPeriodRef.current = state.period;
        grid.style.backgroundImage = state.backgroundImage;
        grid.style.backgroundSize = state.backgroundSize;
        grid.style.backgroundPosition = state.backgroundPosition;
        grid.style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0)`;
      } else if (posChanged) {
        const period = gridPeriodRef.current;
        const tx = (((next.x % period) + period) % period) - period;
        const ty = (((next.y % period) + period) % period) - period;
        grid.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      }
    }

    if ((force || zoomChanged) && zoomButtonRef.current !== null) {
      const pct = Math.round(next.zoom * 100);

      if (force || pct !== lastZoomPctRef.current) {
        lastZoomPctRef.current = pct;
        zoomButtonRef.current.textContent = `${pct}%`;
        zoomButtonRef.current.setAttribute("aria-label", `${pct}%, fit board`);
      }
    }

    const box = minimapViewportRef.current;

    if (box !== null && (force || zoomChanged || posChanged)) {
      const proj = projectionRef.current;
      const curSize = sizeRef.current;
      const mx = proj.x - (next.x / next.zoom) * proj.scale;
      const my = proj.y - (next.y / next.zoom) * proj.scale;
      box.style.transform = `translate3d(${mx}px, ${my}px, 0)`;
      const sizeKey = `${next.zoom}:${curSize.width}:${curSize.height}:${proj.scale}`;

      if (force || sizeKey !== lastMinimapSizeKeyRef.current) {
        lastMinimapSizeKeyRef.current = sizeKey;
        box.style.width = `${(curSize.width / next.zoom) * proj.scale}px`;
        box.style.height = `${(curSize.height / next.zoom) * proj.scale}px`;
      }
    }

    const nextDetail = nextSemanticDetail(detailRef.current, next.zoom);

    if (
      (nextDetail === "overview" || nextDetail === "map") &&
      (force || zoomChanged || posChanged)
    ) {
      for (const frame of layoutRef.current.islands) {
        const el = islandLabelRefs.current.get(frame.id);

        if (el === undefined) continue;
        const lx = next.x + (frame.rect.x + islandPadding) * next.zoom;
        const ly = next.y + (frame.rect.y + islandPadding) * next.zoom;
        el.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;

        if (force || zoomChanged) {
          const width = Math.max(180, (frame.rect.width - islandPadding * 2) * next.zoom);
          const band = (islandPadding + frame.header) * next.zoom;
          const labelSize = Math.round(Math.min(16, Math.max(11, band * 0.42)));
          el.style.maxWidth = `${width}px`;
          el.style.setProperty("--cnv-label-size", `${labelSize}px`);
        }
      }
    }

    if (nextDetail !== detailRef.current) {
      detailRef.current = nextDetail;

      if (board !== null) board.dataset.detail = nextDetail;
      setDetail(nextDetail);
    }
  }, []);

  const commitViewport = useCallback(
    (next: Viewport) => {
      window.clearTimeout(virtualCommitTimerRef.current);
      virtualCommitTimerRef.current = undefined;
      viewportRef.current = next;
      applyViewportToDom(next);
      onViewportLiveRef.current?.(next, sizeRef.current);
      committedViewportRef.current = next;
      setViewport(next);
    },
    [applyViewportToDom],
  );

  const pushCameraLive = useCallback(
    (next: Viewport) => {
      const prevDetail = detailRef.current;
      viewportRef.current = next;
      applyViewportToDom(next);
      onViewportLiveRef.current?.(next, sizeRef.current);

      const detailChanged = detailRef.current !== prevDetail;
      const committed = committedViewportRef.current;
      const atlasChanged = next.zoom <= 0.12 !== committed.zoom <= 0.12;
      const bucketChanged = zoomBucket(next.zoom) !== zoomBucket(committed.zoom);

      if (detailChanged || atlasChanged || bucketChanged) {
        window.clearTimeout(virtualCommitTimerRef.current);
        virtualCommitTimerRef.current = undefined;
        committedViewportRef.current = next;
        setViewport(next);

        return;
      }

      const curSize = sizeRef.current;
      const thresholdX = Math.max(240, curSize.width * 0.75);
      const thresholdY = Math.max(240, curSize.height * 0.75);

      const pannedFar =
        Math.abs(next.x - committed.x) >= thresholdX ||
        Math.abs(next.y - committed.y) >= thresholdY;

      if (pannedFar && virtualCommitTimerRef.current === undefined) {
        virtualCommitTimerRef.current = window.setTimeout(() => {
          virtualCommitTimerRef.current = undefined;
          const latest = viewportRef.current;
          committedViewportRef.current = latest;
          setViewport(latest);
        }, 180);
      }
    },
    [applyViewportToDom],
  );

  const scheduleSettleCommit = useCallback(() => {
    window.clearTimeout(wheelIdleTimerRef.current);
    wheelIdleTimerRef.current = window.setTimeout(() => {
      wheelIdleTimerRef.current = undefined;
      wheelActiveRef.current = false;
      onInteractingChangeRef.current?.(false);
      const latest = viewportRef.current;

      if (
        latest.x !== committedViewportRef.current.x ||
        latest.y !== committedViewportRef.current.y ||
        latest.zoom !== committedViewportRef.current.zoom
      ) {
        window.clearTimeout(virtualCommitTimerRef.current);
        virtualCommitTimerRef.current = undefined;
        committedViewportRef.current = latest;
        setViewport(latest);
      }
    }, 140);
  }, []);

  const cameraZoom = useCallback(
    (current: Viewport, factor: number, x: number, y: number) => {
      const zoom = Math.max(minimumZoom, Math.min(maxZoom, current.zoom * factor));

      return {
        zoom,
        x: x - ((x - current.x) / current.zoom) * zoom,
        y: y - ((y - current.y) / current.zoom) * zoom,
      };
    },
    [minimumZoom],
  );

  useEffect(() => onViewportChange?.(viewport, size), [onViewportChange, viewport, size]);

  useLayoutEffect(() => {
    applyViewportToDom(viewportRef.current, true);
  });

  useLayoutEffect(() => {
    const target = surface.current;

    if (target === null) return;

    const measure = () => {
      const next = { width: target.clientWidth, height: target.clientHeight };
      surfaceBoundsRef.current = target.getBoundingClientRect();
      sizeRef.current = next;
      setSize((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    };

    const observer = new ResizeObserver(measure);
    observer.observe(target);

    return () => observer.disconnect();
  }, []);

  const cancelGlide = useCallback(() => {
    if (motionRef.current.kind === "settled") return;
    window.clearTimeout(motionRef.current.timerId);
    motionRef.current = { kind: "settled" };
    setAnimate(false);
  }, []);

  const glide = useCallback(
    (next: Viewport) => {
      if (motionRef.current.kind === "gliding") window.clearTimeout(motionRef.current.timerId);
      commitViewport(next);

      const timerId = window.setTimeout(() => {
        motionRef.current = { kind: "settled" };
        setAnimate(false);
      }, transitionMs);

      motionRef.current = { kind: "gliding", timerId };
      setAnimate(true);
    },
    [commitViewport, transitionMs],
  );

  useEffect(() => {
    return () => {
      if (motionRef.current.kind === "gliding") window.clearTimeout(motionRef.current.timerId);
      window.clearTimeout(wheelIdleTimerRef.current);
      window.clearTimeout(virtualCommitTimerRef.current);
    };
  }, []);

  const clear = useCallback(
    (next: Viewport): Viewport => ({ ...next, y: next.y + topInset }),
    [topInset],
  );

  const viewHeight = size.height - topInset;

  const fittedViewport = useCallback(
    () =>
      clear(
        fitBounds(
          layoutRef.current.bounds,
          sizeRef.current.width,
          sizeRef.current.height - topInset - minimapReserve,
        ),
      ),
    [clear, fitBounds, topInset],
  );

  const fit = useCallback(() => glide(fittedViewport()), [glide, fittedViewport]);

  useLayoutEffect(() => {
    if (!fitOnMount || placed.current || size.width === 0 || size.height === 0) return;
    placed.current = true;
    commitViewport(fittedViewport());
  }, [fitOnMount, size.width, size.height, fittedViewport, commitViewport]);

  const latest = useCallback(() => {
    const node = latestNode(nodesRef.current);
    const rect = node === null ? undefined : layoutRef.current.nodes.get(node.id);

    if (node === null || rect === undefined) return;
    onSelectRef.current(node.id);
    const curSize = sizeRef.current;
    glide(
      clear(
        focusViewport(
          rect,
          curSize.width,
          curSize.height - topInset,
          Math.max(viewportRef.current.zoom, 0.8),
        ),
      ),
    );
  }, [glide, clear, topInset]);

  const focus = useCallback(
    (targets: readonly string[]) => {
      const currentLayout = layoutRef.current;
      const curSize = sizeRef.current;
      const curViewHeight = curSize.height - topInset;

      const expanded = targets.flatMap((target) =>
        target.startsWith("edge:")
          ? target
              .slice(5)
              .split(":")
              .map((id) => `node:${id}`)
          : [target],
      );

      const rects = expanded.flatMap((target) => {
        const id = target.replace(/^(?:node|island):/u, "");

        const rect =
          currentLayout.nodes.get(id) ??
          currentLayout.islands.find((frame) => frame.id === id)?.rect ??
          previousRects.current.get(target);

        return rect === undefined ? [] : [rect];
      });

      if (rects.length === 0) {
        if (targets.includes("board")) fit();

        return;
      }

      const x = Math.min(...rects.map((rect) => rect.x));
      const y = Math.min(...rects.map((rect) => rect.y));

      const bounds = {
        x,
        y,
        width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
        height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
      };

      const fitted = fitViewport(bounds, curSize.width, curViewHeight - minimapReserve);
      glide(
        clear(
          focusViewport(
            bounds,
            curSize.width,
            curViewHeight - minimapReserve,
            Math.min(1, fitted.zoom),
          ),
        ),
      );
    },
    [fit, glide, clear, topInset],
  );

  useEffect(() => {
    for (const [id, rect] of layout.nodes) previousRects.current.set(`node:${id}`, rect);

    for (const frame of layout.islands) previousRects.current.set(`island:${frame.id}`, frame.rect);
  }, [layout]);

  const createPrompt = useCallback(() => {
    const curSize = sizeRef.current;
    const curView = viewportRef.current;
    onCreatePromptRef.current?.({
      x: (curSize.width / 2 - curView.x) / curView.zoom,
      y: (curSize.height / 2 - curView.y) / curView.zoom,
    });
  }, []);

  const capture = useCallback(() => ({ ...viewportRef.current }), []);

  useEffect(
    () => onCommands({ fit, latest, focus, createPrompt, capture, restore: glide }),
    [fit, latest, focus, createPrompt, capture, glide, onCommands],
  );

  useEffect(() => {
    if (initialFit === undefined || placed.current || size.width === 0 || nodes.length === 0)
      return;
    placed.current = true;
    commitViewport(clear(initialFit(layout.bounds, size.width, viewHeight - minimapReserve)));
  }, [nodes.length, clear, initialFit, layout.bounds, viewHeight, size.width, commitViewport]);

  useEffect(() => {
    const target = surface.current;

    if (target === null) return;

    function wheel(event: WheelEvent) {
      const zooming = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.deltaY !== 0;

      if (
        !zooming &&
        target !== null &&
        scrollsInside(
          event.target,
          target,
          worldRef.current,
          event.deltaX,
          event.deltaY,
          event.shiftKey,
        )
      )
        return;
      event.preventDefault();

      if (target === null) return;

      if (!wheelActiveRef.current) {
        wheelActiveRef.current = true;
        onInteractingChangeRef.current?.(true);
        surfaceBoundsRef.current = target.getBoundingClientRect();
      }

      const bounds = surfaceBoundsRef.current ?? target.getBoundingClientRect();

      if (bounds.width === 0 && bounds.height === 0) {
        surfaceBoundsRef.current = target.getBoundingClientRect();
      }

      cancelGlide();

      if (zooming) {
        const activeBounds = surfaceBoundsRef.current ?? bounds;
        const factor = wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey);
        const x = event.clientX - activeBounds.left;
        const y = event.clientY - activeBounds.top;
        pushCameraLive(cameraZoom(viewportRef.current, factor, x, y));
      } else {
        const delta = wheelPanDelta(event.deltaX, event.deltaY, event.deltaMode, event.shiftKey);
        const current = viewportRef.current;
        pushCameraLive({ ...current, x: current.x + delta.x, y: current.y + delta.y });
      }

      scheduleSettleCommit();
    }

    function pan(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const input = framePanDelta.safeParse(event.detail);

      if (!input.success) return;

      if (!wheelActiveRef.current) {
        wheelActiveRef.current = true;
        onInteractingChangeRef.current?.(true);
      }

      cancelGlide();
      const current = viewportRef.current;
      pushCameraLive({
        ...current,
        x: current.x + input.data.deltaX,
        y: current.y + input.data.deltaY,
      });
      scheduleSettleCommit();
    }

    target.addEventListener("canvas-frame-pan", pan);
    target.addEventListener("wheel", wheel, { passive: false });

    return () => {
      target.removeEventListener("canvas-frame-pan", pan);
      target.removeEventListener("wheel", wheel);
    };
  }, [cameraZoom, cancelGlide, pushCameraLive, scheduleSettleCommit]);

  function capturePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button === 1) {
      event.preventDefault();
      event.stopPropagation();
      startPan(event);

      return;
    }

    if (event.pointerType !== "touch" || pointers.current.size >= 2) return;

    if (event.target instanceof Element && event.target.closest(".cnv-hud, .cnv-minimap")) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pair = [...pointers.current.values()];
    const first = pair[0];
    const second = pair[1];

    if (first === undefined || second === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    surfaceBoundsRef.current = bounds;
    restoreDomDrag();
    setGesture({
      kind: "pinch",
      origin: viewportRef.current,
      center: {
        x: (first.x + second.x) / 2 - bounds.left,
        y: (first.y + second.y) / 2 - bounds.top,
      },
      distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
    });
    onNodeDrag?.(null);
    onIslandDrag?.(null);
    cancelGlide();
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function startPan(event: ReactPointerEvent<HTMLDivElement>) {
    const projectBackground =
      panBackground !== undefined &&
      event.target instanceof Element &&
      event.target.matches(panBackground);

    if (
      event.button !== 1 &&
      (event.button !== 0 || (event.target !== event.currentTarget && !projectBackground))
    )
      return;

    if (event.button === 0) onSelect(null);
    cancelGlide();
    surfaceBoundsRef.current = event.currentTarget.getBoundingClientRect();
    setGesture({
      kind: "pan",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: viewportRef.current,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  const startNodeDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
      const rect = layoutRef.current.nodes.get(id);

      if (event.button !== 0 || rect === undefined) return;
      event.stopPropagation();
      restoreDomDrag();
      setGesture({
        kind: "node",
        pointerId: event.pointerId,
        id,
        startX: event.clientX,
        startY: event.clientY,
        origin: { x: rect.x, y: rect.y },
        position: null,
      });
      surface.current?.setPointerCapture(event.pointerId);
    },
    [restoreDomDrag, setGesture],
  );

  const startIslandDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, frame: IslandFrame) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      onSelectIsland?.(frame.id);

      if (onIslandMove === undefined) return;
      restoreDomDrag();
      setGesture({
        kind: "island",
        pointerId: event.pointerId,
        id: frame.id,
        startX: event.clientX,
        startY: event.clientY,
        origin: frame.island.offset ?? { x: 0, y: 0 },
        position: null,
      });
      surface.current?.setPointerCapture(event.pointerId);
    },
    [onIslandMove, onSelectIsland, restoreDomDrag, setGesture],
  );

  function focusIsland(frame: IslandFrame) {
    onSelectIsland?.(frame.id);
    glide(clear(fitViewport(frame.rect, size.width, viewHeight - minimapReserve, 56)));
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = gestureRef.current;

    if (pointers.current.has(event.pointerId))
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (current.kind === "pinch") {
      const pair = [...pointers.current.values()];
      const first = pair[0];
      const second = pair[1];

      if (first === undefined || second === undefined) return;
      const bounds = surfaceBoundsRef.current ?? event.currentTarget.getBoundingClientRect();

      const next = cameraZoom(
        current.origin,
        Math.hypot(second.x - first.x, second.y - first.y) / current.distance,
        current.center.x,
        current.center.y,
      );

      pushCameraLive({
        ...next,
        x: next.x + (first.x + second.x) / 2 - bounds.left - current.center.x,
        y: next.y + (first.y + second.y) / 2 - bounds.top - current.center.y,
      });

      return;
    }

    if (current.kind === "idle" || current.pointerId !== event.pointerId) return;

    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;

    if (current.kind === "pan") {
      pushCameraLive({ ...current.origin, x: current.origin.x + dx, y: current.origin.y + dy });

      return;
    }

    if (current.position === null && Math.hypot(dx, dy) < 4) return;

    const position = {
      x: Math.round(current.origin.x + dx / viewportRef.current.zoom),
      y: Math.round(current.origin.y + dy / viewportRef.current.zoom),
    };

    gestureRef.current = { ...current, position };

    if (current.kind === "island") {
      applyDomDrag({ kind: "island", id: current.id, offset: position });
      onIslandDrag?.({ id: current.id, ...position });

      return;
    }

    applyDomDrag({ kind: "node", id: current.id, x: position.x, y: position.y });
    onNodeDrag?.({ id: current.id, ...position });
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (gestureRef.current.kind === "pinch" && !pointers.current.has(event.pointerId)) return;
    pointers.current.delete(event.pointerId);
    const current = gestureRef.current;

    if (current.kind === "pinch") {
      const remaining = [...pointers.current.entries()][0];
      restoreDomDrag();

      if (remaining === undefined) {
        setGesture({ kind: "idle" });
        commitViewport(viewportRef.current);
      } else {
        setGesture({
          kind: "pan",
          pointerId: remaining[0],
          startX: remaining[1].x,
          startY: remaining[1].y,
          origin: viewportRef.current,
        });
      }

      onNodeDrag?.(null);
      onIslandDrag?.(null);

      return;
    }

    if (current.kind === "idle" || current.pointerId !== event.pointerId) return;
    setGesture({ kind: "idle" });

    if (current.kind === "pan") {
      commitViewport(viewportRef.current);

      return;
    }

    if (event.type === "pointercancel" || current.position === null) {
      restoreDomDrag();
    } else if (current.kind === "node") {
      dragDomRef.current = null;
      onMove?.(current.id, current.position);
    } else if (current.kind === "island") {
      dragDomRef.current = null;
      onIslandMove?.(current.id, current.position);
    }

    onNodeDrag?.(null);
    onIslandDrag?.(null);
  }

  function zoomBy(factor: number) {
    glide(
      cameraZoom(
        viewportRef.current,
        factor,
        sizeRef.current.width / 2,
        sizeRef.current.height / 2,
      ),
    );
  }

  const minimapJump = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();

      const bounds = event.currentTarget.getBoundingClientRect();
      const proj = projectionRef.current;

      const point = minimapWorldPoint(proj, layoutRef.current.bounds, {
        x: event.clientX - bounds.left - event.currentTarget.clientLeft,
        y: event.clientY - bounds.top - event.currentTarget.clientTop,
      });

      const curZoom = viewportRef.current.zoom;
      const curSize = sizeRef.current;

      glide({
        zoom: curZoom,
        x: curSize.width / 2 - point.x * curZoom,
        y: curSize.height / 2 - point.y * curZoom,
      });
    },
    [glide],
  );

  const gestures = useMemo(
    () => ({ onNodePointerDown: startNodeDrag, onIslandPointerDown: startIslandDrag }),
    [startNodeDrag, startIslandDrag],
  );

  return (
    <div
      ref={surface}
      className="cnv-board"
      data-animate={animate}
      data-no-secondary-panel-swipe
      data-no-sidebar-swipe
      data-dragging={draggingUi}
      data-detail={detail}
      role="region"
      aria-label="Canvas board. Pinch or hold Command or Control while scrolling to zoom. Scroll with two fingers, drag the background or hold the middle mouse button to pan."
      onDoubleClick={(event) => {
        if (
          !(event.target instanceof Element) ||
          !event.target.matches(".cnv-board, .cnv-world, .cnv-section")
        )
          return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const cur = viewportRef.current;
        onCreatePrompt?.({
          x: (event.clientX - bounds.left - cur.x) / cur.zoom,
          y: (event.clientY - bounds.top - cur.y) / cur.zoom,
        });
      }}
      onPointerDownCapture={capturePointerDown}
      onPointerDown={startPan}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onAuxClickCapture={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onLostPointerCapture={(event) => {
        const current = gestureRef.current;

        if (
          !pointers.current.has(event.pointerId) &&
          (current.kind === "idle" ||
            current.kind === "pinch" ||
            current.pointerId !== event.pointerId)
        )
          return;
        pointers.current.clear();
        restoreDomDrag();
        setGesture({ kind: "idle" });
        onNodeDrag?.(null);
        onIslandDrag?.(null);
      }}
    >
      <div ref={gridRef} className="cnv-grid" aria-hidden="true" />
      <div
        className="cnv-hud cnv-hud-zoom"
        role="group"
        aria-label="Zoom"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="cnv-hud-button"
          aria-label="Zoom out"
          title="Zoom out"
          onClick={() => zoomBy(0.8)}
        >
          <HudGlyph path="M5 12h14" />
        </button>
        <button
          ref={zoomButtonRef}
          type="button"
          className="cnv-hud-button min-w-[46px]"
          aria-label={`${Math.round(viewport.zoom * 100)}%, fit board`}
          title="Fit board"
          onClick={fit}
        >
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button
          type="button"
          className="cnv-hud-button"
          aria-label="Zoom in"
          title="Zoom in"
          onClick={() => zoomBy(1.25)}
        >
          <HudGlyph path="M12 5v14M5 12h14" />
        </button>
      </div>
      {empty}
      <div ref={worldRef} className="cnv-world" data-animate={animate}>
        {render(viewport, gestures)}
      </div>
      {overlay?.(viewport, detail)}
      <div
        className="cnv-island-labels"
        data-visible={detail === "overview" || detail === "map"}
        data-animate={animate}
        aria-hidden={detail !== "overview" && detail !== "map"}
      >
        {layout.islands.map((frame) => {
          const width = Math.max(180, (frame.rect.width - islandPadding * 2) * viewport.zoom);
          const band = (islandPadding + frame.header) * viewport.zoom;
          const labelSize = Math.round(Math.min(16, Math.max(11, band * 0.42)));

          const labelStyle: BoardStyle = {
            maxWidth: width,
            "--cnv-label-size": `${labelSize}px`,
          };

          return (
            <button
              key={frame.id}
              ref={(el) => {
                if (el) islandLabelRefs.current.set(frame.id, el);
                else islandLabelRefs.current.delete(frame.id);
              }}
              type="button"
              className="cnv-island-label"
              data-accent={frame.accent}
              data-selected={selectedIsland === frame.id}
              tabIndex={detail === "overview" || detail === "map" ? 0 : -1}
              style={labelStyle}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => focusIsland(frame)}
            >
              <span className="cnv-island-label-title">
                <span className="cnv-island-pip" aria-hidden="true" />
                {frame.island.title}
              </span>
              {frame.island.question !== undefined && band >= labelQuestionBand ? (
                <span className="cnv-island-label-question">{frame.island.question}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {showMinimap ? (
        <Minimap
          markers={nodes}
          islands={layout.islands}
          nodes={layout.nodes}
          sections={showMinimapSections ? layout.sections : undefined}
          projection={projection}
          viewportBoxRef={minimapViewportRef}
          onJump={minimapJump}
          draggable={draggableMinimap}
        />
      ) : null}
    </div>
  );
}

const Minimap = memo(function Minimap({
  markers,
  islands,
  nodes,
  sections = [],
  projection,
  viewportBoxRef,
  onJump,
  draggable = false,
}: {
  markers: readonly WorldNode[];
  islands: readonly IslandFrame[];
  nodes: ReadonlyMap<string, Rect>;
  sections?: BoardLayout["sections"];
  projection: MinimapProjection;
  viewportBoxRef: RefObject<HTMLSpanElement | null>;
  onJump(event: ReactPointerEvent<HTMLDivElement>): void;
  draggable?: boolean;
}) {
  return (
    <div
      className="cnv-minimap"
      aria-hidden="true"
      onPointerDown={(event) => {
        if (draggable) event.currentTarget.setPointerCapture(event.pointerId);
        onJump(event);
      }}
      onPointerMove={(event) => {
        if (draggable && event.buttons === 1) onJump(event);
      }}
    >
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ clipPath: `inset(${minimapInset}px round 4px)` }}
      >
        {sections.map((section) => (
          <span
            key={section.name}
            className="cnv-minimap-island"
            style={{
              left: projection.x + section.rect.x * projection.scale,
              top: projection.y + section.rect.y * projection.scale,
              width: Math.max(3, section.rect.width * projection.scale),
              height: Math.max(3, section.rect.height * projection.scale),
            }}
          />
        ))}
        {islands.map((frame) => (
          <span
            key={frame.id}
            className="cnv-minimap-island"
            data-accent={frame.accent}
            data-surface={frame.island.surface ?? "soft"}
            style={{
              left: projection.x + frame.rect.x * projection.scale,
              top: projection.y + frame.rect.y * projection.scale,
              width: Math.max(3, frame.rect.width * projection.scale),
              height: Math.max(3, frame.rect.height * projection.scale),
            }}
          />
        ))}
        {markers.map((node) => {
          const rect = nodes.get(node.id);

          return rect === undefined ? null : (
            <span
              key={node.id}
              className="cnv-minimap-node"
              data-node-id={node.id}
              data-change={node.change ?? undefined}
              style={{
                left: projection.x + rect.x * projection.scale,
                top: projection.y + rect.y * projection.scale,
                width: Math.max(2, rect.width * projection.scale),
                height: Math.max(2, rect.height * projection.scale),
              }}
            />
          );
        })}
        <span
          ref={viewportBoxRef}
          className="absolute top-0 left-0 border-[1.5px] border-ring rounded-[3px] will-change-transform"
        />
      </div>
    </div>
  );
});

function HudGlyph({ path }: { path: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function scrollsInside(
  from: EventTarget | null,
  root: HTMLElement,
  world: HTMLElement | null,
  deltaX: number,
  deltaY: number,
  shift: boolean,
): boolean {
  if (from === root || from === world || !(from instanceof Element)) return false;
  const horizontal = shift && deltaX === 0 ? deltaY : deltaX;
  const vertical = shift && deltaX === 0 ? 0 : deltaY;

  for (
    let element: Element | null = from;
    element !== null && element !== root;
    element = element.parentElement
  ) {
    const canScrollY = vertical !== 0 && element.scrollHeight > element.clientHeight + 1;
    const canScrollX = horizontal !== 0 && element.scrollWidth > element.clientWidth + 1;

    if (!canScrollY && !canScrollX) continue;
    const style = getComputedStyle(element);

    if (
      canScrollY &&
      /auto|scroll/u.test(style.overflowY) &&
      (vertical < 0
        ? element.scrollTop > 0
        : Math.ceil(element.scrollTop + element.clientHeight) < element.scrollHeight)
    )
      return true;

    if (
      canScrollX &&
      /auto|scroll/u.test(style.overflowX) &&
      (horizontal < 0
        ? element.scrollLeft > 0
        : Math.ceil(element.scrollLeft + element.clientWidth) < element.scrollWidth)
    )
      return true;
  }

  return false;
}
