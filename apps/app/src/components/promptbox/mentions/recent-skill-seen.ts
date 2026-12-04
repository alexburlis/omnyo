import { useSyncExternalStore } from "react";
import type { ProviderCommandSuggestion } from "@omnyo/client-core";

export const RECENT_SKILL_WINDOW_MS = 24 * 60 * 60 * 1000;

export const RECENT_SKILL_PRUNE_WINDOW_MS = 48 * 60 * 60 * 1000;

export const RECENT_SKILL_SEEN_STORAGE_KEY = "omnyo.seen-recent-skills.v1";

const MAX_SEEN_ENTRIES = 500;

let cachedMap: Map<string, number> | null = null;

const listeners = new Set<() => void>();

let storageListenerRegistered = false;

function readStorageMap(now: number): Map<string, number> {
  const map = new Map<string, number>();

  if (typeof window === "undefined") {
    return map;
  }

  let raw: string | null = null;

  try {
    raw = window.localStorage.getItem(RECENT_SKILL_SEEN_STORAGE_KEY);
  } catch {
    return map;
  }

  if (raw === null || raw.trim() === "") {
    return map;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return map;
    }

    const pruneBefore = now - RECENT_SKILL_PRUNE_WINDOW_MS;

    for (const [key, value] of Object.entries(parsed)) {
      if (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value > pruneBefore
      ) {
        map.set(key, value);
      }
    }
  } catch {
    return new Map();
  }

  return map;
}

function ensureStorageListener(): void {
  if (storageListenerRegistered || typeof window === "undefined") {
    return;
  }

  storageListenerRegistered = true;

  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== RECENT_SKILL_SEEN_STORAGE_KEY) {
      return;
    }

    cachedMap = readStorageMap(Date.now());
    emitChange();
  });
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getCurrentMap(now = Date.now()): Map<string, number> {
  ensureStorageListener();

  if (cachedMap === null) {
    cachedMap = readStorageMap(now);
  }

  return cachedMap;
}

function pruneAndBoundMap(
  source: ReadonlyMap<string, number>,
  now: number,
): Map<string, number> {
  const pruneBefore = now - RECENT_SKILL_PRUNE_WINDOW_MS;
  const freshEntries: Array<[string, number]> = [];

  for (const [key, seenAt] of source) {
    if (Number.isFinite(seenAt) && seenAt > pruneBefore) {
      freshEntries.push([key, seenAt]);
    }
  }

  if (freshEntries.length > MAX_SEEN_ENTRIES) {
    freshEntries.sort((left, right) => right[1] - left[1]);
    freshEntries.length = MAX_SEEN_ENTRIES;
  }

  return new Map(freshEntries);
}

function persistMap(map: ReadonlyMap<string, number>): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const record: Record<string, number> = {};

    for (const [key, value] of map) {
      record[key] = value;
    }

    window.localStorage.setItem(
      RECENT_SKILL_SEEN_STORAGE_KEY,
      JSON.stringify(record),
    );
  } catch {
    return;
  }
}

export function recentSkillSeenKey(
  item: Pick<ProviderCommandSuggestion, "origin" | "name">,
): string {
  return `${item.origin}:${item.name}`;
}

export function isRecentUnseenSkill(
  item: ProviderCommandSuggestion,
  seenMap: ReadonlyMap<string, number>,
  now = Date.now(),
): boolean {
  if (item.source !== "skill" || item.installedAt === undefined) {
    return false;
  }

  if (now - item.installedAt >= RECENT_SKILL_WINDOW_MS) {
    return false;
  }

  const seenAt = seenMap.get(recentSkillSeenKey(item)) ?? 0;

  return seenAt < item.installedAt;
}

export function markRecentSkillSeen(
  item: ProviderCommandSuggestion,
  now = Date.now(),
): void {
  if (
    item.source !== "skill" ||
    item.installedAt === undefined ||
    now - item.installedAt >= RECENT_SKILL_WINDOW_MS
  ) {
    return;
  }

  const key = recentSkillSeenKey(item);
  const current = getCurrentMap(now);
  const previousSeenAt = current.get(key) ?? 0;

  if (previousSeenAt >= item.installedAt) {
    return;
  }

  const next = pruneAndBoundMap(current, now);
  next.set(key, Math.max(now, item.installedAt));
  cachedMap = next;
  persistMap(next);
  emitChange();
}

function subscribe(listener: () => void): () => void {
  ensureStorageListener();
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ReadonlyMap<string, number> {
  return getCurrentMap();
}

export function useSeenRecentSkills(): ReadonlyMap<string, number> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetSeenRecentSkillsForTest(): void {
  cachedMap = null;
}
