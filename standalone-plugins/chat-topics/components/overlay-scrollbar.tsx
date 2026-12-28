import { useEffect, useRef, type RefObject } from "react";
import {
  dragScrollTop,
  thumbGeometry,
  transitionScrollbar,
  type ScrollbarEvent,
  type ScrollbarPhase,
} from "../lib/overlay-scrollbar.ts";

const IDLE_MS = 900;

const RAIL_GAP = 4;

const PAGE = 0.9;

export function OverlayScrollbar({
  target,
  topInset,
}: {
  target: RefObject<HTMLElement | null>;
  topInset: number;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const insetRef = useRef(topInset);
  const syncRef = useRef<() => void>(() => {});

  useEffect(() => {
    insetRef.current = topInset;
    syncRef.current();
  }, [topInset]);

  useEffect(() => {
    const list = target.current;
    const rail = railRef.current;
    const thumb = thumbRef.current;

    if (list === null || rail === null || thumb === null) return;

    let phase: ScrollbarPhase = { kind: "hidden" };
    let hovered = false;
    let idle = 0;
    let frame = 0;
    let needsSync = true;
    let lastTop = -1;
    let lastTrack = -1;
    let lastHidden: boolean | null = null;
    let lastThumbSize = -1;
    let lastThumbOffset = -1;

    const dispatch = (event: ScrollbarEvent) => {
      phase = transitionScrollbar(phase, event);
      rail.dataset.phase = phase.kind;
    };

    const sync = () => {
      frame = 0;
      needsSync = false;
      const top = list.offsetTop + insetRef.current + RAIL_GAP;
      const track = Math.max(0, list.clientHeight - insetRef.current - RAIL_GAP * 2);

      if (top !== lastTop) {
        lastTop = top;
        rail.style.top = `${top}px`;
      }

      if (track !== lastTrack) {
        lastTrack = track;
        rail.style.height = `${track}px`;
      }

      const geometry = thumbGeometry(list, track);
      const nextHidden = geometry === null;

      if (nextHidden !== lastHidden) {
        lastHidden = nextHidden;
        rail.hidden = nextHidden;
      }

      if (geometry === null) return;

      if (geometry.size !== lastThumbSize) {
        lastThumbSize = geometry.size;
        thumb.style.height = `${geometry.size}px`;
      }

      if (geometry.offset !== lastThumbOffset) {
        lastThumbOffset = geometry.offset;
        thumb.style.transform = `translateY(${geometry.offset}px)`;
      }
    };

    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(sync);
    };

    const scheduleIfActive = () => {
      if (phase.kind === "hidden" && !hovered) {
        needsSync = true;

        return;
      }

      schedule();
    };

    syncRef.current = schedule;

    const wake = () => {
      dispatch({ type: "SCROLL" });

      if (needsSync) schedule();
      window.clearTimeout(idle);
      idle = window.setTimeout(() => dispatch({ type: "IDLE", hovered }), IDLE_MS);
    };

    const onScroll = () => {
      schedule();
      wake();
    };

    const onRailEnter = () => {
      hovered = true;

      if (needsSync) schedule();
      wake();
    };

    const onRailLeave = () => {
      hovered = false;
      wake();
    };

    const onRailDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();

      if (event.target === thumb) {
        thumb.setPointerCapture(event.pointerId);
        dispatch({
          type: "DRAG_START",
          pointerId: event.pointerId,
          startY: event.clientY,
          startScrollTop: list.scrollTop,
        });

        return;
      }

      const bounds = thumb.getBoundingClientRect();
      const direction = event.clientY < bounds.top ? -1 : 1;
      list.scrollBy({ top: direction * list.clientHeight * PAGE, behavior: "smooth" });
    };

    const onThumbMove = (event: PointerEvent) => {
      if (phase.kind !== "dragging" || phase.pointerId !== event.pointerId) return;
      list.scrollTop = dragScrollTop(
        phase.startScrollTop,
        event.clientY - phase.startY,
        list,
        rail.clientHeight,
        thumb.offsetHeight,
      );
    };

    const onThumbUp = (event: PointerEvent) => {
      dispatch({ type: "DRAG_END", pointerId: event.pointerId });
      wake();
    };

    const resize = new ResizeObserver(schedule);
    resize.observe(list);
    const mutation = new MutationObserver(scheduleIfActive);

    mutation.observe(list, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    list.addEventListener("scroll", onScroll, { passive: true });
    rail.addEventListener("pointerenter", onRailEnter);
    rail.addEventListener("pointerleave", onRailLeave);
    rail.addEventListener("pointerdown", onRailDown);
    thumb.addEventListener("pointermove", onThumbMove);
    thumb.addEventListener("pointerup", onThumbUp);
    thumb.addEventListener("pointercancel", onThumbUp);
    sync();

    return () => {
      syncRef.current = () => {};

      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
      resize.disconnect();
      mutation.disconnect();
      list.removeEventListener("scroll", onScroll);
      rail.removeEventListener("pointerenter", onRailEnter);
      rail.removeEventListener("pointerleave", onRailLeave);
      rail.removeEventListener("pointerdown", onRailDown);
      thumb.removeEventListener("pointermove", onThumbMove);
      thumb.removeEventListener("pointerup", onThumbUp);
      thumb.removeEventListener("pointercancel", onThumbUp);
    };
  }, [target]);

  return (
    <div ref={railRef} className="ct-scrollbar" data-phase="hidden" aria-hidden hidden>
      <div ref={thumbRef} className="ct-scrollbar-thumb" />
    </div>
  );
}
