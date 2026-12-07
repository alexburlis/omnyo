import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import type { Location } from "react-router-dom";

interface AppRouteHistoryEntry {
  key: string;
  url: string;
  tabId?: string;
}

interface AppRouteHistoryState {
  entries: AppRouteHistoryEntry[];
  index: number;
}

export interface AppRouteHistoryJumpEntry {
  index: number;
  url: string;
}

const MAX_HISTORY_JUMP_ENTRIES = 12;

interface AppRouteHistoryNavigation {
  canGoBack: boolean;
  canGoForward: boolean;
  backEntries: readonly AppRouteHistoryJumpEntry[];
  forwardEntries: readonly AppRouteHistoryJumpEntry[];
  goBack: () => void;
  goForward: () => void;
  jumpToHistoryIndex: (index: number) => void;
}

type AppRouteNavigationType = "POP" | "PUSH" | "REPLACE";

export interface AppRouteTabResolution {
  initial: boolean;
  navigationType: AppRouteNavigationType;
  url: string;
  poppedTabId: string | undefined;
}

export type AppRouteTabResolver = (
  resolution: AppRouteTabResolution,
) => string | undefined;

function getNormalizedUrl(location: Location): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

function isHistoryTarget(
  candidate: AppRouteHistoryEntry,
  current: AppRouteHistoryEntry,
): boolean {
  return candidate.tabId === current.tabId && candidate.url !== current.url;
}

function findBackTargetIndex(state: AppRouteHistoryState): number | null {
  const current = state.entries[state.index];

  if (current === undefined) {
    return null;
  }

  for (let candidate = state.index - 1; candidate >= 0; candidate -= 1) {
    if (isHistoryTarget(state.entries[candidate], current)) {
      return candidate;
    }
  }

  return null;
}

function findForwardTargetIndex(state: AppRouteHistoryState): number | null {
  const current = state.entries[state.index];

  if (current === undefined) {
    return null;
  }

  for (
    let candidate = state.index + 1;
    candidate < state.entries.length;
    candidate += 1
  ) {
    if (isHistoryTarget(state.entries[candidate], current)) {
      return candidate;
    }
  }

  return null;
}

export function getBackEntries(
  state: AppRouteHistoryState = historyState,
): AppRouteHistoryJumpEntry[] {
  const current = state.entries[state.index];

  if (current === undefined) {
    return [];
  }

  const results: AppRouteHistoryJumpEntry[] = [];
  let previousUrl = current.url;

  for (let candidate = state.index - 1; candidate >= 0; candidate -= 1) {
    const entry = state.entries[candidate];

    if (isHistoryTarget(entry, current) && entry.url !== previousUrl) {
      results.push({ index: candidate, url: entry.url });
      previousUrl = entry.url;

      if (results.length >= MAX_HISTORY_JUMP_ENTRIES) break;
    }
  }

  return results;
}

export function getForwardEntries(
  state: AppRouteHistoryState = historyState,
): AppRouteHistoryJumpEntry[] {
  const current = state.entries[state.index];

  if (current === undefined) {
    return [];
  }

  const results: AppRouteHistoryJumpEntry[] = [];
  let previousUrl = current.url;

  for (
    let candidate = state.index + 1;
    candidate < state.entries.length;
    candidate += 1
  ) {
    const entry = state.entries[candidate];

    if (isHistoryTarget(entry, current) && entry.url !== previousUrl) {
      results.push({ index: candidate, url: entry.url });
      previousUrl = entry.url;

      if (results.length >= MAX_HISTORY_JUMP_ENTRIES) break;
    }
  }

  return results;
}

export function formatRouteHistoryLabel(url: string): string {
  const [pathname = url] = url.split(/[?#]/, 1);

  if (pathname === "/" || pathname === "") return "Home";

  const parts = pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  return parts.join(" / ") || url;
}

function findPoppedEntry(
  state: AppRouteHistoryState,
  entry: Pick<AppRouteHistoryEntry, "key" | "url">,
): AppRouteHistoryEntry | undefined {
  return state.entries.find(
    (candidate) => candidate.key === entry.key && candidate.url === entry.url,
  );
}

function reduceHistory(
  state: AppRouteHistoryState,
  navigationType: AppRouteNavigationType,
  entry: AppRouteHistoryEntry,
): AppRouteHistoryState {
  switch (navigationType) {
    case "PUSH": {
      const entries = state.entries.slice(0, state.index + 1);
      entries.push(entry);

      return { entries, index: entries.length - 1 };
    }

    case "REPLACE": {
      const entries = state.entries.slice();
      entries[state.index] = entry;

      return { entries, index: state.index };
    }

    case "POP": {
      const matchedIndex = state.entries.findIndex(
        (candidate) =>
          candidate.key === entry.key && candidate.url === entry.url,
      );

      if (matchedIndex >= 0) {
        const entries = state.entries.slice();
        entries[matchedIndex] = entry;

        return { entries, index: matchedIndex };
      }

      return { entries: [entry], index: 0 };
    }
  }
}

const EMPTY_HISTORY_STATE: AppRouteHistoryState = { entries: [], index: 0 };

let historyState = EMPTY_HISTORY_STATE;

let lastRecordedLocation: Location | null = null;

const historyListeners = new Set<() => void>();

let tabResolver: AppRouteTabResolver | null = null;

function notifyHistoryListeners(): void {
  for (const listener of historyListeners) {
    listener();
  }
}

function historyEntry(
  key: string,
  url: string,
  tabId: string | undefined,
): AppRouteHistoryEntry {
  return tabId === undefined ? { key, url } : { key, url, tabId };
}

function recordLocation(
  location: Location,
  navigationType: AppRouteNavigationType,
): void {
  if (lastRecordedLocation === location) {
    return;
  }

  lastRecordedLocation = location;
  const url = getNormalizedUrl(location);

  const poppedTabId =
    navigationType === "POP"
      ? findPoppedEntry(historyState, { key: location.key, url })?.tabId
      : undefined;

  const tabId = tabResolver?.({
    initial: historyState.entries.length === 0,
    navigationType,
    url,
    poppedTabId,
  });

  const entry = historyEntry(location.key, url, tabId);
  historyState =
    historyState.entries.length === 0
      ? { entries: [entry], index: 0 }
      : reduceHistory(historyState, navigationType, entry);

  notifyHistoryListeners();
}

export function registerAppRouteTabResolver(
  resolver: AppRouteTabResolver,
): () => void {
  tabResolver = resolver;
  const current = historyState.entries[historyState.index];

  if (current !== undefined && current.tabId === undefined) {
    const tabId = resolver({
      initial: true,
      navigationType: "REPLACE",
      url: current.url,
      poppedTabId: undefined,
    });

    const entries = historyState.entries.slice();
    entries[historyState.index] = historyEntry(current.key, current.url, tabId);
    historyState = { entries, index: historyState.index };
    notifyHistoryListeners();
  }

  return () => {
    if (tabResolver === resolver) {
      tabResolver = null;
    }
  };
}

export function setCurrentAppRouteHistoryTabId(tabId: string): void {
  const current = historyState.entries[historyState.index];

  if (current === undefined || current.tabId === tabId) {
    return;
  }

  const entries = historyState.entries.slice();
  entries[historyState.index] = historyEntry(current.key, current.url, tabId);
  historyState = { entries, index: historyState.index };
  notifyHistoryListeners();
}

function subscribeToHistory(listener: () => void): () => void {
  historyListeners.add(listener);

  return () => {
    historyListeners.delete(listener);
  };
}

export function resetAppRouteHistoryForTest(): void {
  historyState = EMPTY_HISTORY_STATE;
  lastRecordedLocation = null;
  tabResolver = null;
}

export function useRouteStateHistoryNavigation(): AppRouteHistoryNavigation {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();

  useEffect(() => {
    recordLocation(location, navigationType);
  }, [location, navigationType]);

  const state = useSyncExternalStore(
    subscribeToHistory,
    () => historyState,
    () => historyState,
  );

  const goBack = useCallback(() => {
    const current = historyState;
    const target = findBackTargetIndex(current);

    if (target === null) {
      return;
    }

    void navigate(target - current.index);
  }, [navigate]);

  const goForward = useCallback(() => {
    const current = historyState;
    const target = findForwardTargetIndex(current);

    if (target === null) {
      return;
    }

    void navigate(target - current.index);
  }, [navigate]);

  const jumpToHistoryIndex = useCallback(
    (index: number) => {
      const current = historyState;
      const target = current.entries[index];

      if (target === undefined || index === current.index) {
        return;
      }

      void navigate(index - current.index);
    },
    [navigate],
  );

  return {
    canGoBack: findBackTargetIndex(state) !== null,
    canGoForward: findForwardTargetIndex(state) !== null,
    backEntries: getBackEntries(state),
    forwardEntries: getForwardEntries(state),
    goBack,
    goForward,
    jumpToHistoryIndex,
  };
}
