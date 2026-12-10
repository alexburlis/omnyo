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

    const dispatch = (event: ScrollbarEvent) => {
      phase = transitionScrollbar(phase, event);
      rail.dataset.phase = phase.kind;
    };

    const sync = () => {
      frame = 0;
      const top = list.offsetTop + insetRef.current + RAIL_GAP;
      const track = Math.max(0, list.clientHeight - insetRef.current - RAIL_GAP * 2);
      rail.style.top = `${top}px`;
      rail.style.height = `${track}px`;
      const geometry = thumbGeometry(list, track);
      rail.hidden = geometry === null;

      if (geometry === null) return;

      thumb.style.height = `${geometry.size}px`;
      thumb.style.transform = `translateY(${geometry.offset}px)`;
    };

    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(sync);
    };

    syncRef.current = schedule;

    const wake = () => {
      dispatch({ type: "SCROLL" });
      window.clearTimeout(idle);
      idle = window.setTimeout(() => dispatch({ type: "IDLE", hovered }), IDLE_MS);
    };

    const onScroll = () => {
      schedule();
      wake();
    };

    const onRailEnter = () => {
      hovered = true;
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

    for (const child of Array.from(list.children)) resize.observe(child);

    const mutation = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes))
          if (node instanceof Element) resize.observe(node);

        for (const node of Array.from(record.removedNodes))
          if (node instanceof Element) resize.unobserve(node);
      }

      schedule();
    });

    mutation.observe(list, { childList: true });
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
