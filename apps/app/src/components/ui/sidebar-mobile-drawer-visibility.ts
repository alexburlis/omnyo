let compactSidebarDrawerShowing = false;

let compactSidebarDragging = false;

let compactSidebarClosePaintPending = false;

let compactSidebarClosePaintFrameId: number | null = null;

const listeners = new Set<() => void>();

export function isCompactSidebarDrawerShowing(): boolean {
  return compactSidebarDrawerShowing;
}

export function isCompactSidebarDragging(): boolean {
  return compactSidebarDragging;
}

export function setCompactSidebarDragging(dragging: boolean): void {
  compactSidebarDragging = dragging;
}

export function isCompactSidebarClosePaintPending(): boolean {
  return compactSidebarClosePaintPending;
}

export function clearCompactSidebarClosePaintPending(): void {
  compactSidebarClosePaintPending = false;

  if (
    compactSidebarClosePaintFrameId !== null &&
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
  ) {
    window.cancelAnimationFrame(compactSidebarClosePaintFrameId);
  }

  compactSidebarClosePaintFrameId = null;
}

/**
 * Marks the current animation frame as owning Frame 1 of a programmatic
 * compact drawer close so downstream route transitions yield one paint
 * cycle before mounting the destination view.
 */
export function markCompactSidebarClosePaintPending(): void {
  clearCompactSidebarClosePaintPending();

  if (
    typeof window === "undefined" ||
    typeof window.requestAnimationFrame !== "function"
  ) {
    return;
  }

  compactSidebarClosePaintPending = true;
  compactSidebarClosePaintFrameId = window.requestAnimationFrame(() => {
    compactSidebarClosePaintFrameId = null;
    compactSidebarClosePaintPending = false;
  });
}

export function setCompactSidebarDrawerShowing(showing: boolean): void {
  if (compactSidebarDrawerShowing === showing) {
    return;
  }

  compactSidebarDrawerShowing = showing;

  for (const listener of listeners) {
    listener();
  }
}

export function subscribeCompactSidebarDrawerShowing(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}
