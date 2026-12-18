import { useRef, type TouchEvent } from "react";
import { isNativeIosShell } from "@/lib/native-shell/native-shell";

const DISMISS_DISTANCE = 24;

interface Gesture {
  touchId: number;
  x: number;
  y: number;
  editor: HTMLElement;
}

export function useTimelineKeyboardDismiss(readOnly: boolean) {
  const gesture = useRef<Gesture | null>(null);

  function onTouchStartCapture(event: TouchEvent<HTMLDivElement>) {
    gesture.current = null;

    if (readOnly || event.touches.length !== 1 || !isNativeIosShell()) return;
    const editor = event.currentTarget.ownerDocument.activeElement;
    const touch = event.touches[0];

    if (
      touch === undefined ||
      !(editor instanceof HTMLElement) ||
      !editor.matches('textarea, input, [contenteditable="true"]') ||
      editor.closest("[data-promptbox]") === null
    ) {
      return;
    }

    gesture.current = {
      touchId: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      editor,
    };
  }

  function onTouchMoveCapture(event: TouchEvent<HTMLDivElement>) {
    const start = gesture.current;

    if (start === null) return;

    const touches = event.touches;
    const touch = touches?.[0];

    if (touches?.length !== 1 || touch?.identifier !== start.touchId) {
      gesture.current = null;

      return;
    }

    const dx = Math.abs(touch.clientX - start.x);
    const dy = touch.clientY - start.y;

    if (Math.max(dx, Math.abs(dy)) < DISMISS_DISTANCE) return;
    gesture.current = null;

    if (
      dy >= DISMISS_DISTANCE &&
      dy > 1.5 * dx &&
      start.editor.ownerDocument.activeElement === start.editor
    ) {
      start.editor.blur();
    }
  }

  function onTouchEndCapture() {
    gesture.current = null;
  }

  return {
    onTouchStartCapture,
    onTouchMoveCapture,
    onTouchEndCapture,
    onTouchCancelCapture: onTouchEndCapture,
  };
}
