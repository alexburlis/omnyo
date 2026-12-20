import { useSyncExternalStore } from "react";
import { z } from "zod";
import { readStored, writeStored } from "./storage.ts";

const RUNNING_KEY = "chat-topics:inbox-running-open";

let expanded: boolean | undefined;

const listeners = new Set<() => void>();

function runningExpanded() {
  expanded ??= readStored(RUNNING_KEY, z.boolean(), true);

  return expanded;
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function setRunningExpanded(next: boolean) {
  if (next === runningExpanded()) return;
  expanded = next;
  writeStored(RUNNING_KEY, next);

  for (const listener of listeners) listener();
}

export function useRunningExpanded(): boolean {
  return useSyncExternalStore(subscribe, runningExpanded);
}
