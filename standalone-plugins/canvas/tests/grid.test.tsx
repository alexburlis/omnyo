import { Activity } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BoardCanvas, type BoardCommands } from "../components/board";
import { EdgeCanvasRenderer } from "../components/edges-canvas";
import { CANVAS_BACKING_BUCKET_PX, GridCanvasRenderer } from "../components/grid-canvas";
import type { Board } from "../contract";
import { gridBackground } from "../lib/grid";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the painted grid registered to the board while zooming and panning", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  const board: Board = {
    threadId: "grid",
    revision: 1,
    seenRevision: 0,
    sections: [],
    nodes: [],
    edges: [],
  };

  let commands: BoardCommands | undefined;

  const { container } = render(
    <BoardCanvas
      board={board}
      baseline={0}
      workspace={{ hostId: null, environmentId: null }}
      actions={{ choose: async () => {} }}
      selected={null}
      onSelect={() => {}}
      onMove={() => {}}
      onCommands={(value) => {
        commands = value;
      }}
    />,
  );

  const surface = container.querySelector<HTMLElement>(".cnv-board");
  const grid = surface?.querySelector<HTMLElement>(".cnv-grid");

  if (!surface || !grid || !commands) throw new Error("Missing board controls");
  const controls = commands;

  const parseTranslate3d = (transform: string) => {
    const match = /translate3d\(([-\d.e+]+)px,\s*([-\d.e+]+)px/.exec(transform);

    return { x: Number(match?.[1] ?? NaN), y: Number(match?.[2] ?? NaN) };
  };

  for (const zoom of [0.1, 0.5, 1, 2, 2.5]) {
    act(() => controls.restore({ x: 13, y: -27, zoom }));
    const pitches = grid.style.backgroundSize.split(",").map(parseFloat);

    const positions = grid.style.backgroundPosition
      .split(",")
      .map((value) => value.trim().split(" ").map(parseFloat));

    const strengths = [...grid.style.backgroundImage.matchAll(/([\d.]+)%, transparent/g)].map(
      (match) => Number(match[1]),
    );

    const tx = parseTranslate3d(grid.style.transform);

    expect(strengths.length).toBeGreaterThan(1);
    expect(strengths.reduce((sum, value) => sum + value, 0)).toBeCloseTo(14, 5);

    for (const [index, strength] of strengths.entries()) {
      const pitch = pitches[index] ?? NaN;

      const modX =
        ((((positions[index]?.[0] ?? NaN) + tx.x + pitch / 2 - 13) % pitch) + pitch) % pitch;

      const modY =
        ((((positions[index]?.[1] ?? NaN) + tx.y + pitch / 2 + 27) % pitch) + pitch) % pitch;

      expect(Math.min(modX, pitch - modX)).toBeCloseTo(0, 4);
      expect(Math.min(modY, pitch - modY)).toBeCloseTo(0, 4);

      if (strength > 0) {
        expect(pitch).toBeGreaterThanOrEqual(12);
        expect(pitch).toBeLessThanOrEqual(48);
      }
    }

    expect(grid.style.backgroundImage).not.toContain("calc(");
    expect(surface.style.getPropertyValue("--cnv-zoom")).toBe(String(zoom));
  }

  act(() => controls.restore({ x: -80, y: 120, zoom: 2 }));
  const pitches = grid.style.backgroundSize.split(",").map(parseFloat);

  const positions = grid.style.backgroundPosition
    .split(",")
    .map((value) => value.trim().split(" ").map(parseFloat));

  const tx = parseTranslate3d(grid.style.transform);

  for (const [index, pitch] of pitches.entries()) {
    const modX =
      ((((positions[index]?.[0] ?? NaN) + tx.x + pitch / 2 + 80) % pitch) + pitch) % pitch;

    const modY =
      ((((positions[index]?.[1] ?? NaN) + tx.y + pitch / 2 - 120) % pitch) + pitch) % pitch;

    expect(Math.min(modX, pitch - modX)).toBeCloseTo(0, 4);
    expect(Math.min(modY, pitch - modY)).toBeCloseTo(0, 4);
  }
});

it("fades between grid levels continuously without crowding the viewport", () => {
  const strengths = (zoom: number) =>
    [
      ...String(gridBackground({ x: 0, y: 0, zoom }).backgroundImage).matchAll(
        /([\d.]+)%, transparent/g,
      ),
    ].map((match) => Number(match[1]));

  for (const boundary of [24 / 176, 24 / 88, 24 / 44, 24 / 22, 24 / 11]) {
    const before = strengths(boundary - 0.000001);
    const after = strengths(boundary + 0.000001);

    for (const [index, value] of before.entries()) {
      expect(value).toBeCloseTo(after[index] ?? NaN, 5);
    }
  }

  for (let sample = 0; sample <= 100; sample++) {
    const zoom = 0.1 * 25 ** (sample / 100);
    const style = gridBackground({ x: 0, y: 0, zoom });
    const pitches = String(style.backgroundSize).split(",").map(parseFloat);
    const opacity = strengths(zoom);
    const visible = pitches.filter((_, index) => (opacity[index] ?? 0) > 0);
    expect(visible.length).toBeGreaterThanOrEqual(1);
    expect(visible.length).toBeLessThanOrEqual(2);
    expect(Math.min(...visible)).toBeGreaterThanOrEqual(12);
    expect(Math.max(...visible)).toBeLessThanOrEqual(48);
    expect(strengths(zoom).reduce((sum, strength) => sum + strength, 0)).toBeCloseTo(14, 5);
  }
});

function installMockCanvas2d() {
  const createdCanvases: HTMLCanvasElement[] = [];
  const createElement = document.createElement.bind(document);
  const stroke = vi.fn();

  const mockCtx = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    stroke,
    fillText: vi.fn(),
    setTransform: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    createPattern: vi.fn(() => ({ setTransform: vi.fn() })),
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
  };

  vi.stubGlobal("Path2D", class {});

  const originalGetContextDescriptor = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => mockCtx,
  });

  const originalCreateElementDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "createElement",
  );

  Object.defineProperty(document, "createElement", {
    configurable: true,
    value: (tag: string, options?: ElementCreationOptions) => {
      const el = createElement(tag, options);

      if (el instanceof HTMLCanvasElement) {
        createdCanvases.push(el);
      }

      return el;
    },
  });

  return {
    createdCanvases,
    stroke,
    restore() {
      if (originalGetContextDescriptor) {
        Object.defineProperty(
          HTMLCanvasElement.prototype,
          "getContext",
          originalGetContextDescriptor,
        );
      }

      if (originalCreateElementDescriptor) {
        Object.defineProperty(document, "createElement", originalCreateElementDescriptor);
      } else {
        Reflect.deleteProperty(document, "createElement");
      }
    },
  };
}

it("releases grid and edge canvas backing stores and redraws cleanly on reattach", () => {
  const { createdCanvases, stroke, restore } = installMockCanvas2d();

  try {
    const gridCanvas = document.createElement("canvas");
    const edgeCanvas = document.createElement("canvas");
    const tileStart = createdCanvases.length;

    const gridRenderer = new GridCanvasRenderer();
    gridRenderer.attach(gridCanvas);
    gridRenderer.draw({ x: 10, y: 20, zoom: 1 }, { width: 320, height: 240 });

    const allocatedTiles = createdCanvases.slice(tileStart);
    expect(gridCanvas.width).toBeGreaterThan(0);
    expect(gridCanvas.height).toBeGreaterThan(0);
    expect(allocatedTiles.length).toBeGreaterThan(0);
    expect(allocatedTiles.every((tile) => tile.width > 0 && tile.height > 0)).toBe(true);

    const edgeRenderer = new EdgeCanvasRenderer();
    edgeRenderer.attach(edgeCanvas);
    edgeRenderer.setLayer(
      "main",
      [{ from: "a", to: "b", label: null }],
      {
        nodes: new Map([
          ["a", { x: 0, y: 0, width: 100, height: 50 }],
          ["b", { x: 200, y: 0, width: 100, height: 50 }],
        ]),
        islands: [],
        sections: [],
        slack: new Map(),
        tracks: new Map(),
        bounds: { x: 0, y: 0, width: 300, height: 50 },
      },
      [
        {
          from: "a",
          to: "b",
          sx: 100,
          sy: 25,
          c1x: 130,
          c1y: 25,
          c2x: 170,
          c2y: 25,
          ex: 200,
          ey: 25,
          minX: 100,
          minY: 25,
          maxX: 200,
          maxY: 25,
          label: null,
          labelX: 150,
          labelY: 25,
        },
      ],
    );
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 320, height: 240 });
    expect(edgeCanvas.width).toBeGreaterThan(0);
    expect(edgeCanvas.height).toBeGreaterThan(0);

    gridRenderer.release();
    edgeRenderer.release();
    expect(gridCanvas.width).toBe(0);
    expect(gridCanvas.height).toBe(0);
    expect(edgeCanvas.width).toBe(0);
    expect(edgeCanvas.height).toBe(0);
    expect(allocatedTiles.every((tile) => tile.width === 0 && tile.height === 0)).toBe(true);

    const strokeCallsBefore = stroke.mock.calls.length;
    gridRenderer.draw({ x: 10, y: 20, zoom: 1 }, { width: 320, height: 240 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 320, height: 240 });
    expect(gridCanvas.width).toBe(0);
    expect(edgeCanvas.width).toBe(0);

    gridRenderer.attach(gridCanvas);
    edgeRenderer.attach(edgeCanvas);
    gridRenderer.draw({ x: 10, y: 20, zoom: 1 }, { width: 320, height: 240 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 320, height: 240 });
    expect(gridCanvas.width).toBeGreaterThan(0);
    expect(gridCanvas.height).toBeGreaterThan(0);
    expect(edgeCanvas.width).toBeGreaterThan(0);
    expect(edgeCanvas.height).toBeGreaterThan(0);
    expect(stroke.mock.calls.length).toBeGreaterThan(strokeCallsBefore);
  } finally {
    restore();
  }
});

it("zeroes canvas backing stores when hidden via Activity and restores them on reveal", () => {
  const { restore } = installMockCanvas2d();
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        Object.defineProperty(target, "clientWidth", { configurable: true, value: 400 });
        Object.defineProperty(target, "clientHeight", { configurable: true, value: 300 });
        this.callback([], this);
      }
      unobserve() {}
      disconnect() {}
    },
  );

  try {
    const board: Board = {
      threadId: "activity-grid",
      revision: 1,
      seenRevision: 0,
      sections: [],
      nodes: [],
      edges: [],
    };

    const renderTree = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <BoardCanvas
          board={board}
          baseline={0}
          workspace={{ hostId: null, environmentId: null }}
          actions={{ choose: async () => {} }}
          selected={null}
          onSelect={() => {}}
          onMove={() => {}}
          onCommands={() => {}}
        />
      </Activity>
    );

    const view = render(renderTree("visible"));
    const gridCanvas = view.container.querySelector<HTMLCanvasElement>(".cnv-grid-canvas");
    expect(gridCanvas).not.toBeNull();
    expect(gridCanvas!.width).toBeGreaterThan(0);
    expect(gridCanvas!.height).toBeGreaterThan(0);

    view.rerender(renderTree("hidden"));
    expect(gridCanvas!.width).toBe(0);
    expect(gridCanvas!.height).toBe(0);

    view.rerender(renderTree("visible"));
    expect(gridCanvas!.width).toBeGreaterThan(0);
    expect(gridCanvas!.height).toBeGreaterThan(0);
  } finally {
    restore();
  }
});

it("quantizes grid and edge canvas backing stores into 128px buckets to avoid per-pixel reallocations", () => {
  const { restore } = installMockCanvas2d();

  try {
    const gridCanvas = document.createElement("canvas");
    const edgeCanvas = document.createElement("canvas");
    const gridWidthSets = vi.spyOn(gridCanvas, "width", "set");
    const edgeWidthSets = vi.spyOn(edgeCanvas, "width", "set");

    const gridRenderer = new GridCanvasRenderer();
    gridRenderer.attach(gridCanvas);

    const edgeRenderer = new EdgeCanvasRenderer();
    edgeRenderer.attach(edgeCanvas);
    edgeRenderer.setLayer(
      "main",
      [{ from: "a", to: "b", label: null }],
      {
        nodes: new Map([
          ["a", { x: 0, y: 0, width: 100, height: 50 }],
          ["b", { x: 200, y: 0, width: 100, height: 50 }],
        ]),
        islands: [],
        sections: [],
        slack: new Map(),
        tracks: new Map(),
        bounds: { x: 0, y: 0, width: 300, height: 50 },
      },
      [
        {
          from: "a",
          to: "b",
          sx: 100,
          sy: 25,
          c1x: 130,
          c1y: 25,
          c2x: 170,
          c2y: 25,
          ex: 200,
          ey: 25,
          minX: 100,
          minY: 25,
          maxX: 200,
          maxY: 25,
          label: null,
          labelX: 150,
          labelY: 25,
        },
      ],
    );

    gridRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 300, height: 200 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 300, height: 200 });
    expect(gridCanvas.width % CANVAS_BACKING_BUCKET_PX).toBe(0);
    expect(edgeCanvas.width % CANVAS_BACKING_BUCKET_PX).toBe(0);
    const initialGridWidth = gridCanvas.width;
    const initialEdgeWidth = edgeCanvas.width;
    expect(gridWidthSets).toHaveBeenCalledTimes(1);
    expect(edgeWidthSets).toHaveBeenCalledTimes(1);

    // Resizing within the same 128px bucket redraws without reallocating backing store.
    gridRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 305, height: 205 });
    gridRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 320, height: 210 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 305, height: 205 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 320, height: 210 });
    expect(gridWidthSets).toHaveBeenCalledTimes(1);
    expect(edgeWidthSets).toHaveBeenCalledTimes(1);
    expect(gridCanvas.width).toBe(initialGridWidth);
    expect(edgeCanvas.width).toBe(initialEdgeWidth);

    // Crossing the bucket boundary reallocates once.
    gridRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 420, height: 210 });
    edgeRenderer.draw({ x: 0, y: 0, zoom: 1 }, { width: 420, height: 210 });
    expect(gridWidthSets).toHaveBeenCalledTimes(2);
    expect(edgeWidthSets).toHaveBeenCalledTimes(2);
    expect(gridCanvas.width).toBeGreaterThan(initialGridWidth);
    expect(edgeCanvas.width).toBeGreaterThan(initialEdgeWidth);
  } finally {
    restore();
  }
});

it("coalesces subsequent ResizeObserver callbacks on the canvas surface into one rAF", () => {
  const { restore } = installMockCanvas2d();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 1;
  let notifyResize: (() => void) | undefined;
  let width = 400;

  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = nextFrameId++;
    frames.set(id, callback);

    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = () => callback([], this);
      }
      observe(target: Element) {
        Object.defineProperty(target, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        Object.defineProperty(target, "clientHeight", {
          configurable: true,
          value: 300,
        });
        notifyResize?.();
      }
      unobserve() {}
      disconnect() {}
    },
  );

  try {
    const board: Board = {
      threadId: "raf-grid",
      revision: 1,
      seenRevision: 0,
      sections: [],
      nodes: [],
      edges: [],
    };

    render(
      <BoardCanvas
        board={board}
        baseline={0}
        workspace={{ hostId: null, environmentId: null }}
        actions={{ choose: async () => {} }}
        selected={null}
        onSelect={() => {}}
        onMove={() => {}}
        onCommands={() => {}}
      />,
    );

    const gridCanvas = document.querySelector<HTMLCanvasElement>(".cnv-grid-canvas")!;
    expect(gridCanvas.width).toBeGreaterThan(0);
    expect(notifyResize).toBeDefined();

    // Flush initial mount draw/resize frames before measuring resize coalescing.
    const initial = [...frames.values()];
    frames.clear();
    act(() => {
      for (const cb of initial) cb(0);
    });

    width = 600;
    act(() => notifyResize?.());
    width = 700;
    act(() => notifyResize?.());
    expect(frames.size).toBe(1);

    const pending = [...frames.values()];
    frames.clear();
    act(() => {
      for (const cb of pending) cb(0);
    });
    expect(gridCanvas.width).toBe(
      Math.ceil(700 / CANVAS_BACKING_BUCKET_PX) * CANVAS_BACKING_BUCKET_PX,
    );
  } finally {
    vi.restoreAllMocks();
    restore();
  }
});
