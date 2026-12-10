import { useLayoutEffect, useState, type RefObject } from "react";

const TOOL_ROW_HEIGHT = 32;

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
  trayRef,
  footerRef,
  totalPinned,
}: {
  railRef: RefObject<HTMLElement | null>;
  trayRef: RefObject<HTMLElement | null>;
  footerRef: RefObject<HTMLElement | null>;
  totalPinned: number;
}): number {
  const [visible, setVisible] = useState<number | null>(null);
  const count = Math.min(visible ?? totalPinned, totalPinned);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const tray = trayRef.current;
    const footer = footerRef.current;

    if (rail === null || tray === null) return;

    const measure = () => {
      if (rail.clientHeight === 0) return;

      const overflow = rail.clientHeight - rail.scrollHeight;

      const gapSpace =
        footer !== null
          ? Math.floor(
              footer.getBoundingClientRect().top -
                tray.getBoundingClientRect().bottom,
            )
          : overflow;

      const freeSpace = overflow < 0 ? overflow : gapSpace;

      setVisible(visibleRailToolCount(count, totalPinned, freeSpace));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    observer.observe(tray);

    if (footer !== null) observer.observe(footer);

    return () => observer.disconnect();
  }, [count, footerRef, railRef, totalPinned, trayRef]);

  return count;
}
