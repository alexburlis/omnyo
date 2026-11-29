export interface ConcurrencySemaphore {
  acquire(): Promise<void>;
  release(): void;
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createConcurrencySemaphore(
  limit: number,
): ConcurrencySemaphore {
  let running = 0;
  const waiters: Array<() => void> = [];

  async function acquire(): Promise<void> {
    if (running < limit) {
      running += 1;

      return;
    }

    await new Promise<void>((resolve) => waiters.push(resolve));
  }

  function release(): void {
    const next = waiters.shift();

    if (next === undefined) {
      running -= 1;
    } else {
      next();
    }
  }

  return {
    acquire,
    release,
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();

      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

export interface InFlightRpcGuard<TKey, TResult> {
  has(key: TKey): boolean;
  run(key: TKey, task: () => Promise<TResult>): Promise<TResult>;
}

export function createInFlightRpcGuard<TKey, TResult>(): InFlightRpcGuard<
  TKey,
  TResult
> {
  const inFlight = new Map<TKey, Promise<TResult>>();

  return {
    has(key) {
      return inFlight.has(key);
    },
    run(key, task) {
      const existing = inFlight.get(key);

      if (existing !== undefined) {
        return existing;
      }

      const pending = task().finally(() => {
        if (inFlight.get(key) === pending) {
          inFlight.delete(key);
        }
      });

      inFlight.set(key, pending);

      return pending;
    },
  };
}
