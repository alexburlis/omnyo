import { useLayoutEffect, useState, type RefObject } from "react";

const STRIP_GAP = 2;

/**
 * Reserve a fixed slot per app and one for the launcher. Pinned tools fold
 * into the launcher before the apps have to shrink.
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

export function useRailToolFold({
  stripRef,
  launcherRef,
  appCount,
  totalPinned,
}: {
  /** The strip that holds both the apps and the tools. */
  stripRef: RefObject<HTMLElement | null>;
  launcherRef: RefObject<HTMLElement | null>;
  appCount: number;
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
      const toolWidth = launcher.offsetWidth;

      if (toolWidth === 0) return;

      setVisible(
        visibleRailToolCount({
          stripWidth:
            strip.clientWidth -
            (Number.parseFloat(style.paddingLeft) || 0) -
            (Number.parseFloat(style.paddingRight) || 0),
          appsWidth: appCount * (toolWidth + STRIP_GAP),
          toolWidth,
          totalPinned,
        }),
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    observer.observe(launcher);

    return () => observer.disconnect();
  }, [appCount, launcherRef, stripRef, totalPinned]);

  return Math.min(visible, totalPinned);
}
