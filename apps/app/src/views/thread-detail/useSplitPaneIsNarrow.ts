import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Whether `headerRef` is narrower than `maxWidth`. Holds the breakpoint, not
 * the raw width, so a window or divider resize re-renders the header only when
 * it crosses it.
 */
export function useSplitPaneIsNarrow(
  headerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  maxWidth: number,
): boolean {
  const [isNarrow, setIsNarrow] = useState(false);
  const isNarrowRef = useRef(false);

  useLayoutEffect(() => {
    if (!enabled) {
      if (isNarrowRef.current) {
        isNarrowRef.current = false;
        setIsNarrow(false);
      }

      return;
    }

    const header = headerRef.current;

    if (!header) {
      return;
    }

    const updateWidth = (width: number) => {
      if (Number.isFinite(width) && width > 0) {
        const next = width < maxWidth;

        if (isNarrowRef.current !== next) {
          isNarrowRef.current = next;
          setIsNarrow(next);
        }
      }
    };

    updateWidth(header.getBoundingClientRect().width);

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;

      const width =
        entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect?.width;

      if (typeof width === "number") {
        updateWidth(width);
      }
    });

    observer.observe(header);

    return () => {
      observer.disconnect();
    };
  }, [enabled, headerRef, maxWidth]);

  return enabled && isNarrow;
}
