import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryStore } from "../../src/ui/data/query.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("QueryStore memory bounds", () => {
  it("drops closures on last unsubscribe and deletes the entry after 60s", async () => {
    vi.useFakeTimers();
    const store = new QueryStore();
    const fetcher = vi.fn(async () => ({ ok: true }));
    const listener = vi.fn();

    const unsubscribe = store.subscribe("k1", fetcher, listener);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.snapshot("k1").data).toEqual({ ok: true });

    unsubscribe();
    await store.fetch("k1");
    expect(fetcher).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(store.snapshot("k1").data).toBeUndefined();
  });

  it("evicts oldest idle entries beyond 64 keys", () => {
    vi.useFakeTimers();
    const store = new QueryStore();

    for (let index = 0; index < 70; index += 1) {
      const unsub = store.subscribe(
        `key-${index}`,
        async () => index,
        () => {},
      );

      unsub();
    }

    expect(store.snapshot("key-0").isLoading).toBe(true);
    expect(store.snapshot("key-0").data).toBeUndefined();
  });
});
