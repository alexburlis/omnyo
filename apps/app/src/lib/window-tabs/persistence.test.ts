import { describe, expect, it } from "vitest";
import {
  deserializeWindowTabs,
  serializeWindowTabs,
  WINDOW_TABS_SCHEMA_VERSION,
} from "./persistence";
import type { WindowTabsState } from "./types";

function stateWithTabs(count: number): WindowTabsState {
  const tabs = Array.from({ length: count }, (_, index) => ({
    id: `tab-${index + 1}`,
    url: `/place-${index + 1}`,
    title: `Place ${index + 1}`,
  }));

  return { tabs, activeTabId: "tab-1" };
}

function stored(value: unknown): string {
  return JSON.stringify(value);
}

describe("window tab persistence", () => {
  it("round-trips a valid state", () => {
    const state = stateWithTabs(3);

    expect(deserializeWindowTabs(serializeWindowTabs(state))).toEqual(state);
  });

  it("returns null for missing or malformed values", () => {
    expect(deserializeWindowTabs(null)).toBeNull();
    expect(deserializeWindowTabs("")).toBeNull();
    expect(deserializeWindowTabs("{not json")).toBeNull();
  });

  it("rejects other schema versions", () => {
    expect(
      deserializeWindowTabs(
        stored({
          version: WINDOW_TABS_SCHEMA_VERSION + 1,
          state: stateWithTabs(1),
        }),
      ),
    ).toBeNull();
  });

  it("rejects duplicate tab IDs", () => {
    const state = stateWithTabs(2);
    const duplicate = { ...state, tabs: [state.tabs[0], state.tabs[0]] };

    expect(
      deserializeWindowTabs(
        stored({ version: WINDOW_TABS_SCHEMA_VERSION, state: duplicate }),
      ),
    ).toBeNull();
  });

  it("rejects an active tab that does not exist", () => {
    expect(
      deserializeWindowTabs(
        stored({
          version: WINDOW_TABS_SCHEMA_VERSION,
          state: { ...stateWithTabs(2), activeTabId: "missing" },
        }),
      ),
    ).toBeNull();
  });

  it("rejects an empty list and more than twelve tabs", () => {
    expect(
      deserializeWindowTabs(
        stored({
          version: WINDOW_TABS_SCHEMA_VERSION,
          state: { tabs: [], activeTabId: "tab-1" },
        }),
      ),
    ).toBeNull();
    expect(
      deserializeWindowTabs(
        stored({
          version: WINDOW_TABS_SCHEMA_VERSION,
          state: stateWithTabs(13),
        }),
      ),
    ).toBeNull();
    expect(
      deserializeWindowTabs(serializeWindowTabs(stateWithTabs(12))),
    ).not.toBeNull();
  });
});
