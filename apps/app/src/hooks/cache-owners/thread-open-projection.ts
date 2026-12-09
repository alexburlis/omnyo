import { useSyncExternalStore } from "react";
import type { TimelineRow } from "@omnyo/server-contract";
import {
  getThreadOpenReadAuthority,
  subscribeThreadOpenReadAuthority,
} from "./thread-open-read-authority";

export interface ThreadOpenProjection {
  scope: string;
  threadId: string;
  projectId: string;
  savedAt: number;
  rows: TimelineRow[];
}

const projections = new Map<string, ThreadOpenProjection>();

const listeners = new Set<() => void>();

export function readThreadOpenProjection(
  threadId: string,
): ThreadOpenProjection | null {
  const value = projections.get(threadId);

  return value &&
    value.scope === getThreadOpenReadAuthority(threadId)?.key &&
    Date.now() - value.savedAt < 86400000
    ? value
    : null;
}

export function setThreadOpenProjection(
  threadId: string,
  value: ThreadOpenProjection | null,
): void {
  if (value) {
    projections.set(threadId, value);

    while (projections.size > 200) {
      const first = projections.keys().next();

      if (!first.done) projections.delete(first.value);
    }
  } else projections.delete(threadId);

  for (const listener of listeners) listener();
}

export function clearThreadOpenProjections(): void {
  projections.clear();

  for (const listener of listeners) listener();
}

export function useThreadOpenProjection(
  threadId: string,
): ThreadOpenProjection | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      const off = subscribeThreadOpenReadAuthority(listener);

      return () => {
        listeners.delete(listener);
        off();
      };
    },
    () => readThreadOpenProjection(threadId),
    () => null,
  );
}

export function pruneThreadOpenProjections(): void {
  for (const [id, value] of projections)
    if (value.scope !== getThreadOpenReadAuthority(id)?.key)
      projections.delete(id);

  for (const listener of listeners) listener();
}
