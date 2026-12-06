import { useLayoutEffect, useState, type RefObject } from "react";

const PROJECT_TILES_TO_KEEP = 6;

const TOOL_ROW_HEIGHT = 32;

const PROJECT_BOTTOM_FADE = 44;

export function visibleRailToolCount(
  previous: number,
  total: number,
  freeSpace: number,
): number {
  const visible = Math.min(previous, total);

  if (freeSpace < 0) {
    return Math.max(0, visible - Math.ceil(-freeSpace / TOOL_ROW_HEIGHT));
  }

  if (freeSpace >= TOOL_ROW_HEIGHT) {
    return Math.min(total, visible + Math.floor(freeSpace / TOOL_ROW_HEIGHT));
  }

  return visible;
}

export function useRailToolFold({
  railRef,
  projectListRef,
  projectScrollRef,
  projectCount,
  totalPinned,
}: {
  railRef: RefObject<HTMLElement | null>;
  projectListRef: RefObject<HTMLElement | null>;
  projectScrollRef: RefObject<HTMLElement | null>;
  projectCount: number;
  totalPinned: number;
}): number {
  const [visible, setVisible] = useState<number | null>(null);
  const count = Math.min(visible ?? totalPinned, totalPinned);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const content = projectListRef.current;
    const scroller = projectScrollRef.current;

    if (rail === null || content === null || scroller === null) return;

    const measure = () => {
      if (scroller.clientHeight === 0) return;

      const tiles = scroller.querySelectorAll("[data-rail-scope-target]");

      if (tiles.length === 0) return;

      const lastRequiredTile = tiles.item(
        Math.min(PROJECT_TILES_TO_KEEP, tiles.length) - 1,
      );

      if (lastRequiredTile === null) return;

      const tileBottom = lastRequiredTile.getBoundingClientRect().bottom;
      const viewportTop = scroller.getBoundingClientRect().top;

      const requiredHeight = Math.min(
        scroller.scrollHeight,
        Math.ceil(tileBottom - viewportTop + scroller.scrollTop) +
          PROJECT_BOTTOM_FADE,
      );

      setVisible(
        visibleRailToolCount(
          count,
          totalPinned,
          scroller.clientHeight - requiredHeight,
        ),
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    observer.observe(scroller);
    observer.observe(content);

    return () => observer.disconnect();
  }, [
    count,
    projectCount,
    projectListRef,
    projectScrollRef,
    railRef,
    totalPinned,
  ]);

  return count;
}
