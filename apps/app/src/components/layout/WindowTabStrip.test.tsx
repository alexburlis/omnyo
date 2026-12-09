// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  RouteNavigationProvider,
  useIsRouteNavigationPending,
} from "@/components/ui/app-route-anchor";
import { RouteNavigationIndicator } from "@/components/ui/route-navigation-indicator";
import {
  resetAppRouteHistoryForTest,
  useRouteStateHistoryNavigation,
} from "@/lib/app-route-history";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import { windowTabsAtom } from "@/lib/window-tabs/atoms";
import type { WindowTabsState } from "@/lib/window-tabs/types";
import { WindowTabCommandHandlers } from "./WindowTabCommandHandlers";
import { WindowTabNewButton, WindowTabStrip } from "./WindowTabStrip";

type Store = ReturnType<typeof createStore>;

const FIRST_ROUTE = "/settings";

const SECOND_ROUTE = "/automations";

function HistoryRecorder() {
  useRouteStateHistoryNavigation();

  return null;
}

const ROUTE_TITLES: Readonly<Record<string, string>> = {
  [FIRST_ROUTE]: "Settings",
  [SECOND_ROUTE]: "Automations",
};

function TitledCommandHandlers() {
  const { pathname } = useLocation();

  return (
    <WindowTabCommandHandlers activeTitle={ROUTE_TITLES[pathname] ?? ""} />
  );
}

const pendingSamples: boolean[] = [];

function NavigationPendingProbe() {
  const isPending = useIsRouteNavigationPending();
  pendingSamples.push(isPending);

  return <output data-testid="navigation-pending">{String(isPending)}</output>;
}

function CurrentPath() {
  const location = useLocation();

  return (
    <>
      <output data-testid="current-path">{location.pathname}</output>
      <output data-testid="current-key">{location.key}</output>
      <output data-testid="current-state">
        {JSON.stringify(location.state ?? null)}
      </output>
    </>
  );
}

function RootComposeProjectProbe() {
  const [projectId] = useRootComposeProjectId();

  return <output data-testid="root-compose-project">{projectId}</output>;
}

function twoTabs(): WindowTabsState {
  return {
    tabs: [
      { id: "tab-settings", url: FIRST_ROUTE, title: "Settings" },
      { id: "tab-automations", url: SECOND_ROUTE, title: "Automations" },
    ],
    activeTabId: "tab-settings",
  };
}

function renderStrip(
  store: Store,
  {
    compact = false,
    initialEntries = [FIRST_ROUTE],
  }: { compact?: boolean; initialEntries?: string[] } = {},
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Provider store={store}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <TooltipProvider>
            <MemoryRouter initialEntries={initialEntries}>
              <RouteNavigationProvider>
                <RouteNavigationIndicator />
                <NavigationPendingProbe />
                <HistoryRecorder />
                <TitledCommandHandlers />
                <CurrentPath />
                <RootComposeProjectProbe />
                <WindowTabNewButton />
                <WindowTabStrip hidden={false} />
              </RouteNavigationProvider>
            </MemoryRouter>
          </TooltipProvider>
        </CompactViewportOverrideProvider>
      </Provider>
    </QueryClientProvider>,
  );
}

function tabIds(store: Store): string[] {
  return store.get(windowTabsAtom)?.tabs.map((tab) => tab.id) ?? [];
}

beforeEach(() => {
  pendingSamples.length = 0;
  resetAppRouteHistoryForTest();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  resetAppRouteHistoryForTest();
});

describe("WindowTabStrip", () => {
  it("shows only the New tab button while one tab is open", async () => {
    const store = createStore();
    renderStrip(store);

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });
    expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("opens New chat in a new tab and shows the strip without pending transition", async () => {
    const store = createStore();
    renderStrip(store);

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    const tabs = await screen.findAllByRole("tab");

    expect(tabs).toHaveLength(2);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]?.textContent).toContain("New chat");
    expect(store.get(windowTabsAtom)?.tabs.map((tab) => tab.url)).toEqual([
      FIRST_ROUTE,
      "/",
    ]);
    expect(screen.getByTestId("current-path").textContent).toBe("/");
    expect(screen.getByTestId("current-state").textContent).toBe(
      JSON.stringify({ focusPrompt: true }),
    );
    expect(pendingSamples).not.toContain(true);
    expect(screen.queryByTestId("route-navigation-indicator")).toBeNull();
  });

  it("opens a second New chat tab without navigating when already on New chat, and switches back synchronously", async () => {
    const store = createStore();
    renderStrip(store, { initialEntries: ["/"] });

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });

    const initialKey = screen.getByTestId("current-key").textContent;

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    const tabs = await screen.findAllByRole("tab");
    const firstTabId = tabIds(store)[0];
    const secondTabId = tabIds(store)[1];

    expect(tabs).toHaveLength(2);
    expect(store.get(windowTabsAtom)?.tabs.map((tab) => tab.url)).toEqual([
      "/",
      "/",
    ]);
    expect(store.get(windowTabsAtom)?.activeTabId).toBe(secondTabId);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);

    fireEvent.click(tabs[0]);

    expect(store.get(windowTabsAtom)?.activeTabId).toBe(firstTabId);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("current-path").textContent).toBe("/");
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);
    expect(pendingSamples).not.toContain(true);
    expect(screen.queryByTestId("route-navigation-indicator")).toBeNull();
  });

  it("duplicates a tab without navigating and switches back to the original tab synchronously", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    const initialKey = screen.getByTestId("current-key").textContent;

    fireEvent.contextMenu(screen.getByRole("tab", { name: "Settings" }), {
      button: 2,
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Duplicate tab" }),
    );

    const tabs = screen.getAllByRole("tab");

    expect(tabs).toHaveLength(3);
    expect(store.get(windowTabsAtom)?.tabs.map((tab) => tab.url)).toEqual([
      FIRST_ROUTE,
      FIRST_ROUTE,
      SECOND_ROUTE,
    ]);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);

    fireEvent.click(tabs[0]);

    expect(store.get(windowTabsAtom)?.activeTabId).toBe("tab-settings");
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);
    expect(pendingSamples).not.toContain(true);
  });

  it("closes an active duplicated tab without navigating when its neighbour shares the URL", async () => {
    const store = createStore();
    store.set(windowTabsAtom, {
      tabs: [
        { id: "tab-settings-1", url: FIRST_ROUTE, title: "Settings" },
        { id: "tab-settings-2", url: FIRST_ROUTE, title: "Settings" },
      ],
      activeTabId: "tab-settings-2",
    });
    renderStrip(store);

    const initialKey = screen.getByTestId("current-key").textContent;

    fireEvent.click(
      screen.getAllByRole("button", { name: "Close tab: Settings" })[1],
    );

    expect(tabIds(store)).toEqual(["tab-settings-1"]);
    expect(screen.getByTestId("current-path").textContent).toBe(FIRST_ROUTE);
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);
    expect(pendingSamples).not.toContain(true);
  });

  it("scopes New chat to the active thread's project when opening from a thread tab", async () => {
    const store = createStore();
    renderStrip(store, {
      initialEntries: ["/projects/proj_alpha/threads/thr_1"],
    });

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    expect(screen.getByTestId("current-path").textContent).toBe("/");
    expect(screen.getByTestId("root-compose-project").textContent).toBe(
      "proj_alpha",
    );
  });

  it("renders tabs with roles and activates a clicked tab", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    expect(screen.getByRole("tablist")).toBeTruthy();

    const settings = screen.getByRole("tab", { name: "Settings" });
    const automations = screen.getByRole("tab", { name: "Automations" });

    expect(settings.getAttribute("aria-selected")).toBe("true");
    expect(settings.tabIndex).toBe(0);
    expect(automations.getAttribute("aria-selected")).toBe("false");
    expect(automations.tabIndex).toBe(-1);

    fireEvent.click(automations);

    expect(store.get(windowTabsAtom)?.activeTabId).toBe("tab-automations");
    expect(
      screen
        .getByRole("tab", { name: "Automations" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("current-path").textContent).toBe(SECOND_ROUTE);
    expect(pendingSamples).not.toContain(true);
    expect(screen.queryByTestId("route-navigation-indicator")).toBeNull();
  });

  it("moves between tabs with the arrow keys", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    fireEvent.keyDown(screen.getByRole("tab", { name: "Settings" }), {
      key: "ArrowRight",
    });

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.activeTabId).toBe("tab-automations");
    });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Automations" }),
    );
  });

  it("closes a tab from its close button and hides the strip at one tab", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    fireEvent.click(
      screen.getByRole("button", { name: "Close tab: Automations" }),
    );

    expect(tabIds(store)).toEqual(["tab-settings"]);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("closes the active tab on middle-click and shows its neighbour", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    act(() => {
      fireEvent(
        screen.getByRole("tab", { name: "Settings" }),
        new MouseEvent("auxclick", { bubbles: true, button: 1 }),
      );
    });

    expect(tabIds(store)).toEqual(["tab-automations"]);
    await waitFor(() => {
      expect(screen.getByTestId("current-path").textContent).toBe(SECOND_ROUTE);
    });
  });

  it("renders nothing on compact viewports", () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store, { compact: true });

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
  });

  it("opens context menus for window tabs and the new-tab button", async () => {
    const store = createStore();
    store.set(windowTabsAtom, twoTabs());
    renderStrip(store);

    fireEvent.contextMenu(screen.getByRole("tab", { name: "Settings" }), {
      button: 2,
    });

    const tabMenu = await screen.findByRole("menu", {
      name: "Settings tab options",
    });

    expect(tabMenu.textContent).toContain("Copy link");
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate tab" }));

    expect(tabIds(store)).toHaveLength(3);

    fireEvent.contextMenu(screen.getByRole("button", { name: "New tab" }), {
      button: 2,
    });

    const newTabMenu = await screen.findByRole("menu", {
      name: "New tab options",
    });

    expect(newTabMenu.textContent).toContain("Settings");
    fireEvent.click(screen.getByRole("menuitem", { name: /^New tab/ }));
    expect(tabIds(store)).toHaveLength(4);
  });
});
