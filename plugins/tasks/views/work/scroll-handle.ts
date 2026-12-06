import { useLayoutEffect, type RefObject } from "react";

/**
 * Hands a view's scroll handle to its owner and keeps it there.
 *
 * An imperative handle is detached while its view updates, before the owner's
 * own cleanup runs in that commit. The owner saves the position of the history
 * entry it is leaving in such a cleanup, so it would find no handle and save a
 * position from before the reader last scrolled. This handle is replaced, never
 * detached, so the owner always reads the position as the reader left it.
 */
export function useAttachedHandle<Handle>(
  ref: RefObject<Handle | null> | undefined,
  handle: Handle,
): void {
  useLayoutEffect(() => {
    if (ref) ref.current = handle;
  });
}
