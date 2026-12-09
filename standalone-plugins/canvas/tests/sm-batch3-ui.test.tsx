import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { Board, CanvasMode, CanvasNode, HistorySummary } from "../contract";
import type { ProjectCanvas } from "../project-contract";
import { useWorkspaceEditor } from "../components/workspace-data";
import { BoardCanvas } from "../components/board";
import { EditorWorkbench, type EditorActions } from "../components/editor";
import { ResponsiveMedia } from "../components/media";
import { CanvasPanel } from "../components/panel";
import { ReturnBoard } from "../components/project-return";
import { NodeCard } from "../components/node";
import { Connections } from "../components/connections";
import { SourcePanel } from "../components/sources";
import { CanvasModeMenu } from "../components/mode-toggle";
import type { MediaManifest } from "../media-contract";
import { sourceInputSchema, type SourceState } from "../source-contract";

function pending<Value>() {
  let resolve: (value: Value) => void = () => {};

  let reject: (reason: Error) => void = () => {};

  const promise = new Promise<Value>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function makeNode(id = "n1", overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id,
    kind: "note",
    order: 0,
    section: "Work",
    title: id,
    body: "Body",
    tone: "neutral",
    pinned: false,
    wide: false,
    href: null,
    language: null,
    html: null,
    options: [],
    recommended: null,
    progress: null,
    state: null,
    assetId: null,
    position: null,
    createdRevision: 1,
    updatedRevision: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeBoard(threadId = "b1", nodes: CanvasNode[] = [makeNode()]): Board {
  return {
    threadId,
    revision: 1,
    seenRevision: 1,
    sections: ["Work"],
    nodes,
    edges: [],
    composition: {
      width: 900,
      root: {
        flow: "row",
        children: [
          {
            id: "isl_1",
            flow: "row",
            island: { title: "Island" },
            children: [{ node: nodes[0]?.id ?? "n1" }],
          },
        ],
      },
    },
  };
}

function makeManifest(assetId: string): MediaManifest {
  return {
    width: 800,
    height: 600,
    animated: false,
    originalUrl: `/asset?id=${assetId}`,
    variants: [
      { width: 800, height: 600, mime: "image/webp", lossless: true, url: `/p/${assetId}` },
    ],
  };
}

beforeEach(() => {
  class Pointer extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }

  vi.stubGlobal("PointerEvent", Pointer);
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

describe("SM-007 useWorkspaceEditor synchronous thread scoping", () => {
  it("synchronously clears previous thread history on threadId change before effects run", async () => {
    const snapshots: Array<{ threadId: string; summary: string | null }> = [];

    function Probe({ threadId }: { threadId: string }) {
      const editor = useWorkspaceEditor(
        threadId,
        makeBoard(threadId),
        () => {},
        () => {},
        async () => {},
      );

      snapshots.push({ threadId, summary: editor.history?.entries[0]?.label ?? null });

      return <div>{editor.history?.entries[0]?.label ?? "empty"}</div>;
    }

    const summary: HistorySummary = {
      entries: [
        {
          id: "h1",
          revision: 1,
          actor: "human",
          label: "First history",
          createdAt: 1,
          state: "applied",
          lastAction: "edit",
          lastActor: "human",
          lastActivityAt: 1,
          fieldCount: 1,
          targets: ["node:n1"],
        },
      ],
      canUndo: true,
      canRedo: false,
      total: 1,
    };

    const view = renderSlot(
      { component: Probe },
      { threadId: "t1", params: null },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
          "board.historySummary": (input) => {
            const { threadId } = z.object({ threadId: z.string() }).parse(input);

            return threadId === "t1"
              ? summary
              : { entries: [], canUndo: false, canRedo: false, total: 0 };
          },
        },
      },
    );

    await screen.findByText("First history");
    snapshots.length = 0;

    view.rerender(<Probe threadId="t2" />);
    expect(snapshots[0]).toEqual({ threadId: "t2", summary: null });
  });
});

describe("SM-009 WorldSurface and BoardCanvas", () => {
  it("updates data-dragging on pan end, clears islandDrag on pinch, cancels glide on pan, and commits latest move without stale closure", () => {
    const onMove = vi.fn();
    let commandsRef: { fit(): void } | null = null;

    const { container } = render(
      <BoardCanvas
        board={makeBoard()}
        baseline={1}
        workspace={{ hostId: null, environmentId: null }}
        actions={{ choose: async () => {} }}
        selected={null}
        onSelect={() => {}}
        onMove={onMove}
        onIslandMove={() => {}}
        onCommands={(commands) => {
          commandsRef = commands;
        }}
      />,
    );

    const surface = container.querySelector<HTMLElement>(".cnv-board");
    const nodeHead = container.querySelector<HTMLElement>(".cnv-node-head");
    const islandHead = container.querySelector<HTMLElement>(".cnv-island-head");

    if (!surface || !nodeHead || !islandHead) throw new Error("Missing board elements");
    surface.setPointerCapture = vi.fn();

    act(() => commandsRef?.fit());
    expect(surface.dataset.animate).toBe("true");

    fireEvent.pointerDown(surface, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    expect(surface.dataset.dragging).toBe("true");
    expect(surface.dataset.animate).toBe("false");
    fireEvent.pointerUp(surface, { pointerId: 1, button: 0, clientX: 30, clientY: 30 });
    expect(surface.dataset.dragging).toBe("false");

    fireEvent.pointerDown(nodeHead, { pointerId: 2, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(surface, { pointerId: 2, clientX: 150, clientY: 160 });
    fireEvent.pointerUp(surface, { pointerId: 2, button: 0, clientX: 150, clientY: 160 });
    expect(onMove).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(islandHead, {
      pointerId: 3,
      pointerType: "touch",
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(surface, {
      pointerId: 3,
      pointerType: "touch",
      clientX: 140,
      clientY: 100,
    });

    const islandEl = container.querySelector<HTMLElement>(".cnv-island");
    const movedLeft = islandEl?.style.left;

    fireEvent.pointerDown(islandHead, {
      pointerId: 4,
      pointerType: "touch",
      button: 0,
      clientX: 200,
      clientY: 100,
    });
    expect(islandEl?.style.left).not.toBe(movedLeft);
  });
});

describe("SM-011 SourcePanel reducer", () => {
  it("prompts to replace dirty draft when switching provider and clears confirmReplace on cancel", () => {
    const existing: SourceState = {
      source: {
        definition: sourceInputSchema.parse({
          id: "s1",
          title: "S1",
          provider: "manual",
        }),
        status: "idle",
        error: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRefreshAt: null,
        failures: 0,
      },
      dataset: null,
    };

    render(
      <SourcePanel
        sources={[existing]}
        onSave={async () => {}}
        onRefresh={async () => {}}
        onPause={async () => {}}
        onPush={async () => {}}
        onAddModule={async () => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText("Source definition"), {
      target: { value: '{"edited":true}' },
    });
    fireEvent.change(screen.getByLabelText("Source type"), { target: { value: "posthog" } });
    expect(screen.getByRole("button", { name: "Replace definition" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("button", { name: "Replace definition" })).toBeNull();
  });
});

describe("SM-012 Changes aria-busy on readHistory failure", () => {
  it("clears Loading change… aria-busy indicator when readHistory rejects", async () => {
    const actions: EditorActions = {
      readHistory: async () => {
        throw new Error("History detail failed");
      },
      loadHistory: async () => {},
      refreshHistory: async () => {},
      inspect: async () => {
        throw new Error("unused");
      },
      edit: async () => {},
      undo: async () => {},
      redo: async () => {},
      verify: async () => ({ report: null, current: false, issues: [] }),
      duplicate: async () => {},
      compose: async () => {},
      move: async () => {},
      reference: () => {},
      pin: async () => {},
      hide: async () => {},
      resetPosition: async () => {},
      saveSource: async () => {},
      refreshSource: async () => {},
      pauseSource: async () => {},
      pushDataset: async () => {},
      addModule: async () => {},
    };

    const history: HistorySummary = {
      entries: [
        {
          id: "h1",
          revision: 1,
          actor: "human",
          label: "Change 1",
          createdAt: 1,
          state: "applied",
          lastAction: "edit",
          lastActor: "human",
          lastActivityAt: 1,
          fieldCount: 1,
          targets: ["node:n1"],
        },
      ],
      canUndo: true,
      canRedo: false,
      total: 1,
    };

    renderSlot(
      { component: EditorWorkbench },
      {
        threadId: "b1",
        mode: "changes",
        onMode: () => {},
        onClose: () => {},
        board: makeBoard(),
        selectedNode: null,
        sources: [],
        history,
        busy: false,
        actions,
      },
      { pluginId: "canvas" },
    );

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Loading change…")).toBeNull();
  });
});

describe("SM-013 ResponsiveMedia scoped by assetId", () => {
  it("never flashes previous asset image during the render when assetId changes", async () => {
    const secondFetch = pending<Response>();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("asset-a")) return Response.json(makeManifest("asset-a"));

        return secondFetch.promise;
      }),
    );

    const view = renderSlot(
      { component: ResponsiveMedia },
      { assetId: "asset-a", title: "Media A", zoom: 1 },
      { pluginId: "canvas" },
    );

    await screen.findByRole("img", { name: "Media A" });

    view.rerender(<ResponsiveMedia assetId="asset-b" title="Media B" zoom={1} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByLabelText("Loading image")).toBeTruthy();

    await act(async () => secondFetch.resolve(Response.json(makeManifest("asset-b"))));
    expect(await screen.findByRole("img", { name: "Media B" })).toBeTruthy();
  });
});

describe("SM-014 MovedNotice scoped by chat", () => {
  it("synchronously clears previous section when movedTo chat changes", async () => {
    const secondLink = pending<{ projectId: string; sectionId: string; title: string } | null>();
    let movedTo = "sec_a";

    const view = renderSlot(
      { component: CanvasPanel },
      { threadId: "t1", params: null },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
          "mode.get": (): CanvasMode => ({
            canvas: false,
            unseen: false,
            startedBy: null,
            movedTo,
          }),
          "project.link": (input) => {
            const { threadId } = z.object({ threadId: z.string() }).parse(input);

            return threadId === "sec_a"
              ? { projectId: "p1", sectionId: "sec_a", title: "Alpha Section" }
              : secondLink.promise;
          },
        },
      },
    );

    await screen.findByText("Alpha Section");
    movedTo = "sec_b";
    await view.emitRealtime("canvas.changed", { threadId: "t1", revision: 2 });

    await waitFor(() => expect(screen.queryByText("Alpha Section")).toBeNull());
    expect(
      screen.getByRole("button", { name: "Open project canvas" }).hasAttribute("disabled"),
    ).toBe(true);

    await act(async () =>
      secondLink.resolve({ projectId: "p1", sectionId: "sec_b", title: "Beta Section" }),
    );
    expect(await screen.findByText("Beta Section")).toBeTruthy();
  });
});

describe("SM-016 ReturnBoard scoped by projectId + re-entry lock", () => {
  it("resets to loading when projectId changes and prevents double return", async () => {
    const projectB = pending<ProjectCanvas>();
    const returnCall = pending<ProjectCanvas>();
    let returnCount = 0;

    const projectA: ProjectCanvas = {
      projectId: "proj_a",
      revision: 1,
      homeViewId: null,
      archivedAt: null,
      sections: [
        {
          id: "sec_1",
          projectId: "proj_a",
          title: "Alpha",
          question: null,
          x: 0,
          y: 0,
          order: 0,
          locked: false,
          archivedAt: null,
          originThreadId: "thr_1",
          createdBy: "human",
          createdAt: 1,
        },
      ],
      views: [],
      chats: [],
    };

    const view = renderSlot(
      { component: ReturnBoard },
      { projectId: "proj_a", sectionId: "sec_1", onClose: () => {}, onReturned: () => {} },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
          "project.get": (input) => {
            const { projectId } = z.object({ projectId: z.string() }).parse(input);

            return projectId === "proj_a" ? projectA : projectB.promise;
          },
          "project.return": () => {
            returnCount += 1;

            return returnCall.promise;
          },
        },
      },
    );

    await screen.findByText(/Alpha/);
    const moveBtn = screen.getByRole("button", { name: "Move back to chat" });
    fireEvent.click(moveBtn);
    fireEvent.click(moveBtn);
    expect(returnCount).toBe(1);

    view.rerender(
      <ReturnBoard projectId="proj_b" sectionId="sec_1" onClose={() => {}} onReturned={() => {}} />,
    );
    expect(screen.queryByText(/Alpha/)).toBeNull();
    expect(screen.getByRole("status", { name: "Loading saved views" })).toBeTruthy();

    await act(async () => returnCall.resolve(projectA));
    await act(async () => projectB.resolve({ ...projectA, projectId: "proj_b" }));
  });
});

describe("SM-017 DecisionContent sync re-entry lock", () => {
  it("ignores rapid double-click on decision option before state re-renders", async () => {
    const choice = pending<void>();
    const choose = vi.fn(() => choice.promise);

    renderSlot(
      { component: NodeCard },
      {
        node: makeNode("dec", {
          kind: "decision",
          title: "Pick one",
          options: ["Option A", "Option B"],
        }),
        change: null,
        selected: false,
        workspace: { hostId: null, environmentId: null },
        actions: { choose },
        onSelect: () => {},
      },
      { pluginId: "canvas" },
    );

    const button = screen.getByRole("button", { name: "Option A" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(choose).toHaveBeenCalledTimes(1);

    await act(async () => choice.resolve(undefined));
  });
});

describe("SM-025 ChatSwitch disabling state", () => {
  it("guards unmount during mode.off without errors", async () => {
    const offCall = pending<CanvasMode>();

    const view = renderSlot(
      { component: CanvasModeMenu },
      {},
      {
        pluginId: "canvas",
        composer: { scope: { kind: "thread", threadId: "t-mode" } },
        rpc: {
          "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
          "mode.get": (): CanvasMode => ({
            canvas: true,
            unseen: false,
            startedBy: "user",
            movedTo: null,
          }),
          "mode.off": () => offCall.promise,
        },
      },
    );

    const toggle = await screen.findByRole("switch", { name: "Canvas" });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle);
    view.unmount();

    await act(async () =>
      offCall.resolve({ canvas: false, unseen: false, startedBy: null, movedTo: null }),
    );
  });
});

describe("SM-026 Connections sync re-entry lock", () => {
  it("ignores duplicate Add connection clicks while saving", async () => {
    const linkCall = pending<{ revision: number; changeId: string }>();
    let calls = 0;

    const board = makeBoard("b1", [makeNode("a"), makeNode("b")]);

    renderSlot(
      { component: Connections },
      { board, id: "a" },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => ({ userId: "local-owner", role: "owner" }),
          "board.link": () => {
            calls += 1;

            return linkCall.promise;
          },
        },
      },
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Connect to" }), {
      target: { value: "b" },
    });
    const addBtn = screen.getByRole("button", { name: "Add connection" });
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);
    expect(calls).toBe(1);

    await act(async () => linkCall.resolve({ revision: 2, changeId: "2" }));
  });
});
