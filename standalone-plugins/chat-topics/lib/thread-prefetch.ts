import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent } from "react";

const HOVER_PREFETCH_DELAY_MS = 60;

interface UseThreadPrefetchHandlersArgs {
  threadId: string;
  disabled?: boolean;
  prefetch: (threadId: string) => void;
}

export function useThreadPrefetchHandlers({
  threadId,
  disabled = false,
  prefetch,
}: UseThreadPrefetchHandlersArgs) {
  const timerRef = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current === null) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => () => cancel(), [cancel]);

  useEffect(() => {
    if (disabled) cancel();
  }, [cancel, disabled]);

  const onPointerEnter = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      cancel();

      if (disabled || event.pointerType !== "mouse") return;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        prefetch(threadId);
      }, HOVER_PREFETCH_DELAY_MS);
    },
    [cancel, disabled, prefetch, threadId],
  );

  const onPointerLeave = useCallback(() => {
    cancel();
  }, [cancel]);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      cancel();

      if (disabled || event.button !== 0) return;
      prefetch(threadId);
    },
    [cancel, disabled, prefetch, threadId],
  );

  const onFocus = useCallback(() => {
    cancel();

    if (disabled) return;
    prefetch(threadId);
  }, [cancel, disabled, prefetch, threadId]);

  return { onPointerEnter, onPointerLeave, onPointerDown, onFocus };
}
