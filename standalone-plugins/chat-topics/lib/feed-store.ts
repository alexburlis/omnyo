import { useSyncExternalStore } from "react";
import { z } from "zod";
import { readStored, writeStored } from "./storage.ts";

interface FeedStore {
  runningExpanded: boolean;
  runningShowAll: boolean;
  needsYouOpenList: string | null;
}

const RUNNING_KEY = "chat-topics:inbox-running-open";

let store: FeedStore | null = null;

const listeners = new Set<() => void>();

function current(): FeedStore {
  store ??= {
    runningExpanded: readStored(RUNNING_KEY, z.boolean(), true),
    runningShowAll: false,
    needsYouOpenList: null,
  };

  return store;
}

function emit(next: FeedStore) {
  if (next.runningExpanded !== current().runningExpanded)
    writeStored(RUNNING_KEY, next.runningExpanded);
  store = next;

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function setRunningExpanded(runningExpanded: boolean) {
  const state = current();

  if (state.runningExpanded !== runningExpanded) emit({ ...state, runningExpanded });
}

export function useRunningExpanded(): boolean {
  return useSyncExternalStore(subscribe, () => current().runningExpanded);
}

export function setRunningShowAll(runningShowAll: boolean) {
  const state = current();

  if (state.runningShowAll !== runningShowAll) emit({ ...state, runningShowAll });
}

export function readRunningRowsLimit(): number {
  return current().runningShowAll ? Infinity : 5;
}

export function useRunningRowsLimit(): number {
  return useSyncExternalStore(subscribe, readRunningRowsLimit);
}

export function toggleNeedsYouShowAll(list: string) {
  const state = current();

  emit({ ...state, needsYouOpenList: state.needsYouOpenList === list ? null : list });
}

export function useNeedsYouShowAll(list: string): boolean {
  return useSyncExternalStore(subscribe, () => current().needsYouOpenList === list);
}
