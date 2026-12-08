import { useEffect, useRef, useState, type RefObject } from "react";

const SCROLL_EDGE = 0.5;

export interface ScrolledPastMetrics {
  slotTop: number;
  viewTop: number;
  inset: number;
}

export function isScrolledPast(metrics: ScrolledPastMetrics): boolean {
  return metrics.slotTop < metrics.viewTop + metrics.inset - SCROLL_EDGE;
}

function isHiddenOrClosing(element: HTMLElement): boolean {
  return (
    element.closest(
      '[inert], [data-sidebar-mobile-closing="true"], [data-sidebar-state="collapsed"]',
    ) !== null
  );
}

function measure(list: HTMLElement, slotTop: () => number | null): boolean {
  const top = slotTop();

  if (top === null) return false;

  return isScrolledPast({
    slotTop: top,
    viewTop: list.getBoundingClientRect().top,
    inset: Number.parseFloat(list.style.getPropertyValue("--ct-toolbar-height")) || 0,
  });
}

export function useScrolledPast(
  list: RefObject<HTMLElement | null>,
  slotTop: () => number | null,
): boolean {
  const [past, setPast] = useState(false);
  const slotTopRef = useRef(slotTop);
  slotTopRef.current = slotTop;
  const scheduleRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const element = list.current;

    if (element === null) return;
    let frame = 0;

    const apply = () => {
      frame = 0;

      if (isHiddenOrClosing(element)) return;
      setPast(measure(element, slotTopRef.current));
    };

    const schedule = () => {
      if (frame === 0 && !isHiddenOrClosing(element)) frame = requestAnimationFrame(apply);
    };

    scheduleRef.current = schedule;
    schedule();
    const resize = new ResizeObserver(schedule);

    element.addEventListener("scroll", schedule, { passive: true });
    resize.observe(element);

    return () => {
      if (scheduleRef.current === schedule) scheduleRef.current = null;
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", schedule);
      resize.disconnect();
    };
  }, [list]);

  useEffect(() => {
    scheduleRef.current?.();
  }, [slotTop]);

  return past;
}
