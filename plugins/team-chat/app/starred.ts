import { useSyncExternalStore } from "react";

const STARRED_CHANNELS_STORAGE_KEY = "team-chat:starred-channels";

const EMPTY_IDS: readonly string[] = [];

const listeners = new Set<() => void>();

let cachedRaw: string | null | undefined;

let cachedIds: readonly string[] = EMPTY_IDS;

let storageBound = false;

function readStorageRaw(): string | null {
  if (typeof window === "undefined") return null;

  try {
    return window.localStorage.getItem(STARRED_CHANNELS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseStarredIds(raw: string | null): readonly string[] {
  if (!raw) return EMPTY_IDS;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) return EMPTY_IDS;

    const seen = new Set<string>();
    const out: string[] = [];

    for (const item of parsed) {
      if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }

    return out.length > 0 ? out : EMPTY_IDS;
  } catch {
    return EMPTY_IDS;
  }
}

function getStarredSnapshot(): readonly string[] {
  const raw = readStorageRaw();

  if (raw === cachedRaw) {
    return cachedIds;
  }

  cachedRaw = raw;
  cachedIds = parseStarredIds(raw);

  return cachedIds;
}

function getServerSnapshot(): readonly string[] {
  return EMPTY_IDS;
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (
    event.key === null ||
    event.key === STARRED_CHANNELS_STORAGE_KEY
  ) {
    cachedRaw = undefined;
    notifyListeners();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (!storageBound && typeof window !== "undefined") {
    window.addEventListener("storage", handleStorageEvent);
    storageBound = true;
  }

  return () => {
    listeners.delete(listener);

    if (
      listeners.size === 0 &&
      storageBound &&
      typeof window !== "undefined"
    ) {
      window.removeEventListener("storage", handleStorageEvent);
      storageBound = false;
    }
  };
}

export function useStarredChannelIds(): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    getStarredSnapshot,
    getServerSnapshot,
  );
}

export function toggleStarredChannel(channelId: string): void {
  if (!channelId) return;

  const current = getStarredSnapshot();

  const next = current.includes(channelId)
    ? current.filter((id) => id !== channelId)
    : [...current, channelId];

  const serialized = JSON.stringify(next);

  cachedRaw = serialized;
  cachedIds = next.length > 0 ? next : EMPTY_IDS;

  if (typeof window !== "undefined") {
    try {
      if (next.length === 0) {
        window.localStorage.removeItem(STARRED_CHANNELS_STORAGE_KEY);
        cachedRaw = null;
      } else {
        window.localStorage.setItem(STARRED_CHANNELS_STORAGE_KEY, serialized);
      }
    } catch {}
  }

  notifyListeners();
}
