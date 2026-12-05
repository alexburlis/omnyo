import { useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { canvasNodeSchema, type Board, type CanvasRpcContract } from "../contract.ts";
import type { CanvasAccessResult, AccessLevel } from "../access-contract.ts";
import type { ProjectCanvas } from "../project-contract.ts";
import { ProjectCanvasPage } from "../components/project.tsx";
import { ProjectCanvasHeader } from "../components/project-header.tsx";
import {
  CanvasAccessProvider,
  useCanvasCapabilities,
  useCanvasRpc,
} from "../components/access-data.ts";
import { emptyServerCanvas } from "./fixtures/project-canvas.ts";
import { team } from "./caller.ts";

const projectId = "p10-view-only";

const sectionId = "sec_readable";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("canvas.project.contents", "open");
  vi.stubGlobal("__OMNYO_PLUGIN_ID__", "canvas");
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ workspaceName: "Northwind Studio" })),
  );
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
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 700),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function access(level: AccessLevel): CanvasAccessResult {
  return {
    projectId,
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility: "team",
    teamLevel: level === "view" ? "view" : "edit",
    peopleCount: 3,
    people: [],
    level,
    roster: level === "owner" ? team : null,
  };
}

function Page({ compact }: { compact: boolean }) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <ProjectCanvasHeader subPath={`${projectId}/s/${sectionId}`} />
      <ProjectCanvasPage subPath={`${projectId}/s/${sectionId}`} />
    </CompactViewportOverrideProvider>
  );
}

function pageFixture(level: AccessLevel, compact = false) {
  const project: ProjectCanvas = {
    ...emptyServerCanvas(projectId),
    revision: 3,
    sections: [
      {
        id: sectionId,
        projectId,
        title: "Shared section",
        question: null,
        x: 0,
        y: 0,
        order: 0,
        locked: false,
        archivedAt: null,
        originThreadId: null,
        createdBy: "human",
        createdAt: 1,
      },
    ],
    chats: [
      {
        threadId: "owner-chat",
        projectId,
        regionId: sectionId,
        anchorKind: "section",
        anchorId: sectionId,
        x: 0,
        y: 0,
        role: "spawned",
        state: "open",
        createdAt: 1,
      },
    ],
  };

  const board: Board = {
    threadId: sectionId,
    revision: 3,
    seenRevision: 0,
    sections: ["Evidence"],
    edges: [],
    nodes: [
      canvasNodeSchema.parse({
        id: "shared-note",
        kind: "note",
        title: "Shared proposal",
        body: "Readable shared content",
        order: 0,
        section: "Evidence",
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
        updatedRevision: 3,
        updatedAt: 1,
      }),
    ],
  };

  type PageContract = Pick<
    CanvasRpcContract,
    | "access.viewer"
    | "access.get"
    | "project.get"
    | "project.info"
    | "project.unseen"
    | "project.journal"
    | "board.batch"
    | "board.get"
    | "board.markSeen"
    | "render.report"
    | "board.historySummary"
    | "source.list"
  >;

  const rpc: PluginRpcTestHandlers<PageContract> = {
    "access.viewer": () =>
      level === "owner"
        ? { userId: "local-owner", role: "owner" }
        : { userId: "u_priya", role: "member" },
    "access.get": () => access(level),
    "project.get": () => project,
    "project.info": () => ({ name: "Shared roadmap" }),
    "project.unseen": () => ({ sectionIds: [sectionId] }),
    "project.journal": () => [
      {
        id: "owner-change",
        revision: 3,
        actor: "human",
        label: "Owner's section update",
        createdAt: 1,
        state: "applied",
      },
    ],
    "board.batch": () => ({ entries: [{ key: sectionId, board }], media: [] }),
    "board.get": () => ({ board }),
    "board.markSeen": (input) => ({ seenRevision: input.revision }),
    "render.report": (input) => ({ accepted: input.reports.length }),
    "board.historySummary": () => ({ entries: [], total: 0, canUndo: false, canRedo: false }),
    "source.list": () => ({ sources: [] }),
  };

  return renderSlot<{ compact: boolean }, PageContract>(
    { component: Page },
    { compact },
    {
      pluginId: "canvas",
      rpc,
      sidebarThreads: { status: "ready", projects: [], threads: [] },
      sdk: { projects: { list: async () => [] } },
    },
  );
}

async function waitForReportingWindow() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  });
}

it.each([false, true])(
  "renders a viewer's content with no editing controls when compact is %s",
  async (compact) => {
    const view = pageFixture("view", compact);
    expect(await view.findByText("View only. Ask Riley Chen if you need to edit it.")).toBeTruthy();
    const proposal = await view.findByRole("article", { name: "Note: Shared proposal" });
    expect(within(proposal).getByText("Readable shared content")).toBeTruthy();

    for (const name of [
      "Save view",
      "Sources",
      "Add section",
      "Add a chat’s board",
      "Undo",
      "Redo",
      "Menu for Shared section",
    ])
      expect(view.queryByRole("button", { name }), name).toBeNull();
    expect(view.container.querySelector(".cnv-project-chat-layer")).toBeNull();
    expect(view.queryByRole("region", { name: "Chats" })).toBeNull();
    const root = view.getByRole("region", { name: "Project canvas" });
    fireEvent.keyDown(root, { key: "b" });
    expect(view.queryByRole("dialog", { name: "Save canvas item" })).toBeNull();
    expect(view.queryByRole("complementary", { name: "Save canvas item" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Project changes" }));
    expect(await screen.findByText("Owner's section update")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(view.queryByRole("button", { name: "Redo" })).toBeNull();
    root.dispatchEvent(new Event("canvas-frame-report", { bubbles: true }));
    await waitForReportingWindow();
    expect(
      view.rpcCalls.filter(
        (call) => call.method === "board.markSeen" || call.method === "render.report",
      ),
    ).toEqual([]);
  },
);

it("allows editor controls while suppressing chats and owner-only seen/render traffic", async () => {
  const view = pageFixture("edit");
  const proposal = await view.findByRole("article", { name: "Note: Shared proposal" });
  expect(within(proposal).getByText("Readable shared content")).toBeTruthy();
  expect(view.getByRole("button", { name: "Save view" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Add section" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Add a chat’s board" })).toBeNull();
  expect(view.container.querySelector(".cnv-project-chat-layer")).toBeNull();
  expect(view.queryByRole("region", { name: "Chats" })).toBeNull();
  view
    .getByRole("region", { name: "Project canvas" })
    .dispatchEvent(new Event("canvas-frame-report", { bubbles: true }));
  await waitForReportingWindow();
  expect(
    view.rpcCalls.filter(
      (call) => call.method === "board.markSeen" || call.method === "render.report",
    ),
  ).toEqual([]);
});

it("keeps owner seen markers, render reports and the chat layer active as a positive control", async () => {
  const view = pageFixture("owner", true);
  const proposal = await view.findByRole("article", { name: "Note: Shared proposal" });
  expect(within(proposal).getByText("Readable shared content")).toBeTruthy();
  expect(view.container.querySelector(".cnv-project-chat-layer")).toBeTruthy();
  await waitFor(() =>
    expect(view.rpcCalls.some((call) => call.method === "board.markSeen")).toBe(true),
  );
  await waitFor(() =>
    expect(view.rpcCalls.some((call) => call.method === "render.report")).toBe(true),
  );
});

function RpcProbe({ operation }: { operation: "add" | "join" }) {
  const rpc = useCanvasRpc();
  const { level } = useCanvasCapabilities();
  const [result, setResult] = useState("");

  return (
    <>
      <span>Capability {level ?? "loading"}</span>
      <button
        type="button"
        disabled={level === null}
        onClick={() => {
          const pending =
            operation === "add"
              ? rpc.call("node.add", {
                  board: { sectionId },
                  nodes: [{ id: "new-note", kind: "note", title: "New note" }],
                })
              : rpc.call("project.join", { projectId, threadId: "member-chat", sectionId });

          void pending.then(
            () => setResult("Allowed"),
            (error: Error) => setResult(error.message),
          );
        }}
      >
        Try operation
      </button>
      <output aria-label="RPC result">{result}</output>
    </>
  );
}

function GuardedProbe({ operation }: { operation: "add" | "join" }) {
  return (
    <CanvasAccessProvider projectId={projectId}>
      <RpcProbe operation={operation} />
    </CanvasAccessProvider>
  );
}

function probeFixture(level: "view" | "edit", operation: "add" | "join") {
  type ProbeContract = Pick<CanvasRpcContract, "access.get" | "node.add" | "project.join">;

  const rpc: PluginRpcTestHandlers<ProbeContract> = {
    "access.get": () => access(level),
    "node.add": () => ({ revision: 4, changeId: "new-change", added: ["new-note"] }),
    "project.join": () => emptyServerCanvas(projectId),
  };

  return renderSlot<{ operation: "add" | "join" }, ProbeContract>(
    { component: GuardedProbe },
    { operation },
    { pluginId: "canvas", rpc },
  );
}

it.each([
  { level: "view", operation: "add", message: "This canvas is view only." },
  { level: "edit", operation: "join", message: "Only the canvas owner can do that." },
] as const)(
  "rejects a $level $operation through useCanvasRpc without reaching the transport",
  async ({ level, operation, message }) => {
    const view = probeFixture(level, operation);
    await view.findByText(`Capability ${level}`);
    fireEvent.click(view.getByRole("button", { name: "Try operation" }));
    await waitFor(() => expect(view.getByLabelText("RPC result").textContent).toBe(message));
    expect(view.rpcCalls.filter((call) => call.method !== "access.get")).toEqual([]);
  },
);

it("allows an editor's node write through the same scoped RPC hook", async () => {
  const view = probeFixture("edit", "add");
  await view.findByText("Capability edit");
  fireEvent.click(view.getByRole("button", { name: "Try operation" }));
  await waitFor(() => expect(view.getByLabelText("RPC result").textContent).toBe("Allowed"));
  expect(view.rpcCalls).toContainEqual({
    method: "node.add",
    input: { board: { sectionId }, nodes: [{ id: "new-note", kind: "note", title: "New note" }] },
  });
});
