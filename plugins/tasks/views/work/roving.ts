import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from "react";
import type { WorkStage } from "../../shared/work-contract";
import { useInteractionInside } from "./keys";
import { firstFocus, neighbourAfterRemoval } from "./model";

/** One lane of the composite: its slips first, then trailing controls. */
export interface RovingLane {
  stage: WorkStage;
  slipIds: readonly string[];
  controlIds: readonly string[];
}

export interface FocusRequest {
  id: string | null;
  seq: number;
}

export const ENTRY_ATTRIBUTE = "data-work-entry";

export function laneIds(lane: RovingLane): string[] {
  return [...lane.slipIds, ...lane.controlIds];
}

export function entryIdOf(
  root: HTMLElement | null,
  target: EventTarget | null,
): string | null {
  if (!(target instanceof Element) || root === null) return null;
  const entry = target.closest(`[${ENTRY_ATTRIBUTE}]`);

  if (entry === null || !root.contains(entry)) return null;

  return entry.getAttribute(ENTRY_ATTRIBUTE);
}

function defaultEntry(lanes: readonly RovingLane[]): string | null {
  const position = firstFocus(
    lanes.map((lane) => ({
      slips: lane.slipIds.length,
      trailing: lane.controlIds.length,
    })),
  );

  if (position === null) return null;
  const lane = lanes[position.lane];

  return lane ? (laneIds(lane)[position.index] ?? null) : null;
}

/**
 * Roving tabindex for the board and the list: one tab stop, focus tracked by
 * entry id so it survives refreshes and moves between lanes.
 */
export function useRovingFocus({
  rootRef,
  lanes,
  hidden,
  request,
  onMissing,
  railCell,
}: {
  rootRef: RefObject<HTMLElement | null>;
  lanes: readonly RovingLane[];
  hidden: boolean;
  request: FocusRequest | null;
  /**
   * Called when an entry to focus is not rendered. Returns true when the next
   * commit will render it (narrow panes switch lanes); otherwise focus falls
   * back to the entry's neighbour or its lane's rail cell.
   */
  onMissing?: (id: string) => boolean;
  railCell: (stage: WorkStage) => HTMLElement | null;
}) {
  const elements = useRef(new Map<string, HTMLElement>());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedElementRef = useRef<HTMLElement | null>(null);
  const pendingRef = useRef<string | null>(null);
  const engagedRef = useInteractionInside(rootRef, () => false);
  const lanesRef = useRef(lanes);
  const lastLaneRef = useRef(new Map<string, RovingLane>());
  const handledSeqRef = useRef<number | null>(request?.seq ?? null);
  const all = lanes.flatMap(laneIds);
  lanesRef.current = lanes;

  const tabbableId =
    focusedId !== null && all.includes(focusedId)
      ? focusedId
      : defaultEntry(lanes);

  const tabbableRef = useRef(tabbableId);
  tabbableRef.current = tabbableId;

  const register = useCallback(
    (id: string) => (element: HTMLElement | null) => {
      if (element) elements.current.set(id, element);
      else elements.current.delete(id);
    },
    [],
  );

  const focusNow = useCallback((id: string): boolean => {
    const element = elements.current.get(id);

    if (!element || !element.isConnected) return false;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    focusedElementRef.current = element;
    setFocusedId(id);

    return true;
  }, []);

  const focusNeighbourOf = useCallback(
    (id: string) => {
      const lane = lastLaneRef.current.get(id);

      if (lane) {
        const present = new Set(
          lanesRef.current.flatMap((entry) => entry.slipIds),
        );

        const neighbour = neighbourAfterRemoval(lane.slipIds, id, present);

        if (neighbour !== null && focusNow(neighbour)) return;
        const cell = railCell(lane.stage);

        if (cell) {
          cell.focus({ preventScroll: true });

          return;
        }
      }

      const fallback = tabbableRef.current;

      if (fallback !== null && fallback !== id) focusNow(fallback);
    },
    [focusNow, railCell],
  );

  const focusEntry = useCallback(
    (id: string) => {
      if (focusNow(id)) return;

      if (onMissing?.(id) === true) pendingRef.current = id;
      else focusNeighbourOf(id);
    },
    [focusNow, focusNeighbourOf, onMissing],
  );

  /** Focuses an entry the next commit renders, such as the first slip "Show 40 more" reveals. */
  const queueFocus = useCallback((id: string) => {
    pendingRef.current = id;
  }, []);

  const onFocus = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      const id = entryIdOf(rootRef.current, event.target);

      if (id === null) return;
      focusedElementRef.current =
        event.target.closest<HTMLElement>(`[${ENTRY_ATTRIBUTE}]`) ?? null;
      setFocusedId(id);
    },
    [rootRef],
  );

  useLayoutEffect(() => {
    for (const lane of lanes)
      for (const id of lane.slipIds) lastLaneRef.current.set(id, lane);

    if (hidden) return;

    if (request !== null && handledSeqRef.current !== request.seq) {
      handledSeqRef.current = request.seq;
      const id = request.id ?? tabbableId;

      if (id !== null) focusEntry(id);

      return;
    }

    const pending = pendingRef.current;

    if (pending !== null) {
      pendingRef.current = null;

      if (!focusNow(pending)) focusNeighbourOf(pending);

      return;
    }

    if (!engagedRef.current || focusedId === null) return;
    const active = document.activeElement;

    if (active !== null && active !== document.body) return;

    if (focusedElementRef.current?.isConnected === true) return;
    const lane = lastLaneRef.current.get(focusedId);

    // INVARIANT: on a narrow pane another tab hides the lane; that is not the slip leaving the board.
    if (lane && !lanes.some((entry) => entry.stage === lane.stage)) return;

    if (focusNow(focusedId)) return;
    focusNeighbourOf(focusedId);
  });

  return {
    register,
    tabbableId,
    focusedId,
    focusEntry,
    queueFocus,
    onFocus,
  };
}
