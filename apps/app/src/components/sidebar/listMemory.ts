export const LIST_MEMORY_STORAGE_KEY = "omnyo.listMemory.v1";

export const LIST_MEMORY_MAX_MOUNTED = 4;

export const LIST_MEMORY_SCROLL_DEBOUNCE_MS = 150;

export interface ListMemoryEntry {
  scrollTop?: number;
  filter?: string | null;
}

type ListMemoryMap = Record<string, ListMemoryEntry>;

export function readListMemoryMap(): ListMemoryMap {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.sessionStorage.getItem(LIST_MEMORY_STORAGE_KEY);

    if (raw === null) return {};

    const parsed: unknown = JSON.parse(raw);

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }

    return parsed as ListMemoryMap;
  } catch {
    return {};
  }
}

export function readListMemoryEntry(key: string): ListMemoryEntry | null {
  const entry = readListMemoryMap()[key];

  return typeof entry === "object" && entry !== null ? entry : null;
}

function updateListMemoryEntry(
  key: string,
  updater: (current: ListMemoryEntry) => ListMemoryEntry,
): void {
  if (typeof window === "undefined") return;

  try {
    const map = readListMemoryMap();
    const current = map[key];

    const nextEntry = updater(
      typeof current === "object" && current !== null ? current : {},
    );

    window.sessionStorage.setItem(
      LIST_MEMORY_STORAGE_KEY,
      JSON.stringify({ ...map, [key]: nextEntry }),
    );
  } catch {
    return;
  }
}

export function writeListMemoryScrollTop(key: string, scrollTop: number): void {
  const normalized = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  updateListMemoryEntry(key, (current) => ({
    ...current,
    scrollTop: normalized,
  }));
}

export function readListMemoryFilter(key: string): string | null {
  const value = readListMemoryEntry(key)?.filter;

  return typeof value === "string" && value.length > 0 ? value : null;
}

export function writeListMemoryFilter(
  key: string,
  filter: string | null,
): void {
  updateListMemoryEntry(key, (current) => ({ ...current, filter }));
}

export function touchListMemoryOrder(
  order: readonly string[],
  activeKey: string,
  max = LIST_MEMORY_MAX_MOUNTED,
): string[] {
  const filtered = order.filter((entry) => entry !== activeKey);
  filtered.push(activeKey);

  return filtered.length > max
    ? filtered.slice(filtered.length - max)
    : filtered;
}

export function attachListMemoryScroll(
  element: HTMLElement | null,
  key: string,
): () => void {
  if (element === null) return () => {};

  const saved = readListMemoryEntry(key)?.scrollTop;

  if (typeof saved === "number" && Number.isFinite(saved)) {
    element.scrollTop = saved;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }

    if (dirty) {
      dirty = false;
      writeListMemoryScrollTop(key, element.scrollTop);
    }
  };

  const onScroll = () => {
    dirty = true;

    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      dirty = false;
      writeListMemoryScrollTop(key, element.scrollTop);
    }, LIST_MEMORY_SCROLL_DEBOUNCE_MS);
  };

  element.addEventListener("scroll", onScroll, { passive: true });

  return () => {
    element.removeEventListener("scroll", onScroll);
    flush();
  };
}
