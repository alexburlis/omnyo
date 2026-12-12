import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { CanvasRpcContract } from "../contract.ts";
import { accessRealtimeChannel, type AccessListEntry } from "../access-contract.ts";
import { projectSidebarItems } from "../components/project-sidebar.tsx";
import { CanvasModeMenu } from "../components/mode-toggle.tsx";
import { CanvasOverview } from "../components/overview.tsx";
import { ProjectCanvasPage } from "../components/project.tsx";
import { CanvasAccessProvider, useCanvasAccessState } from "../components/access-data.ts";
import { useProjectHistory } from "../components/project-history.tsx";
import { projectRealtimeChannel } from "../project-contract.ts";
import { emptyServerCanvas } from "./fixtures/project-canvas.ts";

const projectId = "p10-member-surfaces";

const member = { userId: "u_priya", role: "member" } as const;

const ownerOnlyLine = "Only the workspace owner can use Canvas in chats for now.";

const projects = [
  {
    id: projectId,
    name: "Private owner project",
    isPersonal: false,
    href: "/project",
    settingsHref: "/settings",
  },
];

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
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ workspaceName: "Northwind Studio" })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function SidebarProbe() {
  const groups = projectSidebarItems.useItems({ projects });

  return <output aria-label="Core Canvas items">{JSON.stringify(groups)}</output>;
}

it("returns no core project items during identity loading or after a member is verified", async () => {
  let resolveViewer: ((value: typeof member) => void) | undefined;

  const viewer = new Promise<typeof member>((resolve) => {
    resolveViewer = resolve;
  });

  type SidebarContract = Pick<
    CanvasRpcContract,
    "access.viewer" | "project.get" | "project.unseen"
  >;

  const rpc: PluginRpcTestHandlers<SidebarContract> = {
    "access.viewer": () => viewer,
    "project.get": () => emptyServerCanvas(projectId),
    "project.unseen": () => ({ sectionIds: [] }),
  };

  const view = renderSlot<Record<string, never>, SidebarContract>(
    { component: SidebarProbe },
    {},
    { pluginId: "canvas", sidebarThreads: { projects }, rpc },
  );

  expect(view.getByLabelText("Core Canvas items").textContent).toBe("[]");
  await act(async () => {
    if (resolveViewer === undefined) throw new Error("Missing identity resolver");
    resolveViewer(member);
  });
  expect(view.getByLabelText("Core Canvas items").textContent).toBe("[]");
  expect(view.rpcCalls.filter((call) => call.method !== "access.viewer")).toEqual([]);
});

it.each(["thread", "new-thread"] as const)(
  "shows the owner-only line instead of a Canvas switch for member %s composers",
  async (kind) => {
    type ModeContract = Pick<CanvasRpcContract, "access.viewer" | "mode.get">;

    const rpc: PluginRpcTestHandlers<ModeContract> = {
      "access.viewer": () => member,
      "mode.get": () => ({ canvas: true, unseen: false, startedBy: "user", movedTo: null }),
    };

    const view = renderSlot<Record<string, never>, ModeContract>(
      { component: CanvasModeMenu },
      {},
      {
        pluginId: "canvas",
        rpc,
        composer: {
          scope: kind === "thread" ? { kind, threadId: "member-chat" } : { kind, projectId },
        },
      },
    );

    expect(await view.findByText(ownerOnlyLine)).toBeTruthy();
    expect(view.queryByRole("switch")).toBeNull();
    expect(
      view.rpcCalls.filter((call) => call.method === "mode.get" || call.method === "mode.off"),
    ).toEqual([]);
  },
);

it.each([
  { projectId: null, teamVisible: true, sharedVisible: true },
  { projectId: "team-canvas", teamVisible: true, sharedVisible: false },
  { projectId: "people-canvas", teamVisible: false, sharedVisible: true },
  { projectId: "unshared", teamVisible: false, sharedVisible: false },
])(
  "scopes the member overview to accessible boards for project $projectId",
  async ({ projectId, teamVisible, sharedVisible }) => {
    const entries: AccessListEntry[] = [
      {
        projectId: "team-canvas",
        projectName: "Team roadmap",
        ownerUserId: "local-owner",
        ownerName: "Riley Chen",
        visibility: "team",
        teamLevel: "edit",
        peopleCount: 3,
        level: "edit",
      },
      {
        projectId: "people-canvas",
        projectName: "Private review",
        ownerUserId: "local-owner",
        ownerName: "Riley Chen",
        visibility: "people",
        teamLevel: "edit",
        peopleCount: 2,
        level: "view",
      },
    ];

    type OverviewContract = Pick<CanvasRpcContract, "access.viewer" | "access.list">;

    const rpc: PluginRpcTestHandlers<OverviewContract> = {
      "access.viewer": () => member,
      "access.list": () => entries,
    };

    const view = renderSlot<Record<string, never>, OverviewContract>(
      { component: CanvasOverview },
      {},
      {
        pluginId: "canvas",
        sidebarThreads: { status: "ready", projects: [], threads: [] },
        projectScope: { projectId },
        rpc,
        sdk: { projects: { list: async () => [] } },
      },
    );

    if (!teamVisible && !sharedVisible) {
      expect(await view.findByText("Nothing is shared with you yet.")).toBeTruthy();
    } else {
      expect(await view.findByText(teamVisible ? "Team roadmap" : "Private review")).toBeTruthy();
    }

    expect(Boolean(view.queryByText("Team roadmap"))).toBe(teamVisible);
    expect(Boolean(view.queryByText("Private review"))).toBe(sharedVisible);
    expect(Boolean(view.queryByText("Northwind Studio"))).toBe(teamVisible);
    expect(Boolean(view.queryByText("Shared with me"))).toBe(sharedVisible);
    expect(Boolean(view.queryByText("from Riley Chen"))).toBe(sharedVisible);
    expect(view.queryByRole("button", { name: "New canvas" })).toBeNull();
    expect(view.rpcCalls.some((call) => call.method === "project.get")).toBe(false);
  },
);

function Page() {
  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <ProjectCanvasPage subPath={projectId} />
    </CompactViewportOverrideProvider>
  );
}

function pageFixture(failure: "access.get" | "project.get" | null) {
  let denied = failure;
  let removed = false;

  const project = {
    ...emptyServerCanvas(projectId),
    revision: 1,
    sections: [
      {
        id: "sec_member_read",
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
  };

  const board = {
    threadId: "sec_member_read",
    revision: 1,
    seenRevision: 1,
    sections: [],
    nodes: [],
    edges: [],
  };

  type PageContract = Pick<
    CanvasRpcContract,
    | "access.viewer"
    | "access.get"
    | "project.get"
    | "project.info"
    | "project.unseen"
    | "board.batch"
    | "board.get"
  >;

  const rpc: PluginRpcTestHandlers<PageContract> = {
    "access.viewer": () => member,
    "access.get": () => {
      if (removed || denied === "access.get") throw new Error("Canvas not found");

      return {
        projectId,
        ownerUserId: "local-owner",
        ownerName: "Riley Chen",
        visibility: "team",
        teamLevel: "view",
        peopleCount: 3,
        people: [],
        level: "view",
        roster: null,
      };
    },
    "project.get": () => {
      if (removed || denied === "project.get") throw new Error("Canvas not found");

      return project;
    },
    "project.info": () => ({ name: "Shared roadmap" }),
    "project.unseen": () => ({ sectionIds: [] }),
    "board.batch": () => ({ entries: [{ key: board.threadId, board }], media: [] }),
    "board.get": () => ({ board }),
  };

  const view = renderSlot<Record<string, never>, PageContract>(
    { component: Page },
    {},
    {
      pluginId: "canvas",
      context: { projectId: null, threadId: null },
      rpc,
      sidebarThreads: { status: "ready", projects: [], threads: [] },
    },
  );

  return {
    view,
    removeAccess: () => {
      removed = true;
    },
    restoreAccess: () => {
      removed = false;
      denied = null;
    },
  };
}

it.each(["access.get", "project.get"] as const)(
  "renders CanvasUnavailable for a %s not-found response and opens the overview on Back",
  async (method) => {
    const { view } = pageFixture(method);
    expect(await view.findByRole("heading", { name: "Canvas not available" })).toBeTruthy();
    expect(view.getByText("It doesn't exist, or it isn't shared with you.")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Back to Canvas" }));
    expect(view.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "p" });
  },
);

it("replaces an already open member canvas when a realtime signal removes access", async () => {
  const test = pageFixture(null);
  expect(
    await test.view.findByText("View only. Ask Riley Chen if you need to edit it."),
  ).toBeTruthy();
  await waitFor(() =>
    expect(test.view.rpcCalls.some((call) => call.method === "project.get")).toBe(true),
  );
  expect(test.view.queryByRole("heading", { name: "Canvas not available" })).toBeNull();
  test.removeAccess();
  await test.view.emitRealtime(accessRealtimeChannel, { projectId });
  expect(await test.view.findByRole("heading", { name: "Canvas not available" })).toBeTruthy();
  expect(test.view.queryByText("View only. Ask Riley Chen if you need to edit it.")).toBeNull();
});

it("restores an open member canvas after access is revoked and regranted on both production channels", async () => {
  const test = pageFixture(null);
  const banner = "View only. Ask Riley Chen if you need to edit it.";
  expect(await test.view.findByText(banner)).toBeTruthy();
  test.removeAccess();
  await test.view.emitRealtime(accessRealtimeChannel, { projectId });
  await test.view.emitRealtime(projectRealtimeChannel, { projectId });
  expect(await test.view.findByRole("heading", { name: "Canvas not available" })).toBeTruthy();
  test.restoreAccess();
  await test.view.emitRealtime(accessRealtimeChannel, { projectId });
  await test.view.emitRealtime(projectRealtimeChannel, { projectId });
  expect(await test.view.findByText(banner)).toBeTruthy();
  expect(test.view.queryByRole("heading", { name: "Canvas not available" })).toBeNull();
});

function HistoryProbe() {
  const remember = useProjectHistory();
  const access = useCanvasAccessState();

  return (
    <>
      <output aria-label="History access">{access?.access?.level}</output>
      <button type="button" onClick={() => void remember(emptyServerCanvas(projectId))}>
        Remember edit
      </button>
    </>
  );
}

function ScopedHistory() {
  return (
    <CanvasAccessProvider projectId={projectId}>
      <HistoryProbe />
    </CanvasAccessProvider>
  );
}

it.each(["undo", "redo"] as const)(
  "blocks recorded project %s before transport after an editor becomes a viewer",
  async (method) => {
    let level: "edit" | "view" = "edit";

    const view = renderSlot(
      { component: ScopedHistory },
      {},
      {
        pluginId: "canvas",
        rpc: {
          "access.get": () => ({
            projectId,
            ownerUserId: "local-owner",
            ownerName: "Riley Chen",
            visibility: "team",
            teamLevel: "edit",
            peopleCount: 3,
            people: [],
            level,
            roster: null,
          }),
          "project.journal": () => [
            {
              id: "saved-edit",
              revision: 0,
              label: "Rename section",
              actor: "human",
              state: "applied",
              createdAt: 1,
            },
          ],
          "project.get": () => emptyServerCanvas(projectId),
          "project.undo": () => emptyServerCanvas(projectId),
          "project.redo": () => emptyServerCanvas(projectId),
        },
      },
    );

    await waitFor(() => expect(view.getByLabelText("History access").textContent).toBe("edit"));
    fireEvent.click(view.getByRole("button", { name: "Remember edit" }));
    await waitFor(() =>
      expect(view.experimental_actionHistory.undoLabels).toEqual(["Rename section"]),
    );

    if (method === "redo") await act(async () => view.experimental_actionHistory.undo());
    level = "view";
    await view.emitRealtime(accessRealtimeChannel, { projectId });
    await waitFor(() => expect(view.getByLabelText("History access").textContent).toBe("view"));
    const before = view.rpcCalls.filter((call) => call.method === `project.${method}`).length;
    await expect(view.experimental_actionHistory[method]()).rejects.toThrow(
      "This canvas is view only.",
    );
    expect(view.rpcCalls.filter((call) => call.method === `project.${method}`)).toHaveLength(
      before,
    );
  },
);
