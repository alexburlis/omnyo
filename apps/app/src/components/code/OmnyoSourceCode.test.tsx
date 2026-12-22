// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import OmnyoSourceCode from "./OmnyoSourceCode";

interface PoolStats {
  managerState: "waiting" | "initializing" | "initialized";
  workersFailed: boolean;
  busyWorkers: number;
  queuedTasks: number;
  fileCacheSize: number;
}

const mocks = vi.hoisted(() => {
  const listeners = new Set<(stats: PoolStats) => void>();

  let stats: PoolStats = {
    managerState: "initializing",
    workersFailed: false,
    busyWorkers: 0,
    queuedTasks: 0,
    fileCacheSize: 0,
  };

  let cacheResult: object | undefined;
  let componentRenderCount = 0;
  let fileRenderCount = 0;

  const workerPool = {
    getStats: () => stats,
    getFileResultCache: () => cacheResult,
    subscribeToStatChanges: (listener: (next: PoolStats) => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    workerPool,
    reset() {
      listeners.clear();
      stats = {
        managerState: "initializing",
        workersFailed: false,
        busyWorkers: 0,
        queuedTasks: 0,
        fileCacheSize: 0,
      };
      cacheResult = undefined;
      componentRenderCount = 0;
      fileRenderCount = 0;
    },
    emit(next: Partial<PoolStats>) {
      stats = { ...stats, ...next };

      for (const listener of listeners) {
        listener(stats);
      }
    },
    setCacheResult(next: object | undefined) {
      cacheResult = next;
    },
    recordComponentRender() {
      componentRenderCount += 1;
    },
    recordFileRender() {
      fileRenderCount += 1;
    },
    get componentRenderCount() {
      return componentRenderCount;
    },
    get fileRenderCount() {
      return fileRenderCount;
    },
  };
});

vi.mock("@/hooks/useTheme", () => ({
  usePreferredTheme: () => {
    mocks.recordComponentRender();

    return "light";
  },
}));

vi.mock("@/lib/code-theme", () => ({
  useResolvedCodeThemePair: () => ({
    dark: "github-dark",
    light: "github-light",
  }),
}));

vi.mock("@/lib/pierre-worker-pool-gate", () => ({
  usePierreWorkerPool: () => mocks.workerPool,
  useRequirePierreWorkerPool: () => true,
}));

vi.mock("@/lib/pierre-worker-pool-boundary", () => ({
  PierreWorkerPoolBoundary: ({ children }: { children: React.ReactNode }) =>
    children,
}));

vi.mock("@/lib/pierre-strict-mode-recovery", () => ({
  usePierreStrictModeRecoveryOptions: <T,>(options: T) => options,
}));

vi.mock("@/components/git-diff/PierreLineSelectionActions.js", () => ({
  usePierreLineSelectionActions: () => ({
    selectedRange: null,
    onGutterUtilityClick: undefined,
    onLineSelectionChange: undefined,
    onLineSelectionEnd: undefined,
    onLineSelectionStart: undefined,
    onPointerDownCapture: undefined,
    onPointerMoveCapture: undefined,
    onPointerUpCapture: undefined,
    menu: null,
  }),
}));

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");

  return {
    VirtualizerContext: React.createContext(undefined),
    File: ({ disableWorkerPool }: { disableWorkerPool?: boolean }) => {
      mocks.recordFileRender();

      return React.createElement("div", {
        "data-testid": "pierre-source-file",
        "data-disable-worker-pool": String(Boolean(disableWorkerPool)),
      });
    },
  };
});

vi.mock("@pierre/diffs", () => ({
  Virtualizer: class {
    setup() {}
    cleanUp() {}
  },
}));

describe("OmnyoSourceCode worker-pool stat filtering", () => {
  beforeEach(() => {
    mocks.reset();
  });

  afterEach(() => {
    cleanup();
  });

  it("ignores unrelated worker pool churn and re-renders on readiness and highlight transitions", () => {
    const { queryByTestId, getByTestId } = render(
      <OmnyoSourceCode
        content="const value = 1;\n"
        path="src/example.ts"
        cacheKey="example:1"
        overflow="scroll"
        highlightedLines={null}
      />,
    );

    expect(queryByTestId("pierre-source-file")).toBeNull();
    const initialRenders = mocks.componentRenderCount;

    act(() => {
      mocks.emit({ busyWorkers: 2, queuedTasks: 5, fileCacheSize: 12 });
      mocks.emit({ busyWorkers: 1, queuedTasks: 0, fileCacheSize: 19 });
    });

    expect(mocks.componentRenderCount).toBe(initialRenders);

    act(() => {
      mocks.emit({ managerState: "initialized" });
    });

    expect(getByTestId("pierre-source-file")).toBeDefined();
    const rendersAfterReady = mocks.componentRenderCount;
    const fileRendersAfterReady = mocks.fileRenderCount;

    act(() => {
      mocks.emit({ busyWorkers: 3, queuedTasks: 7, fileCacheSize: 25 });
    });

    expect(mocks.componentRenderCount).toBe(rendersAfterReady);
    expect(mocks.fileRenderCount).toBe(fileRendersAfterReady);

    act(() => {
      mocks.setCacheResult({ tokens: [] });
      mocks.emit({ fileCacheSize: 26 });
    });

    expect(mocks.componentRenderCount).toBe(rendersAfterReady + 1);
    expect(mocks.fileRenderCount).toBe(fileRendersAfterReady + 1);

    act(() => {
      mocks.emit({ workersFailed: true });
    });

    expect(
      getByTestId("pierre-source-file").getAttribute(
        "data-disable-worker-pool",
      ),
    ).toBe("true");
  });
});
