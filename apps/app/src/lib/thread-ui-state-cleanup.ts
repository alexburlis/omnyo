const threadUiStateCleanupListeners = new Set<(threadId: string) => void>();

export function registerThreadUiStateCleanup(
  listener: (threadId: string) => void,
): () => void {
  threadUiStateCleanupListeners.add(listener);

  return () => {
    threadUiStateCleanupListeners.delete(listener);
  };
}

export function clearThreadUiState(threadId: string): void {
  for (const listener of threadUiStateCleanupListeners) {
    listener(threadId);
  }
}

export function registerBoundedAtomFamily<Param>(
  family: { remove(param: Param): void },
  maxSize: number,
): (param: Param) => void {
  const recentOrder: Param[] = [];

  return (param: Param) => {
    const existing = recentOrder.indexOf(param);

    if (existing >= 0) recentOrder.splice(existing, 1);
    recentOrder.push(param);

    while (recentOrder.length > maxSize) {
      const oldest = recentOrder.shift();

      if (oldest === undefined || oldest === param) break;
      family.remove(oldest);
    }
  };
}
