import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { Board, CanvasNode } from "../contract";
import type { MediaManifest } from "../media-contract";
import { BoardCanvas, type BoardCommands } from "../components/board";
import { HtmlFrame } from "../components/html-frame";
import { ResponsiveMedia } from "../components/media";
import {
  CanvasCacheContext,
  createCanvasCache,
  seedMediaManifest,
} from "../components/canvas-cache";
import { NodeCard } from "../components/node";
import { offscreenHeavyLimit } from "../components/node-measurement";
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

  const limit = offscreenHeavyLimit();
  const total = limit + 4;
  const nodes = Array.from({ length: total }, (_, index) => makeHtmlNode(`lru_${index}`, index));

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

  expect(container.querySelectorAll("iframe.cnv-frame")).toHaveLength(total);

  rerender(<Harness offscreen />);
  expect(container.querySelectorAll("iframe.cnv-frame").length).toBeLessThanOrEqual(limit + 1);
  expect(container.querySelector('[data-node-id="lru_0"] iframe.cnv-frame')).not.toBeNull();
});

it("avoids React commits on pointer drag start/move and wheel zoom interactions", () => {
  const board = makeBoard(6);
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
        onCommands={() => {}}
      />
    );
  }

  const { container } = render(<SpyBoard />);
  const surface = container.querySelector<HTMLElement>(".cnv-board");
  const world = container.querySelector<HTMLElement>(".cnv-world");

  if (!surface || !world) throw new Error("Missing board surface");

  const settledCommits = commitCount;
  fireEvent.pointerDown(surface, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
  fireEvent.pointerMove(surface, { pointerId: 1, clientX: 260, clientY: 240 });
  expect(surface.dataset.dragging).toBe("true");
  expect(surface.dataset.interacting).toBe("true");
  expect(commitCount).toBe(settledCommits);

  fireEvent.pointerUp(surface, { pointerId: 1, button: 0, clientX: 260, clientY: 240 });
  const afterDragCommits = commitCount;

  vi.useFakeTimers();

  try {
    fireEvent.wheel(surface, { ctrlKey: true, deltaY: -60, clientX: 300, clientY: 300 });
    fireEvent.wheel(surface, { ctrlKey: true, deltaY: -60, clientX: 300, clientY: 300 });
    expect(commitCount).toBe(afterDragCommits);
    expect(surface.dataset.interacting).toBe("true");
  } finally {
    vi.useRealTimers();
  }
});

interface CommandBox {
  current: BoardCommands | null;
}

it("keeps 24-node boards completely unculled across desktop and mobile zoom-out", () => {
  const board = makeBoard(24);
  const commandBox: CommandBox = { current: null };
  let sizeCallback: (() => void) | null = null;
  let box = { width: 1280, height: 800 };

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        sizeCallback = cb;
      }

      observe(target: Element) {
        Object.defineProperty(target, "clientWidth", {
          configurable: true,
          get: () => box.width,
        });
        Object.defineProperty(target, "clientHeight", {
          configurable: true,
          get: () => box.height,
        });
      }

      disconnect() {}
    },
  );

  const { container } = render(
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
        commandBox.current = value;
      }}
    />,
  );

  const controls = commandBox.current;

  if (!controls) throw new Error("Missing board commands");

  act(() => sizeCallback?.());
  expect(container.querySelectorAll(".cnv-node")).toHaveLength(24);

  for (const zoom of [1, 0.5, 0.2]) {
    act(() => controls.restore({ x: 0, y: 0, zoom }));
    expect(container.querySelectorAll(".cnv-node")).toHaveLength(24);
  }

  box = { width: 390, height: 844 };
  act(() => sizeCallback?.());

  for (const zoom of [1, 0.5, 0.2]) {
    act(() => controls.restore({ x: 0, y: 0, zoom }));
    expect(container.querySelectorAll(".cnv-node")).toHaveLength(24);
  }

  for (const card of container.querySelectorAll<HTMLElement>(".cnv-node")) {
    expect(card.style.contentVisibility).not.toBe("auto");
  }
});

it("mounts HtmlFrame iframe synchronously without a placeholder", () => {
  const { container } = render(
    <HtmlFrame title="Sync frame" html="<p>Ready</p>" canvasNavigation initialHeight={240} />,
  );

  expect(container.querySelector(".cnv-frame-placeholder")).toBeNull();
  const frame = container.querySelector("iframe.cnv-frame");
  expect(frame).not.toBeNull();
});

it("renders seeded ResponsiveMedia synchronously and keeps passive images mounted offscreen", () => {
  const assetId = "e".repeat(64);
  const root = "/api/v1/plugins/canvas/http";

  const seeded: MediaManifest = {
    width: 1600,
    height: 900,
    animated: false,
    originalUrl: `${root}/asset?id=${assetId}`,
    variants: [
      {
        width: 1280,
        height: 720,
        mime: "image/webp",
        lossless: true,
        url: `${root}/asset-preview?id=${assetId}&width=1280`,
      },
    ],
  };

  const cache = createCanvasCache();
  seedMediaManifest(cache, `${root}/asset-info?id=${assetId}`, seeded);

  const mediaView = renderSlot(
    {
      component: () => (
        <CanvasCacheContext.Provider value={cache}>
          <ResponsiveMedia assetId={assetId} title="Seeded photo" zoom={1} />
        </CanvasCacheContext.Provider>
      ),
    },
    {},
    { pluginId: "canvas" },
  );

  expect(mediaView.container.querySelector('[aria-label="Loading image"]')).toBeNull();
  expect(screen.getByRole("img", { name: "Seeded photo" })).toBeTruthy();

  const imageNode: CanvasNode = {
    ...makeHtmlNode("img_passive", 0),
    kind: "image",
    html: null,
    assetId,
  };

  function ImageHarness({ inViewport }: { inViewport: boolean }) {
    return (
      <CanvasCacheContext.Provider value={cache}>
        <NodeCard
          node={imageNode}
          change={null}
          selected={false}
          workspace={{ hostId: null, environmentId: null }}
          actions={{ choose: async () => {} }}
          estimatedHeight={220}
          inViewport={inViewport}
          onSelect={() => {}}
        />
      </CanvasCacheContext.Provider>
    );
  }

  const cardView = renderSlot(
    { component: ImageHarness },
    { inViewport: true },
    { pluginId: "canvas" },
  );

  expect(cardView.container.querySelector("img")).not.toBeNull();
  cardView.rerender(<ImageHarness inViewport={false} />);
  expect(cardView.container.querySelector("img")).not.toBeNull();
});

it("bypasses getComputedStyle on non-scrollable cards and handles 1-finger touch pan plus gesture prevention", () => {
  const board = makeBoard(2);

  const { container } = render(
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
      onCommands={() => {}}
    />,
  );

  const surface = container.querySelector<HTMLElement>(".cnv-board");
  const world = container.querySelector<HTMLElement>(".cnv-world");
  const card = container.querySelector<HTMLElement>(".cnv-node");

  if (!surface || !world || !card) throw new Error("Missing board elements");

  const styleSpy = vi.spyOn(window, "getComputedStyle");
  fireEvent.wheel(card, { deltaY: 80 });
  expect(styleSpy).not.toHaveBeenCalled();

  const initialTransform = world.style.transform;

  fireEvent.pointerDown(card, {
    pointerId: 7,
    pointerType: "touch",
    button: 0,
    clientX: 100,
    clientY: 100,
  });

  fireEvent.pointerMove(surface, {
    pointerId: 7,
    pointerType: "touch",
    clientX: 140,
    clientY: 120,
  });

  expect(world.style.transform).not.toBe(initialTransform);

  const gestureStart = new Event("gesturestart", { cancelable: true });
  surface.dispatchEvent(gestureStart);
  expect(gestureStart.defaultPrevented).toBe(true);

  const gestureChange = new Event("gesturechange", { cancelable: true });
  surface.dispatchEvent(gestureChange);
  expect(gestureChange.defaultPrevented).toBe(true);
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
