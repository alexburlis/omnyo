import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { realtimeChannel, type Board, type CanvasNode } from "../contract";
import { NodeCard } from "../components/node";
import { ModelCache } from "../components/model-cache";
import { useBoard } from "../components/thread-data";
import { useOverviewBoards } from "../components/overview-boards";
import { useBoardLayer } from "../components/board-layer";

function makeNode(overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id: "module",
    kind: "html",
    order: 0,
    section: "Work",
    title: "Module",
    body: null,
    tone: "neutral",
    pinned: false,
    wide: false,
    href: null,
    language: null,
    html: "<p>Module</p>",
    options: [],
    recommended: null,
    progress: null,
    state: null,
    assetId: null,
    position: null,
    createdRevision: 1,
    updatedRevision: 1,
    updatedAt: 0,
    ...overrides,
  };
}

function makeBoard(threadId: string, revision = 1, nodes: CanvasNode[] = []): Board {
  return { threadId, revision, seenRevision: revision, sections: ["Work"], nodes, edges: [] };
}

function pending<Value>() {
  let resolve: (value: Value) => void = () => {};

  const promise = new Promise<Value>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

const baseCardProps = {
  change: null,
  selected: false,
  workspace: { hostId: null, environmentId: null },
  actions: { choose: async () => {} },
  estimatedHeight: 333,
  onSelect: () => {},
  onMeasure: () => {},
} as const;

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
  vi.useRealTimers();
});

describe("SM-001 useNodeMeasurement state machine", () => {
  it("resets dataWaitOver when measureKey transitions null -> string -> null", () => {
    vi.useFakeTimers();

    const { container, rerender } = render(
      <NodeCard
        {...baseCardProps}
        node={makeNode({ kind: "note", html: null })}
        measureKey={null}
      />,
    );

    const card = container.querySelector<HTMLElement>('[data-node-id="module"]');

    if (!card) throw new Error("Missing card");
    expect(card.style.height).toBe("333px");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(card.style.height).toBe("");

    rerender(
      <NodeCard
        {...baseCardProps}
        node={makeNode({ kind: "note", html: null })}
        measureKey="rev-1"
      />,
    );
    expect(card.style.height).toBe("");

    rerender(
      <NodeCard
        {...baseCardProps}
        node={makeNode({ kind: "note", html: null })}
        measureKey={null}
      />,
    );
    expect(card.style.height).toBe("333px");

    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(card.style.height).toBe("333px");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(card.style.height).toBe("");
  });

  it("does not carry frame started across measureKey changes", () => {
    vi.useFakeTimers();

    const { container, rerender } = render(
      <NodeCard {...baseCardProps} node={makeNode()} measureKey="rev-1" />,
    );

    const card = container.querySelector<HTMLElement>('[data-node-id="module"]');
    const firstFrame = screen.getByTitle("Module");

    if (!card) throw new Error("Missing card");
    fireEvent.load(firstFrame);

    rerender(
      <NodeCard
        {...baseCardProps}
        node={makeNode({ updatedRevision: 2, html: "<p>Second</p>" })}
        measureKey="rev-2"
      />,
    );
    expect(card.style.height).toBe("333px");

    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(card.style.height).toBe("333px");
  });

  it("holds again when video assetId changes after settling", () => {
    const view = renderSlot(
      { component: NodeCard },
      {
        ...baseCardProps,
        node: makeNode({ kind: "video", html: null, assetId: "clip-1" }),
        measureKey: "rev-1",
      },
      { pluginId: "canvas" },
    );

    const card = document.querySelector<HTMLElement>('[data-node-id="module"]');
    const video = document.querySelector("video");

    if (!card || !video) throw new Error("Missing video card");
    fireEvent.loadedMetadata(video);
    expect(card.style.height).toBe("");

    view.rerender(
      <NodeCard
        {...baseCardProps}
        node={makeNode({ kind: "video", html: null, assetId: "clip-2" })}
        measureKey="rev-1"
      />,
    );
    expect(card.style.height).toBe("333px");

    const replacement = card.querySelector("video");

    if (!replacement || replacement === video) throw new Error("Missing replacement clip");
    fireEvent.loadedMetadata(replacement);
    expect(card.style.height).toBe("");
  });
});

describe("SM-008 & SM-027 ModelCache and useBoard", () => {
  it("runs the latest queued read closure on overlapping forced load", async () => {
    const cache = new ModelCache<string>("Failed");
    const first = pending<string | null>();
    const second = pending<string | null>();
    const readA = vi.fn(() => first.promise);
    const readB = vi.fn(() => second.promise);

    const unsub = cache.subscribe("k", () => {});
    cache.load("k", readA);
    cache.load("k", readB, true);

    await waitFor(() => expect(readA).toHaveBeenCalledTimes(1));
    expect(readB).not.toHaveBeenCalled();

    await act(async () => first.resolve("old"));
    await waitFor(() => expect(readB).toHaveBeenCalledTimes(1));
    expect(readA).toHaveBeenCalledTimes(1);

    await act(async () => second.resolve("fresh"));
    await waitFor(() => expect(cache.read("k").value).toBe("fresh"));
    expect(cache.hasLoaded("k")).toBe(true);

    cache.accept("k", null);
    expect(cache.hasLoaded("k")).toBe(false);
    unsub();
  });

  it("coalesces concurrent initial useBoard reads into one RPC call", async () => {
    const response = pending<{ board: Board }>();
    let calls = 0;

    function TwoBoards({ threadId }: { threadId: string }) {
      const a = useBoard(threadId);
      const b = useBoard(threadId);

      return <p>{a.board && b.board ? `Rev ${a.board.revision}` : "Loading"}</p>;
    }

    renderSlot(
      { component: TwoBoards },
      { threadId: "coalesce-board" },
      {
        pluginId: "canvas",
        rpc: {
          "board.get": () => {
            calls += 1;

            return response.promise;
          },
        },
      },
    );

    await waitFor(() => expect(calls).toBe(1));
    await act(async () => response.resolve({ board: makeBoard("coalesce-board", 3) }));
    expect(await screen.findByText("Rev 3")).toBeTruthy();
  });
});

describe("SM-019 useOverviewBoards", () => {
  it("reloads after an in-flight load when canvas.changed arrives mid-load and ignores removed sections", async () => {
    const first = pending<{ board: Board }>();
    const second = pending<{ board: Board }>();
    const removed = pending<{ board: Board }>();
    let s1Calls = 0;

    function OverviewHost({ sectionIds }: { sectionIds: readonly string[] }) {
      const { boards } = useOverviewBoards(sectionIds);
      const s1 = boards.get("sec_1");
      const s2 = boards.get("sec_2");

      return (
        <div>
          <span data-testid="s1">{s1?.kind === "ready" ? s1.board.revision : "none"}</span>
          <span data-testid="s2">{s2?.kind === "ready" ? s2.board.revision : "none"}</span>
        </div>
      );
    }

    const view = renderSlot(
      { component: OverviewHost },
      { sectionIds: ["sec_1", "sec_2"] },
      {
        pluginId: "canvas",
        rpc: {
          "board.get": (input) => {
            const parsed = z.object({ board: z.object({ sectionId: z.string() }) }).parse(input);

            if (parsed.board.sectionId === "sec_1") {
              s1Calls += 1;

              return s1Calls === 1 ? first.promise : second.promise;
            }

            return removed.promise;
          },
        },
      },
    );

    await waitFor(() => expect(s1Calls).toBe(1));
    await view.emitRealtime(realtimeChannel, { threadId: "sec_1", revision: 2 });

    view.rerender(<OverviewHost sectionIds={["sec_1"]} />);
    await act(async () => removed.resolve({ board: makeBoard("sec_2", 1) }));
    expect(screen.getByTestId("s2").textContent).toBe("none");

    await act(async () => first.resolve({ board: makeBoard("sec_1", 1) }));
    await waitFor(() => expect(s1Calls).toBe(2));
    await act(async () => second.resolve({ board: makeBoard("sec_1", 2) }));
    await waitFor(() => expect(screen.getByTestId("s1").textContent).toBe("2"));
  });
});

describe("SM-024 useBoardLayer realization scoping", () => {
  it("resets realization map when board.threadId changes", () => {
    let latestObserve: ((id: string, realized: boolean) => void) | null = null;
    let latestMap: ReadonlyMap<string, boolean> = new Map();

    function LayerHost({ board }: { board: Board }) {
      const layer = useBoardLayer({ board });
      latestObserve = layer.observe;
      latestMap = layer.realization;

      return <div data-count={layer.realization.size} />;
    }

    const { rerender } = render(<LayerHost board={makeBoard("board-a")} />);
    act(() => latestObserve?.("node-1", false));
    expect(latestMap.get("node-1")).toBe(false);

    rerender(<LayerHost board={makeBoard("board-b")} />);
    expect(latestMap.size).toBe(0);
  });
});
