import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import {
  CanvasSidebar,
  CanvasSidebarView,
  canvasListForScope,
  groupCanvases,
} from "../components/canvas-sidebar";
import type { AccessListEntry } from "../access-contract";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ workspaceName: "Northwind Studio" })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const owner = { userId: "local-owner", role: "owner" as const };

const priya = { userId: "u_priya", role: "member" as const };

function entry(projectId: string, overrides: Partial<AccessListEntry> = {}): AccessListEntry {
  return {
    projectId,
    projectName: projectId,
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility: "private",
    teamLevel: "edit",
    peopleCount: 1,
    level: "owner",
    ...overrides,
  };
}

const privateCanvas = entry("private", { projectName: "Private designs" });

const teamCanvas = entry("team", {
  projectName: "Team designs",
  visibility: "team",
  peopleCount: 3,
});

const peopleCanvas = entry("people", {
  projectName: "Shared sketches",
  visibility: "people",
  peopleCount: 3,
  level: "view",
});

describe("Canvas sidebar grouping", () => {
  it.each([
    { projectId: null, expected: [privateCanvas, teamCanvas, peopleCanvas] },
    { projectId: "team", expected: [teamCanvas] },
    { projectId: "unshared", expected: [] },
  ])("filters accessible canvases for project $projectId", ({ projectId, expected }) => {
    expect(canvasListForScope([privateCanvas, teamCanvas, peopleCanvas], projectId)).toEqual(
      expected,
    );
  });
  it("keeps every owned canvas in Mine with private defaults for uninitialized projects", () => {
    const groups = groupCanvases({
      viewer: owner,
      entries: [privateCanvas, teamCanvas, peopleCanvas],
      ownerProjects: [
        { id: "private", name: "Private designs" },
        { id: "team", name: "Team designs" },
        { id: "new", name: "New" },
      ],
    });

    expect(groups.mine.map((canvas) => canvas.projectId)).toEqual([
      "private",
      "team",
      "new",
      "people",
    ]);
    expect(groups.mine.find((canvas) => canvas.projectId === "new")).toMatchObject({
      visibility: "private",
      level: "owner",
      peopleCount: 1,
    });
    expect(groups.team).toEqual([]);
    expect(groups.shared).toEqual([]);
  });
  it("puts a member's team and people canvases in separate groups exactly once", () => {
    const groups = groupCanvases({
      viewer: priya,
      entries: [teamCanvas, peopleCanvas],
      ownerProjects: [{ id: "foreign", name: "Do not expose" }],
    });

    expect(groups.mine).toEqual([]);
    expect(groups.team).toEqual([teamCanvas]);
    expect(groups.shared).toEqual([peopleCanvas]);
  });
  it("renders owner audience labels and hides empty member groups", () => {
    const groups = groupCanvases({
      viewer: owner,
      entries: [privateCanvas, teamCanvas],
      ownerProjects: [],
    });

    const view = renderSlot(
      {
        component: () => (
          <CanvasSidebarView
            groups={groups}
            teamName="Northwind Studio"
            activeProjectId="private"
            error={null}
            onOpen={() => {}}
            onRetry={() => {}}
          />
        ),
      },
      {},
    );

    expect(view.getByRole("region", { name: "Mine" })).toBeTruthy();
    expect(view.getByText("Only you")).toBeTruthy();
    expect(view.getByText("Everyone in Northwind Studio")).toBeTruthy();
    expect(view.queryByRole("region", { name: "Shared with me" })).toBeNull();
    expect(
      view.getByRole("button", { name: /Private designs/u }).getAttribute("aria-current"),
    ).toBe("page");
  });
  it("renders shared-owner names, counts and access levels", () => {
    const groups = groupCanvases({
      viewer: priya,
      entries: [{ ...teamCanvas, level: "edit" }, peopleCanvas],
      ownerProjects: [],
    });

    const view = renderSlot(
      {
        component: () => (
          <CanvasSidebarView
            groups={groups}
            teamName="Northwind Studio"
            activeProjectId={null}
            error={null}
            onOpen={() => {}}
            onRetry={() => {}}
          />
        ),
      },
      {},
    );

    expect(view.getByRole("region", { name: "Northwind Studio" })).toBeTruthy();
    expect(view.getByText("Can edit")).toBeTruthy();
    expect(view.getByRole("region", { name: "Shared with me" })).toBeTruthy();
    expect(view.getByText("from Riley Chen")).toBeTruthy();
    expect(view.getByText("3 people")).toBeTruthy();
    expect(view.queryByRole("button", { name: /New canvas/u })).toBeNull();
  });
  it("shows empty state or an actionable load error", () => {
    const groups = { mine: [], team: [], shared: [] };
    const retry = vi.fn();

    const Empty = () => (
      <CanvasSidebarView
        groups={groups}
        teamName={null}
        activeProjectId={null}
        error={null}
        onOpen={() => {}}
        onRetry={retry}
      />
    );

    const empty = renderSlot({ component: Empty }, {});
    expect(empty.getByText("Nothing is shared with you yet.")).toBeTruthy();
    empty.unmount();

    const ErrorView = () => (
      <CanvasSidebarView
        groups={groups}
        teamName={null}
        activeProjectId={null}
        error="Request failed"
        onOpen={() => {}}
        onRetry={retry}
      />
    );

    const failure = renderSlot({ component: ErrorView }, {});
    expect(failure.getByRole("alert").textContent).toContain("Couldn't load canvases.");
    fireEvent.click(failure.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it("recovers the canvas list after the viewer request times out", async () => {
    const viewer = vi
      .fn()
      .mockRejectedValueOnce(new Error("The page took too long to load."))
      .mockResolvedValue(priya);

    const view = renderSlot(
      { component: CanvasSidebar },
      { subPath: "", onNavigate: vi.fn() },
      { pluginId: "canvas", rpc: { "access.viewer": viewer, "access.list": () => [teamCanvas] } },
    );

    expect((await view.findByRole("alert")).textContent).toContain("too long to load");
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByRole("button", { name: /Team designs/u });
    expect(viewer).toHaveBeenCalledTimes(2);
  });

  it.each([
    { projectId: "private", names: ["Private designs"] },
    { projectId: "new", names: ["New project"] },
    { projectId: null, names: ["Private designs", "New project", "Team designs"] },
  ])("shows the owner's accessible boards for project $projectId", async ({ projectId, names }) => {
    const view = renderSlot(
      { component: CanvasSidebar },
      { subPath: "", onNavigate: () => {} },
      {
        pluginId: "canvas",
        projectScope: { projectId },
        sidebarThreads: {
          projects: [
            {
              id: "new",
              name: "New project",
              isPersonal: false,
              href: "/projects/new",
              settingsHref: "/projects/new/settings",
            },
          ],
        },
        rpc: {
          "access.viewer": () => owner,
          "access.list": () => [privateCanvas, teamCanvas],
        },
      },
    );

    await waitFor(() => {
      for (const title of ["Private designs", "New project", "Team designs"]) {
        expect(Boolean(view.queryByText(title))).toBe(names.includes(title));
      }
    });
  });
  it("opens the canonical project route and closes the host sidebar", async () => {
    const onNavigate = vi.fn();

    const view = renderSlot(
      { component: CanvasSidebar },
      { subPath: "", onNavigate },
      {
        pluginId: "canvas",
        rpc: {
          "access.viewer": () => priya,
          "access.list": () => [{ ...teamCanvas, level: "edit" }],
        },
      },
    );

    fireEvent.click(await view.findByRole("button", { name: /Team designs/u }));
    expect(view.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "p",
      options: { subPath: "team" },
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        view.rpcCalls.every(
          (call) => call.method === "access.viewer" || call.method === "access.list",
        ),
      ).toBe(true),
    );
  });
});
