import { useCallback, useRef, useState } from "react";

export interface UseElementWidthOptions {
  shouldUpdate?: (nextWidth: number, previousWidth: number) => boolean;
}

export function useElementWidth(options?: UseElementWidthOptions) {
  const [width, setWidth] = useState(0);
  const shouldUpdateRef = useRef(options?.shouldUpdate);
  shouldUpdateRef.current = options?.shouldUpdate;

  const ref = useCallback((element: HTMLElement | null) => {
    if (element === null) return;

    const commitWidth = (nextWidth: number) => {
      setWidth((previousWidth) => {
        if (nextWidth === previousWidth) return previousWidth;

        const shouldUpdate = shouldUpdateRef.current;

        if (
          shouldUpdate !== undefined &&
          !shouldUpdate(nextWidth, previousWidth)
        ) {
          return previousWidth;
        }

        return nextWidth;
      });
    };

    commitWidth(element.getBoundingClientRect().width);

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(([entry]) => {
      commitWidth(
        entry?.borderBoxSize?.[0]?.inlineSize ??
          element.getBoundingClientRect().width,
      );
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return { ref, width };
}
