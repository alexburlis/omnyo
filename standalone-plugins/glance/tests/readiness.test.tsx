import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTidyReadiness,
  READINESS_ENDED_EVENT,
  READINESS_EVENT,
} from "../components/readiness";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Tidy readiness state machine", () => {
  it("drops queued resyncs, bumps generation, and notifies listeners on stop", async () => {
    const target = new EventTarget();
    const first = deferred<{ threadIds: string[]; revision: number }>();
    const load = vi.fn(() => first.promise);
    const store = createTidyReadiness(target, load);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    try {
      const startPromise = store.start();
      await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(1);

      await store.resync();
      expect(load).toHaveBeenCalledTimes(1);

      const notificationsBeforeStop = listener.mock.calls.length;
      store.stop();
      expect(listener.mock.calls.length).toBeGreaterThan(notificationsBeforeStop);
      expect(store.getSnapshot()).toEqual({
        status: "loading",
        ids: new Set(),
        revision: -1,
      });

      first.resolve({ threadIds: ["thr_1"], revision: 5 });
      await startPromise;
      await Promise.resolve();

      expect(load).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot()).toEqual({
        status: "loading",
        ids: new Set(),
        revision: -1,
      });
    } finally {
      unsubscribe();
    }
  });

  it("ignores stale RPC results after READINESS_ENDED_EVENT and still allows subsequent resync", async () => {
    const target = new EventTarget();
    const first = deferred<{ threadIds: string[]; revision: number }>();
    const second = deferred<{ threadIds: string[]; revision: number }>();
    let calls = 0;

    const load = vi.fn(() => {
      calls += 1;

      return calls === 1 ? first.promise : second.promise;
    });

    const store = createTidyReadiness(target, load);

    const startPromise = store.start();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);

    target.dispatchEvent(new Event(READINESS_ENDED_EVENT));
    expect(store.getSnapshot().status).toBe("unavailable");

    first.resolve({ threadIds: ["thr_1"], revision: 5 });
    await startPromise;
    await Promise.resolve();

    expect(store.getSnapshot().status).toBe("unavailable");
    expect(store.getSnapshot().ids.size).toBe(0);

    const resyncPromise = store.resync();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
    second.resolve({ threadIds: ["thr_2"], revision: 6 });
    await resyncPromise;

    expect(store.getSnapshot()).toEqual({
      status: "loaded",
      ids: new Set(["thr_2"]),
      revision: 6,
    });
    store.stop();
  });

  it("ignores window readiness events after stop", () => {
    const target = new EventTarget();
    const load = vi.fn(async () => ({ threadIds: ["thr_1"], revision: 1 }));
    const store = createTidyReadiness(target, load);

    void store.start();
    store.stop();
    target.dispatchEvent(
      new CustomEvent(READINESS_EVENT, { detail: { threadIds: ["thr_1"], revision: 9 } }),
    );
    expect(store.getSnapshot()).toEqual({
      status: "loading",
      ids: new Set(),
      revision: -1,
    });
  });
});
