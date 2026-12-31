import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

export const ORDER_FREEZE_CLICK_GRACE_MS = 450;

export const ORDER_FREEZE_SETTLE_MS = 250;

export type OrderFreezeState =
  | { kind: "live" }
  | { kind: "frozen"; reason: "pointer-inside" | "recent-click" }
  | { kind: "draining" };

export type OrderFreezeEvent =
  | { type: "POINTER_ENTER" }
  | { type: "POINTER_MOVE" }
  | { type: "POINTER_LEAVE"; graceActive: boolean }
  | { type: "CLICK" }
  | { type: "GRACE_EXPIRED"; pointerInside: boolean }
  | { type: "SETTLE_EXPIRED"; pointerInside: boolean }
  | { type: "FLUSH"; pointerInside: boolean }
  | { type: "RESET" };

export interface PinnedSlot<S extends string> {
  readonly id: string;
  readonly section: S;
}

export interface PinnedEntry<S extends string, T> {
  readonly item: T;
  readonly section: S;
}

export interface PinnedSectionedResult<S extends string, T> {
  readonly slots: readonly PinnedSlot<S>[];
  readonly entries: readonly PinnedEntry<S, T>[];
}

export interface OrderFreeze {
  readonly state: OrderFreezeState;
  readonly frozen: boolean;
  readonly flushEpoch: number;
  readonly flushForUserAction: () => void;
  readonly noteClick: (threadId?: string | null) => void;
  readonly wasRecentlyClicked: (threadId?: string | null) => boolean;
}

export function isFreezePointerType(pointerType: string): boolean {
  return pointerType === "mouse" || pointerType === "pen";
}

function assertNever(value: never): never {
  throw new Error(`Unhandled order freeze event: ${JSON.stringify(value)}`);
}

export function transitionOrderFreeze(
  state: OrderFreezeState,
  event: OrderFreezeEvent,
): OrderFreezeState {
  switch (event.type) {
    case "POINTER_ENTER":
    case "POINTER_MOVE":
      if (state.kind === "frozen" && state.reason === "recent-click") return state;

      return { kind: "frozen", reason: "pointer-inside" };
    case "POINTER_LEAVE":
      if (event.graceActive) return { kind: "frozen", reason: "recent-click" };

      if (state.kind === "live") return state;

      return { kind: "draining" };
    case "CLICK":
      return { kind: "frozen", reason: "recent-click" };
    case "GRACE_EXPIRED":
      if (state.kind !== "frozen" || state.reason !== "recent-click") return state;

      return event.pointerInside
        ? { kind: "frozen", reason: "pointer-inside" }
        : { kind: "draining" };
    case "SETTLE_EXPIRED":
      if (state.kind !== "draining") return state;

      return event.pointerInside ? { kind: "frozen", reason: "pointer-inside" } : { kind: "live" };
    case "FLUSH":
      return event.pointerInside ? { kind: "frozen", reason: "pointer-inside" } : { kind: "live" };
    case "RESET":
      return { kind: "live" };
    default:
      return assertNever(event);
  }
}

export function pinOrderedIds(
  pinned: readonly string[] | null,
  liveIds: readonly string[],
): readonly string[] {
  if (pinned === null) return liveIds;

  const liveSet = new Set(liveIds);
  const seen = new Set<string>();
  const result: string[] = [];

  for (const id of pinned) {
    if (!liveSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }

  for (const id of liveIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }

  return result;
}

export function isShelfSectionKey(section: string): boolean {
  return section === "shelf" || section.endsWith(":shelf");
}

export function hasShelfSectionTransition<S extends string, T>(
  pinned: readonly PinnedSlot<S>[] | null,
  live: readonly T[],
  idOf: (item: T) => string,
  sectionOf: (item: T) => S,
): boolean {
  if (pinned === null) return false;

  const liveSections = new Map<string, S>();

  for (const item of live) {
    const id = idOf(item);

    if (!liveSections.has(id)) liveSections.set(id, sectionOf(item));
  }

  for (const slot of pinned) {
    const nextSection = liveSections.get(slot.id);

    if (nextSection === undefined || nextSection === slot.section) continue;

    if (isShelfSectionKey(slot.section) || isShelfSectionKey(nextSection)) return true;
  }

  return false;
}

export function pinSectionedEntries<S extends string, T>(
  pinned: readonly PinnedSlot<S>[] | null,
  live: readonly T[],
  idOf: (item: T) => string,
  sectionOf: (item: T) => S,
): PinnedSectionedResult<S, T> {
  if (pinned === null || hasShelfSectionTransition(pinned, live, idOf, sectionOf)) {
    const slots: PinnedSlot<S>[] = [];
    const entries: PinnedEntry<S, T>[] = [];

    for (const item of live) {
      const section = sectionOf(item);
      slots.push({ id: idOf(item), section });
      entries.push({ item, section });
    }

    return { slots, entries };
  }

  const liveById = new Map<string, { item: T; section: S }>();

  for (const item of live) {
    const id = idOf(item);

    if (!liveById.has(id)) liveById.set(id, { item, section: sectionOf(item) });
  }

  const seen = new Set<string>();
  const slots: PinnedSlot<S>[] = [];
  const entries: PinnedEntry<S, T>[] = [];

  for (const slot of pinned) {
    const current = liveById.get(slot.id);

    if (current === undefined || seen.has(slot.id)) continue;

    if (current.section !== slot.section) continue;

    seen.add(slot.id);
    slots.push(slot);
    entries.push({ item: current.item, section: slot.section });
  }

  for (const item of live) {
    const id = idOf(item);

    if (seen.has(id)) continue;
    seen.add(id);
    const section = sectionOf(item);
    slots.push({ id, section });
    entries.push({ item, section });
  }

  return { slots, entries };
}

function sameFreezeState(left: OrderFreezeState, right: OrderFreezeState): boolean {
  if (left.kind !== right.kind) return false;

  if (left.kind === "frozen" && right.kind === "frozen") return left.reason === right.reason;

  return true;
}

function clickedThreadId(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;

  const link = target.closest<HTMLElement>("[data-sidebar-thread-id]");

  if (link !== null) return link.dataset.sidebarThreadId ?? null;

  const feedRow = target.closest<HTMLElement>("[data-feed-row]");

  if (feedRow !== null) return feedRow.dataset.feedRow ?? null;

  const inboxRow = target.closest<HTMLElement>("[data-inbox-sidebar-thread]");

  if (inboxRow !== null) return inboxRow.dataset.inboxSidebarThread ?? null;

  return null;
}

function isRowClickTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  return (
    target.closest("a[data-sidebar-thread-id], [data-feed-row], .ct-row, .ct-inbox-sidebar-row") !==
    null
  );
}

export function useOrderFreeze(
  container: RefObject<HTMLElement | null> | HTMLElement | null,
): OrderFreeze {
  const [state, setState] = useState<OrderFreezeState>({ kind: "live" });
  const [flushEpoch, setFlushEpoch] = useState(0);

  const stateRef = useRef<OrderFreezeState>(state);
  const pointerInsideRef = useRef(false);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastClickRef = useRef<{ threadId: string | null; at: number }>({
    threadId: null,
    at: Number.NEGATIVE_INFINITY,
  });

  const clearGrace = useCallback(() => {
    if (graceTimerRef.current !== null) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  const clearSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const applyEvent = useCallback((event: OrderFreezeEvent) => {
    const next = transitionOrderFreeze(stateRef.current, event);

    if (sameFreezeState(stateRef.current, next)) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const scheduleSettle = useCallback(() => {
    clearSettle();
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      applyEvent({ type: "SETTLE_EXPIRED", pointerInside: pointerInsideRef.current });
    }, ORDER_FREEZE_SETTLE_MS);
  }, [applyEvent, clearSettle]);

  const noteClick = useCallback(
    (threadId: string | null = null) => {
      lastClickRef.current = { threadId, at: performance.now() };
      clearSettle();
      clearGrace();
      applyEvent({ type: "CLICK" });
      graceTimerRef.current = setTimeout(() => {
        graceTimerRef.current = null;
        applyEvent({ type: "GRACE_EXPIRED", pointerInside: pointerInsideRef.current });

        if (!pointerInsideRef.current && stateRef.current.kind === "draining") {
          scheduleSettle();
        }
      }, ORDER_FREEZE_CLICK_GRACE_MS);
    },
    [applyEvent, clearGrace, clearSettle, scheduleSettle],
  );

  const flushForUserAction = useCallback(() => {
    clearGrace();
    clearSettle();
    lastClickRef.current = { threadId: null, at: Number.NEGATIVE_INFINITY };
    applyEvent({ type: "FLUSH", pointerInside: pointerInsideRef.current });
    setFlushEpoch((epoch) => epoch + 1);
  }, [applyEvent, clearGrace, clearSettle]);

  const resetFreeze = useCallback(() => {
    pointerInsideRef.current = false;
    clearGrace();
    clearSettle();
    lastClickRef.current = { threadId: null, at: Number.NEGATIVE_INFINITY };
    applyEvent({ type: "RESET" });
  }, [applyEvent, clearGrace, clearSettle]);

  const wasRecentlyClicked = useCallback((threadId: string | null = null): boolean => {
    const last = lastClickRef.current;

    if (performance.now() - last.at > ORDER_FREEZE_CLICK_GRACE_MS) return false;

    return threadId === null || last.threadId === null || last.threadId === threadId;
  }, []);

  useEffect(() => {
    const element = container !== null && "current" in container ? container.current : container;

    // A replacement navigation element cannot finish the previous element's pointer gesture.
    resetFreeze();

    if (element === null) return;

    const doc = element.ownerDocument;
    const win = doc.defaultView ?? window;

    const leavePointer = () => {
      pointerInsideRef.current = false;
      const graceActive = graceTimerRef.current !== null;
      applyEvent({ type: "POINTER_LEAVE", graceActive });

      if (!graceActive && stateRef.current.kind === "draining") {
        scheduleSettle();
      }
    };

    const onPointerEnter = (event: PointerEvent) => {
      if (!isFreezePointerType(event.pointerType)) return;
      pointerInsideRef.current = true;
      clearSettle();
      applyEvent({ type: "POINTER_ENTER" });
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!isFreezePointerType(event.pointerType)) return;

      if (pointerInsideRef.current && stateRef.current.kind === "frozen") return;
      pointerInsideRef.current = true;
      clearSettle();
      applyEvent({ type: "POINTER_MOVE" });
    };

    const onPointerLeave = (event: PointerEvent) => {
      if (!isFreezePointerType(event.pointerType)) return;
      leavePointer();
    };

    const onWindowPointerDown = (event: PointerEvent) => {
      if (
        isFreezePointerType(event.pointerType) &&
        event.target instanceof Node &&
        !element.contains(event.target)
      ) {
        resetFreeze();
      }
    };

    const onWindowPointerMove = (event: PointerEvent) => {
      if (
        pointerInsideRef.current &&
        isFreezePointerType(event.pointerType) &&
        event.target instanceof Node &&
        !element.contains(event.target)
      ) {
        leavePointer();
      }
    };

    const onVisibilityChange = () => {
      if (doc.hidden) resetFreeze();
    };

    const onDocumentMouseLeave = () => {
      if (pointerInsideRef.current || stateRef.current.kind !== "live") {
        leavePointer();
      }
    };

    const onClick = (event: MouseEvent) => {
      if (!isRowClickTarget(event.target)) return;
      noteClick(clickedThreadId(event.target));
    };

    element.addEventListener("pointerenter", onPointerEnter);
    element.addEventListener("pointermove", onPointerMove, { passive: true });
    element.addEventListener("pointerleave", onPointerLeave);
    element.addEventListener("pointercancel", leavePointer);
    element.addEventListener("click", onClick, true);
    win.addEventListener("blur", resetFreeze);
    win.addEventListener("pointerdown", onWindowPointerDown, true);
    win.addEventListener("pointermove", onWindowPointerMove, { capture: true, passive: true });
    doc.addEventListener("visibilitychange", onVisibilityChange);
    doc.documentElement.addEventListener("mouseleave", onDocumentMouseLeave);

    return () => {
      element.removeEventListener("pointerenter", onPointerEnter);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerleave", onPointerLeave);
      element.removeEventListener("pointercancel", leavePointer);
      element.removeEventListener("click", onClick, true);
      win.removeEventListener("blur", resetFreeze);
      win.removeEventListener("pointerdown", onWindowPointerDown, true);
      win.removeEventListener("pointermove", onWindowPointerMove, true);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      doc.documentElement.removeEventListener("mouseleave", onDocumentMouseLeave);
      pointerInsideRef.current = false;
      clearGrace();
      clearSettle();
    };
  }, [container, applyEvent, clearGrace, clearSettle, noteClick, scheduleSettle, resetFreeze]);

  const frozen = state.kind !== "live";

  return useMemo(
    () => ({
      state,
      frozen,
      flushEpoch,
      flushForUserAction,
      noteClick,
      wasRecentlyClicked,
    }),
    [state, frozen, flushEpoch, flushForUserAction, noteClick, wasRecentlyClicked],
  );
}

export function usePinnedSectionedOrder<S extends string, T>(
  freeze: OrderFreeze,
  live: readonly T[],
  idOf: (item: T) => string,
  sectionOf: (item: T) => S,
): readonly PinnedEntry<S, T>[] {
  const { frozen, flushEpoch, flushForUserAction } = freeze;

  const prevRef = useRef<{
    frozen: boolean;
    epoch: number;
    slots: readonly PinnedSlot<S>[] | null;
  }>({ frozen: false, epoch: flushEpoch, slots: null });

  const { result, flushedForShelf } = useMemo<{
    result: PinnedSectionedResult<S, T>;
    flushedForShelf: boolean;
  }>(() => {
    const prev = prevRef.current;

    if (!frozen || prev.epoch !== flushEpoch) {
      return {
        result: pinSectionedEntries(null, live, idOf, sectionOf),
        flushedForShelf: false,
      };
    }

    const shelfTransition = hasShelfSectionTransition(prev.slots, live, idOf, sectionOf);

    return {
      result: pinSectionedEntries(shelfTransition ? null : prev.slots, live, idOf, sectionOf),
      flushedForShelf: shelfTransition,
    };
  }, [frozen, flushEpoch, live, idOf, sectionOf]);

  useLayoutEffect(() => {
    prevRef.current = {
      frozen,
      epoch: flushEpoch,
      slots: result.slots,
    };

    if (flushedForShelf) flushForUserAction();
  }, [frozen, flushEpoch, result.slots, flushedForShelf, flushForUserAction]);

  return result.entries;
}
