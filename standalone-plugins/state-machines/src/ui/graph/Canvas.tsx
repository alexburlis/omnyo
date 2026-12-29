import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { experimental_copyToClipboard, experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  DraftState,
  DraftTransition,
  GraphDefinition,
  InstanceView,
  StateKind,
} from "../data/contract.js";
import { isFailureEnd, KindGlyph } from "../kind.js";
import type { Selection } from "../routes.js";
import { analyzeFlow } from "./flow.js";
import {
  bounds,
  CANVAS_PADDING,
  INITIAL_RADIUS,
  initialPoint,
  nodeRects,
  type Point,
  type Rect,
} from "./geometry.js";
import {
  KIND_LABEL,
  KIND_SHORTCUT,
  STATE_KINDS,
  canvasEdgeLabel,
  edgeLabel,
  stateSubtitle,
} from "./labels.js";
import { compactRecoveryRows } from "./compact.js";
import {
  edgeLayerInputs,
  type EdgeLayerInputs,
  revealedSecondary,
  routeSecondaryLayer,
} from "./layers.js";
import { arrowHead, pathData, routeEdges, type RoutedEdge, trimEnd } from "./route.js";
import { nearestInDirection, outlineOrder } from "./spatial-nav.js";
import { findByData } from "./dom.js";
import {
  cancelPointerGesture,
  type CanvasGesture,
  connectPreview,
  type FocusTarget,
  hitTestRect,
} from "./gesture-machine.js";
import { nodeStatus, type NodeStatus, statusTone } from "./status-style.js";
import {
  fitViewport,
  OVERVIEW_ZOOM,
  panelOcclusion,
  READABLE_ZOOM,
  readableViewport,
  revealRect,
  type Viewport,
  wheelZoomFactor,
  zoomAround,
} from "./viewport.js";

export type CanvasMode = "inspect" | "edit" | "readonly" | "preview";

export type DiffMark = "added" | "removed" | "changed";

export interface LiveOverlay {
  instance: InstanceView;
  now: number;
  frozen: boolean;
}

export interface CanvasEditHandlers {
  onMove(positions: ReadonlyMap<string, Point>): void;
  onConnect(from: string, to: string): void;
  onDelete(selection: Exclude<Selection, null>, extra: readonly string[]): void;
  onAddState(kind: StateKind, at: Point): void;
  onDuplicate(stateId: string): void;
  onRename(stateId: string): void;
  onUndo(): void;
  onRedo(): void;
}

export interface CanvasProps {
  definition: GraphDefinition;
  mode: CanvasMode;
  label: string;
  selection: Selection;
  onSelect(selection: Selection): void;
  onActivate?(selection: Exclude<Selection, null>): void;
  live?: LiveOverlay;
  diff?: ReadonlyMap<string, DiffMark>;
  problems?: ReadonlyMap<string, "error" | "warning" | "info">;
  edit?: CanvasEditHandlers;
  followCurrent?: boolean;
  /** When set, the canvas toolbar shows a "Keep current state in view" toggle. */
  onFollowCurrentChange?(follow: boolean): void;
  occludeRight?: boolean;
  multiSelection?: ReadonlySet<string>;
  onMultiSelectionChange?(ids: ReadonlySet<string>): void;
}

type EdgeTier = "primary" | "secondary";

/** What the pointer is over: a state reveals its error paths, a bundle expands its labels. */
interface CanvasHover {
  node: string | null;
  bundle: string | null;
}

const NO_HOVER: CanvasHover = { node: null, bundle: null };

function rectsKey(rects: ReadonlyMap<string, Rect>): string {
  return JSON.stringify([...rects]);
}

function inputsKey(inputs: EdgeLayerInputs): string {
  return JSON.stringify(inputs);
}

/**
 * Returns the first value seen for as long as its key stays the same, so memos
 * that depend on it skip work when only an equal copy arrives. `toKey` must be
 * a module-level function.
 */
function useStructurallyStable<T>(value: T, toKey: (value: T) => string): T {
  const key = useMemo(() => toKey(value), [toKey, value]);
  const ref = useRef({ key, value });

  if (ref.current.key !== key) ref.current = { key, value };

  return ref.current.value;
}

/** The toolbar's "Error paths" choice, shared by every canvas and kept across visits. */
const SHOW_ALL_PATHS_KEY = "stm.canvas.showAllPaths";

function readShowAllPaths(): boolean {
  try {
    return window.localStorage.getItem(SHOW_ALL_PATHS_KEY) === "true";
  } catch {
    // Storage can be blocked (private mode, sandboxed frames); the toggle then starts off.
    return false;
  }
}

function writeShowAllPaths(value: boolean): void {
  try {
    window.localStorage.setItem(SHOW_ALL_PATHS_KEY, value ? "true" : "false");
  } catch {
    // Without storage the choice still applies to this canvas; it is just not remembered.
  }
}

/** How long a hover reveal survives the pointer leaving, so it can travel to a revealed edge. */
const HOVER_GRACE_MS = 240;

function nodeAccessibleName(
  state: DraftState,
  status: NodeStatus | null,
  outgoing: number,
  hiddenErrorPaths: number,
): string {
  const parts = [
    `${state.title}, ${KIND_LABEL[state.kind].toLowerCase()}, ${stateSubtitle(state)}.`,
  ];

  if (status?.isCurrent === true) parts.push(`Current, ${status.meta}.`);

  // The node's hidden-error-path badge is decorative, so its count is spoken here.
  const hidden =
    hiddenErrorPaths > 0
      ? `, ${hiddenErrorPaths} of them hidden error path${hiddenErrorPaths === 1 ? "" : "s"}`
      : "";

  parts.push(`${outgoing} transition${outgoing === 1 ? "" : "s"} out${hidden}.`);

  return parts.join(" ");
}

/** A command's default subtitle is its argv, which reads best in mono; everything else is prose. */
function monoSubtitle(state: DraftState): boolean {
  return state.kind === "command" && state.subtitle.trim().length === 0;
}

/** Tells the floating toolbar and status how much of the right edge a docked panel covers. */
function occludedStyle(width: number): CSSProperties {
  // SAFETY: React passes custom properties through `style` as written; CSSProperties
  // only lacks a declaration for them.
  return { "--stm-occlude-right": `${width}px` } as CSSProperties;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

interface LabelGroup {
  key: string;
  tier: EdgeTier;
  members: RoutedEdge[];
}

export function Canvas(props: CanvasProps) {
  const { definition, mode, live, edit, selection, onSelect } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ width: 800, height: 480 });
  const [gesture, setGesture] = useState<CanvasGesture>({ kind: "idle" });
  const gestureRef = useRef<CanvasGesture>(gesture);
  const [focus, setFocus] = useState<FocusTarget>(null);
  const [addMenu, setAddMenu] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showAllPaths, setShowAllPaths] = useState(readShowAllPaths);
  const [hover, setHover] = useState<CanvasHover>(NO_HOVER);
  const hoverTimer = useRef<number | null>(null);
  const lastUserPan = useRef(0);
  const userAdjusted = useRef(false);
  const contextPointRef = useRef<Point | null>(null);
  const interactive = mode !== "preview";
  const editable = mode === "edit" && edit !== undefined;
  const multi = props.multiSelection ?? new Set<string>();
  const focusedId = focus?.kind === "node" ? focus.id : null;
  const focusedEdge = focus?.kind === "edge" ? focus.id : null;
  const edgeAnchor = focus?.kind === "edge" ? (focus.anchor ?? null) : null;
  const selectedStateId = selection?.kind === "state" ? selection.id : null;
  const selectedTransitionId = selection?.kind === "transition" ? selection.id : null;
  const drag = gesture.kind === "node-drag" ? gesture : null;
  const dragging = drag !== null;

  const updateGesture = useCallback((next: CanvasGesture) => {
    gestureRef.current = next;
    setGesture(next);
  }, []);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimer.current === null) return;

    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  const holdHover = useCallback(
    (next: { node?: string; bundle?: string }) => {
      clearHoverTimer();
      setHover((previous) => {
        // A label or line keeps the hovered state's error paths open under the pointer;
        // moving onto a state collapses whichever bundle was open before.
        const node = next.node ?? previous.node;
        const bundle = next.bundle ?? (next.node === undefined ? previous.bundle : null);

        return node === previous.node && bundle === previous.bundle ? previous : { node, bundle };
      });
    },
    [clearHoverTimer],
  );

  const releaseHover = useCallback(() => {
    clearHoverTimer();
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null;
      setHover(NO_HOVER);
    }, HOVER_GRACE_MS);
  }, [clearHoverTimer]);

  useEffect(() => clearHoverTimer, [clearHoverTimer]);

  const toggleShowAllPaths = () => {
    const next = !showAllPaths;

    setShowAllPaths(next);
    writeShowAllPaths(next);
  };

  // Routing is the canvas's costliest step, so its inputs keep their identity while
  // their content is unchanged: edits to prompts, commands or retries, and refetches
  // of the same version, then reuse the previous routes.
  const flow = useMemo(() => analyzeFlow(definition), [definition]);

  // Outside the editor, a recovery tier left far below the main path moves up
  // (see compact.ts); the editor always shows the saved positions it edits.
  const freshRects = useMemo(() => {
    const saved = nodeRects(definition, false);

    return mode === "edit" ? saved : compactRecoveryRows(saved, definition, flow);
  }, [definition, flow, mode]);

  const baseRects = useStructurallyStable(freshRects, rectsKey);

  const rects = useMemo(() => {
    if (drag === null) return baseRects;

    const moved = new Map(baseRects);

    for (const id of drag.ids) {
      const rect = baseRects.get(id);

      if (rect !== undefined) moved.set(id, { ...rect, x: rect.x + drag.dx, y: rect.y + drag.dy });
    }

    return moved;
  }, [baseRects, drag]);

  const transitionsById = useMemo(
    () => new Map(definition.transitions.map((edge) => [edge.id, edge])),
    [definition.transitions],
  );

  const titles = useMemo(
    () => new Map(definition.states.map((state) => [state.id, state.title])),
    [definition.states],
  );

  const freshInputs = useMemo(() => edgeLayerInputs(definition, flow), [definition, flow]);
  const inputs = useStructurallyStable(freshInputs, inputsKey);

  // The main path is routed alone, then exception paths around it: revealing or hiding
  // exception paths only filters what is drawn and never moves the main path.
  const primaryRouted = useMemo(
    () => routeEdges(inputs.primary, rects, { fast: dragging }),
    [dragging, inputs, rects],
  );

  const secondaryRouted = useMemo(
    () => routeSecondaryLayer(inputs, rects, primaryRouted, { fast: dragging }),
    [dragging, inputs, primaryRouted, rects],
  );

  const allRouted = useMemo(
    () => [...primaryRouted, ...secondaryRouted],
    [primaryRouted, secondaryRouted],
  );

  const tierOf = useCallback(
    (id: string): EdgeTier => (flow.tier.get(id) === "secondary" ? "secondary" : "primary"),
    [flow],
  );

  const lastTakenId = live?.instance.lastTransition?.transitionId ?? null;
  const currentId = live?.instance.stateId ?? null;

  // A live run's current state shows its error exits: they are what can happen next.
  // Error paths into it stay hidden, so a run resting in an error hub stays calm.
  const pinnedSecondary = useMemo(() => {
    const ids = new Set<string>();

    for (const edge of secondaryRouted) if (edge.from === currentId) ids.add(edge.id);

    if (selectedTransitionId !== null) ids.add(selectedTransitionId);

    if (focusedEdge !== null) ids.add(focusedEdge);

    if (lastTakenId !== null) ids.add(lastTakenId);

    for (const marks of [props.diff, props.problems])
      for (const key of marks?.keys() ?? []) if (key.startsWith("tr:")) ids.add(key.slice(3));

    return ids;
  }, [
    currentId,
    focusedEdge,
    lastTakenId,
    props.diff,
    props.problems,
    secondaryRouted,
    selectedTransitionId,
  ]);

  const anchors = useMemo(() => {
    const ids = new Set<string>(multi);

    for (const id of [hover.node, focusedId, edgeAnchor, selectedStateId])
      if (id !== null) ids.add(id);

    return ids;
  }, [edgeAnchor, focusedId, hover.node, multi, selectedStateId]);

  const revealed = useMemo(
    () =>
      revealedSecondary(secondaryRouted, {
        showAll: showAllPaths,
        anchors,
        pinned: pinnedSecondary,
      }),
    [anchors, pinnedSecondary, secondaryRouted, showAllPaths],
  );

  const visible = useMemo(
    () => [...primaryRouted, ...secondaryRouted.filter((edge) => revealed.has(edge.id))],
    [primaryRouted, revealed, secondaryRouted],
  );

  const visibleIds = useMemo(() => new Set(visible.map((edge) => edge.id)), [visible]);

  const secondaryCount = secondaryRouted.length;

  const revealedStates = useMemo(() => {
    const ids = new Set<string>();

    for (const edge of secondaryRouted)
      if (revealed.has(edge.id)) {
        ids.add(edge.from);
        ids.add(edge.to);
      }

    return ids;
  }, [revealed, secondaryRouted]);

  const hiddenExits = useMemo(() => {
    const counts = new Map<string, number>();

    for (const edge of secondaryRouted)
      if (!revealed.has(edge.id)) counts.set(edge.from, (counts.get(edge.from) ?? 0) + 1);

    return counts;
  }, [revealed, secondaryRouted]);

  const drawOrder = useMemo(() => {
    const weight = (edge: RoutedEdge): number => {
      if (selectedTransitionId === edge.id) return 4;

      if (lastTakenId === edge.id) return 3;

      return tierOf(edge.id) === "secondary" ? 0 : 1;
    };

    return [...visible].sort((a, b) => weight(a) - weight(b));
  }, [lastTakenId, selectedTransitionId, tierOf, visible]);

  const labelGroups = useMemo(() => {
    const groups = new Map<string, LabelGroup>();

    for (const edge of visible) {
      const tier = tierOf(edge.id);
      const key = `${tier}|${edge.bundle}`;
      const group = groups.get(key) ?? { key, tier, members: [] };

      group.members.push(edge);
      groups.set(key, group);
    }

    for (const group of groups.values())
      group.members.sort((a, b) => a.bundleIndex - b.bundleIndex);

    return [...groups.values()];
  }, [tierOf, visible]);

  const initial = initialPoint(definition, rects);

  // Fitting takes in everything drawn: states, the start marker, and each visible
  // line and label, since outer return lanes can run beyond the states.
  const world = useMemo(
    () =>
      bounds(
        [...rects.values(), ...visible.map((edge) => edge.labelBox)],
        [...(initial === null ? [] : [initial]), ...visible.flatMap((edge) => edge.points)],
      ),
    [initial, rects, visible],
  );

  const order = useMemo(
    () =>
      outlineOrder(
        definition.initialStateId,
        definition.states.map((state) => state.id),
        definition.transitions,
      ),
    [definition.initialStateId, definition.states, definition.transitions],
  );

  const statuses = useMemo(() => {
    const map = new Map<string, NodeStatus>();

    if (live !== undefined)
      for (const state of definition.states)
        map.set(state.id, nodeStatus(live.instance, state.id, live.now, live.frozen));

    return map;
  }, [definition.states, live]);

  useLayoutEffect(() => {
    const element = containerRef.current;

    if (element === null) return;

    let frame: number | null = null;
    let settleTimer: number | null = null;
    let pendingSize: { width: number; height: number } | null = null;
    let committedSize = { width: 800, height: 480 };

    const commitSize = (next: { width: number; height: number }) => {
      if (next.width <= 0 || next.height <= 0) return;

      if (
        Math.abs(next.width - committedSize.width) < 1 &&
        Math.abs(next.height - committedSize.height) < 1
      ) {
        return;
      }

      committedSize = next;
      setSize(next);
    };

    const rect = element.getBoundingClientRect();

    if (rect.width > 0 && rect.height > 0) {
      committedSize = { width: rect.width, height: rect.height };
      setSize(committedSize);
    }

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.borderBoxSize?.[0]?.inlineSize ?? entry?.contentRect?.width;

      const height = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect?.height;

      pendingSize =
        width !== undefined && height !== undefined && width > 0 && height > 0
          ? { width, height }
          : null;

      if (frame !== null) return;

      frame = window.requestAnimationFrame(() => {
        frame = null;

        const measured =
          pendingSize ??
          (() => {
            const nextRect = element.getBoundingClientRect();

            return { width: nextRect.width, height: nextRect.height };
          })();

        pendingSize = null;

        if (measured.width <= 0 || measured.height <= 0) return;

        if (
          Math.abs(measured.width - committedSize.width) < 1 &&
          Math.abs(measured.height - committedSize.height) < 1
        ) {
          if (settleTimer !== null) {
            window.clearTimeout(settleTimer);
            settleTimer = null;
          }

          return;
        }

        if (settleTimer !== null) window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => {
          settleTimer = null;
          commitSize(measured);
        }, 100);
      });
    });

    observer.observe(element);

    return () => {
      observer.disconnect();

      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }

      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
    };
  }, []);

  const occluded = props.occludeRight === true;

  const visibleArea = useMemo(
    () => ({
      width: Math.max(160, size.width - (occluded ? panelOcclusion(size.width) : 0)),
      height: size.height,
    }),
    [occluded, size],
  );

  // Fit into the part of the canvas the inspector does not cover.
  const fit = useCallback(() => {
    setViewport(fitViewport(world, visibleArea, CANVAS_PADDING));
  }, [visibleArea, world]);

  // A read-only overview leads with the whole machine; live and editing views
  // keep text readable and let people pan.
  const overview = mode === "readonly" && live === undefined;

  const initialView = useCallback(() => {
    setViewport(
      readableViewport(
        world,
        visibleArea,
        CANVAS_PADDING,
        overview ? OVERVIEW_ZOOM : READABLE_ZOOM,
      ),
    );
  }, [overview, visibleArea, world]);

  const fitKey = `${definition.states.length}:${size.width}x${size.height}`;

  const initialRef = useRef(initialView);

  initialRef.current = initialView;

  useEffect(() => {
    if (!userAdjusted.current) initialRef.current();
  }, [fitKey]);

  useEffect(() => {
    if (props.followCurrent !== true || currentId === null) return;

    if (Date.now() - lastUserPan.current < 10_000) return;

    const rect = baseRects.get(currentId);

    if (rect === undefined) return;

    setViewport((previous) => revealRect(previous, rect, visibleArea));
  }, [baseRects, currentId, props.followCurrent, visibleArea]);

  const rectsRef = useRef(baseRects);

  rectsRef.current = baseRects;

  const routedRef = useRef(allRouted);

  routedRef.current = allRouted;

  useEffect(() => {
    const rect =
      selectedTransitionId !== null
        ? routedRef.current.find((edge) => edge.id === selectedTransitionId)?.labelBox
        : rectsRef.current.get(selectedStateId ?? (occluded ? (currentId ?? "") : ""));

    if (rect === undefined) return;

    setViewport((previous) => revealRect(previous, rect, visibleArea));
  }, [currentId, occluded, selectedStateId, selectedTransitionId, visibleArea]);

  const toWorld = useCallback(
    (clientX: number, clientY: number): Point => {
      const element = containerRef.current;
      const rect = element?.getBoundingClientRect();
      const left = rect?.left ?? 0;
      const top = rect?.top ?? 0;

      return {
        x: (clientX - left - viewport.x) / viewport.zoom,
        y: (clientY - top - viewport.y) / viewport.zoom,
      };
    },
    [viewport],
  );

  const zoomBy = useCallback(
    (factor: number, around?: Point) => {
      userAdjusted.current = true;
      setViewport((previous) =>
        zoomAround(previous, factor, around ?? { x: size.width / 2, y: size.height / 2 }),
      );
    },
    [size],
  );

  const pendingWheel = useRef<{ factor: number; pivot: Point } | null>(null);
  const wheelFrame = useRef<number | null>(null);

  useEffect(() => {
    const element = containerRef.current;

    if (element === null || !interactive) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      lastUserPan.current = Date.now();
      userAdjusted.current = true;

      const rect = element.getBoundingClientRect();
      const pivot = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = wheelZoomFactor(event);
      const pending = pendingWheel.current;

      pendingWheel.current = { factor: (pending?.factor ?? 1) * factor, pivot };

      if (wheelFrame.current !== null) return;

      wheelFrame.current = requestAnimationFrame(() => {
        wheelFrame.current = null;

        const next = pendingWheel.current;

        pendingWheel.current = null;

        if (next !== null) setViewport((previous) => zoomAround(previous, next.factor, next.pivot));
      });
    };

    element.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      element.removeEventListener("wheel", onWheel);

      if (wheelFrame.current !== null) cancelAnimationFrame(wheelFrame.current);

      wheelFrame.current = null;
      pendingWheel.current = null;
    };
  }, [interactive]);

  const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactive || event.button !== 0 || gestureRef.current.kind !== "idle") return;

    if (
      event.target !== event.currentTarget &&
      !(event.target instanceof SVGElement && event.target.dataset.background === "true")
    )
      return;

    updateGesture({
      kind: "panning",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: viewport,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onBackgroundPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gestureRef.current;

    if (active.kind === "panning" && active.pointerId === event.pointerId) {
      lastUserPan.current = Date.now();
      userAdjusted.current = true;
      setViewport({
        ...active.origin,
        x: active.origin.x + event.clientX - active.startX,
        y: active.origin.y + event.clientY - active.startY,
      });

      return;
    }

    if (active.kind === "pointer-connect" && active.pointerId === event.pointerId) {
      const point = toWorld(event.clientX, event.clientY);

      updateGesture({ ...active, pointer: point, target: hitTestRect(rects, point) });
    }
  };

  const onBackgroundPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gestureRef.current;

    if (active.kind === "panning" && active.pointerId === event.pointerId) {
      const moved =
        Math.abs(event.clientX - active.startX) + Math.abs(event.clientY - active.startY);

      updateGesture({ kind: "idle" });

      if (moved < 4) {
        onSelect(null);
        props.onMultiSelectionChange?.(new Set());
      }

      return;
    }

    if (active.kind === "pointer-connect" && active.pointerId === event.pointerId) {
      if (active.target !== null && edit !== undefined) edit.onConnect(active.from, active.target);

      updateGesture({ kind: "idle" });
    }
  };

  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    const next = cancelPointerGesture(gestureRef.current, event.pointerId);

    if (next !== gestureRef.current) updateGesture(next);
  };

  const onNodePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (!interactive || event.button !== 0) return;

    event.stopPropagation();

    if (!editable || gestureRef.current.kind !== "idle") return;

    const ids = multi.has(id) && multi.size > 1 ? [...multi] : [id];

    updateGesture({
      kind: "node-press",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      ids,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onNodePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = gestureRef.current;

    if (
      (active.kind !== "node-press" && active.kind !== "node-drag") ||
      active.pointerId !== event.pointerId
    )
      return;

    const dx = (event.clientX - active.startX) / viewport.zoom;
    const dy = (event.clientY - active.startY) / viewport.zoom;

    if (active.kind === "node-press" && Math.abs(dx) + Math.abs(dy) < 3) return;

    updateGesture({
      kind: "node-drag",
      pointerId: active.pointerId,
      ids: active.ids,
      startX: active.startX,
      startY: active.startY,
      dx,
      dy,
    });
  };

  const onNodePointerUp = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    const active = gestureRef.current;

    if (
      (active.kind !== "node-press" && active.kind !== "node-drag") ||
      active.pointerId !== event.pointerId
    )
      return;

    updateGesture({ kind: "idle" });

    if (active.kind === "node-drag" && edit !== undefined) {
      const positions = new Map<string, Point>();

      for (const dragged of active.ids) {
        const rect = baseRects.get(dragged);

        if (rect !== undefined)
          positions.set(dragged, { x: rect.x + active.dx, y: rect.y + active.dy });
      }

      edit.onMove(positions);

      return;
    }

    selectNode(id, event.shiftKey);
  };

  const selectNode = (id: string, additive: boolean) => {
    setFocus({ kind: "node", id });

    if (additive && editable) {
      const next = new Set(multi);

      if (selection?.kind === "state") next.add(selection.id);

      if (next.has(id)) next.delete(id);
      else next.add(id);

      props.onMultiSelectionChange?.(next);

      return;
    }

    props.onMultiSelectionChange?.(new Set());
    onSelect({ kind: "state", id });
  };

  const startConnect = (event: ReactPointerEvent<HTMLSpanElement>, from: string) => {
    event.stopPropagation();
    event.preventDefault();

    if (gestureRef.current.kind !== "idle") return;

    updateGesture({
      kind: "pointer-connect",
      pointerId: event.pointerId,
      from,
      pointer: toWorld(event.clientX, event.clientY),
      target: null,
    });
    containerRef.current?.setPointerCapture(event.pointerId);
  };

  const focusNode = (id: string | null) => {
    if (id === null) return;

    setFocus({ kind: "node", id });
    requestAnimationFrame(() => findByData(containerRef.current, "nodeId", id)?.focus());
  };

  const focusEdge = (id: string, anchor?: string) => {
    setFocus({ kind: "edge", id, anchor });
    requestAnimationFrame(() => findByData(containerRef.current, "edgeId", id)?.focus());
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;

    const target = event.target;

    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    )
      return;

    const meta = event.metaKey || event.ctrlKey;
    const key = event.key;
    const nodeId = focusedId ?? edgeAnchor ?? selectedStateId ?? order[0] ?? null;
    const active = gestureRef.current;

    if (active.kind === "add-chord" && editable) {
      updateGesture({ kind: "idle" });

      const kind = STATE_KINDS.find((candidate) => KIND_SHORTCUT[candidate] === key.toLowerCase());

      if (kind !== undefined) {
        event.preventDefault();
        edit.onAddState(kind, {
          x: (size.width / 2 - viewport.x) / viewport.zoom,
          y: (size.height / 2 - viewport.y) / viewport.zoom,
        });
      }

      return;
    }

    if (active.kind === "keyboard-connect") {
      if (key === "Escape") {
        event.preventDefault();
        updateGesture({ kind: "idle" });

        return;
      }

      if (key === "Enter" && active.target !== null && edit !== undefined) {
        event.preventDefault();
        edit.onConnect(active.from, active.target);
        updateGesture({ kind: "idle" });

        return;
      }

      const direction =
        key === "ArrowUp"
          ? "up"
          : key === "ArrowDown"
            ? "down"
            : key === "ArrowLeft"
              ? "left"
              : key === "ArrowRight"
                ? "right"
                : null;

      if (direction !== null) {
        event.preventDefault();

        const next = nearestInDirection(active.target ?? active.from, direction, rects);

        if (next !== null) updateGesture({ ...active, target: next });
      }

      return;
    }

    if (focusedEdge !== null && (key === "Escape" || key === "e" || key === "E")) {
      const edge = transitionsById.get(focusedEdge);

      if (key === "Escape" && edge !== undefined) {
        event.preventDefault();
        focusNode(edge.from);

        return;
      }
    }

    if (key.startsWith("Arrow") && !meta) {
      const direction =
        key === "ArrowUp"
          ? "up"
          : key === "ArrowDown"
            ? "down"
            : key === "ArrowLeft"
              ? "left"
              : "right";

      if (event.shiftKey && editable && nodeId !== null) {
        event.preventDefault();

        const distance = event.altKey ? 1 : 8;
        const rect = baseRects.get(nodeId);

        if (rect === undefined) return;

        const dx = direction === "left" ? -distance : direction === "right" ? distance : 0;
        const dy = direction === "up" ? -distance : direction === "down" ? distance : 0;

        edit.onMove(new Map([[nodeId, { x: rect.x + dx, y: rect.y + dy }]]));

        return;
      }

      if (nodeId === null) return;

      event.preventDefault();
      focusNode(nearestInDirection(nodeId, direction, rects) ?? nodeId);

      return;
    }

    if (key === "Home" || key === "End") {
      event.preventDefault();
      focusNode((key === "Home" ? order[0] : order.at(-1)) ?? null);

      return;
    }

    if ((key === "j" || key === "J") && currentId !== null && !meta) {
      event.preventDefault();
      focusNode(currentId);

      return;
    }

    if ((key === "e" || key === "E") && nodeId !== null && !meta) {
      event.preventDefault();

      const list = definition.transitions
        .filter(
          (edge) =>
            visibleIds.has(edge.id) && (event.shiftKey ? edge.to === nodeId : edge.from === nodeId),
        )
        .sort((a, b) => a.priority - b.priority);

      if (list.length === 0) return;

      const index = focusedEdge === null ? -1 : list.findIndex((edge) => edge.id === focusedEdge);
      const next = list[(index + 1) % list.length];

      if (next !== undefined) focusEdge(next.id, nodeId);

      return;
    }

    if (key === "f" || key === "F") {
      if (meta) return;

      event.preventDefault();
      fit();

      return;
    }

    if (key === "+" || key === "=") {
      event.preventDefault();
      zoomBy(1.2);

      return;
    }

    if (key === "-") {
      event.preventDefault();
      zoomBy(1 / 1.2);

      return;
    }

    if (key === "0" && !meta) {
      event.preventDefault();
      zoomBy(1 / viewport.zoom);

      return;
    }

    if (key === "?") {
      event.preventDefault();
      setShowHelp((value) => !value);

      return;
    }

    if (!editable) return;

    if (meta && (key === "z" || key === "Z")) {
      event.preventDefault();

      if (event.shiftKey) edit.onRedo();
      else edit.onUndo();

      return;
    }

    if (meta && (key === "d" || key === "D") && nodeId !== null) {
      event.preventDefault();
      edit.onDuplicate(nodeId);

      return;
    }

    if ((key === "Delete" || key === "Backspace") && selection !== null) {
      event.preventDefault();
      edit.onDelete(selection, [...multi]);

      return;
    }

    if ((key === "n" || key === "N") && !meta) {
      event.preventDefault();
      updateGesture({ kind: "add-chord" });

      return;
    }

    if ((key === "c" || key === "C") && !meta && nodeId !== null) {
      event.preventDefault();
      updateGesture({ kind: "keyboard-connect", from: nodeId, target: null });

      return;
    }

    if (key === "F2" && nodeId !== null) {
      event.preventDefault();
      edit.onRename(nodeId);
    }
  };

  const outgoingCount = useMemo(() => {
    const counts = new Map<string, number>();

    for (const edge of definition.transitions)
      counts.set(edge.from, (counts.get(edge.from) ?? 0) + 1);

    return counts;
  }, [definition.transitions]);

  const rovingId =
    focusedId !== null && rects.has(focusedId)
      ? focusedId
      : selection?.kind === "state" && rects.has(selection.id)
        ? selection.id
        : (currentId ?? order[0] ?? null);

  const statusSummary =
    live === undefined
      ? ""
      : `, current: ${definition.states.find((state) => state.id === currentId)?.title ?? currentId ?? "none"}, ${nodeStatus(live.instance, currentId ?? "", live.now, live.frozen).meta}`;

  const canvasLabel = `${props.label} graph, ${definition.states.length} state${definition.states.length === 1 ? "" : "s"}${statusSummary}`;
  const connectLine = connectPreview(gesture, rects);

  const selectEdge = (id: string) => {
    setFocus({ kind: "edge", id });
    onSelect({ kind: "transition", id });
  };

  const viewportCenterPoint = (): Point => ({
    x: (size.width / 2 - viewport.x) / viewport.zoom - 112,
    y: (size.height / 2 - viewport.y) / viewport.zoom - 30,
  });

  return (
    <div
      className={`stm-canvas stm-canvas--${mode}${live !== undefined && live.instance.lifecycle === "paused" ? " stm-canvas--paused" : ""}`}
      style={occludedStyle(occluded ? panelOcclusion(size.width) : 0)}
    >
      <ContextMenu modal={false}>
        <ContextMenuTrigger
          asChild
          disabled={!interactive}
          shouldOpen={(event) =>
            isContainerContextMenuTarget(
              event.target,
              "[data-node-id], [data-edge-id], .stm-edge, .stm-toolbar, button",
            )
          }
        >
          <div
            ref={containerRef}
            className="stm-canvas-viewport"
            role="group"
            aria-roledescription="state graph"
            aria-label={canvasLabel}
            aria-hidden={mode === "preview" ? true : undefined}
            onContextMenuCapture={(event) => {
              const bounds = containerRef.current?.getBoundingClientRect();

              contextPointRef.current =
                bounds && bounds.width > 0
                  ? {
                      x: (event.clientX - bounds.left - viewport.x) / viewport.zoom - 112,
                      y: (event.clientY - bounds.top - viewport.y) / viewport.zoom - 30,
                    }
                  : null;
            }}
            onPointerDown={onBackgroundPointerDown}
            onPointerMove={onBackgroundPointerMove}
            onPointerUp={onBackgroundPointerUp}
            onPointerCancel={onPointerCancel}
            onKeyDown={onKeyDown}
          >
            <div
              className="stm-canvas-world"
              style={{
                transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
              }}
            >
              <svg
                className="absolute overflow-visible"
                width={world.x + world.width + 400}
                height={world.y + world.height + 400}
                aria-hidden="true"
                style={{ left: 0, top: 0 }}
              >
                <rect
                  data-background="true"
                  x={world.x - 4000}
                  y={world.y - 4000}
                  width={world.width + 8000}
                  height={world.height + 8000}
                  fill="transparent"
                />
                {initial !== null && definition.initialStateId !== null ? (
                  <InitialEdge point={initial} target={rects.get(definition.initialStateId)} />
                ) : null}
                {drawOrder.map((edge) => {
                  const tier = tierOf(edge.id);
                  const diffMark = props.diff?.get(`tr:${edge.id}`);
                  const problem = props.problems?.get(`tr:${edge.id}`);

                  const classes = [
                    "stm-edge",
                    `stm-edge--${tier}`,
                    lastTakenId === edge.id ? "stm-edge--last" : "",
                    selectedTransitionId === edge.id ? "stm-edge--selected" : "",
                    diffMark === undefined ? "" : `stm-edge--diff-${diffMark}`,
                    problem === "error" ? "stm-edge--problem" : "",
                  ]
                    .filter((name) => name.length > 0)
                    .join(" ");

                  return (
                    <g key={edge.id} data-route-id={edge.id} className={classes}>
                      <path
                        className="stm-edge-hit"
                        d={pathData(edge.points)}
                        onClick={() => interactive && onSelect({ kind: "transition", id: edge.id })}
                        onPointerEnter={() => holdHover({})}
                        onPointerLeave={releaseHover}
                      />
                      <path className="stm-edge-line" d={pathData(trimEnd(edge.points))} />
                      <path className="stm-edge-arrow" d={arrowHead(edge.points)} />
                    </g>
                  );
                })}
                {connectLine !== null ? (
                  <path className="stm-edge-connecting" d={pathData(connectLine)} />
                ) : null}
              </svg>
              {labelGroups.flatMap((group) => {
                const expanded =
                  group.members.length > 1 &&
                  (hover.bundle === group.key ||
                    group.members.some(
                      (edge) => edge.id === selectedTransitionId || edge.id === focusedEdge,
                    ));

                const shown = expanded
                  ? group.members
                  : [group.members.find((edge) => edge.id === lastTakenId) ?? group.members[0]];

                // The expanded pills drop the "+N" and leave gaps between them, so the spot
                // that opened the bundle may sit on none of them. This backdrop over the whole
                // stack keeps the pointer inside, or the bundle would close and reopen under it.
                const box = group.members[0]?.bundleBox;

                const backdrop =
                  expanded && hover.bundle === group.key && box !== undefined
                    ? [
                        <div
                          key={`${group.key}:hover`}
                          className="stm-bundle-hover"
                          aria-hidden="true"
                          style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
                          onPointerEnter={() => holdHover({ bundle: group.key })}
                          onPointerLeave={releaseHover}
                        />,
                      ]
                    : [];

                return [
                  ...backdrop,
                  ...shown.flatMap((edge) => {
                    const transition =
                      edge === undefined ? undefined : transitionsById.get(edge.id);

                    if (edge === undefined || transition === undefined) return [];

                    const single = edge.bundleSize === 1 || expanded;

                    const at = single
                      ? edge.label
                      : {
                          x: edge.bundleBox.x + edge.bundleBox.width / 2,
                          y: edge.bundleBox.y + edge.bundleBox.height / 2,
                        };

                    const others = expanded
                      ? []
                      : group.members.flatMap((member) => {
                          const sibling =
                            member === edge ? undefined : transitionsById.get(member.id);

                          return sibling === undefined
                            ? []
                            : [canvasEdgeLabel(sibling, definition.layout.edgeLabels)];
                        });

                    const labelText = canvasEdgeLabel(transition, definition.layout.edgeLabels);

                    return [
                      <ResourceContextMenu
                        key={edge.id}
                        disabled={!interactive}
                        label={labelText}
                        items={[
                          {
                            label: "Select transition",
                            icon: "Check",
                            onSelect: () => selectEdge(edge.id),
                          },
                          ...(editable
                            ? [
                                {
                                  label: "Delete transition",
                                  icon: "Trash2" as const,
                                  tone: "destructive" as const,
                                  onSelect: () =>
                                    edit.onDelete({ kind: "transition", id: edge.id }, []),
                                },
                              ]
                            : []),
                          { kind: "separator" },
                          {
                            label: "Copy label",
                            icon: "Copy",
                            onSelect: () => void experimental_copyToClipboard({ text: labelText }),
                          },
                          {
                            label: "Copy transition ID",
                            icon: "Copy",
                            onSelect: () => void experimental_copyToClipboard({ text: edge.id }),
                          },
                        ]}
                      >
                        <EdgeLabel
                          edgeId={edge.id}
                          at={at}
                          transition={transition}
                          labels={definition.layout.edgeLabels}
                          from={titles.get(transition.from) ?? transition.from}
                          to={titles.get(edge.to) ?? edge.to}
                          tier={group.tier}
                          hidden={others}
                          last={lastTakenId === edge.id}
                          selected={selectedTransitionId === edge.id}
                          focusable={interactive}
                          focused={focusedEdge === edge.id}
                          onSelect={() => selectEdge(edge.id)}
                          onActivate={() => props.onActivate?.({ kind: "transition", id: edge.id })}
                          onPointerEnter={() => holdHover({ bundle: group.key })}
                          onPointerLeave={releaseHover}
                        />
                      </ResourceContextMenu>,
                    ];
                  }),
                ];
              })}
              {definition.states.map((state) => {
                const rect = rects.get(state.id);

                if (rect === undefined) return null;

                const status = statuses.get(state.id) ?? null;

                const selected =
                  (selection?.kind === "state" && selection.id === state.id) || multi.has(state.id);

                const diffMark = props.diff?.get(`state:${state.id}`);
                const problem = props.problems?.get(`state:${state.id}`);

                const connecting =
                  (gesture.kind === "pointer-connect" || gesture.kind === "keyboard-connect") &&
                  gesture.target === state.id;

                const quiet =
                  flow.offPath.has(state.id) &&
                  !revealedStates.has(state.id) &&
                  !selected &&
                  status?.isCurrent !== true &&
                  hover.node !== state.id &&
                  focusedId !== state.id;

                const exits = hiddenExits.get(state.id) ?? 0;

                return (
                  <ResourceContextMenu
                    key={state.id}
                    disabled={!interactive}
                    dragging={dragging}
                    label={state.title}
                    items={[
                      {
                        label: "Inspect",
                        icon: "Check",
                        onSelect: () => {
                          onSelect({ kind: "state", id: state.id });
                          props.onActivate?.({ kind: "state", id: state.id });
                        },
                      },
                      ...(editable
                        ? [
                            {
                              label: "Rename",
                              icon: "Edit" as const,
                              onSelect: () => edit.onRename(state.id),
                            },
                            {
                              label: "Duplicate",
                              icon: "Copy" as const,
                              onSelect: () => edit.onDuplicate(state.id),
                            },
                            {
                              label: "Delete",
                              icon: "Trash2" as const,
                              tone: "destructive" as const,
                              onSelect: () =>
                                edit.onDelete(
                                  { kind: "state", id: state.id },
                                  multi.has(state.id) ? [...multi] : [],
                                ),
                            },
                          ]
                        : []),
                      { kind: "separator" },
                      {
                        label: "Copy state title",
                        icon: "Copy",
                        onSelect: () => void experimental_copyToClipboard({ text: state.title }),
                      },
                      {
                        label: "Copy state ID",
                        icon: "Copy",
                        onSelect: () => void experimental_copyToClipboard({ text: state.id }),
                      },
                    ]}
                  >
                    <button
                      type="button"
                      data-node-id={state.id}
                      data-state-id={state.id}
                      tabIndex={interactive && rovingId === state.id ? 0 : -1}
                      aria-pressed={selected}
                      aria-label={nodeAccessibleName(
                        state,
                        status,
                        outgoingCount.get(state.id) ?? 0,
                        exits,
                      )}
                      aria-current={status?.isCurrent === true ? "step" : undefined}
                      className={[
                        "stm-node",
                        `stm-node--${status?.visual ?? "idle"}`,
                        status !== null && statusTone(status) === "paused"
                          ? "stm-node--paused"
                          : "",
                        quiet ? "stm-node--off-path" : "",
                        selected ? "stm-node--selected" : "",
                        diffMark === undefined ? "" : `stm-node--diff-${diffMark}`,
                        problem === undefined ? "" : `stm-node--problem-${problem}`,
                        connecting ? "stm-node--connect-target" : "",
                        editable ? "stm-node--editable" : "",
                      ]
                        .filter((name) => name.length > 0)
                        .join(" ")}
                      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
                      onPointerDown={(event) => onNodePointerDown(event, state.id)}
                      onPointerMove={onNodePointerMove}
                      onPointerUp={(event) => onNodePointerUp(event, state.id)}
                      onPointerCancel={onPointerCancel}
                      onPointerEnter={() => holdHover({ node: state.id })}
                      onPointerLeave={releaseHover}
                      onFocus={() => setFocus({ kind: "node", id: state.id })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();

                          if (event.key === " " && editable && event.shiftKey) {
                            selectNode(state.id, true);

                            return;
                          }

                          onSelect({ kind: "state", id: state.id });
                          props.onActivate?.({ kind: "state", id: state.id });
                        }
                      }}
                      onDoubleClick={() => editable && edit.onRename(state.id)}
                    >
                      <KindGlyph kind={state.kind} failure={isFailureEnd(state)} />
                      <span className="stm-node-body">
                        <span className="stm-node-head">
                          <span className="stm-node-title">{state.title}</span>
                          <NodeBadges
                            state={state}
                            status={status}
                            problem={problem}
                            diff={diffMark}
                          />
                        </span>
                        <span className="stm-node-line">
                          {status?.isCurrent === true ? (
                            <span
                              className={`stm-node-status stm-node-status--${statusTone(status)}`}
                              title={status.meta}
                            >
                              {status.paused ? (
                                <Icon name="Pause" className="stm-node-status-icon" aria-hidden />
                              ) : (
                                <span className="stm-node-status-dot" aria-hidden="true" />
                              )}
                              <span className="stm-node-status-text">{status.meta}</span>
                            </span>
                          ) : (
                            <span
                              className={`stm-node-sub${monoSubtitle(state) ? " stm-node-sub--mono" : ""}`}
                              title={stateSubtitle(state)}
                            >
                              {stateSubtitle(state)}
                            </span>
                          )}
                          {exits > 0 ? (
                            <span
                              className="stm-node-exits"
                              title={`${plural(exits, "error path")} — hover to show`}
                              aria-hidden="true"
                            >
                              <Icon name="CornerDownRight" aria-hidden />
                              {exits}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      {editable ? (
                        <>
                          {(["top", "right", "bottom", "left"] as const).map((side) => (
                            <span
                              key={side}
                              className={`stm-handle stm-handle--${side}`}
                              aria-hidden="true"
                              onPointerDown={(event) => startConnect(event, state.id)}
                            />
                          ))}
                        </>
                      ) : null}
                    </button>
                  </ResourceContextMenu>
                );
              })}
            </div>
            {definition.states.length === 0 && editable ? (
              <div className="stm-canvas-hint">
                <p className="m-0 font-medium">Add your first state</p>
                <Button
                  variant="default"
                  size="sm"
                  className="stm-button stm-button--primary"
                  onClick={() => setAddMenu(true)}
                >
                  Add state
                </Button>
              </div>
            ) : null}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label="Canvas actions">
          {editable ? (
            <>
              <ContextMenuSub>
                <ContextMenuSubTrigger>Add state</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  {STATE_KINDS.map((kind) => (
                    <ContextMenuItem
                      key={kind}
                      onSelect={() => {
                        edit.onAddState(kind, contextPointRef.current ?? viewportCenterPoint());
                      }}
                    >
                      <KindGlyph kind={kind} size="sm" />
                      <span>{KIND_LABEL[kind]}</span>
                    </ContextMenuItem>
                  ))}
                </ContextMenuSubContent>
              </ContextMenuSub>
              <ContextMenuSeparator />
            </>
          ) : null}
          <ContextMenuItem onSelect={fit}>Fit graph</ContextMenuItem>
          <ContextMenuItem onSelect={() => zoomBy(1.2)}>Zoom in</ContextMenuItem>
          <ContextMenuItem onSelect={() => zoomBy(1 / 1.2)}>Zoom out</ContextMenuItem>
          {secondaryCount > 0 ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={toggleShowAllPaths}>
                {showAllPaths ? "Hide error paths" : "Show all error paths"}
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {interactive ? (
        <div className="stm-toolbar" role="toolbar" aria-label="Canvas">
          {editable ? (
            <>
              <DropdownMenu open={addMenu} onOpenChange={setAddMenu}>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="stm-tool stm-tool--text">
                    <Icon name="Plus" aria-hidden />
                    <span>Add state</span>
                    <Icon name="ChevronDown" className="stm-tool-caret" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  size="wide"
                  side="top"
                  align="start"
                  sideOffset={FLOATING_PLACEMENT.gap.detached}
                  aria-label="Add state"
                >
                  {STATE_KINDS.map((kind) => (
                    <DropdownMenuItem
                      key={kind}
                      onSelect={() => {
                        setAddMenu(false);
                        edit.onAddState(kind, viewportCenterPoint());
                      }}
                    >
                      <KindGlyph kind={kind} size="sm" />
                      <span>{KIND_LABEL[kind]}</span>
                      <DropdownMenuShortcut>
                        N {KIND_SHORTCUT[kind].toUpperCase()}
                      </DropdownMenuShortcut>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                type="button"
                className="stm-tool"
                aria-label="Undo"
                title="Undo (⌘Z)"
                onClick={edit.onUndo}
              >
                <Icon name="ArrowTurnBackward" aria-hidden />
              </button>
              <button
                type="button"
                className="stm-tool"
                aria-label="Redo"
                title="Redo (⇧⌘Z)"
                onClick={edit.onRedo}
              >
                <Icon name="ArrowTurnForward" aria-hidden />
              </button>
              <span className="stm-toolbar-sep" aria-hidden="true" />
            </>
          ) : null}
          <button
            type="button"
            className="stm-tool"
            aria-label="Fit graph"
            title="Fit (F)"
            onClick={fit}
          >
            <Icon name="Maximize2" aria-hidden />
          </button>
          <button
            type="button"
            className="stm-tool"
            aria-label="Zoom out"
            title="Zoom out (−)"
            onClick={() => zoomBy(1 / 1.2)}
          >
            <Icon name="Minus" aria-hidden />
          </button>
          <span className="stm-zoom" aria-live="off">
            {Math.round(viewport.zoom * 100)}%
          </span>
          <button
            type="button"
            className="stm-tool"
            aria-label="Zoom in"
            title="Zoom in (+)"
            onClick={() => zoomBy(1.2)}
          >
            <Icon name="Plus" aria-hidden />
          </button>
          <span className="stm-toolbar-sep" aria-hidden="true" />
          {secondaryCount > 0 ? (
            <button
              type="button"
              className="stm-tool stm-tool--text stm-tool--toggle"
              aria-pressed={showAllPaths}
              aria-label={`Error paths (${secondaryCount})`}
              title={
                showAllPaths
                  ? "Hide error paths again; hover a state to see its own"
                  : `Show all ${plural(secondaryCount, "error path")}`
              }
              onClick={toggleShowAllPaths}
            >
              <Icon name="CornerDownRight" aria-hidden />
              <span>Error paths</span>
              {showAllPaths ? null : <span className="stm-tool-count">{secondaryCount}</span>}
            </button>
          ) : null}
          {props.onFollowCurrentChange !== undefined ? (
            <button
              type="button"
              className="stm-tool stm-tool--toggle"
              aria-pressed={props.followCurrent === true}
              aria-label="Keep current state in view"
              title="Keep current state in view"
              onClick={() => props.onFollowCurrentChange?.(props.followCurrent !== true)}
            >
              <Icon name="Target" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            className="stm-tool stm-tool--glyph"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            aria-expanded={showHelp}
            onClick={() => setShowHelp((value) => !value)}
          >
            <span aria-hidden="true">?</span>
          </button>
        </div>
      ) : null}
      {showHelp ? <ShortcutHelp editable={editable} onClose={() => setShowHelp(false)} /> : null}
      {gesture.kind === "keyboard-connect" ? (
        <p className="stm-canvas-status" role="status">
          Choose a target with the arrow keys, then press Enter. Esc cancels.
        </p>
      ) : null}
    </div>
  );
}

function InitialEdge({ point, target }: { point: Point; target: Rect | undefined }) {
  if (target === undefined) return null;

  const end = { x: point.x, y: target.y };

  const points =
    point.y < target.y
      ? [{ x: point.x, y: point.y + INITIAL_RADIUS }, end]
      : [
          { x: point.x, y: point.y - INITIAL_RADIUS },
          { x: point.x, y: target.y + target.height },
        ];

  return (
    <g className="stm-initial">
      <circle className="stm-initial-ring" cx={point.x} cy={point.y} r={INITIAL_RADIUS} />
      <circle className="stm-initial-dot" cx={point.x} cy={point.y} r={INITIAL_RADIUS / 2} />
      <path className="stm-edge-line" d={pathData(trimEnd(points))} />
      <path className="stm-edge-arrow" d={arrowHead(points)} />
    </g>
  );
}

function EdgeLabel(props: {
  edgeId: string;
  at: Point;
  transition: DraftTransition;
  labels: Readonly<Record<string, string>>;
  from: string;
  to: string;
  tier: EdgeTier;
  /** Labels of bundle siblings folded into this pill's "+N". */
  hidden: readonly string[];
  last: boolean;
  selected: boolean;
  focusable: boolean;
  focused: boolean;
  onSelect(): void;
  onActivate(): void;
  onPointerEnter(): void;
  onPointerLeave(): void;
}) {
  const text = canvasEdgeLabel(props.transition, props.labels);
  const full = edgeLabel(props.transition, props.labels);
  const guarded = props.transition.guard !== null;
  const more = props.hidden.length;

  const name = [
    `From ${props.from} to ${props.to} on ${full}.`,
    props.last ? "Last taken." : "",
    more > 0 ? `${plural(more, "more transition")} on this line.` : "",
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  const title = more > 0 ? `${full}\n+ ${props.hidden.join("\n+ ")}` : full;

  return (
    <button
      type="button"
      data-edge-id={props.edgeId}
      tabIndex={props.focusable && props.focused ? 0 : -1}
      aria-pressed={props.selected}
      aria-label={name}
      title={title}
      className={[
        "stm-edge-label",
        `stm-edge-label--${props.tier}`,
        props.last ? "stm-edge-label--last" : "",
        props.selected ? "stm-edge-label--selected" : "",
      ]
        .filter((part) => part.length > 0)
        .join(" ")}
      style={{ left: props.at.x, top: props.at.y }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      onClick={props.onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          props.onSelect();
          props.onActivate();
        }
      }}
    >
      {guarded ? (
        <span className="stm-edge-label-if" aria-hidden="true">
          if
        </span>
      ) : null}
      <span className="stm-edge-label-text">{text}</span>
      {more > 0 ? (
        <span className="stm-edge-label-more" aria-hidden="true">
          +{more}
        </span>
      ) : null}
    </button>
  );
}

function NodeBadges({
  state,
  status,
  problem,
  diff,
}: {
  state: DraftState;
  status: NodeStatus | null;
  problem: string | undefined;
  diff: DiffMark | undefined;
}) {
  const badges: { key: string; icon: string; label: string }[] = [];

  if (status?.paused === true && status.isCurrent)
    badges.push({ key: "paused", icon: "Pause", label: "Paused" });

  if (status?.visual === "current-uncertain")
    badges.push({ key: "uncertain", icon: "CircleQuestion", label: "Outcome unknown" });

  if (status?.visual === "failed" && status.isCurrent)
    badges.push({ key: "failed", icon: "CircleX", label: "Failed" });

  if ((state.kind === "agent" || state.kind === "command") && state.effect === "external-write")
    badges.push({ key: "authority", icon: "AlertTriangle", label: "Changes external services" });

  if ((state.kind === "agent" || state.kind === "command") && state.maxAttempts > 1)
    badges.push({ key: "retry", icon: "RotateCcw", label: `Up to ${state.maxAttempts} attempts` });

  if (problem === "error")
    badges.push({ key: "problem", icon: "AlertCircle", label: "Has problems" });

  if (diff === "added") badges.push({ key: "diff", icon: "Plus", label: "Added" });
  else if (diff === "changed") badges.push({ key: "diff", icon: "Circle", label: "Changed" });
  else if (diff === "removed") badges.push({ key: "diff", icon: "Minus", label: "Removed" });

  if (badges.length === 0) return null;

  return (
    <span className="stm-node-badges">
      {badges.slice(0, 3).map((badge) => (
        <span key={badge.key} className={`stm-badge stm-badge--${badge.key}`} title={badge.label}>
          <Icon name={badge.icon} fallback="Circle" aria-label={badge.label} />
        </span>
      ))}
    </span>
  );
}

function ShortcutHelp({ editable, onClose }: { editable: boolean; onClose(): void }) {
  const rows: [string, string][] = [
    ["Scroll or pinch", "Zoom around the pointer"],
    ["Drag background", "Pan"],
    ["Hover a state", "Show its error paths"],
    ["Arrows", "Move focus to the nearest state"],
    ["Home / End", "First / last state"],
    ["J", "Jump to the current state"],
    ["Enter", "Open in inspector"],
    ["E / ⇧E", "Cycle outgoing / incoming transitions"],
    ["F, +, −, 0", "Fit, zoom in, zoom out, 100%"],
  ];

  if (editable)
    rows.push(
      ["N then A/C/W/H/M/E", "Add agent, command, wait, choice, manual or end"],
      ["C, arrows, Enter", "Connect to another state"],
      ["⇧ Arrows (⌥ for 1px)", "Move state 8px"],
      ["Delete", "Delete selection"],
      ["⌘D", "Duplicate state"],
      ["⌘Z / ⇧⌘Z", "Undo / redo"],
      ["F2", "Rename"],
    );

  return (
    <div
      className="stm-shortcuts omnyo-glass-popover"
      role="dialog"
      aria-label="Keyboard shortcuts"
    >
      <div className="stm-shortcuts-head">
        <h3 className="m-0 text-sm font-semibold">Keyboard shortcuts</h3>
        <button type="button" className="stm-tool" aria-label="Close" onClick={onClose}>
          <Icon name="X" aria-hidden />
        </button>
      </div>
      <dl className="m-0 flex flex-col gap-1.5">
        {rows.map(([keys, text]) => (
          <div key={keys} className="stm-shortcut-row">
            <dt>
              <kbd className="stm-kbd">{keys}</kbd>
            </dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
