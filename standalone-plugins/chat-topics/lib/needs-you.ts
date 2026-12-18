export const NEEDS_YOU_ROWS = 4;

const LEAST_HIDDEN = 2;

export interface NeedsYouFold<T> {
  shown: readonly T[];
  hidden: readonly T[];
  toggle: "more" | "fewer" | null;
}

export function foldNeedsYou<T>(
  rows: readonly T[],
  expanded: boolean,
  isOpen: (row: T) => boolean,
): NeedsYouFold<T> {
  const kept = rows.reduce(
    (most, row, index) => (isOpen(row) ? Math.max(most, index + 1) : most),
    NEEDS_YOU_ROWS,
  );

  if (rows.length - kept < LEAST_HIDDEN) return { shown: rows, hidden: [], toggle: null };

  return expanded
    ? { shown: rows, hidden: [], toggle: "fewer" }
    : { shown: rows.slice(0, kept), hidden: rows.slice(kept), toggle: "more" };
}

export type NeedsYouTone = "attention" | "failed";

export function needsYouTone(total: number, failed: number): NeedsYouTone | null {
  if (total === 0) return null;

  return failed === total ? "failed" : "attention";
}

export function rootRowKey(
  items: readonly { key: string; nested: boolean }[],
  cursorKey: string | null,
): string | null {
  let at = cursorKey === null ? -1 : items.findIndex((item) => item.key === cursorKey);

  while (at > 0 && items[at].nested) at -= 1;

  return at < 0 || items[at].nested ? null : items[at].key;
}

export function windowedNav(
  threads: readonly { threadId: string; projectId: string }[],
): string | undefined {
  return threads.length === 0
    ? undefined
    : threads.map((thread) => `${thread.threadId}:${thread.projectId}`).join(" ");
}

export interface StackPlace {
  key: string;
  index: number;
}

export function stackIndex(
  rows: readonly { key: string }[],
  place: StackPlace | null,
  focusedRoot: string | null,
): number {
  const focused = rows.findIndex((row) => row.key === focusedRoot);

  if (focused >= 0) return focused;

  if (place === null) return rows.length ? 0 : -1;
  const kept = rows.findIndex((row) => row.key === place.key);

  return kept >= 0 ? kept : Math.min(place.index, rows.length - 1);
}
