import { useLayoutEffect, useState, type RefObject } from "react";

const STRIP_GAP = 2;

/**
 * How many pinned tools fit beside the apps. The active app keeps its name and
 * the rest keep their full width, so tools fold into the launcher first.
 */
export function visibleRailToolCount({
  stripWidth,
  appsWidth,
  toolWidth,
  totalPinned,
}: {
  stripWidth: number;
  appsWidth: number;
  toolWidth: number;
  totalPinned: number;
}): number {
  const slot = toolWidth + STRIP_GAP;
  const free = stripWidth - appsWidth - slot;

  return Math.min(totalPinned, Math.max(0, Math.floor(free / slot)));
}

function naturalAppsWidth(strip: HTMLElement, tileWidth: number): number {
  let width = 0;

  for (const tile of strip.querySelectorAll<HTMLElement>("[data-rail-space]")) {
    width += Math.max(tile.offsetWidth, tileWidth) + STRIP_GAP;
  }

  return width;
}

export function useRailToolFold({
  stripRef,
  launcherRef,
  appsKey,
  totalPinned,
}: {
  /** The strip that holds both the apps and the tools. */
  stripRef: RefObject<HTMLElement | null>;
  launcherRef: RefObject<HTMLElement | null>;
  /** Changes when the apps shown, or the one that carries its name, change. */
  appsKey: string;
  totalPinned: number;
}): number {
  const [visible, setVisible] = useState(totalPinned);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    const launcher = launcherRef.current;

    if (strip === null || launcher === null) {
      setVisible(totalPinned);

      return;
    }

    const measure = () => {
      if (strip.clientWidth === 0) {
        setVisible(totalPinned);

        return;
      }

      const style = getComputedStyle(strip);

      setVisible(
        visibleRailToolCount({
          stripWidth:
            strip.clientWidth -
            (Number.parseFloat(style.paddingLeft) || 0) -
            (Number.parseFloat(style.paddingRight) || 0),
          appsWidth: naturalAppsWidth(strip, launcher.offsetWidth),
          toolWidth: launcher.offsetWidth,
          totalPinned,
        }),
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);

    for (const tile of strip.querySelectorAll("[data-rail-space]"))
      observer.observe(tile);

    return () => observer.disconnect();
  }, [appsKey, launcherRef, stripRef, totalPinned]);

  return Math.min(visible, totalPinned);
}
