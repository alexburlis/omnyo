const FOREGROUND_OPEN_CAP_MS = 10_000;

interface ActiveForegroundOpen {
  threadId: string;
  timer: ReturnType<typeof setTimeout>;
}

const activeTokens = new Map<symbol, ActiveForegroundOpen>();

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function isForegroundThreadOpenBusy(): boolean {
  return activeTokens.size > 0;
}

export function isForegroundThreadOpenTarget(threadId: string): boolean {
  for (const entry of activeTokens.values()) {
    if (
      entry.threadId === threadId ||
      entry.threadId.endsWith(`/${threadId}`)
    ) {
      return true;
    }
  }

  return false;
}

export function subscribeForegroundThreadPriority(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function beginForegroundThreadOpen(threadId: string): () => void {
  const token = Symbol();
  const wasIdle = activeTokens.size === 0;
  let finished = false;

  const finish = (): void => {
    if (finished) return;
    finished = true;
    const entry = activeTokens.get(token);

    if (entry !== undefined) {
      clearTimeout(entry.timer);
    }

    activeTokens.delete(token);

    if (activeTokens.size === 0) {
      notifyListeners();
    }
  };

  const timer = setTimeout(finish, FOREGROUND_OPEN_CAP_MS);

  if (typeof timer === "object" && "unref" in timer) {
    timer.unref();
  }

  activeTokens.set(token, { threadId, timer });

  if (wasIdle) {
    notifyListeners();
  }

  return finish;
}

export function whenForegroundThreadIdle(): Promise<void> {
  if (activeTokens.size === 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const unsubscribe = subscribeForegroundThreadPriority(() => {
      if (activeTokens.size > 0) return;
      unsubscribe();
      resolve();
    });
  });
}
