import { useCallback, useEffect, useRef, type RefObject } from "react";

export interface InteractionPauseController {
  setPaused(paused: boolean): void;
  subscribe(listener: (paused: boolean) => void): () => void;
  isPaused(): boolean;
}

export function useInteractionPause(): InteractionPauseController {
  const pausedRef = useRef(false);
  const listenersRef = useRef(new Set<(paused: boolean) => void>());

  const setPaused = useCallback((paused: boolean) => {
    if (pausedRef.current === paused) return;
    pausedRef.current = paused;

    for (const listener of listenersRef.current) listener(paused);
  }, []);

  const subscribe = useCallback((listener: (paused: boolean) => void) => {
    listenersRef.current.add(listener);

    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const isPaused = useCallback(() => pausedRef.current, []);

  return useRef<InteractionPauseController>({ setPaused, subscribe, isPaused }).current;
}

export function useRenderReporting({
  root,
  report,
  onError,
  enabled,
  paused = false,
  pauseController,
}: {
  root: RefObject<HTMLElement | null>;
  report(): Promise<void>;
  onError(): void;
  enabled: boolean;
  paused?: boolean;
  pauseController?: InteractionPauseController;
}) {
  const latest = useRef({ report, onError });
  latest.current = { report, onError };
  const schedule = useRef<(() => void) | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const controllerRef = useRef(pauseController);
  controllerRef.current = pauseController;
  const dirtyWhilePausedRef = useRef(false);

  useEffect(() => {
    const element = root.current;

    if (!enabled || element === null) return;
    let timer: number | undefined;
    let idleId: number | undefined;
    let observingChanges = false;

    const isCurrentlyPaused = () =>
      pausedRef.current || (controllerRef.current?.isPaused() ?? false);

    const ignoredCameraMutation = (record: MutationRecord): boolean => {
      if (record.type !== "attributes" || record.attributeName !== "style") return false;
      const node = record.target;

      if (!(node instanceof Element)) return false;

      if (
        node.matches(
          ".cnv-board, .cnv-world, .cnv-grid, .cnv-grid-canvas, .cnv-edges-canvas, .cnv-minimap, .cnv-island-labels, .cnv-island-label, .cnv-project-chat-layer, .cnv-project-chat-card, .cnv-project-attention, [data-project-section-id]",
        )
      )
        return true;

      return node.closest(".cnv-minimap, .cnv-island-labels") !== null;
    };

    const changes = new MutationObserver((records) => {
      if (records.every(ignoredCameraMutation)) return;
      publish();
    });

    const startChangesObserver = () => {
      if (observingChanges) return;
      observingChanges = true;
      changes.observe(element, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "style",
          "data-detail",
          "data-active",
          "data-frame-report",
          "data-source-revision",
        ],
      });
    };

    const stopChangesObserver = () => {
      if (!observingChanges) return;
      observingChanges = false;
      changes.disconnect();
    };

    const cancelPending = () => {
      window.clearTimeout(timer);
      timer = undefined;

      if (idleId !== undefined && typeof window.cancelIdleCallback !== "undefined") {
        window.cancelIdleCallback(idleId);
        idleId = undefined;
      }
    };

    const publish = () => {
      if (isCurrentlyPaused()) {
        cancelPending();
        dirtyWhilePausedRef.current = true;

        return;
      }

      dirtyWhilePausedRef.current = false;
      cancelPending();
      timer = window.setTimeout(() => {
        timer = undefined;

        if (isCurrentlyPaused()) {
          dirtyWhilePausedRef.current = true;

          return;
        }

        const run = () => {
          idleId = undefined;

          if (isCurrentlyPaused()) {
            dirtyWhilePausedRef.current = true;

            return;
          }

          void latest.current.report().catch(() => latest.current.onError());
        };

        if (typeof window.requestIdleCallback !== "undefined") {
          idleId = window.requestIdleCallback(run, { timeout: 400 });
        } else {
          run();
        }
      }, 150);
    };

    schedule.current = publish;

    const handlePauseChange = (nextPaused: boolean) => {
      if (nextPaused) {
        stopChangesObserver();
        cancelPending();
        dirtyWhilePausedRef.current = true;
      } else {
        startChangesObserver();

        if (dirtyWhilePausedRef.current) {
          dirtyWhilePausedRef.current = false;
          publish();
        }
      }
    };

    const unsubscribeController = pauseController?.subscribe(handlePauseChange);

    if (!isCurrentlyPaused()) startChangesObserver();

    const sizes = new ResizeObserver(publish);
    sizes.observe(element);
    element.addEventListener("canvas-frame-report", publish);
    element.addEventListener("load", publish, true);
    publish();

    return () => {
      cancelPending();
      unsubscribeController?.();
      stopChangesObserver();
      sizes.disconnect();
      element.removeEventListener("canvas-frame-report", publish);
      element.removeEventListener("load", publish, true);
      schedule.current = null;
    };
  }, [root, enabled, pauseController]);

  useEffect(() => {
    if (!paused && !(controllerRef.current?.isPaused() ?? false) && dirtyWhilePausedRef.current) {
      dirtyWhilePausedRef.current = false;
      schedule.current?.();
    }
  }, [paused]);

  useEffect(() => schedule.current?.(), [report]);
}
