import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { useResponsiveOverlayBehavior } from "@omnyo/shared-ui/responsive-overlay";

interface HoverPopoverHandlers {
  onBlur: () => void;
  onFocus: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

interface UseHoverPopoverOptions {
  openDelayMs?: number;
  closeDelayMs?: number;
  hoverableContent?: boolean;
}

interface UseHoverPopoverResult {
  open: boolean;
  triggerHoverProps: HoverPopoverHandlers;
  contentHoverProps: HoverPopoverHandlers;
  handleOpenChange: (nextOpen: boolean) => void;
}

type HoverPopoverPhase = "closed" | "opening-delay" | "open" | "closing-delay";

interface HoverPopoverMachineState {
  phase: HoverPopoverPhase;
  pointerOverTrigger: boolean;
  pointerOverContent: boolean;
  focusOverTrigger: boolean;
  focusOverContent: boolean;
}

type HoverPresenceFlag =
  | "pointerOverTrigger"
  | "pointerOverContent"
  | "focusOverTrigger"
  | "focusOverContent";

type HoverPopoverAction =
  | {
      type: "set-presence";
      flag: HoverPresenceFlag;
      value: boolean;
      supportsHover: boolean;
      openDelayMs: number;
    }
  | { type: "open-change"; nextOpen: boolean }
  | { type: "timer-expired"; expectedPhase: "opening-delay" | "closing-delay" };

const INITIAL_HOVER_POPOVER_STATE: HoverPopoverMachineState = {
  phase: "closed",
  pointerOverTrigger: false,
  pointerOverContent: false,
  focusOverTrigger: false,
  focusOverContent: false,
};

function resolveHoverPopoverPhase(
  state: HoverPopoverMachineState,
  openDelayMs: number,
): HoverPopoverPhase {
  if (state.focusOverTrigger || state.focusOverContent) {
    return "open";
  }

  if (state.pointerOverTrigger || state.pointerOverContent) {
    if (state.phase === "open" || state.phase === "closing-delay") {
      return "open";
    }

    return openDelayMs <= 0 ? "open" : "opening-delay";
  }

  if (state.phase === "open" || state.phase === "closing-delay") {
    return "closing-delay";
  }

  return "closed";
}

function hoverPopoverReducer(
  state: HoverPopoverMachineState,
  action: HoverPopoverAction,
): HoverPopoverMachineState {
  switch (action.type) {
    case "open-change":
      if (action.nextOpen) {
        if (state.phase === "open") {
          return state;
        }

        return {
          ...state,
          phase: "open",
        };
      }

      if (
        state.phase === "closed" &&
        !state.pointerOverTrigger &&
        !state.pointerOverContent &&
        !state.focusOverTrigger &&
        !state.focusOverContent
      ) {
        return state;
      }

      return INITIAL_HOVER_POPOVER_STATE;

    case "timer-expired":
      if (state.phase !== action.expectedPhase) {
        return state;
      }

      return {
        ...state,
        phase: action.expectedPhase === "opening-delay" ? "open" : "closed",
      };

    case "set-presence": {
      if (state[action.flag] === action.value) {
        return state;
      }

      const nextState: HoverPopoverMachineState = {
        ...state,
        [action.flag]: action.value,
      };

      if (!action.supportsHover) {
        return nextState;
      }

      const nextPhase = resolveHoverPopoverPhase(nextState, action.openDelayMs);

      return {
        ...nextState,
        phase: nextPhase,
      };
    }
  }
}

const DEFAULT_OPEN_DELAY_MS = 0;

const DEFAULT_CLOSE_DELAY_MS = 160;

const noop = () => undefined;

const preventAutoFocus = (event: Event) => {
  event.preventDefault();
};

const EMPTY_HOVER_PROPS: HoverPopoverHandlers = {
  onBlur: noop,
  onFocus: noop,
  onPointerEnter: noop,
  onPointerLeave: noop,
};

const NON_HOVERABLE_CONTENT_PROPS: HoverPopoverHandlers = {
  onBlur: noop,
  onFocus: noop,
  onPointerEnter: noop,
  onPointerLeave: noop,
  onOpenAutoFocus: preventAutoFocus,
  onCloseAutoFocus: preventAutoFocus,
};

export function useHoverPopover({
  openDelayMs = DEFAULT_OPEN_DELAY_MS,
  closeDelayMs = DEFAULT_CLOSE_DELAY_MS,
  hoverableContent = true,
}: UseHoverPopoverOptions = {}): UseHoverPopoverResult {
  const { supportsHover } = useResponsiveOverlayBehavior();

  const [state, dispatch] = useReducer(
    hoverPopoverReducer,
    INITIAL_HOVER_POPOVER_STATE,
  );

  const toggleTimeoutRef = useRef<number | null>(null);

  const clearToggleTimeout = useCallback(() => {
    if (toggleTimeoutRef.current === null) {
      return;
    }

    window.clearTimeout(toggleTimeoutRef.current);
    toggleTimeoutRef.current = null;
  }, []);

  useEffect(() => {
    clearToggleTimeout();

    if (!supportsHover) {
      return;
    }

    if (state.phase === "opening-delay") {
      toggleTimeoutRef.current = window.setTimeout(() => {
        toggleTimeoutRef.current = null;
        dispatch({ type: "timer-expired", expectedPhase: "opening-delay" });
      }, openDelayMs);

      return clearToggleTimeout;
    }

    if (state.phase === "closing-delay") {
      toggleTimeoutRef.current = window.setTimeout(() => {
        toggleTimeoutRef.current = null;
        dispatch({ type: "timer-expired", expectedPhase: "closing-delay" });
      }, closeDelayMs);

      return clearToggleTimeout;
    }
  }, [
    clearToggleTimeout,
    closeDelayMs,
    openDelayMs,
    state.phase,
    supportsHover,
  ]);

  useEffect(() => clearToggleTimeout, [clearToggleTimeout]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      clearToggleTimeout();
      dispatch({ type: "open-change", nextOpen });
    },
    [clearToggleTimeout],
  );

  const setPresence = useCallback(
    (flag: HoverPresenceFlag, value: boolean) => {
      dispatch({
        type: "set-presence",
        flag,
        value,
        supportsHover,
        openDelayMs,
      });
    },
    [openDelayMs, supportsHover],
  );

  const triggerHoverProps = useMemo<HoverPopoverHandlers>(
    () => ({
      ...(!supportsHover
        ? EMPTY_HOVER_PROPS
        : {
            onPointerEnter: () => setPresence("pointerOverTrigger", true),
            onPointerLeave: () => setPresence("pointerOverTrigger", false),
          }),
      onFocus: () => setPresence("focusOverTrigger", true),
      onBlur: () => setPresence("focusOverTrigger", false),
    }),
    [setPresence, supportsHover],
  );

  const contentHoverProps = useMemo<HoverPopoverHandlers>(
    () => ({
      ...(!supportsHover
        ? EMPTY_HOVER_PROPS
        : hoverableContent
          ? {
              onPointerEnter: () => setPresence("pointerOverContent", true),
              onPointerLeave: () => setPresence("pointerOverContent", false),
              onOpenAutoFocus: preventAutoFocus,
              onCloseAutoFocus: preventAutoFocus,
            }
          : NON_HOVERABLE_CONTENT_PROPS),
      onFocus: () => setPresence("focusOverContent", true),
      onBlur: () => setPresence("focusOverContent", false),
    }),
    [hoverableContent, setPresence, supportsHover],
  );

  const open = state.phase === "open" || state.phase === "closing-delay";

  return {
    open,
    triggerHoverProps,
    contentHoverProps,
    handleOpenChange,
  };
}
