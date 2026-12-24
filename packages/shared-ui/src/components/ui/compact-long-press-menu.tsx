import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Slot } from "@radix-ui/react-slot";
import {
  openKeyboardContextMenu,
  ownsContextMenuEvent,
} from "./context-menu-events.js";
import { DropdownMenu, DropdownMenuContent } from "./dropdown-menu";
import { CompactViewportOverrideProvider } from "./hooks/use-compact-viewport";
import {
  TOUCH_LONG_PRESS_MS,
  beginLongPress,
  isLongPressIntact,
  trackLongPressScrolls,
  type LongPressOrigin,
} from "./long-press-guards";

import { useNativePresentation } from "./native-presentation-context";

const LONG_PRESS_LIFT_CLASS =
  "transition-[scale,box-shadow] duration-(--motion-duration-fast) ease-(--motion-ease-smooth) data-[long-press-lifted]:scale-[1.02] data-[long-press-lifted]:shadow-(--material-shadow-float) motion-reduce:data-[long-press-lifted]:scale-100";

const LONG_PRESS_MOVE_SLOP_PX = 10;

const LONG_PRESS_TARGET_STYLE: CSSProperties = {
  WebkitTouchCallout: "none",
};

const CLAIMED_PRESS_EVENT_KEY = Symbol.for(
  "omnyo.compactLongPressMenu.claimedPressEvent",
);

function isClaimedPressEvent(event: Event): boolean {
  return Reflect.get(event, CLAIMED_PRESS_EVENT_KEY) === true;
}

function claimPressEvent(event: Event) {
  Reflect.set(event, CLAIMED_PRESS_EVENT_KEY, true);
}

interface CompactLongPressMenuProps {
  children: ReactNode;
  disabled?: boolean;
  dragging?: boolean;
  items: ReactNode;
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  presentation?: "responsive" | "sheet";
  shouldOpen?: (event: ReactMouseEvent) => boolean;
  shouldStartPress?: (target: Element) => boolean;
}

function isPressTargetAllowed(
  shouldStartPress: ((target: Element) => boolean) | undefined,
  target: EventTarget,
): boolean {
  return (
    shouldStartPress === undefined ||
    !(target instanceof Element) ||
    shouldStartPress(target)
  );
}

type LongPressInteraction =
  | { kind: "idle" }
  | { kind: "blocked-touch" }
  | { kind: "triggered" }
  | {
      kind: "pressing";
      timerId: number;
      press: LongPressOrigin & { pointerId: number };
    };

export function CompactLongPressMenu({
  children,
  disabled = false,
  dragging = false,
  items,
  label,
  open: controlledOpen,
  onOpenChange,
  presentation = "responsive",
  shouldStartPress,
  shouldOpen,
}: CompactLongPressMenuProps) {
  const { haptic } = useNativePresentation();
  const [uncontrolledOpen, setOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [hasOpened, setHasOpened] = useState(false);

  const interactionRef = useRef<LongPressInteraction>({ kind: "idle" });

  const resetInteraction = useCallback(() => {
    const current = interactionRef.current;

    if (current.kind === "pressing") {
      window.clearTimeout(current.timerId);
    }

    interactionRef.current = { kind: "idle" };
  }, []);

  useEffect(() => {
    trackLongPressScrolls(window);

    return resetInteraction;
  }, [resetInteraction]);

  useEffect(() => {
    if (disabled || dragging) {
      resetInteraction();
    }
  }, [disabled, dragging, resetInteraction]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && dragging) return;
      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [dragging, onOpenChange],
  );

  useEffect(() => {
    if (!dragging) return;
    resetInteraction();

    if (open) handleOpenChange(false);
  }, [dragging, handleOpenChange, open, resetInteraction]);

  const openMenu = useCallback(() => {
    setHasOpened(true);
    handleOpenChange(true);
  }, [handleOpenChange]);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      resetInteraction();

      if (disabled || dragging) {
        return;
      }

      if (event.pointerType !== "touch" && event.pointerType !== "pen") {
        return;
      }

      if (!event.isPrimary) {
        return;
      }

      if (isClaimedPressEvent(event.nativeEvent)) {
        return;
      }

      if (
        !ownsContextMenuEvent(event, { allowDefaultPrevented: true }) ||
        (shouldOpen && !shouldOpen(event)) ||
        !isPressTargetAllowed(shouldStartPress, event.target)
      ) {
        return;
      }

      claimPressEvent(event.nativeEvent);

      const origin = beginLongPress(
        event.currentTarget,
        event.clientX,
        event.clientY,
      );

      if (origin === null) {
        interactionRef.current = { kind: "blocked-touch" };

        return;
      }

      const press = { ...origin, pointerId: event.pointerId };

      const timerId = window.setTimeout(() => {
        const current = interactionRef.current;

        if (current.kind !== "pressing") {
          return;
        }

        if (!isLongPressIntact(current.press)) {
          interactionRef.current = { kind: "blocked-touch" };

          return;
        }

        interactionRef.current = { kind: "triggered" };
        haptic("impact-medium");
        openMenu();
      }, TOUCH_LONG_PRESS_MS);

      interactionRef.current = { kind: "pressing", timerId, press };
    },
    [
      disabled,
      dragging,
      haptic,
      openMenu,
      resetInteraction,
      shouldOpen,
      shouldStartPress,
    ],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = interactionRef.current;

      if (
        current.kind !== "pressing" ||
        current.press.pointerId !== event.pointerId
      ) {
        return;
      }

      if (
        Math.abs(event.clientX - current.press.x) > LONG_PRESS_MOVE_SLOP_PX ||
        Math.abs(event.clientY - current.press.y) > LONG_PRESS_MOVE_SLOP_PX
      ) {
        resetInteraction();
      }
    },
    [resetInteraction],
  );

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = interactionRef.current;

      if (
        current.kind === "blocked-touch" ||
        (current.kind === "pressing" &&
          current.press.pointerId === event.pointerId)
      ) {
        resetInteraction();
      }
    },
    [resetInteraction],
  );

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (dragging) {
        event.preventDefault();

        return;
      }

      if (
        disabled ||
        !ownsContextMenuEvent(event) ||
        (shouldOpen && !shouldOpen(event)) ||
        !isPressTargetAllowed(shouldStartPress, event.target)
      ) {
        return;
      }

      event.preventDefault();
      const current = interactionRef.current;

      if (
        current.kind === "blocked-touch" ||
        (current.kind === "pressing" && !isLongPressIntact(current.press))
      ) {
        resetInteraction();

        return;
      }

      if (current.kind === "pressing") {
        window.clearTimeout(current.timerId);
        interactionRef.current = { kind: "triggered" };
        haptic("impact-medium");
      } else if (current.kind !== "triggered") {
        resetInteraction();
      }

      openMenu();
    },
    [
      disabled,
      dragging,
      haptic,
      openMenu,
      resetInteraction,
      shouldOpen,
      shouldStartPress,
    ],
  );

  const handleClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLElement> | MouseEvent) => {
      if (interactionRef.current.kind !== "triggered") {
        return;
      }

      interactionRef.current = { kind: "idle" };
      event.preventDefault();
      event.stopPropagation();
    },
    [],
  );

  const clearSuppressedClick = useCallback(() => {
    if (interactionRef.current.kind === "triggered") {
      interactionRef.current = { kind: "idle" };
    }
  }, []);

  useEffect(() => {
    if (!open) return;

    document.addEventListener("click", handleClickCapture, true);
    document.addEventListener("pointerdown", clearSuppressedClick, true);
    document.addEventListener("keydown", clearSuppressedClick, true);

    return () => {
      document.removeEventListener("click", handleClickCapture, true);
      document.removeEventListener("pointerdown", clearSuppressedClick, true);
      document.removeEventListener("keydown", clearSuppressedClick, true);
    };
  }, [clearSuppressedClick, handleClickCapture, open]);

  const menu = (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuContent
        mobileTitle={label}
        aria-label={label}
        onPointerDownCapture={clearSuppressedClick}
        onClickCapture={handleClickCapture}
        onKeyDownCapture={clearSuppressedClick}
      >
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <Slot
        className={LONG_PRESS_LIFT_CLASS}
        data-long-press-lifted={open ? "" : undefined}
        style={disabled ? undefined : LONG_PRESS_TARGET_STYLE}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onContextMenu={handleContextMenu}
        onKeyDown={disabled || dragging ? undefined : openKeyboardContextMenu}
        onClickCapture={handleClickCapture}
        onKeyDownCapture={clearSuppressedClick}
      >
        {children}
      </Slot>
      {!hasOpened && !open ? null : presentation === "sheet" ? (
        <CompactViewportOverrideProvider isCompactViewport>
          {menu}
        </CompactViewportOverrideProvider>
      ) : (
        menu
      )}
    </>
  );
}
