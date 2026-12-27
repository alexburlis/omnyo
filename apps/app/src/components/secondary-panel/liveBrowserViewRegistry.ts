const liveBrowserViews = new Set<HTMLElement>();

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function registerLiveBrowserView(element: HTMLElement): () => void {
  liveBrowserViews.add(element);
  notify();

  return () => {
    if (liveBrowserViews.delete(element)) {
      notify();
    }
  };
}

export function getLiveBrowserViewElements(): HTMLElement[] {
  return [...liveBrowserViews];
}

export function getLiveBrowserViewRects(): DOMRect[] {
  const rects: DOMRect[] = [];

  for (const element of liveBrowserViews) {
    if (!element.isConnected) continue;
    const rect = element.getBoundingClientRect();

    if (rect.width > 0 && rect.height > 0) {
      rects.push(rect);
    }
  }

  return rects;
}

export function subscribeLiveBrowserViews(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function notifyLiveBrowserViewBoundsChanged(): void {
  if (liveBrowserViews.size > 0) {
    notify();
  }
}
