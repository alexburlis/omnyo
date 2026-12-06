import { describe, expect, it } from "vitest";
import {
  applyLocationToWindowTabs,
  type WindowTabLocationChange,
} from "./sync";
import type { WindowTabsState } from "./types";

const STATE: WindowTabsState = {
  tabs: [
    { id: "a", url: "/a", title: "A" },
    { id: "b", url: "/b", title: "B" },
  ],
  activeTabId: "a",
};

function change(
  overrides: Partial<WindowTabLocationChange>,
): WindowTabLocationChange {
  return {
    initial: false,
    navigationType: "PUSH",
    url: "/a/next",
    poppedTabId: undefined,
    pendingTabId: null,
    title: "",
    ...overrides,
  };
}

describe("applyLocationToWindowTabs", () => {
  it("creates the first tab from the first location", () => {
    const next = applyLocationToWindowTabs(
      null,
      change({ initial: true, url: "/start", title: "Start" }),
    );

    expect(next.tabs).toEqual([
      { id: next.activeTabId, url: "/start", title: "Start" },
    ]);
  });

  it("reconciles stored tabs with the first location", () => {
    expect(
      applyLocationToWindowTabs(STATE, change({ initial: true, url: "/b" }))
        .activeTabId,
    ).toBe("b");
  });

  it("moves the active tab on a push", () => {
    const next = applyLocationToWindowTabs(
      STATE,
      change({ url: "/a/next", title: "Next" }),
    );

    expect(next.tabs[0]).toEqual({ id: "a", url: "/a/next", title: "Next" });
    expect(next.tabs[1]).toBe(STATE.tabs[1]);
  });

  it("activates a pending tab before recording the location", () => {
    const next = applyLocationToWindowTabs(
      STATE,
      change({ url: "/b", pendingTabId: "b" }),
    );

    expect(next.activeTabId).toBe("b");
    expect(next.tabs[1]).toEqual({ id: "b", url: "/b", title: "B" });
  });

  it("activates the tab that owns a popped entry", () => {
    const next = applyLocationToWindowTabs(
      STATE,
      change({ navigationType: "POP", url: "/b/older", poppedTabId: "b" }),
    );

    expect(next.activeTabId).toBe("b");
    expect(next.tabs[1]?.url).toBe("/b/older");
  });

  it("keeps the active tab when a popped entry belongs to a closed tab", () => {
    const next = applyLocationToWindowTabs(
      STATE,
      change({ navigationType: "POP", url: "/gone", poppedTabId: "closed" }),
    );

    expect(next.activeTabId).toBe("a");
    expect(next.tabs[0]?.url).toBe("/gone");
  });

  it("ignores a pending tab on a pop", () => {
    const next = applyLocationToWindowTabs(
      STATE,
      change({ navigationType: "POP", url: "/a/back", pendingTabId: "b" }),
    );

    expect(next.activeTabId).toBe("a");
  });
});
