import { useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { FocusEvent, ReactNode } from "react";
import { transitionHint } from "../lib/ui-machines.ts";

const OPEN_DELAY_MS = 350;

const EDGE = 8;

const GAP = 6;

export interface HintTrigger {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onPointerDown: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

export interface Hint<T extends HTMLElement> {
  ref: (element: T | null) => void;
  trigger: HintTrigger;
  hint: ReactNode;
}

export function useHint<T extends HTMLElement>(text: string): Hint<T> {
  const [state, dispatch] = useReducer(transitionHint, "closed");
  const open = state === "open";
  const anchor = useRef<T | null>(null);
  const bubble = useRef<HTMLSpanElement>(null);

  const hide = useCallback(() => dispatch({ type: "HIDE" }), []);

  useEffect(() => {
    if (state !== "pending") return;
    const timer = setTimeout(() => dispatch({ type: "TIMER_FIRED" }), OPEN_DELAY_MS);

    return () => clearTimeout(timer);
  }, [state]);

  useEffect(() => {
    if (!open) return;

    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };

    window.addEventListener("keydown", close, true);
    window.addEventListener("scroll", hide, true);

    return () => {
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    const element = bubble.current;
    const target = anchor.current;

    if (element === null || target === null || !open) return;

    if (!element.matches(":popover-open")) element.showPopover();
    const rect = target.getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const above = rect.top - GAP - height;
    const top = above >= EDGE ? above : rect.bottom + GAP;

    const left = Math.min(
      Math.max(EDGE, rect.left + rect.width / 2 - width / 2),
      window.innerWidth - width - EDGE,
    );

    element.style.top = `${top}px`;
    element.style.left = `${left}px`;
    element.dataset.side = above >= EDGE ? "top" : "bottom";

    return () => {
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [open, text]);

  const ref = useCallback((element: T | null) => {
    anchor.current = element;
  }, []);

  return {
    ref,
    trigger: {
      onPointerEnter: () => dispatch({ type: "POINTER_ENTER" }),
      onPointerLeave: hide,
      onPointerDown: hide,
      onFocus: (event) =>
        dispatch({ type: "FOCUS", focusVisible: event.currentTarget.matches(":focus-visible") }),
      onBlur: hide,
    },
    hint: open ? (
      <span ref={bubble} popover="manual" className="ct-tip" aria-hidden>
        {text}
      </span>
    ) : null,
  };
}
