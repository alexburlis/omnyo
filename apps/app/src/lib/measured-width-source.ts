import { useCallback, useRef, useState, useSyncExternalStore } from "react";

/**
 * A live element width kept outside React state. A ResizeObserver writes it
 * on every frame of a window or pane resize; components read it through
 * `useSyncExternalStore` with a selector, so they re-render only when the
 * value they derive from the width (a breakpoint, a fit count) changes.
 */
export interface MeasuredWidthSource {
  readonly read: () => number | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

interface WritableMeasuredWidthSource extends MeasuredWidthSource {
  /** Stores the width and notifies subscribers; returns whether it changed. */
  readonly write: (width: number | undefined) => boolean;
}

export function createMeasuredWidthSource(): WritableMeasuredWidthSource {
  let width: number | undefined;
  const listeners = new Set<() => void>();

  return {
    read: () => width,
    write: (next) => {
      if (Object.is(next, width)) return false;
      width = next;

      for (const listener of [...listeners]) listener();

      return true;
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Observes the floored content-box inline size of the node passed to
 * `measureRef` (or of `resolveTarget(node)`) into a width source without
 * rendering.
 */
export function useMeasuredWidthSource({
  enabled,
  resolveTarget,
}: {
  enabled: boolean;
  resolveTarget?: (node: HTMLElement) => Element | null;
}): {
  measureRef: (node: HTMLElement | null) => void;
  source: MeasuredWidthSource;
} {
  const [source] = useState(createMeasuredWidthSource);
  const observerRef = useRef<ResizeObserver | null>(null);

  const measureRef = useCallback(
    (node: HTMLElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;

      if (!enabled || node === null || typeof ResizeObserver === "undefined") {
        source.write(undefined);

        return;
      }

      const target = resolveTarget ? resolveTarget(node) : node;

      if (target === null) {
        source.write(undefined);

        return;
      }

      const observer = new ResizeObserver(([entry]) => {
        const inlineSize = entry?.contentBoxSize?.[0]?.inlineSize;

        const rawWidth =
          typeof inlineSize === "number" &&
          Number.isFinite(inlineSize) &&
          inlineSize > 0
            ? inlineSize
            : entry?.contentRect?.width;

        if (
          typeof rawWidth === "number" &&
          Number.isFinite(rawWidth) &&
          rawWidth > 0
        ) {
          const nextWidth = Math.floor(rawWidth);

          if (nextWidth > 0) {
            source.write(nextWidth);
          }
        }
      });

      observer.observe(target);
      observerRef.current = observer;
    },
    [enabled, resolveTarget, source],
  );

  return { measureRef, source };
}

/** Reads the raw width; re-renders on every width change. */
export function useMeasuredWidthValue(
  source: MeasuredWidthSource,
): number | undefined {
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}
