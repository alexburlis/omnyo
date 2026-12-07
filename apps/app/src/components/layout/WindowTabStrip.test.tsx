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
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  resetAppRouteHistoryForTest,
  useRouteStateHistoryNavigation,
} from "@/lib/app-route-history";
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

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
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
  { compact = false }: { compact?: boolean } = {},
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Provider store={store}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <TooltipProvider>
            <MemoryRouter initialEntries={[FIRST_ROUTE]}>
              <RouteNavigationProvider>
                <HistoryRecorder />
                <TitledCommandHandlers />
                <CurrentPath />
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

  it("opens the current place in a new tab and shows the strip", async () => {
    const store = createStore();
    renderStrip(store);

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    const tabs = await screen.findAllByRole("tab");

    expect(tabs).toHaveLength(2);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(store.get(windowTabsAtom)?.tabs.map((tab) => tab.url)).toEqual([
      FIRST_ROUTE,
      FIRST_ROUTE,
    ]);
  });

  it("switches back to the first tab while both tabs show the same place", async () => {
    const store = createStore();
    renderStrip(store);

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.tabs).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    const tabs = await screen.findAllByRole("tab");
    const firstTabId = tabIds(store)[0];

    fireEvent.click(tabs[0]);

    await waitFor(() => {
      expect(store.get(windowTabsAtom)?.activeTabId).toBe(firstTabId);
    });
    expect(screen.getByTestId("current-path").textContent).toBe(FIRST_ROUTE);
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

    await waitFor(() => {
      expect(screen.getByTestId("current-path").textContent).toBe(SECOND_ROUTE);
    });
    expect(store.get(windowTabsAtom)?.activeTabId).toBe("tab-automations");
    expect(
      screen
        .getByRole("tab", { name: "Automations" })
        .getAttribute("aria-selected"),
    ).toBe("true");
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
