import { getOmnyoDesktopInfo } from "./omnyo-desktop";

export interface ViewportZoomGuardOptions {
  blockCtrlWheel?: boolean;
}

function preventDefaultIfUnhandled(event: Event): void {
  if (!event.defaultPrevented && event.cancelable) {
    event.preventDefault();
  }
}

export function installViewportZoomGuard(
  targetDocument: Document = document,
  options: ViewportZoomGuardOptions = {},
): () => void {
  const blockCtrlWheel =
    options.blockCtrlWheel ?? getOmnyoDesktopInfo() === null;

  targetDocument.addEventListener("gesturestart", preventDefaultIfUnhandled, {
    passive: false,
  });
  targetDocument.addEventListener("gesturechange", preventDefaultIfUnhandled, {
    passive: false,
  });
  targetDocument.addEventListener("gestureend", preventDefaultIfUnhandled, {
    passive: false,
  });

  let touchMoveActive = false;

  const handleTouchMove = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      preventDefaultIfUnhandled(event);
    }
  };

  const setTouchMoveActive = (active: boolean): void => {
    if (active === touchMoveActive) return;
    touchMoveActive = active;

    if (active) {
      targetDocument.addEventListener("touchmove", handleTouchMove, {
        passive: false,
      });
    } else {
      targetDocument.removeEventListener("touchmove", handleTouchMove);
    }
  };

  const handleTouchStart = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      setTouchMoveActive(true);
    }
  };

  const handleTouchEnd = (event: TouchEvent): void => {
    if (event.touches.length < 2) {
      setTouchMoveActive(false);
    }
  };

  const handleWheel = (event: WheelEvent): void => {
    if (event.ctrlKey) {
      preventDefaultIfUnhandled(event);
    }
  };

  targetDocument.addEventListener("touchstart", handleTouchStart, {
    passive: true,
  });
  targetDocument.addEventListener("touchend", handleTouchEnd, {
    passive: true,
  });
  targetDocument.addEventListener("touchcancel", handleTouchEnd, {
    passive: true,
  });

  if (blockCtrlWheel) {
    targetDocument.addEventListener("wheel", handleWheel, { passive: false });
  }

  return () => {
    targetDocument.removeEventListener(
      "gesturestart",
      preventDefaultIfUnhandled,
    );
    targetDocument.removeEventListener(
      "gesturechange",
      preventDefaultIfUnhandled,
    );
    targetDocument.removeEventListener("gestureend", preventDefaultIfUnhandled);
    setTouchMoveActive(false);
    targetDocument.removeEventListener("touchstart", handleTouchStart);
    targetDocument.removeEventListener("touchend", handleTouchEnd);
    targetDocument.removeEventListener("touchcancel", handleTouchEnd);

    if (blockCtrlWheel) {
      targetDocument.removeEventListener("wheel", handleWheel);
    }
  };
}
