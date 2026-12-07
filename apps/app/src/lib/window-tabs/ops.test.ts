import { describe, expect, it } from "vitest";
import {
  activateTab,
  adjacentTabId,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  createInitialState,
  duplicateTab,
  MAX_WINDOW_TABS,
  openTab,
  reconcileOnBoot,
  setActiveTabLocation,
} from "./ops";
import type { WindowTabsState } from "./types";

function stateWithTabs(count: number, activeIndex = 0): WindowTabsState {
  const tabs = Array.from({ length: count }, (_, index) => ({
    id: `tab-${index + 1}`,
    url: `/place-${index + 1}`,
    title: `Place ${index + 1}`,
  }));

  return { tabs, activeTabId: tabs[activeIndex]?.id ?? "tab-1" };
}

function tabIds(state: WindowTabsState): string[] {
  return state.tabs.map((tab) => tab.id);
}

describe("window tab operations", () => {
  it("starts with one active tab at the current URL", () => {
    const state = createInitialState("/projects/p/threads/t", "Fix login");

    expect(state.tabs).toEqual([
      {
        id: state.activeTabId,
        url: "/projects/p/threads/t",
        title: "Fix login",
      },
    ]);
  });

  it("opens a tab right after the active tab", () => {
    const state = stateWithTabs(3, 0);

    const next = openTab(state, {
      url: "/new-place",
      title: "New place",
      activate: false,
    });

    expect(next.tabs).toHaveLength(4);
    expect(next.tabs[1]).toMatchObject({
      url: "/new-place",
      title: "New place",
    });
    expect(next.activeTabId).toBe("tab-1");
    expect(new Set(tabIds(next)).size).toBe(4);
  });

  it("activates an opened tab when asked", () => {
    const next = openTab(stateWithTabs(2, 1), {
      url: "/new-place",
      title: "",
      activate: true,
    });

    expect(next.tabs.at(-1)?.url).toBe("/new-place");
    expect(next.activeTabId).toBe(next.tabs.at(-1)?.id);
  });

  it("refuses to open more than the tab limit", () => {
    const full = stateWithTabs(MAX_WINDOW_TABS);

    expect(openTab(full, { url: "/more", title: "More", activate: true })).toBe(
      full,
    );
  });

  it("activates the right neighbour when the active tab closes", () => {
    const next = closeTab(stateWithTabs(3, 1), "tab-2");

    expect(tabIds(next)).toEqual(["tab-1", "tab-3"]);
    expect(next.activeTabId).toBe("tab-3");
  });

  it("activates the left neighbour when the last active tab closes", () => {
    const next = closeTab(stateWithTabs(3, 2), "tab-3");

    expect(tabIds(next)).toEqual(["tab-1", "tab-2"]);
    expect(next.activeTabId).toBe("tab-2");
  });

  it("keeps the active tab when an inactive tab closes", () => {
    const next = closeTab(stateWithTabs(3, 0), "tab-3");

    expect(tabIds(next)).toEqual(["tab-1", "tab-2"]);
    expect(next.activeTabId).toBe("tab-1");
  });

  it("never closes the last tab or an unknown tab", () => {
    const single = stateWithTabs(1);
    const pair = stateWithTabs(2);

    expect(closeTab(single, "tab-1")).toBe(single);
    expect(closeTab(pair, "missing")).toBe(pair);
  });

  it("closes every other tab and activates the kept one", () => {
    const next = closeOtherTabs(stateWithTabs(4, 0), "tab-3");

    expect(tabIds(next)).toEqual(["tab-3"]);
    expect(next.activeTabId).toBe("tab-3");
  });

  it("closes tabs to the right and preserves an active left tab", () => {
    const state = stateWithTabs(4, 0);
    const next = closeTabsToRight(state, "tab-2");

    expect(tabIds(next)).toEqual(["tab-1", "tab-2"]);
    expect(next.activeTabId).toBe("tab-1");
    expect(closeTabsToRight(state, "tab-4")).toBe(state);
  });

  it("activates the clicked tab when closing active tabs to the right", () => {
    const next = closeTabsToRight(stateWithTabs(4, 3), "tab-2");

    expect(tabIds(next)).toEqual(["tab-1", "tab-2"]);
    expect(next.activeTabId).toBe("tab-2");
  });

  it("duplicates a tab right after itself within the tab limit", () => {
    const next = duplicateTab(stateWithTabs(3, 0), "tab-2");

    expect(next.tabs).toHaveLength(4);
    expect(next.tabs[2]).toMatchObject({ url: "/place-2", title: "Place 2" });
    expect(next.tabs[2]?.id).not.toBe("tab-2");
    expect(next.activeTabId).toBe(next.tabs[2]?.id);

    const full = stateWithTabs(MAX_WINDOW_TABS);

    expect(duplicateTab(full, "tab-1")).toBe(full);
  });

  it("activates only known tabs", () => {
    const state = stateWithTabs(2, 0);

    expect(activateTab(state, "tab-2").activeTabId).toBe("tab-2");
    expect(activateTab(state, "missing")).toBe(state);
    expect(activateTab(state, "tab-1")).toBe(state);
  });

  it("wraps around when finding the adjacent tab", () => {
    expect(adjacentTabId(stateWithTabs(3, 2), "next")).toBe("tab-1");
    expect(adjacentTabId(stateWithTabs(3, 0), "previous")).toBe("tab-3");
    expect(adjacentTabId(stateWithTabs(3, 1), "next")).toBe("tab-3");
    expect(adjacentTabId(stateWithTabs(1), "next")).toBeNull();
  });

  it("moves the active tab to a new location", () => {
    const state = stateWithTabs(2, 1);
    const moved = setActiveTabLocation(state, "/elsewhere", "Elsewhere");

    expect(moved.tabs[1]).toEqual({
      id: "tab-2",
      url: "/elsewhere",
      title: "Elsewhere",
    });
    expect(moved.tabs[0]).toBe(state.tabs[0]);
    expect(setActiveTabLocation(state, "/elsewhere").tabs[1]?.title).toBe(
      "Place 2",
    );
    expect(setActiveTabLocation(state, "/place-2", "Place 2")).toBe(state);
  });

  describe("boot reconciliation", () => {
    it("keeps the active tab when it already shows the current URL", () => {
      const state = {
        tabs: [
          { id: "a", url: "/same", title: "A" },
          { id: "b", url: "/same", title: "B" },
        ],
        activeTabId: "b",
      };

      expect(reconcileOnBoot(state, "/same")).toBe(state);
    });

    it("activates another tab that shows the current URL", () => {
      const next = reconcileOnBoot(stateWithTabs(3, 0), "/place-3");

      expect(next.activeTabId).toBe("tab-3");
      expect(tabIds(next)).toEqual(["tab-1", "tab-2", "tab-3"]);
    });

    it("moves the active tab to a deep link no tab shows", () => {
      const next = reconcileOnBoot(stateWithTabs(2, 1), "/deep/link");

      expect(next.activeTabId).toBe("tab-2");
      expect(next.tabs[1]?.url).toBe("/deep/link");
      expect(next.tabs[0]?.url).toBe("/place-1");
    });
  });
});
