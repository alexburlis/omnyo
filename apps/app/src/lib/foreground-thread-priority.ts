const FOREGROUND_OPEN_CAP_MS = 10_000;

const activeTokens = new Map<symbol, ReturnType<typeof setTimeout>>();

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function isForegroundThreadOpenBusy(): boolean {
  return activeTokens.size > 0;
}

export function subscribeForegroundThreadPriority(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function beginForegroundThreadOpen(_threadId: string): () => void {
  const token = Symbol();
  const wasIdle = activeTokens.size === 0;
  let finished = false;

  const finish = (): void => {
    if (finished) return;
    finished = true;
    const timer = activeTokens.get(token);

    if (timer !== undefined) {
      clearTimeout(timer);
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

  activeTokens.set(token, timer);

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
