// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useWorkerPool } from "@pierre/diffs/react";
import type { WorkerPoolManager, WorkerStats } from "@pierre/diffs/worker";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PierreWorkerPoolBoundary } from "@/lib/pierre-worker-pool-boundary";
import {
  usePierreWorkerPool,
  useRequestPierreWorkerPool,
  useRequirePierreWorkerPool,
} from "@/lib/pierre-worker-pool-gate";
import {
  PIERRE_WORKER_POOL_HIDDEN_RELEASE_MS,
  PIERRE_WORKER_POOL_IDLE_RELEASE_MS,
  ThreadDetailWorkerPoolProvider,
} from "./ThreadDetailWorkerPoolProvider";

let finishPoolInitialization: () => void = () => {};

let poolInitialization = Promise.resolve();

let poolStats: WorkerStats = {
  managerState: "initialized",
  workersFailed: false,
  totalWorkers: 1,
  configuredWorkers: 1,
  readyWorkers: 1,
  retryingWorkerSlots: 0,
  failedWorkerSlots: 0,
  busyWorkers: 0,
  queuedTasks: 0,
  activeTasks: 0,
  themeSubscribers: 0,
  fileCacheSize: 0,
  diffCacheSize: 0,
};

const statListeners = new Set<(stats: WorkerStats) => void>();

function updatePoolStats(partial: Partial<WorkerStats>) {
  poolStats = { ...poolStats, ...partial };

  for (const listener of statListeners) listener(poolStats);
}

const fakePool = {
  kind: "fake-pool",
  initialize: () => poolInitialization,
  getStats: () => poolStats,
  subscribeToStatChanges: (listener: (stats: WorkerStats) => void) => {
    statListeners.add(listener);

    return () => {
      statListeners.delete(listener);
    };
  },
} as unknown as WorkerPoolManager;

const acquirePierreWorkerPool = vi.fn((_theme: unknown) => fakePool);

const releasePierreWorkerPool = vi.fn();

const themeSyncMounts = vi.fn();

vi.mock("@/lib/pierre-worker-pool", () => ({
  acquirePierreWorkerPool: (theme: unknown) => acquirePierreWorkerPool(theme),
  releasePierreWorkerPool: () => releasePierreWorkerPool(),
  PierreWorkerPoolThemeSync: () => {
    themeSyncMounts();

    return null;
  },
}));

const flushLoad = () => act(() => new Promise((r) => setTimeout(r, 0)));

class FakeWorker {}

beforeEach(() => {
  vi.stubGlobal("Worker", FakeWorker);
  poolInitialization = Promise.resolve();
  statListeners.clear();
  poolStats = {
    managerState: "initialized",
    workersFailed: false,
    totalWorkers: 1,
    configuredWorkers: 1,
    readyWorkers: 1,
    retryingWorkerSlots: 0,
    failedWorkerSlots: 0,
    busyWorkers: 0,
    queuedTasks: 0,
    activeTasks: 0,
    themeSubscribers: 0,
    fileCacheSize: 0,
    diffCacheSize: 0,
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

let mountCount = 0;

function PlainPane() {
  const pool = usePierreWorkerPool();
  useEffect(() => {
    mountCount += 1;
  }, []);

  return (
    <div data-testid="plain-pane">
      {pool === undefined ? "no pool" : "pool"}
    </div>
  );
}

function PierreElement() {
  const pool = useWorkerPool();

  return <>{pool === fakePool ? "ready with pool" : "ready without pool"}</>;
}

function DiffConsumer() {
  const ready = useRequirePierreWorkerPool();

  return (
    <div data-testid="diff-consumer">
      {ready ? (
        <PierreWorkerPoolBoundary>
          <PierreElement />
        </PierreWorkerPoolBoundary>
      ) : (
        "waiting"
      )}
    </div>
  );
}

describe("ThreadDetailWorkerPoolProvider", () => {
  it("does not build the pool until a diff consumer asks for it", async () => {
    render(
      <ThreadDetailWorkerPoolProvider>
        <PlainPane />
      </ThreadDetailWorkerPoolProvider>,
    );
    await flushLoad();

    expect(acquirePierreWorkerPool).not.toHaveBeenCalled();
    expect(screen.getByTestId("plain-pane").textContent).toBe("no pool");
  });

  it("builds the pool once after the first consumer asks, without remounting siblings", async () => {
    mountCount = 0;

    const { rerender, unmount } = render(
      <ThreadDetailWorkerPoolProvider>
        <>
          <PlainPane />
        </>
      </ThreadDetailWorkerPoolProvider>,
    );

    await flushLoad();
    expect(mountCount).toBe(1);

    rerender(
      <ThreadDetailWorkerPoolProvider>
        <>
          <PlainPane />
          <DiffConsumer />
        </>
      </ThreadDetailWorkerPoolProvider>,
    );
    expect(screen.getByTestId("diff-consumer").textContent).toBe("waiting");

    await flushLoad();
    expect(acquirePierreWorkerPool).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("diff-consumer").textContent).toBe(
      "ready with pool",
    );
    expect(screen.getByTestId("plain-pane").textContent).toBe("pool");
    expect(themeSyncMounts).toHaveBeenCalled();
    expect(mountCount).toBe(1);

    rerender(
      <ThreadDetailWorkerPoolProvider>
        <>
          <PlainPane />
          <DiffConsumer />
          <DiffConsumer />
        </>
      </ThreadDetailWorkerPoolProvider>,
    );
    await flushLoad();
    expect(acquirePierreWorkerPool).toHaveBeenCalledTimes(1);

    unmount();
    expect(releasePierreWorkerPool).toHaveBeenCalledTimes(1);
  });

  it("keeps consumers waiting until the pool's highlighter has initialized", async () => {
    poolInitialization = new Promise((resolve) => {
      finishPoolInitialization = resolve;
    });
    render(
      <ThreadDetailWorkerPoolProvider>
        <DiffConsumer />
      </ThreadDetailWorkerPoolProvider>,
    );
    await flushLoad();
    expect(acquirePierreWorkerPool).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("diff-consumer").textContent).toBe("waiting");

    finishPoolInitialization();
    await flushLoad();
    expect(screen.getByTestId("diff-consumer").textContent).toBe(
      "ready with pool",
    );
  });

  it("marks consumers ready at once when the page has no Worker support", async () => {
    vi.stubGlobal("Worker", undefined);
    render(
      <ThreadDetailWorkerPoolProvider>
        <DiffConsumer />
      </ThreadDetailWorkerPoolProvider>,
    );
    expect(screen.getByTestId("diff-consumer").textContent).toBe(
      "ready without pool",
    );
    await flushLoad();
    expect(acquirePierreWorkerPool).not.toHaveBeenCalled();
  });

  it("releases an idle pool after 3 minutes while visible and stays alive while consumers are attached", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let requestPool!: () => void;

    function Requester() {
      requestPool = useRequestPierreWorkerPool();

      return null;
    }

    render(
      <ThreadDetailWorkerPoolProvider>
        <Requester />
        <PlainPane />
      </ThreadDetailWorkerPoolProvider>,
    );

    act(() => requestPool());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(acquirePierreWorkerPool).toHaveBeenCalledTimes(1);

    act(() => updatePoolStats({ themeSubscribers: 1 }));
    act(() => vi.advanceTimersByTime(PIERRE_WORKER_POOL_IDLE_RELEASE_MS + 1));
    expect(releasePierreWorkerPool).not.toHaveBeenCalled();

    act(() => updatePoolStats({ themeSubscribers: 0 }));
    act(() => vi.advanceTimersByTime(PIERRE_WORKER_POOL_IDLE_RELEASE_MS - 1));
    expect(releasePierreWorkerPool).not.toHaveBeenCalled();

    act(() => requestPool());
    act(() => vi.advanceTimersByTime(PIERRE_WORKER_POOL_IDLE_RELEASE_MS - 1));
    expect(releasePierreWorkerPool).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(releasePierreWorkerPool).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("plain-pane").textContent).toBe("no pool");
  });

  it("still releases a pool after 60s when the document is hidden", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hiddenSpy = vi.spyOn(document, "hidden", "get").mockReturnValue(true);

    try {
      render(
        <ThreadDetailWorkerPoolProvider>
          <DiffConsumer />
        </ThreadDetailWorkerPoolProvider>,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      act(() => updatePoolStats({ themeSubscribers: 1 }));
      act(() => vi.advanceTimersByTime(PIERRE_WORKER_POOL_HIDDEN_RELEASE_MS));
      expect(releasePierreWorkerPool).toHaveBeenCalledTimes(1);
    } finally {
      hiddenSpy.mockRestore();
    }
  });
});

describe("useRequirePierreWorkerPool", () => {
  it("is ready at once outside a workspace gate", () => {
    render(<DiffConsumer />);
    expect(screen.getByTestId("diff-consumer").textContent).toBe(
      "ready without pool",
    );
  });
});
