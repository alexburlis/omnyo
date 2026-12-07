import type { AppRouteTabResolution } from "@/lib/app-route-history";
import { windowTabsAtom } from "./atoms";
import {
  activateTab,
  createInitialState,
  findActiveTab,
  openTab,
  reconcileOnBoot,
  setActiveTabLocation,
} from "./ops";
import type { WindowTabsState } from "./types";

interface WindowTabsStore {
  get(atom: typeof windowTabsAtom): WindowTabsState | null;
  set(atom: typeof windowTabsAtom, value: WindowTabsState): void;
}

export interface WindowTabLocationChange extends AppRouteTabResolution {
  pendingTabId: string | null;
  title: string;
}

export function applyLocationToWindowTabs(
  state: WindowTabsState | null,
  change: WindowTabLocationChange,
): WindowTabsState {
  if (state === null) return createInitialState(change.url, change.title);

  if (change.initial) return reconcileOnBoot(state, change.url);

  const targetTabId =
    change.navigationType === "POP" ? change.poppedTabId : change.pendingTabId;

  const activated =
    targetTabId === undefined || targetTabId === null
      ? state
      : activateTab(state, targetTabId);

  const keepsTitle =
    change.title.length === 0 && findActiveTab(activated)?.url === change.url;

  return setActiveTabLocation(
    activated,
    change.url,
    keepsTitle ? undefined : change.title,
  );
}

export function openWindowTabInStore(
  store: WindowTabsStore,
  url: string,
  title: string,
): string | null {
  const state = store.get(windowTabsAtom);

  if (state === null) return null;

  const next = openTab(state, { url, title, activate: true });

  if (next === state) return null;

  store.set(windowTabsAtom, next);

  return next.activeTabId;
}
