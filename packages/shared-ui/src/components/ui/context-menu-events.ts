import type { MouseEvent as ReactMouseEvent } from "react";

export function isEditingContextMenuTarget(element: Element): boolean {
  const field = element.closest("input, textarea, select, [contenteditable]");

  return field !== null && field.getAttribute("contenteditable") !== "false";
}

export function ownsContextMenuEvent(
  event: ReactMouseEvent,
  options?: { allowDefaultPrevented?: boolean },
): boolean {
  const { currentTarget, target } = event;

  return (
    (options?.allowDefaultPrevented === true || !event.defaultPrevented) &&
    target instanceof Element &&
    currentTarget.contains(target) &&
    !target.closest("[data-no-context-menu]") &&
    !isEditingContextMenuTarget(target)
  );
}

export function openKeyboardContextMenu(event: {
  key: string;
  shiftKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}) {
  if (
    event.defaultPrevented ||
    !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) ||
    !(event.target instanceof Element) ||
    isEditingContextMenuTarget(event.target)
  )
    return;

  const rect = event.target.getBoundingClientRect();

  const clientX = Math.max(
    0,
    Math.min(window.innerWidth, rect.left + rect.width / 2),
  );

  const clientY = Math.max(0, Math.min(window.innerHeight, rect.bottom));

  const handled = !event.target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX,
      clientY,
    }),
  );

  if (handled) event.preventDefault();
}
