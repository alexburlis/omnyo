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
import { findPane, getActiveContent, listPanes, removePane } from "./ops";
import type { SplitLayout } from "./types";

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

export const closePanesForThreadsAtom = atom(
  null,
  (get, set, threadIds: readonly string[]): ClosePanesForThreadsResult => {
    const current = get(splitLayoutAtom);

    if (current === null || threadIds.length === 0) {
      return { removedAny: false, focusedRoute: null };
    }

    const targets = new Set(threadIds);

    let nextLayout: SplitLayout | null = current;

    if (current.root.type === "split") {
      for (const pane of listPanes(current.root)) {
        if (
          pane.content.kind !== "thread" ||
          !targets.has(pane.content.threadId)
        )
          continue;

        if (nextLayout.root.type === "pane") {
          nextLayout = null;
          break;
        }

        nextLayout = removePane(nextLayout, pane.paneId);
      }
    }

    if (nextLayout === current) {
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

export const splitWorkspaceWidthAtom = atom<number | null>(null);

export const windowRightPanelOpenAtom = atom<boolean>(false);

export const pendingRightPanelRestoreAtom = atom<{
  locationKey: string;
  isOpen: boolean;
} | null>(null);
