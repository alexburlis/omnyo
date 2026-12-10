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
  encounteredRows?: TimelineRow[];
  encounteredUntil?: Record<string, number>;
}

const projections = new Map<string, ThreadOpenProjection>();

const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
  clearTimeout(expiryTimers.get(threadId));
  expiryTimers.delete(threadId);

  if (value) {
    if (value.encounteredUntil)
      value = {
        ...value,
        encounteredRows: value.encounteredRows?.filter(
          (row) => (value!.encounteredUntil?.[row.id] ?? 0) > Date.now(),
        ),
      };
    projections.set(threadId, value);

    const expiries = (value.encounteredRows ?? [])
      .map((row) => value!.encounteredUntil?.[row.id] ?? Infinity)
      .filter(Number.isFinite);

    if (expiries.length)
      expiryTimers.set(
        threadId,
        setTimeout(
          () => {
            const latest = projections.get(threadId);

            if (latest) setThreadOpenProjection(threadId, latest);
          },
          Math.max(1, Math.min(...expiries) - Date.now()),
        ),
      );

    while (projections.size > 200) {
      const first = projections.keys().next();

      if (!first.done) {
        projections.delete(first.value);
        clearTimeout(expiryTimers.get(first.value));
        expiryTimers.delete(first.value);
      }
    }
  } else if (!projections.delete(threadId)) return;

  for (const listener of listeners) listener();
}

export function clearThreadOpenProjections(): void {
  projections.clear();

  for (const timer of expiryTimers.values()) clearTimeout(timer);
  expiryTimers.clear();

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
      setThreadOpenProjection(id, null);

  for (const listener of listeners) listener();
}
