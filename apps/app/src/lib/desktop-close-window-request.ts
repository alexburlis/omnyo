import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

type CloseWindowRequestListener = () => boolean;

interface CloseWindowRequestOptions {
  fallback?: boolean;
}

const primaryListeners = new Set<CloseWindowRequestListener>();

const fallbackListeners = new Set<CloseWindowRequestListener>();

let detachFromDesktop: (() => void) | null = null;

function handleCloseWindowRequest(): boolean {
  let handled = false;

  for (const listener of [...primaryListeners]) {
    handled = listener() || handled;
  }

  if (handled) return true;

  for (const listener of [...fallbackListeners]) {
    if (listener()) return true;
  }

  return false;
}

export function onDesktopCloseWindowRequest(
  listener: CloseWindowRequestListener,
  { fallback = false }: CloseWindowRequestOptions = {},
): () => void {
  const desktop = getOmnyoDesktopInfo();

  if (desktop?.onCloseWindowRequest === undefined) return () => {};

  const listeners = fallback ? fallbackListeners : primaryListeners;
  listeners.add(listener);
  detachFromDesktop ??= desktop.onCloseWindowRequest(handleCloseWindowRequest);

  return () => {
    listeners.delete(listener);

    if (primaryListeners.size === 0 && fallbackListeners.size === 0) {
      detachFromDesktop?.();
      detachFromDesktop = null;
    }
  };
}
