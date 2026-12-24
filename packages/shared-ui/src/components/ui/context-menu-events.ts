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

  const handled = !event.target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: rect.left + rect.width / 2,
      clientY: rect.bottom,
    }),
  );

  if (handled) event.preventDefault();
}
