import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { Board, CanvasRpcContract } from "../contract.ts";
import type { ProjectCanvas } from "../project-contract.ts";
import { boardAddressKey } from "../board-contract.ts";
import { ProjectCanvasPage } from "../components/project.tsx";
import { emptyServerCanvas } from "./fixtures/project-canvas.ts";

const projectId = "p10-shared-project";

const projectName = "Shared roadmap";

const sectionNames = ["Planning", "Decisions"];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("__OMNYO_PLUGIN_ID__", "canvas");
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains("cnv-board")) this.callback([], this);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(844);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 844),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function MemberPage({ subPath }: { subPath: string }) {
  return (
    <CompactViewportOverrideProvider isCompactViewport>
      <ProjectCanvasPage subPath={subPath} />
    </CompactViewportOverrideProvider>
  );
}

it("opens a shared canvas and uses its RPC title with no projects in the member's core sidebar", async () => {
  const project: ProjectCanvas = {
    ...emptyServerCanvas(projectId),
    revision: 2,
    sections: sectionNames.map((title, index) => ({
      id: `sec_member_${index}`,
      projectId,
      title,
      question: null,
      x: index * 1400,
      y: 0,
      order: index,
      locked: false,
      archivedAt: null,
      originThreadId: null,
      createdBy: "human",
      createdAt: 1,
    })),
  };

  const boards = new Map(
    project.sections.map((section) => [
      section.id,
      {
        threadId: section.id,
        revision: 1,
        seenRevision: 1,
        sections: [],
        nodes: [],
        edges: [],
      } satisfies Board,
    ]),
  );

  type MemberContract = Pick<
    CanvasRpcContract,
    | "access.viewer"
    | "access.get"
    | "project.get"
    | "project.info"
    | "project.unseen"
    | "board.batch"
    | "board.get"
  >;

  const rpc: PluginRpcTestHandlers<MemberContract> = {
    "access.viewer": () => ({ userId: "u_priya", role: "member" }),
    "access.get": () => ({
      projectId,
      ownerUserId: "local-owner",
      ownerName: "Riley Chen",
      visibility: "team",
      teamLevel: "view",
      people: [],
      peopleCount: 3,
      level: "view",
      roster: null,
    }),
    "project.get": () => project,
    "project.info": () => ({ name: projectName }),
    "project.unseen": () => ({ sectionIds: [] }),
    "board.batch": ({ boards: references }) => ({
      entries: references.map((board) => {
        const key = boardAddressKey({ board });

        return { key, board: boards.get(key) ?? null };
      }),
      media: [],
    }),
    "board.get": (input) => ({ board: boards.get(boardAddressKey(input)) ?? null }),
  };

  const view = renderSlot<{ subPath: string }, MemberContract>(
    { component: MemberPage },
    { subPath: projectId },
    {
      pluginId: "canvas",
      context: { projectId: null, threadId: null },
      sidebarThreads: { status: "ready", projects: [], threads: [] },
      sdk: { projects: { list: async () => [] } },
      rpc,
    },
  );

  const contents = await screen.findByRole("dialog", { name: "Contents" });
  expect(await within(contents).findByText(`${projectName} · Contents`)).toBeTruthy();

  for (const name of sectionNames)
    expect(within(contents).getByRole("treeitem", { name })).toBeTruthy();
  expect(view.rpcCalls).toContainEqual({ method: "project.info", input: { projectId } });
  expect(view.rpcCalls).toContainEqual({ method: "project.get", input: { projectId } });
  expect(view.navigateCalls).toEqual([]);
  expect(view.queryByRole("alert")).toBeNull();
});
