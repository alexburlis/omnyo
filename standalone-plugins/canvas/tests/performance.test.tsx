import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Board, CanvasNode } from "../contract";
import { BoardCanvas, type BoardCommands } from "../components/board";
import { NodeCard } from "../components/node";
import { observeResize } from "../components/observer-pool";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeHtmlNode(id: string, order: number): CanvasNode {
  return {
    id,
    kind: "html",
    order,
    section: "Work",
    title: `Node ${id}`,
    body: null,
    tone: "neutral",
    pinned: false,
    wide: false,
    href: null,
    language: null,
    html: `<p>${id}</p>`,
    options: [],
    recommended: null,
    progress: null,
    state: null,
    assetId: null,
    position: null,
    createdRevision: 1,
    updatedRevision: 1,
    updatedAt: 0,
  };
}

function makeBoard(count: number): Board {
  return {
    threadId: "perf_board",
    revision: 1,
    seenRevision: 1,
    sections: ["Work"],
    nodes: Array.from({ length: count }, (_, index) => makeHtmlNode(`n_${index}`, index)),
    edges: [],
    composition: null,
  };
}

it("keeps DOM/react pan updates imperative without extra React commits and unmounts iframes in tile mode", () => {
  const board = makeBoard(6);
  let commands: BoardCommands | null = null;
  let commitCount = 0;

  function SpyBoard() {
    commitCount += 1;

    return (
      <BoardCanvas
        board={board}
        baseline={1}
        workspace={{ hostId: null, environmentId: null }}
        actions={{ choose: async () => {} }}
        selected={null}
        sources={[]}
        sourcesLoaded
        onSelect={() => {}}
        onMove={() => {}}
        onCommands={(value) => {
          commands = value;
        }}
      />
    );
  }

  const { container } = render(<SpyBoard />);
  const surface = container.querySelector<HTMLElement>(".cnv-board");
  const world = container.querySelector<HTMLElement>(".cnv-world");

  if (!surface || !world || !commands) throw new Error("Missing board surface");

  expect(container.querySelectorAll("iframe.cnv-frame").length).toBeGreaterThan(0);

  const settledCommits = commitCount;
  vi.useFakeTimers();

  try {
    for (let step = 0; step < 10; step += 1) {
      fireEvent.wheel(surface, { deltaX: 25, deltaY: 15 });
    }

    expect(commitCount).toBe(settledCommits);
    expect(world.style.transform).not.toBe("");
  } finally {
    vi.useRealTimers();
  }

  const controls: BoardCommands = commands;
  act(() => controls.restore({ x: 0, y: 0, zoom: 0.1 }));
  expect(surface.dataset.detail).toBe("map");
  expect(container.querySelectorAll("iframe.cnv-frame")).toHaveLength(0);
});

it("caps offscreen realized heavy nodes with LRU eviction while keeping visible ones live", () => {
  const callbacks = new Map<Element, (entries: IntersectionObserverEntry[]) => void>();

  function mockEntry(target: Element, isIntersecting: boolean): IntersectionObserverEntry {
    return {
      target,
      isIntersecting,
      intersectionRatio: isIntersecting ? 1 : 0,
      boundingClientRect: target.getBoundingClientRect(),
      intersectionRect: target.getBoundingClientRect(),
      rootBounds: null,
      time: 0,
    };
  }

  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private cb: (entries: IntersectionObserverEntry[]) => void;

      constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
        this.cb = cb;
      }

      observe(target: Element) {
        callbacks.set(target, this.cb);
      }

      unobserve(target: Element) {
        callbacks.delete(target);
      }

      disconnect() {}
    },
  );

  const commonProps = {
    change: null,
    selected: false,
    workspace: { hostId: null, environmentId: null },
    actions: { choose: async () => {} },
    estimatedHeight: 240,
    onSelect: () => {},
  } as const;

  const nodes = Array.from({ length: 10 }, (_, index) => makeHtmlNode(`lru_${index}`, index));

  function Harness({ offscreen }: { offscreen: boolean }) {
    return (
      <div>
        {nodes.map((node, index) => (
          <NodeCard
            key={node.id}
            {...commonProps}
            node={node}
            inViewport={index === 0 ? true : !offscreen}
          />
        ))}
      </div>
    );
  }

  const { container, rerender } = render(<Harness offscreen={false} />);

  act(() => {
    for (const [target, cb] of callbacks) {
      cb([mockEntry(target, true)]);
    }
  });

  expect(container.querySelectorAll("iframe.cnv-frame")).toHaveLength(10);

  rerender(<Harness offscreen />);
  expect(container.querySelectorAll("iframe.cnv-frame").length).toBeLessThanOrEqual(7);
  expect(container.querySelector('[data-node-id="lru_0"] iframe.cnv-frame')).not.toBeNull();
});

it("shares one pooled ResizeObserver across elements and disconnects when empty", () => {
  let instances = 0;
  let disconnectCalls = 0;
  const unobserveCalls: Element[] = [];

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor() {
        instances += 1;
      }

      observe() {}

      unobserve(target: Element) {
        unobserveCalls.push(target);
      }

      disconnect() {
        disconnectCalls += 1;
      }
    },
  );

  const a = document.createElement("div");
  const b = document.createElement("div");
  const stopA = observeResize(a, () => {});
  const stopB = observeResize(b, () => {});

  expect(instances).toBe(1);
  stopA();
  expect(unobserveCalls).toEqual([a]);
  expect(disconnectCalls).toBe(0);

  stopB();
  expect(unobserveCalls).toEqual([a, b]);
  expect(disconnectCalls).toBe(1);
});
