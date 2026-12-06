import { useEffect, useRef, type RefObject } from "react";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

export function hasOpenOverlay(): boolean {
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
    ) !== null
  );
}

export function hasModifier(event: {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}

interface ShortcutEvent {
  defaultPrevented: boolean;
  repeat: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}

/** A bare-key shortcut may run: no modifier, no repeat, not typing, no overlay. */
export function bareShortcutAllowed(event: ShortcutEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !hasModifier(event) &&
    !isEditableTarget(event.target) &&
    !hasOpenOverlay()
  );
}

/** Portalled, short-lived surfaces: dialogs, popovers, menus, listboxes and toasts. */
const TRANSIENT_SURFACE =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-sonner-toaster]';

/**
 * Whether the person's last pointer-down or focus landed inside `rootRef`.
 * `initial` decides the value at mount, before any interaction is seen.
 * Events inside transient surfaces keep the previous value: an overlay that
 * Work opened can hand focus back to the page body without a focus event.
 */
export function useInteractionInside(
  rootRef: RefObject<HTMLElement | null>,
  initial: (root: HTMLElement) => boolean,
): RefObject<boolean> {
  const inside = useRef(false);
  const initialRef = useRef(initial);

  useEffect(() => {
    const root = rootRef.current;

    inside.current = root !== null && initialRef.current(root);

    const track = (event: Event) => {
      const current = rootRef.current;

      if (
        event.target instanceof Element &&
        event.target.closest(TRANSIENT_SURFACE) !== null &&
        !(current?.contains(event.target) ?? false)
      )
        return;

      inside.current =
        current !== null &&
        event.target instanceof Node &&
        current.contains(event.target);
    };

    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", track, true);

    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", track, true);
    };
  }, [rootRef]);

  return inside;
}
