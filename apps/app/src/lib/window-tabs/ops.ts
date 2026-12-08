import type { WindowTab, WindowTabDirection, WindowTabsState } from "./types";
import { createRandomUuid } from "../random-uuid";

export const MAX_WINDOW_TABS = 12;

interface OpenTabOptions {
  url: string;
  title: string;
  activate: boolean;
}

function createWindowTabId(): string {
  return `window-tab-${createRandomUuid()}`;
}

function activeTabIndex(state: WindowTabsState): number {
  return state.tabs.findIndex((tab) => tab.id === state.activeTabId);
}

export function findActiveTab(state: WindowTabsState): WindowTab | null {
  return state.tabs[activeTabIndex(state)] ?? null;
}

export function createInitialState(url: string, title = ""): WindowTabsState {
  const tab = { id: createWindowTabId(), url, title };

  return { tabs: [tab], activeTabId: tab.id };
}

export function openTab(
  state: WindowTabsState,
  { url, title, activate }: OpenTabOptions,
): WindowTabsState {
  if (state.tabs.length >= MAX_WINDOW_TABS) return state;

  const tab = { id: createWindowTabId(), url, title };
  const insertAt = activeTabIndex(state) + 1;
  const tabs = state.tabs.slice();
  tabs.splice(insertAt, 0, tab);

  return { tabs, activeTabId: activate ? tab.id : state.activeTabId };
}

export function closeTab(state: WindowTabsState, id: string): WindowTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);

  if (index === -1 || state.tabs.length <= 1) return state;

  const tabs = state.tabs.filter((tab) => tab.id !== id);

  if (id !== state.activeTabId) return { tabs, activeTabId: state.activeTabId };

  const neighbour = tabs[index] ?? tabs[index - 1];

  return { tabs, activeTabId: neighbour?.id ?? state.activeTabId };
}

export function closeOtherTabs(
  state: WindowTabsState,
  id: string,
): WindowTabsState {
  const kept = state.tabs.find((tab) => tab.id === id);

  if (kept === undefined || state.tabs.length === 1) return state;

  return { tabs: [kept], activeTabId: kept.id };
}

export function closeTabsToRight(
  state: WindowTabsState,
  id: string,
): WindowTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);

  if (index === -1 || index >= state.tabs.length - 1) return state;

  const tabs = state.tabs.slice(0, index + 1);
  const activeStillPresent = tabs.some((tab) => tab.id === state.activeTabId);

  return { tabs, activeTabId: activeStillPresent ? state.activeTabId : id };
}

export function duplicateTab(
  state: WindowTabsState,
  id: string,
): WindowTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  const source = index === -1 ? undefined : state.tabs[index];

  if (source === undefined || state.tabs.length >= MAX_WINDOW_TABS) return state;

  const duplicated = { ...source, id: createWindowTabId() };
  const tabs = state.tabs.slice();
  tabs.splice(index + 1, 0, duplicated);

  return { tabs, activeTabId: duplicated.id };
}

export function activateTab(
  state: WindowTabsState,
  id: string,
): WindowTabsState {
  if (state.activeTabId === id || !state.tabs.some((tab) => tab.id === id)) {
    return state;
  }

  return { tabs: state.tabs, activeTabId: id };
}

export function setActiveTabLocation(
  state: WindowTabsState,
  url: string,
  title?: string,
): WindowTabsState {
  const index = activeTabIndex(state);
  const active = state.tabs[index];

  if (active === undefined) return state;

  const nextTitle = title ?? active.title;

  if (active.url === url && active.title === nextTitle) return state;

  const tabs = state.tabs.slice();
  tabs[index] = { ...active, url, title: nextTitle };

  return { tabs, activeTabId: state.activeTabId };
}

export function adjacentTabId(
  state: WindowTabsState,
  direction: WindowTabDirection,
): string | null {
  if (state.tabs.length < 2) return null;

  const step = direction === "next" ? 1 : -1;
  const count = state.tabs.length;
  const index = (activeTabIndex(state) + step + count) % count;

  return state.tabs[index]?.id ?? null;
}

export function reconcileOnBoot(
  state: WindowTabsState,
  currentUrl: string,
): WindowTabsState {
  if (findActiveTab(state)?.url === currentUrl) return state;

  const match = state.tabs.find((tab) => tab.url === currentUrl);

  if (match !== undefined) return activateTab(state, match.id);

  return setActiveTabLocation(state, currentUrl, "");
}
