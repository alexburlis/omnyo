import {
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ComponentProps,
  type ReactNode,
} from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MODAL_CONTENT_MOTION,
  MODAL_OVERLAY_MOTION,
  MOTION_DURATION_MS,
  TRANSITION_FALLBACK_SLACK_MS,
} from "@omnyo/shared-ui/motion";

interface BlockingOverlayProps extends Omit<
  ComponentProps<"div">,
  "children" | "role" | "tabIndex"
> {
  open: boolean;
  children: ReactNode;
}

function isAnimating(element: HTMLElement): boolean {
  const name = getComputedStyle(element).animationName;

  return name !== "" && name !== "none";
}

const BLOCKING_OVERLAY_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusableDescendants(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      BLOCKING_OVERLAY_FOCUSABLE_SELECTOR,
    ),
  ).filter(
    (element) =>
      element.closest('[aria-hidden="true"], [inert], [hidden]') === null &&
      !element.hasAttribute("hidden"),
  );
}

export function BlockingOverlay({
  open,
  children,
  className,
  onKeyDown,
  ...props
}: BlockingOverlayProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [present, setPresent] = useState(open);
  const [lastOpenChildren, setLastOpenChildren] = useState(children);
  const state = open ? "open" : "closed";

  if (open && !present) setPresent(true);

  if (open && lastOpenChildren !== children) setLastOpenChildren(children);

  useEffect(() => {
    if (open && present) {
      if (!wasOpenRef.current) {
        previousFocusRef.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      }

      wasOpenRef.current = true;
      layerRef.current?.focus({ preventScroll: true });

      return;
    }

    if (wasOpenRef.current && !open) {
      wasOpenRef.current = false;
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;

      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
    }
  }, [open, present]);

  useEffect(
    () => () => {
      if (wasOpenRef.current && previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true });
        previousFocusRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (open || !present) return;
    const layer = layerRef.current;

    if (layer === null || !isAnimating(layer)) {
      setPresent(false);

      return;
    }

    const timer = window.setTimeout(
      () => setPresent(false),
      MOTION_DURATION_MS.fast + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timer);
  }, [open, present]);

  if (!present) return null;

  const handleAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (!open && event.target === event.currentTarget) setPresent(false);
  };

  return (
    <div
      ref={layerRef}
      data-omnyo-portaled-overlay=""
      role="dialog"
      aria-modal="true"
      aria-hidden={!open || undefined}
      inert={!open}
      tabIndex={-1}
      data-state={state}
      onAnimationEnd={handleAnimationEnd}
      onKeyDown={(event) => {
        onKeyDown?.(event);

        if (event.defaultPrevented || event.key !== "Tab" || !open) return;
        const layer = layerRef.current;

        if (layer === null) return;
        const focusable = getFocusableDescendants(layer);

        if (focusable.length === 0) {
          event.preventDefault();
          layer.focus({ preventScroll: true });

          return;
        }

        const activeElement = document.activeElement as HTMLElement | null;

        const currentIndex =
          activeElement === null ? -1 : focusable.indexOf(activeElement);

        const nextIndex = event.shiftKey
          ? currentIndex <= 0
            ? focusable.length - 1
            : currentIndex - 1
          : currentIndex === -1 || currentIndex >= focusable.length - 1
            ? 0
            : currentIndex + 1;

        event.preventDefault();
        focusable[nextIndex]?.focus({ preventScroll: true });
      }}
      className={cn(
        "fixed inset-0 z-60 flex items-center justify-center overflow-y-auto bg-surface-scrim pt-[calc(1rem+env(safe-area-inset-top))] pr-[calc(1rem+env(safe-area-inset-right))] pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] outline-none",
        MODAL_OVERLAY_MOTION,
        !open && "pointer-events-none",
        className,
      )}
      {...props}
    >
      <div
        data-state={state}
        className={cn("w-full max-w-md", MODAL_CONTENT_MOTION)}
      >
        {open ? children : lastOpenChildren}
      </div>
    </div>
  );
}
