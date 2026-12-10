// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { PluginContext } from "@/components/plugin/plugin-context";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { createPaneNode, type SplitLayout } from "@/lib/split-layout";
import { experimental_useAppNavigate as useAppNavigate } from "./plugin-sdk-hooks";
import {
  AUTOMATIONS_PLUGIN_ID,
  getAutomationDetailRoutePath,
  getAutomationEditRoutePath,
  getAutomationsRoutePath,
  getSkillDetailRoutePath,
} from "./route-paths";
import {
  getBackEntries,
  getStoredHistorySnapshotCount,
  MAX_HISTORY_SNAPSHOTS,
  registerAppRouteHistorySnapshotController,
  resetAppRouteHistoryForTest,
  type AppRouteHistorySnapshot,
  useRouteStateHistoryNavigation,
} from "./app-route-history";

const TOOL_SKILL_DETAIL_ROUTE = getSkillDetailRoutePath({
  skillId: "skill_review_loop",
});

const TOOL_ROUTE_SEQUENCE = [
  "/skills",
  "/skills/registry",
  TOOL_SKILL_DETAIL_ROUTE,
  "/skills/registry/moss-skills%2Fmoss-notes",
  "/plugins",
  "/plugins/github",
] as const;

function HistoryHarness() {
  const location = useLocation();
  const navigate = useNavigate();

  const { canGoBack, canGoForward, goBack, goForward } =
    useRouteStateHistoryNavigation();

  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <div data-testid="can-go-back">{String(canGoBack)}</div>
      <div data-testid="can-go-forward">{String(canGoForward)}</div>
      <button type="button" onClick={goBack}>
        Back
      </button>
      <button type="button" onClick={goForward}>
        Forward
      </button>
      {TOOL_ROUTE_SEQUENCE.map((path) => (
        <button key={path} type="button" onClick={() => navigate(path)}>
          {path}
        </button>
      ))}
    </div>
  );
}

function RemountableHistoryHarness() {
  const [mounted, setMounted] = useState(true);
  const navigate = useNavigate();

  return (
    <div>
      <button type="button" onClick={() => setMounted((value) => !value)}>
        toggle-harness
      </button>
      <button type="button" onClick={() => navigate("/")}>
        go-home
      </button>
      {mounted ? <HistoryHarness /> : null}
    </div>
  );
}

function SidebarControlsHarness() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <SidebarHistoryNavigationControls />
      {TOOL_ROUTE_SEQUENCE.map((path) => (
        <button key={path} type="button" onClick={() => navigate(path)}>
          {path}
        </button>
      ))}
    </div>
  );
}

const AUTOMATIONS_PLUGIN_PANEL_PATH = "automations";

const AUTOMATION_ROUTE = {
  projectId: "proj_standard",
  automationId: "auto_standard",
} as const;

function PluginNavigationHarness() {
  const location = useLocation();
  const navigate = useNavigate();
  const pluginNavigate = useAppNavigate();
  const detailPath = getAutomationDetailRoutePath(AUTOMATION_ROUTE);
  const editSubPath = `${AUTOMATION_ROUTE.projectId}/${AUTOMATION_ROUTE.automationId}/edit`;
  const detailSubPath = `${AUTOMATION_ROUTE.projectId}/${AUTOMATION_ROUTE.automationId}`;

  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <button type="button" onClick={() => navigate(detailPath)}>
        Open detail
      </button>
      <button
        type="button"
        onClick={() =>
          pluginNavigate.toPluginPanel(AUTOMATIONS_PLUGIN_PANEL_PATH, {
            subPath: editSubPath,
          })
        }
      >
        Edit from detail
      </button>
      <button
        type="button"
        onClick={() =>
          pluginNavigate.toPluginPanel(AUTOMATIONS_PLUGIN_PANEL_PATH, {
            subPath: editSubPath,
          })
        }
      >
        Open direct edit
      </button>
      <button
        type="button"
        onClick={() =>
          pluginNavigate.toCompose({
            initialPrompt: "Edit this automation",
          })
        }
      >
        Redirect edit to compose
      </button>
      <button
        type="button"
        onClick={() =>
          pluginNavigate.toPluginPanel(AUTOMATIONS_PLUGIN_PANEL_PATH, {
            subPath: detailSubPath,
            replace: true,
          })
        }
      >
        Exit edit
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        Native back
      </button>
    </div>
  );
}

function RemountablePluginNavigationHarness() {
  const [mountKey, setMountKey] = useState(0);

  return (
    <>
      <button type="button" onClick={() => setMountKey((value) => value + 1)}>
        Remount plugin
      </button>
      <PluginContext.Provider value={AUTOMATIONS_PLUGIN_ID}>
        <PluginNavigationHarness key={mountKey} />
      </PluginContext.Provider>
    </>
  );
}

async function clickAndExpectPath(label: string, path: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => {
    expect(screen.getByTestId("path").textContent).toBe(path);
  });
}

async function expectSidebarButtonState(
  label: "Go back" | "Go forward",
  disabled: boolean,
) {
  await waitFor(() => {
    expect(
      screen
        .getByRole("button", { name: label })
        .getAttribute("aria-disabled") === "true",
    ).toBe(disabled);
  });
}

describe("useRouteStateHistoryNavigation", () => {
  afterEach(() => {
    cleanup();
    resetAppRouteHistoryForTest();
  });

  it("keeps the stack when the controls remount across sidebar layouts", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <RemountableHistoryHarness />
      </MemoryRouter>,
    );
    await clickAndExpectPath("/skills", "/skills");
    expect(screen.getByTestId("can-go-back").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "toggle-harness" }));
    expect(screen.queryByTestId("can-go-back")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "go-home" }));
    fireEvent.click(screen.getByRole("button", { name: "toggle-harness" }));

    expect(screen.getByTestId("path").textContent).toBe("/");
    expect(screen.getByTestId("can-go-back").textContent).toBe("true");
    await clickAndExpectPath("Back", "/skills");
  });

  it("tracks every Tools route for sidebar back and forward controls", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <HistoryHarness />
      </MemoryRouter>,
    );

    for (const path of TOOL_ROUTE_SEQUENCE) {
      await clickAndExpectPath(path, path);
    }

    expect(screen.getByTestId("can-go-back").textContent).toBe("true");
    expect(screen.getByTestId("can-go-forward").textContent).toBe("false");

    await clickAndExpectPath("Back", "/plugins");
    await clickAndExpectPath(
      "Back",
      "/skills/registry/moss-skills%2Fmoss-notes",
    );
    await clickAndExpectPath("Back", TOOL_SKILL_DETAIL_ROUTE);
    await clickAndExpectPath("Back", "/skills/registry");
    await clickAndExpectPath("Back", "/skills");
    await clickAndExpectPath("Back", "/");

    expect(screen.getByTestId("can-go-back").textContent).toBe("false");
    expect(screen.getByTestId("can-go-forward").textContent).toBe("true");

    await clickAndExpectPath("Forward", "/skills");
    await clickAndExpectPath("Forward", "/skills/registry");
    await clickAndExpectPath("Forward", TOOL_SKILL_DETAIL_ROUTE);
    await clickAndExpectPath(
      "Forward",
      "/skills/registry/moss-skills%2Fmoss-notes",
    );
    await clickAndExpectPath("Forward", "/plugins");
    await clickAndExpectPath("Forward", "/plugins/github");
  });

  it("updates the actual sidebar arrow buttons after Tools route clicks", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <TooltipProvider delayDuration={0}>
          <SidebarControlsHarness />
        </TooltipProvider>
      </MemoryRouter>,
    );

    await expectSidebarButtonState("Go back", true);
    await expectSidebarButtonState("Go forward", true);

    await clickAndExpectPath("/skills", "/skills");

    await expectSidebarButtonState("Go back", false);
    await expectSidebarButtonState("Go forward", true);

    await clickAndExpectPath(TOOL_SKILL_DETAIL_ROUTE, TOOL_SKILL_DETAIL_ROUTE);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Go back" }), {
      button: 2,
    });

    const backMenu = await screen.findByRole("menu", {
      name: "Go back options",
    });

    expect(backMenu.textContent).toContain("History");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Go back/ }));
    await waitFor(() => {
      expect(screen.getByTestId("path").textContent).toBe("/skills");
    });

    await expectSidebarButtonState("Go forward", false);
  });

  it("redirects remounted automation edit routes without duplicate history entries", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[getAutomationsRoutePath()]}>
          <RemountablePluginNavigationHarness />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const detailPath = getAutomationDetailRoutePath(AUTOMATION_ROUTE);
    const editPath = getAutomationEditRoutePath(AUTOMATION_ROUTE);

    await clickAndExpectPath("Open detail", detailPath);
    await clickAndExpectPath("Edit from detail", editPath);
    await clickAndExpectPath("Remount plugin", editPath);
    await clickAndExpectPath("Redirect edit to compose", "/");
    await clickAndExpectPath("Native back", detailPath);
    await clickAndExpectPath("Native back", getAutomationsRoutePath());

    await clickAndExpectPath("Open direct edit", editPath);
    await clickAndExpectPath("Remount plugin", editPath);
    await clickAndExpectPath("Redirect edit to compose", "/");
    await clickAndExpectPath("Native back", getAutomationsRoutePath());
  });
});

function threadLayout(threadIds: string[], focusedIndex = 0): SplitLayout {
  if (threadIds.length === 1) {
    return {
      version: 2,
      root: createPaneNode("pane-1", {
        kind: "thread",
        projectId: "proj-1",
        threadId: threadIds[0]!,
      }),
      focusedPaneId: "pane-1",
    };
  }

  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: threadIds.map(() => 1 / threadIds.length),
      children: threadIds.map((threadId, index) =>
        createPaneNode(`pane-${index + 1}`, {
          kind: "thread",
          projectId: "proj-1",
          threadId,
        }),
      ),
    },
    focusedPaneId: `pane-${focusedIndex + 1}`,
  };
}

function SnapshotHarness({
  stateRef,
}: {
  stateRef: { current: AppRouteHistorySnapshot };
}) {
  const location = useLocation();
  const navigate = useNavigate();

  const unregister = useState(() =>
    registerAppRouteHistorySnapshotController({
      capture: ({ url }) => ({
        ...stateRef.current,
        title: `Title ${url}`,
      }),
      restore: (snapshot) => {
        stateRef.current = {
          layout: snapshot.layout,
          rightPanelOpen: snapshot.rightPanelOpen,
          scope: snapshot.scope,
          ...(snapshot.title ? { title: snapshot.title } : {}),
        };
      },
    }),
  )[0];

  const { canGoBack, canGoForward, goBack, goForward } =
    useRouteStateHistoryNavigation();

  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <div data-testid="back-count">{getBackEntries().length}</div>
      <div data-testid="can-go-back">{String(canGoBack)}</div>
      <div data-testid="can-go-forward">{String(canGoForward)}</div>
      <button type="button" onClick={goBack}>
        Back
      </button>
      <button type="button" onClick={goForward}>
        Forward
      </button>
      <button
        type="button"
        onClick={() => {
          stateRef.current = {
            layout: threadLayout(["thr-2"]),
            rightPanelOpen: false,
            scope: { kind: "project", projectId: "proj-2" },
          };
          navigate("/projects/proj-2/threads/thr-2");
        }}
      >
        click-here
      </button>
      <button
        type="button"
        onClick={() => {
          stateRef.current = {
            layout: threadLayout(["thr-1", "thr-2"], 1),
            rightPanelOpen: true,
            scope: { kind: "project", projectId: "proj-1" },
          };
          navigate("/projects/proj-1/threads/thr-2");
        }}
      >
        open-beside
      </button>
      <button
        type="button"
        onClick={() => {
          stateRef.current = {
            ...stateRef.current,
            layout: threadLayout(["thr-1"]),
          };
          navigate("/projects/proj-1/threads/thr-1");
        }}
      >
        close-unfocused-pane
      </button>
      <button
        type="button"
        onClick={() => {
          const nextIndex = Math.random();
          const path = `/projects/proj-1/threads/t-${nextIndex}`;
          stateRef.current = {
            ...stateRef.current,
            layout: threadLayout([`t-${nextIndex}`]),
          };
          navigate(path);
        }}
      >
        push-random
      </button>
      <button type="button" onClick={() => unregister()}>
        unregister
      </button>
    </div>
  );
}

describe("useRouteStateHistoryNavigation snapshots", () => {
  afterEach(() => {
    cleanup();
    resetAppRouteHistoryForTest();
  });

  it("restores the replaced item, scope, and right panel on Back after click-here", async () => {
    const stateRef: { current: AppRouteHistorySnapshot } = {
      current: {
        layout: threadLayout(["thr-1"]),
        rightPanelOpen: true,
        scope: { kind: "inbox" },
      },
    };

    render(
      <MemoryRouter initialEntries={["/projects/proj-1/threads/thr-1"]}>
        <SnapshotHarness stateRef={stateRef} />
      </MemoryRouter>,
    );

    await clickAndExpectPath("click-here", "/projects/proj-2/threads/thr-2");
    expect(getBackEntries()[0]?.title).toBe(
      "Title /projects/proj-1/threads/thr-1",
    );

    await clickAndExpectPath("Back", "/projects/proj-1/threads/thr-1");
    expect(stateRef.current.layout).toEqual(threadLayout(["thr-1"]));
    expect(stateRef.current.rightPanelOpen).toBe(true);
    expect(stateRef.current.scope).toEqual({ kind: "inbox" });
  });

  it("removes the split pane on Back after Cmd-click open beside", async () => {
    const stateRef: { current: AppRouteHistorySnapshot } = {
      current: {
        layout: threadLayout(["thr-1"]),
        rightPanelOpen: false,
        scope: { kind: "inbox" },
      },
    };

    render(
      <MemoryRouter initialEntries={["/projects/proj-1/threads/thr-1"]}>
        <SnapshotHarness stateRef={stateRef} />
      </MemoryRouter>,
    );

    await clickAndExpectPath("open-beside", "/projects/proj-1/threads/thr-2");
    expect(stateRef.current.layout?.root.type).toBe("split");

    await clickAndExpectPath("Back", "/projects/proj-1/threads/thr-1");
    expect(stateRef.current.layout?.root.type).toBe("pane");
    expect(stateRef.current.layout).toEqual(threadLayout(["thr-1"]));
  });

  it("enables Back and restores snapshot when closing an unfocused pane keeps the same URL", async () => {
    const stateRef: { current: AppRouteHistorySnapshot } = {
      current: {
        layout: threadLayout(["thr-1", "thr-2"], 0),
        rightPanelOpen: false,
        scope: { kind: "inbox" },
      },
    };

    render(
      <MemoryRouter initialEntries={["/projects/proj-1/threads/thr-1"]}>
        <SnapshotHarness stateRef={stateRef} />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "close-unfocused-pane" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("can-go-back").textContent).toBe("true");
    });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => {
      expect(stateRef.current.layout?.root.type).toBe("split");
    });
  });

  it("caps in-memory snapshots at 50 and jump list at 12", () => {
    const stateRef: { current: AppRouteHistorySnapshot } = {
      current: {
        layout: threadLayout(["thr-0"]),
        rightPanelOpen: false,
        scope: { kind: "inbox" },
      },
    };

    render(
      <MemoryRouter initialEntries={["/projects/proj-1/threads/thr-0"]}>
        <SnapshotHarness stateRef={stateRef} />
      </MemoryRouter>,
    );

    for (let index = 0; index < MAX_HISTORY_SNAPSHOTS + 10; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: "push-random" }));
    }

    expect(getStoredHistorySnapshotCount()).toBe(MAX_HISTORY_SNAPSHOTS);
    expect(screen.getByTestId("back-count").textContent).toBe("12");
  });
});
