import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import {
  createTabScopedStorage,
  type SyncStorage,
} from "@/lib/browser-storage";
import {
  closePanesForThreadsAtom,
  type ClosePanesForThreadsResult,
} from "@/lib/split-layout/atoms";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { closeTab } from "./ops";
import {
  deserializeWindowTabs,
  serializeWindowTabs,
  WINDOW_TABS_STORAGE_KEY,
} from "./persistence";
import type { WindowTab, WindowTabsState } from "./types";

function createWindowTabsStorage(): SyncStorage<WindowTabsState | null> {
  return createTabScopedStorage<WindowTabsState | null>({
    parse: (storedValue) => deserializeWindowTabs(storedValue),
    serialize: (value) => (value === null ? "" : serializeWindowTabs(value)),
  });
}

export const windowTabsAtom = atomWithStorage<WindowTabsState | null>(
  WINDOW_TABS_STORAGE_KEY,
  null,
  createWindowTabsStorage(),
  { getOnInit: true },
);

export const pendingWindowTabActivationAtom = atom<string | null>(null);

export const windowTabCountAtom = atom(
  (get) => get(windowTabsAtom)?.tabs.length ?? 0,
);

export function windowTabThreadId(tab: Pick<WindowTab, "url">): string | null {
  const content = paneContentForPathname(stripRoutePathSuffix(tab.url));

  return content?.kind === "thread" ? content.threadId : null;
}

export const closeWindowTabsForThreadsAtom = atom(
  null,
  (get, set, threadIds: readonly string[]): void => {
    const current = get(windowTabsAtom);

    if (current === null || threadIds.length === 0) return;

    const targets = new Set(threadIds);
    let state = current;

    for (const tab of current.tabs) {
      const threadId = windowTabThreadId(tab);

      if (
        tab.id !== state.activeTabId &&
        threadId !== null &&
        targets.has(threadId)
      ) {
        state = closeTab(state, tab.id);
      }
    }

    if (state !== current) set(windowTabsAtom, state);
  },
);

export const closeThreadsInWindowAtom = atom(
  null,
  (_get, set, threadIds: readonly string[]): ClosePanesForThreadsResult => {
    set(closeWindowTabsForThreadsAtom, threadIds);

    return set(closePanesForThreadsAtom, threadIds);
  },
);
