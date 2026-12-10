import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  createBooleanPreferenceAtom,
  createTabScopedStorage,
  withLocalStorage,
  type SyncStorage,
} from "@/lib/browser-storage";
import {
  deserializeSplitLayout,
  LEGACY_WINDOW_TABS_STORAGE_KEY,
  migrateLegacyWindowTabs,
  serializeSplitLayout,
  SPLIT_LAYOUT_STORAGE_KEY,
} from "./persistence";
import {
  findPane,
  getActiveContent,
  removePane,
  replacePaneContent,
} from "./ops";
import type {
  ClosedPaneHistoryEntry,
  PaneNode,
  PaneTab,
  SplitLayout,
} from "./types";

function readSessionStorageItem(key: string): string | null {
  try {
    return typeof window !== "undefined"
      ? window.sessionStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function removeSessionStorageItem(key: string): void {
  try {
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(key);
    }
  } catch {}
}

function readLegacyWindowTabsRaw(): string | null {
  const fromSession = readSessionStorageItem(LEGACY_WINDOW_TABS_STORAGE_KEY);

  if (fromSession !== null) return fromSession;

  return withLocalStorage(
    (storage) => storage.getItem(LEGACY_WINDOW_TABS_STORAGE_KEY),
    null,
  );
}

function removeLegacyWindowTabs(): void {
  removeSessionStorageItem(LEGACY_WINDOW_TABS_STORAGE_KEY);
  withLocalStorage(
    (storage) => storage.removeItem(LEGACY_WINDOW_TABS_STORAGE_KEY),
    undefined,
  );
}

function createSplitLayoutStorage(): SyncStorage<SplitLayout | null> {
  const baseStorage = createTabScopedStorage<SplitLayout | null>({
    parse: (storedValue) => deserializeSplitLayout(storedValue),
    serialize: (value) => (value === null ? "" : serializeSplitLayout(value)),
  });

  return {
    ...baseStorage,
    getItem: (key: string, initialValue: SplitLayout | null) => {
      const parsedLayout = baseStorage.getItem(key, initialValue);
      const rawWindowTabs = readLegacyWindowTabsRaw();

      if (rawWindowTabs === null) {
        return parsedLayout;
      }

      removeLegacyWindowTabs();
      const migrated = migrateLegacyWindowTabs(parsedLayout, rawWindowTabs);

      if (migrated.changed) {
        if (migrated.layout === null) {
          baseStorage.removeItem(key);
        } else {
          baseStorage.setItem(key, migrated.layout);
        }
      }

      return migrated.layout;
    },
  };
}

export const splitLayoutAtom = atomWithStorage<SplitLayout | null>(
  SPLIT_LAYOUT_STORAGE_KEY,
  null,
  createSplitLayoutStorage(),
  { getOnInit: true },
);

export const MAXIMIZED_PANE_STORAGE_KEY = "omnyo.splitLayout.maximizedPaneId";

export const maximizedPaneIdAtom = atomWithStorage<string | null>(
  MAXIMIZED_PANE_STORAGE_KEY,
  null,
  createTabScopedStorage<string | null>({
    parse: (storedValue) =>
      storedValue !== null && storedValue.length > 0 ? storedValue : null,
    serialize: (value) => value ?? "",
  }),
  { getOnInit: true },
);

export const closedPaneHistoryAtom = atom<readonly ClosedPaneHistoryEntry[]>(
  [],
);

export const DIM_INACTIVE_SPLITS_STORAGE_KEY =
  "omnyo.splitLayout.dimInactiveSplits";

export const dimInactiveSplitsAtom = createBooleanPreferenceAtom(
  DIM_INACTIVE_SPLITS_STORAGE_KEY,
  true,
);

export interface ClosePanesForThreadsResult {
  removedAny: boolean;
  focusedRoute: { projectId: string; threadId: string } | null;
}

function prunePaneTabsForThreads(
  node: SplitLayout["root"],
  targets: ReadonlySet<string>,
): { nextRoot: SplitLayout["root"] | null; removedIds: string[] } {
  if (node.type === "pane") {
    const remaining: PaneTab[] = [];
    let removedInPane = false;

    for (const tab of node.tabs) {
      if (tab.content.kind === "thread" && targets.has(tab.content.threadId)) {
        removedInPane = true;
      } else {
        remaining.push(tab);
      }
    }

    if (remaining.length === 0) {
      return { nextRoot: null, removedIds: removedInPane ? [node.paneId] : [] };
    }

    if (!removedInPane) {
      return { nextRoot: node, removedIds: [] };
    }

    const activeIndex = node.tabs.findIndex(
      (tab) => tab.tabId === node.activeTabId,
    );

    const activeStillExists = remaining.some(
      (tab) => tab.tabId === node.activeTabId,
    );

    const nextActiveTabId = activeStillExists
      ? node.activeTabId
      : (remaining[Math.min(activeIndex, remaining.length - 1)]?.tabId ??
        remaining[0]!.tabId);

    return {
      nextRoot: {
        ...node,
        tabs: remaining,
        activeTabId: nextActiveTabId,
      } satisfies PaneNode,
      removedIds: [],
    };
  }

  return { nextRoot: node, removedIds: [] };
}

function applyThreadPruningToLayout(
  layout: SplitLayout,
  targets: ReadonlySet<string>,
): { nextLayout: SplitLayout | null; changed: boolean } {
  const panes = gatherPanes(layout.root);
  let next: SplitLayout = layout;
  let changed = false;

  for (const pane of panes) {
    const matchingTabs = pane.tabs.filter(
      (tab) =>
        tab.content.kind === "thread" && targets.has(tab.content.threadId),
    );

    if (matchingTabs.length === 0) continue;

    if (matchingTabs.length < pane.tabs.length) {
      const pruned = prunePaneTabsForThreads(pane, targets);

      if (pruned.nextRoot !== null && pruned.nextRoot.type === "pane") {
        next = {
          ...next,
          root: replacePaneInTree(next.root, pane.paneId, pruned.nextRoot),
        };
        changed = true;
      }
    } else {
      const remainingPaneCount = gatherPanes(next.root).length;

      if (remainingPaneCount === 1) {
        return changed
          ? { nextLayout: null, changed: true }
          : { nextLayout: layout, changed: false };
      }

      const afterRemove = removePane(next, pane.paneId);

      if (afterRemove !== next) {
        next = afterRemove;
        changed = true;
      }
    }
  }

  return { nextLayout: next, changed };
}

function gatherPanes(node: SplitLayout["root"]): PaneNode[] {
  return node.type === "pane" ? [node] : node.children.flatMap(gatherPanes);
}

function replacePaneInTree(
  node: SplitLayout["root"],
  paneId: string,
  replacement: PaneNode,
): SplitLayout["root"] {
  if (node.type === "pane") {
    return node.paneId === paneId ? replacement : node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      replacePaneInTree(child, paneId, replacement),
    ),
  };
}

export const closePanesForThreadsAtom = atom(
  null,
  (get, set, threadIds: readonly string[]): ClosePanesForThreadsResult => {
    const current = get(splitLayoutAtom);

    if (current === null || threadIds.length === 0) {
      return { removedAny: false, focusedRoute: null };
    }

    const targets = new Set(threadIds);

    const { nextLayout, changed } = applyThreadPruningToLayout(
      current,
      targets,
    );

    if (!changed) {
      return { removedAny: false, focusedRoute: null };
    }

    if (nextLayout === null) {
      set(splitLayoutAtom, null);
      set(maximizedPaneIdAtom, null);

      return { removedAny: true, focusedRoute: null };
    }

    set(splitLayoutAtom, nextLayout);

    const maximizedPaneId = get(maximizedPaneIdAtom);

    if (
      maximizedPaneId !== null &&
      findPane(nextLayout.root, maximizedPaneId) === null
    ) {
      set(maximizedPaneIdAtom, null);
    }

    const focused = findPane(nextLayout.root, nextLayout.focusedPaneId);
    const focusedContent = focused === null ? null : getActiveContent(focused);

    const focusedRoute =
      focusedContent !== null &&
      focusedContent.kind === "thread" &&
      !targets.has(focusedContent.threadId)
        ? {
            projectId: focusedContent.projectId,
            threadId: focusedContent.threadId,
          }
        : null;

    return { removedAny: true, focusedRoute };
  },
);

export const replaceSplitPaneContentAtom = atom(
  null,
  (get, set, paneId: string, content: PaneNode["tabs"][number]["content"]) => {
    const current = get(splitLayoutAtom);

    if (current === null) return;
    set(splitLayoutAtom, replacePaneContent(current, paneId, content));
  },
);

export const splitWorkspaceWidthAtom = atom<number | null>(null);

export const windowRightPanelOpenAtom = atom<boolean>(false);

export const pendingRightPanelRestoreAtom = atom<{
  locationKey: string;
  isOpen: boolean;
} | null>(null);
