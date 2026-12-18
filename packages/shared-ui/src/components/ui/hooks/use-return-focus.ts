import { useCallback, useRef } from "react";

/**
 * Sends focus back to whatever had it before a surface opened. Use it for a
 * dialog that has no trigger of its own, because its library then has nothing
 * to return focus to.
 */
export function useReturnFocus() {
  const captured = useRef<{ element: HTMLElement | null } | null>(null);

  const captureFocus = useCallback(() => {
    if (captured.current !== null) return;
    const active = document.activeElement;

    captured.current = {
      element:
        active instanceof HTMLElement && active !== document.body
          ? active
          : null,
    };
  }, []);

  const returnFocus = useCallback(() => {
    const element = captured.current?.element;
    captured.current = null;

    if (
      element?.isConnected &&
      element.closest('[aria-hidden="true"], [inert]') === null
    ) {
      element.focus({ preventScroll: true });
    }
  }, []);

  return { captureFocus, returnFocus };
}
