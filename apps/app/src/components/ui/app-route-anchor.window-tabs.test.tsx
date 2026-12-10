// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { listPanes } from "@/lib/split-layout";
import { windowTabsAtom } from "@/lib/window-tabs/atoms";
import {
  RouteAnchor,
  RouteNavigationProvider,
  useIsRouteNavigationPending,
  useRouteAnchorDelegate,
} from "./app-route-anchor";

const CURRENT_ROUTE = "/projects/prj-a/threads/thr-current";

const NEXT_ROUTE = "/projects/prj-a/threads/thr-next";

type Store = ReturnType<typeof createStore>;

const pendingSamples: boolean[] = [];

function CurrentPath() {
  const location = useLocation();
  pendingSamples.push(useIsRouteNavigationPending());

  return (
    <>
      <output data-testid="current-path">{location.pathname}</output>
      <output data-testid="current-key">{location.key}</output>
    </>
  );
}

function DelegatedLink() {
  const onRouteAnchorClick = useRouteAnchorDelegate();

  return (
    <div onClick={onRouteAnchorClick}>
      <a href={NEXT_ROUTE}>delegated thr-next</a>
    </div>
  );
}

function storeWithOneTab(): Store {
  const store = createStore();
  store.set(windowTabsAtom, {
    tabs: [{ id: "tab-current", url: CURRENT_ROUTE, title: "Current" }],
    activeTabId: "tab-current",
  });
  store.set(splitLayoutAtom, {
    version: 2,
    root: {
      type: "pane",
      paneId: "pane-1",
      tabs: [
        {
          tabId: "tab-1",
          content: {
            kind: "thread",
            projectId: "prj-a",
            threadId: "thr-current",
          },
        },
      ],
      activeTabId: "tab-1",
    },
    focusedPaneId: "pane-1",
  });

  return store;
}

function renderLinks(store: Store, compact = false) {
  render(
    <Provider store={store}>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <MemoryRouter initialEntries={[CURRENT_ROUTE]}>
          <RouteNavigationProvider>
            <CurrentPath />
            <RouteAnchor href={CURRENT_ROUTE}>open thr-current</RouteAnchor>
            <RouteAnchor href={NEXT_ROUTE}>open thr-next</RouteAnchor>
            <DelegatedLink />
          </RouteNavigationProvider>
        </MemoryRouter>
      </CompactViewportOverrideProvider>
    </Provider>,
  );
}

function tabUrls(store: Store): string[] {
  return store.get(windowTabsAtom)?.tabs.map((tab) => tab.url) ?? [];
}

async function expectPath(path: string): Promise<void> {
  expect((await screen.findByTestId("current-path")).textContent).toBe(path);
}

afterEach(() => {
  pendingSamples.length = 0;
  cleanup();
});

describe("route anchors and window tabs", () => {
  it.each(["open thr-next", "delegated thr-next"])(
    "opens %s in a new active window tab on Option-click without pending transition",
    async (name) => {
      const store = storeWithOneTab();
      renderLinks(store);

      const notPrevented = fireEvent.click(screen.getByRole("link", { name }), {
        altKey: true,
      });

      expect(notPrevented).toBe(false);
      expect(tabUrls(store)).toEqual([CURRENT_ROUTE, NEXT_ROUTE]);
      expect(store.get(windowTabsAtom)?.activeTabId).not.toBe("tab-current");
      await expectPath(NEXT_ROUTE);
      expect(pendingSamples).not.toContain(true);
    },
  );

  it("opens a second tab without navigating when Option-clicking the current URL", () => {
    const store = storeWithOneTab();
    renderLinks(store);

    const initialKey = screen.getByTestId("current-key").textContent;

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-current" }),
      { altKey: true },
    );

    expect(notPrevented).toBe(false);
    expect(tabUrls(store)).toEqual([CURRENT_ROUTE, CURRENT_ROUTE]);
    expect(store.get(windowTabsAtom)?.activeTabId).not.toBe("tab-current");
    expect(screen.getByTestId("current-key").textContent).toBe(initialKey);
    expect(pendingSamples).not.toContain(true);
  });

  it.each(["open thr-next", "delegated thr-next"])(
    "still opens %s in a split on Command-click",
    (name) => {
      const store = storeWithOneTab();
      renderLinks(store);

      fireEvent.click(screen.getByRole("link", { name }), { metaKey: true });

      const layout = store.get(splitLayoutAtom);

      expect(layout === null ? 0 : listPanes(layout.root).length).toBe(2);
      expect(tabUrls(store)).toEqual([CURRENT_ROUTE]);
    },
  );

  it.each(["open thr-next", "delegated thr-next"])(
    "still navigates the current tab on a plain click of %s",
    async (name) => {
      const store = storeWithOneTab();
      renderLinks(store);

      fireEvent.click(screen.getByRole("link", { name }));

      expect(tabUrls(store)).toEqual([CURRENT_ROUTE]);
      await expectPath(NEXT_ROUTE);
    },
  );

  it("leaves Option-click alone on compact viewports", () => {
    const store = storeWithOneTab();
    renderLinks(store, true);

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-next" }),
      { altKey: true },
    );

    expect(notPrevented).toBe(true);
    expect(tabUrls(store)).toEqual([CURRENT_ROUTE]);
    expect(screen.getByTestId("current-path").textContent).toBe(CURRENT_ROUTE);
  });
});
