import { useCallback, useEffect, useRef } from "react";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";

const FOLLOW_TIME_CONSTANT_MS = MOTION_DURATION_MS.panel;

const FIRST_FRAME_MS = 1000 / 120;

export function useScrollFollow() {
  const frame = useRef<number | null>(null);

  const cancelFollow = useCallback(() => {
    if (frame.current === null) return;
    window.cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  useEffect(() => cancelFollow, [cancelFollow]);

  const startFollow = useCallback(
    (
      element: HTMLElement,
      readTarget: () => number | null,
      write: (top: number) => void,
    ) => {
      if (frame.current !== null) return;

      // INVARIANT: Keep fractional progress even when the browser rounds a write to the same pixel.
      let position = element.scrollTop;
      let previousTime: number | null = null;

      const step = (time: number) => {
        frame.current = null;
        const target = readTarget();

        if (target === null) return;

        const distance = target - position;

        const elapsed =
          previousTime === null
            ? FIRST_FRAME_MS
            : Math.min(64, time - previousTime);

        position +=
          distance * (1 - Math.exp(-elapsed / FOLLOW_TIME_CONSTANT_MS));

        if (target - position <= 0.5) {
          write(target);

          return;
        }

        previousTime = time;
        write(position);
        frame.current = window.requestAnimationFrame(step);
      };

      frame.current = window.requestAnimationFrame(step);
    },
    [],
  );

  const isFollowing = useCallback(() => frame.current !== null, []);

  return { startFollow, cancelFollow, isFollowing };
}
