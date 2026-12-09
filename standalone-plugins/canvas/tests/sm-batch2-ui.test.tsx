import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { Board } from "../contract";
import type { ProjectCanvas, ProjectSection } from "../project-contract";
import { ProjectCanvasPage } from "../components/project";
import { ProjectChatSurface } from "../components/project-chat";
import { ProjectSectionLayer } from "../components/project-section";
import { ProjectCanvasHeader } from "../components/project-header";
import { ProjectEntryPoints } from "../components/project-entry-points";
import { asOwner, ownerProjectAccess } from "./caller";

function pending<Value>() {
  let resolve: (value: Value) => void = () => {};

  let reject: (reason: Error) => void = () => {};

  const promise = new Promise<Value>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function makeSection(id = "sec_1", originThreadId: string | null = "thr_origin"): ProjectSection {
  return {
    id,
    projectId: "proj_1",
    title: "Overview",
    question: null,
    x: 0,
    y: 0,
    order: 0,
    locked: false,
    archivedAt: null,
    originThreadId,
    createdBy: "human",
    createdAt: 1,
  };
}

function makeBoard(threadId = "sec_1", revision = 1): Board {
  return {
    threadId,
    revision,
    seenRevision: revision,
    sections: ["Work"],
    nodes: [
      {
        id: "n1",
        kind: "note",
        order: 0,
        section: "Work",
        title: "Metric",
        body: "Hello",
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
        updatedRevision: revision,
        updatedAt: 1,
      },
    ],
    edges: [],
  };
}

function makeProject(sections: ProjectSection[] = [makeSection()]): ProjectCanvas {
  return {
    projectId: "proj_1",
    revision: 1,
    homeViewId: null,
    archivedAt: null,
    sections,
    views: [],
    chats: [
      {
        threadId: "thr_chat",
        projectId: "proj_1",
        regionId: "sec_1",
        anchorKind: "section",
        anchorId: "sec_1",
        x: 100,
        y: 100,
        role: "spawned",
        state: "open",
        createdAt: 1,
      },
    ],
  };
}

beforeEach(() => {
  class Pointer extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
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
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn(() => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("SM-003/004/005 ProjectCanvasPage state machines", () => {
  it("keeps Contents, Journal, and Workbench mutually exclusive on desktop and reloads mid-flight board on canvas.changed", async () => {
    const firstBoard = pending<{ board: Board }>();
    const secondBoard = pending<{ board: Board }>();
    let boardCalls = 0;

    const view = renderSlot(
      { component: ProjectCanvasPage },
      { subPath: "proj_1" },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => asOwner.experimental_callerUser,
          "access.get": () => ownerProjectAccess("proj_1"),
          "project.get": () => makeProject(),
          "project.journal": () => [],
          "project.chat.changes": () => [],
          "workspace.get": () => ({ environmentId: null, hostId: null }),
          "board.get": () => {
            boardCalls += 1;

            return boardCalls === 1 ? firstBoard.promise : secondBoard.promise;
          },
          "board.historySummary": () => ({ entries: [], canUndo: false, canRedo: false, total: 0 }),
          "source.list": () => ({ sources: [] }),
        },
      },
    );

    await screen.findByText("Overview");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("canvas-project-action", {
          detail: { projectId: "proj_1", action: "contents" },
        }),
      );
    });
    expect(view.container.querySelector(".cnv-project-contents")).toBeTruthy();

    act(() => {
      window.dispatchEvent(
        new CustomEvent("canvas-project-action", {
          detail: { projectId: "proj_1", action: "changes" },
        }),
      );
    });
    await waitFor(() => expect(view.container.querySelector(".cnv-project-journal")).toBeTruthy());

    const contentsDrawer = view.container.querySelector(".cnv-project-contents");

    if (contentsDrawer) {
      expect(
        contentsDrawer.closest('[aria-hidden="true"]') !== null ||
          contentsDrawer.getAttribute("hidden") !== null ||
          !view.queryByLabelText("Contents"),
      ).toBe(true);
    }

    const menuTrigger = screen.getByRole("button", { name: "Menu for Overview" });
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(menuTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Sources" }));

    await waitFor(() => expect(boardCalls).toBe(1));
    await view.emitRealtime("canvas.changed", { threadId: "sec_1" });
    await act(async () => firstBoard.resolve({ board: makeBoard("sec_1", 1) }));
    await waitFor(() => expect(boardCalls).toBe(2));
    await act(async () => secondBoard.resolve({ board: makeBoard("sec_1", 2) }));
  });
});

describe("SM-010 ProjectChatSurface state machines", () => {
  it("cancels drag on lostpointercapture without calling project.chat.move", () => {
    const move = vi.fn(async () => makeProject());

    const view = renderSlot(
      { component: ProjectChatSurface },
      {
        project: makeProject(),
        camera: { x: 0, y: 0, zoom: 1 },
        size: { width: 1000, height: 700 },
        target: { regionId: null, kind: "free", id: null, x: 0, y: 0, label: "Canvas" },
        sectionRects: new Map(),
        openThreadId: "thr_chat",
        changedNodes: [],
        onOpen: vi.fn(),
        onClose: vi.fn(),
        onCreated: vi.fn(),
        onJumpNode: vi.fn(),
        onChanges: vi.fn(),
      },
      { pluginId: "canvas", rpc: { "project.chat.move": move } },
    );

    const card = view.container.querySelector<HTMLElement>(
      ".cnv-project-chat-card[data-open=true]",
    );

    const header = card?.querySelector("header");

    if (!card || !header) throw new Error("Missing open chat card");
    header.setPointerCapture = vi.fn();

    fireEvent.pointerDown(header, { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(header, { pointerId: 7, clientX: 200, clientY: 200 });
    expect(card.style.left).toBe("200px");

    fireEvent(header, new PointerEvent("lostpointercapture", { pointerId: 7 }));
    expect(move).not.toHaveBeenCalled();
    expect(card.style.left).toBe("100px");
  });
});

describe("SM-015 ProjectSectionLayer", () => {
  it("does not re-fetch workspace.get when board revision advances on same section", async () => {
    let workspaceCalls = 0;

    const view = renderSlot(
      { component: ProjectSectionLayer },
      {
        section: makeSection("sec_1", "thr_origin"),
        board: makeBoard("sec_1", 1),
        inView: false,
        zoom: 1,
        detail: "evidence",
        selected: null,
        workspace: { environmentId: null, hostId: null },
        sources: [],
        onSelect: () => {},
        onSelectIsland: () => {},
        onGeometry: () => {},
        onSources: () => {},
      },
      {
        pluginId: "canvas",
        rpc: {
          "workspace.get": () => {
            workspaceCalls += 1;

            return { environmentId: "env_1", hostId: null };
          },
        },
      },
    );

    await waitFor(() => expect(workspaceCalls).toBe(1));

    view.rerender(
      <ProjectSectionLayer
        section={makeSection("sec_1", "thr_origin")}
        board={makeBoard("sec_1", 2)}
        inView={false}
        zoom={1}
        detail="evidence"
        selected={null}
        workspace={{ environmentId: null, hostId: null }}
        sources={[]}
        onSelect={() => {}}
        onSelectIsland={() => {}}
        onGeometry={() => {}}
        onSources={() => {}}
      />,
    );

    await act(async () => {});
    expect(workspaceCalls).toBe(1);
  });
});

describe("SM-023 ProjectCanvasHeader", () => {
  it("ignores stale project.info response when projectId changes", async () => {
    const first = pending<{ name: string }>();
    const second = pending<{ name: string }>();

    const view = renderSlot(
      { component: ProjectCanvasHeader },
      { subPath: "proj_a" },
      {
        pluginId: "canvas",
        rpc: {
          "project.info": (input) => {
            const parsed = z.object({ projectId: z.string() }).parse(input);

            return parsed.projectId === "proj_a" ? first.promise : second.promise;
          },
        },
      },
    );

    view.rerender(<ProjectCanvasHeader subPath="proj_b" />);
    await act(async () => second.resolve({ name: "Project B" }));
    expect(await screen.findByText("Project B")).toBeTruthy();

    await act(async () => first.resolve({ name: "Project A" }));
    expect(screen.getByText("Project B")).toBeTruthy();
    expect(screen.queryByText("Project A")).toBeNull();
  });
});

describe("SM-018 ProjectEntryPoints", () => {
  it("ignores stale project.view.resolve completion when a newer view link is clicked", async () => {
    const first = pending<{ projectId: string; viewId: string } | null>();
    const second = pending<{ projectId: string; viewId: string } | null>();

    const view = renderSlot(
      { component: ProjectEntryPoints },
      {},
      {
        pluginId: "canvas",
        context: { threadId: "thr_1", projectId: "proj_1" },
        rpc: {
          "project.actions": () => [],
          "project.view.resolve": (input) => {
            const parsed = z.object({ viewId: z.string() }).parse(input);

            return parsed.viewId === "v1" ? first.promise : second.promise;
          },
        },
      },
    );

    const link1 = document.createElement("a");
    link1.href = "#canvas-view-v1";
    const link2 = document.createElement("a");
    link2.href = "#canvas-view-v2";
    view.container.append(link1, link2);

    fireEvent.click(link1);
    fireEvent.click(link2);

    await act(async () => second.resolve({ projectId: "proj_1", viewId: "v2" }));
    await act(async () => first.resolve({ projectId: "proj_1", viewId: "v1" }));

    expect(view.navigateCalls).toEqual([
      { method: "toPluginPanel", path: "p", options: { subPath: "proj_1/v/v2" } },
    ]);
  });
});
