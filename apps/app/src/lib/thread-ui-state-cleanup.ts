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
