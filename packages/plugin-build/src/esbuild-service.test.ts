import { afterEach, describe, expect, it, vi } from "vitest";
import { withEsbuildService } from "./esbuild-service.js";

function createDeferred() {
  let resolve!: () => void;

  const promise = new Promise<void>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

describe("withEsbuildService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defers esbuild.stop until all concurrent calls finish and idle delay elapses", async () => {
    vi.useFakeTimers();
    const stop = vi.fn(async () => undefined);
    const loadModule = vi.fn(async () => ({ stop }));
    const url = "memory://esbuild-concurrent";
    const first = createDeferred();
    const second = createDeferred();

    const p1 = withEsbuildService(url, () => first.promise, {
      idleStopMs: 5_000,
      loadModule,
    });

    const p2 = withEsbuildService(url, () => second.promise, {
      idleStopMs: 5_000,
      loadModule,
    });

    await Promise.resolve();
    first.resolve();
    await p1;

    await vi.advanceTimersByTimeAsync(10_000);
    expect(stop).not.toHaveBeenCalled();

    second.resolve();
    await p2;

    await vi.advanceTimersByTimeAsync(4_999);
    expect(stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(loadModule).toHaveBeenCalledTimes(1);
  });

  it("resets the debounce timer on subsequent calls and awaits in-flight stop", async () => {
    vi.useFakeTimers();
    const stopDeferred = createDeferred();
    const stop = vi.fn(() => stopDeferred.promise);
    const loadModule = vi.fn(async () => ({ stop }));
    const url = "memory://esbuild-serialize";

    await withEsbuildService(url, async () => "ok", {
      idleStopMs: 1_000,
      loadModule,
    });

    await vi.advanceTimersByTimeAsync(500);

    await withEsbuildService(url, async () => "ok-2", {
      idleStopMs: 1_000,
      loadModule,
    });

    await vi.advanceTimersByTimeAsync(999);
    expect(stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledTimes(1);

    let resumedAfterStop = false;

    const nextRun = withEsbuildService(
      url,
      async () => {
        resumedAfterStop = true;

        return "after-stop";
      },
      { idleStopMs: 1_000, loadModule },
    );

    await Promise.resolve();
    expect(resumedAfterStop).toBe(false);

    stopDeferred.resolve();
    await expect(nextRun).resolves.toBe("after-stop");
    expect(resumedAfterStop).toBe(true);
  });

  it("still schedules idle stop when work throws", async () => {
    vi.useFakeTimers();
    const stop = vi.fn(async () => undefined);
    const loadModule = vi.fn(async () => ({ stop }));
    const url = "memory://esbuild-error";

    await expect(
      withEsbuildService(
        url,
        async () => {
          throw new Error("boom");
        },
        { idleStopMs: 1_000, loadModule },
      ),
    ).rejects.toThrow("boom");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
