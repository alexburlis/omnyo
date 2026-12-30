import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import type { Location } from "react-router-dom";
import type { SidebarScope } from "@/components/sidebar/sidebarScope";
import { serializeSplitLayout, type SplitLayout } from "@/lib/split-layout";

export interface AppRouteHistorySnapshot {
  layout: SplitLayout | null;
  rightPanelOpen: boolean;
  scope: SidebarScope;
  title?: string;
}

export interface AppRouteHistorySnapshotController {
  capture: (entry: {
    key: string;
    url: string;
  }) => AppRouteHistorySnapshot | null;
  restore: (
    snapshot: AppRouteHistorySnapshot,
    entry: { key: string; url: string },
  ) => void;
}

interface AppRouteHistoryEntry {
  key: string;
  url: string;
  title?: string;
  layoutSignature?: string;
}

interface AppRouteHistoryState {
  entries: AppRouteHistoryEntry[];
  index: number;
}

export interface AppRouteHistoryJumpEntry {
  index: number;
  url: string;
  title?: string;
}

const MAX_HISTORY_JUMP_ENTRIES = 12;

export const MAX_HISTORY_SNAPSHOTS = 50;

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

function getNormalizedUrl(location: Location): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

function serializeLayoutSignature(layout: SplitLayout | null): string {
  return layout === null ? "null" : serializeSplitLayout(layout);
}

function isHistoryTarget(
  candidate: AppRouteHistoryEntry,
  current: AppRouteHistoryEntry,
): boolean {
  if (candidate.url !== current.url) return true;

  return (
    candidate.layoutSignature !== undefined &&
    current.layoutSignature !== undefined &&
    candidate.layoutSignature !== current.layoutSignature
  );
}

function isSameHistoryStep(
  left: AppRouteHistoryEntry,
  right: AppRouteHistoryEntry,
): boolean {
  return (
    left.url === right.url && left.layoutSignature === right.layoutSignature
  );
}

function findBackTargetIndex(state: AppRouteHistoryState): number | null {
  const current = state.entries[state.index];

  if (current === undefined) {
    return null;
  }

  for (let candidate = state.index - 1; candidate >= 0; candidate -= 1) {
    if (isHistoryTarget(state.entries[candidate]!, current)) {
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
    if (isHistoryTarget(state.entries[candidate]!, current)) {
      return candidate;
    }
  }

  return null;
}

/**
 * A return to a known page can restore the original entry and its pane snapshot.
 * Only cross entries from the current visit. Never guess a browser history offset
 * after a reload or jump through a different app page.
 */
export function findRouteReturn(
  currentKey: string,
  isDestination: (url: string) => boolean,
  withinVisit: (url: string) => boolean,
):
  | { kind: "match"; delta: number }
  | { kind: "first"; delta: number; key: string }
  | null {
  const { entries, index } = historyState;

  if (entries[index]?.key !== currentKey) return null;

  let first = index;

  for (let i = index - 1; i >= 0; i--) {
    const url = entries[i]!.url;

    if (isDestination(url)) return { kind: "match", delta: i - index };

    if (!withinVisit(url)) break;
    first = i;
  }

  return first === index
    ? null
    : { kind: "first", delta: first - index, key: entries[first]!.key };
}

export function getBackEntries(
  state: AppRouteHistoryState = historyState,
): AppRouteHistoryJumpEntry[] {
  const current = state.entries[state.index];

  if (current === undefined) {
    return [];
  }

  const results: AppRouteHistoryJumpEntry[] = [];
  let previous = current;

  for (let candidate = state.index - 1; candidate >= 0; candidate -= 1) {
    const entry = state.entries[candidate]!;

    if (
      isHistoryTarget(entry, current) &&
      !isSameHistoryStep(entry, previous)
    ) {
      results.push({
        index: candidate,
        url: entry.url,
        ...(entry.title !== undefined ? { title: entry.title } : {}),
      });
      previous = entry;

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
  let previous = current;

  for (
    let candidate = state.index + 1;
    candidate < state.entries.length;
    candidate += 1
  ) {
    const entry = state.entries[candidate]!;

    if (
      isHistoryTarget(entry, current) &&
      !isSameHistoryStep(entry, previous)
    ) {
      results.push({
        index: candidate,
        url: entry.url,
        ...(entry.title !== undefined ? { title: entry.title } : {}),
      });
      previous = entry;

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

const MAX_HISTORY_ENTRIES = 200;

function reduceHistory(
  state: AppRouteHistoryState,
  navigationType: AppRouteNavigationType,
  entry: AppRouteHistoryEntry,
): AppRouteHistoryState {
  switch (navigationType) {
    case "PUSH": {
      const entries = state.entries.slice(0, state.index + 1);
      entries.push(entry);

      if (entries.length > MAX_HISTORY_ENTRIES) {
        entries.splice(0, entries.length - MAX_HISTORY_ENTRIES);
      }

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

const snapshotsByKey = new Map<string, AppRouteHistorySnapshot>();

let snapshotController: AppRouteHistorySnapshotController | null = null;

let lastRestoredSnapshotLocationKey: string | null = null;

function storeSnapshot(key: string, snapshot: AppRouteHistorySnapshot): void {
  if (snapshotsByKey.has(key)) {
    snapshotsByKey.delete(key);
  }

  snapshotsByKey.set(key, snapshot);

  while (snapshotsByKey.size > MAX_HISTORY_SNAPSHOTS) {
    const oldestKey = snapshotsByKey.keys().next().value;

    if (oldestKey === undefined) break;
    snapshotsByKey.delete(oldestKey);
  }
}

function notifyHistoryListeners(): void {
  for (const listener of historyListeners) {
    listener();
  }
}

function historyEntry(
  key: string,
  url: string,
  snapshot: AppRouteHistorySnapshot | undefined,
): AppRouteHistoryEntry {
  return {
    key,
    url,
    ...(snapshot?.title !== undefined ? { title: snapshot.title } : {}),
    ...(snapshot !== undefined
      ? { layoutSignature: serializeLayoutSignature(snapshot.layout) }
      : {}),
  };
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

  let snapshot: AppRouteHistorySnapshot | undefined;

  if (navigationType === "POP" && historyState.entries.length > 0) {
    snapshot = snapshotsByKey.get(location.key);

    if (snapshot !== undefined) {
      lastRestoredSnapshotLocationKey = location.key;
      snapshotController?.restore(snapshot, { key: location.key, url });
    } else {
      lastRestoredSnapshotLocationKey = null;
    }
  } else {
    lastRestoredSnapshotLocationKey = null;
    const captured = snapshotController?.capture({ key: location.key, url });

    if (captured !== null && captured !== undefined) {
      storeSnapshot(location.key, captured);
      snapshot = captured;
    }
  }

  const entry = historyEntry(location.key, url, snapshot);
  historyState =
    historyState.entries.length === 0
      ? { entries: [entry], index: 0 }
      : reduceHistory(historyState, navigationType, entry);

  notifyHistoryListeners();
}

export function registerAppRouteHistorySnapshotController(
  controller: AppRouteHistorySnapshotController,
): () => void {
  snapshotController = controller;
  const current = historyState.entries[historyState.index];

  if (current !== undefined && !snapshotsByKey.has(current.key)) {
    const captured = controller.capture({ key: current.key, url: current.url });

    if (captured !== null) {
      storeSnapshot(current.key, captured);
      const entries = historyState.entries.slice();
      entries[historyState.index] = historyEntry(
        current.key,
        current.url,
        captured,
      );
      historyState = { entries, index: historyState.index };
      notifyHistoryListeners();
    }
  }

  return () => {
    if (snapshotController === controller) {
      snapshotController = null;
    }
  };
}

export function updateCurrentAppRouteHistorySnapshot(): void {
  const current = historyState.entries[historyState.index];

  if (current === undefined || snapshotController === null) return;

  const captured = snapshotController.capture({
    key: current.key,
    url: current.url,
  });

  if (captured === null) return;
  storeSnapshot(current.key, captured);
  const nextEntry = historyEntry(current.key, current.url, captured);

  if (
    current.title === nextEntry.title &&
    current.layoutSignature === nextEntry.layoutSignature
  ) {
    return;
  }

  const entries = historyState.entries.slice();
  entries[historyState.index] = nextEntry;
  historyState = { entries, index: historyState.index };
  notifyHistoryListeners();
}

export function getRestoredHistorySnapshotLocationKey(): string | null {
  return lastRestoredSnapshotLocationKey;
}

export function getStoredHistorySnapshotCount(): number {
  return snapshotsByKey.size;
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
  snapshotsByKey.clear();
  snapshotController = null;
  lastRestoredSnapshotLocationKey = null;
}

export function useRouteStateHistoryNavigation(): AppRouteHistoryNavigation {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();

  useLayoutEffect(() => {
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
