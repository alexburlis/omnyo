export const TIMELINE_ROW_ID_SELECTOR = "[data-timeline-row-id]";

export const READING_ANCHOR_SELECTOR =
  "p, pre, li, blockquote, h1, h2, h3, h4, h5, h6, [data-reading-anchor]";

/**
 * Where a reader was in a bottom-anchored timeline: following the latest
 * content, or reading with one element (a row, or the row's nth reading
 * anchor) `offset` pixels below the top of the viewport.
 */
export type TimelineScrollSnapshot =
  | { kind: "bottom" }
  | {
      kind: "anchor";
      rowId: string;
      descendantIndex: number | null;
      offset: number;
    };

/** Saves and restores one timeline's snapshot for the current history entry. */
export interface TimelineScrollViewState {
  read(): TimelineScrollSnapshot | null;
  write(snapshot: TimelineScrollSnapshot): void;
}

export const BOTTOM_SCROLL_SNAPSHOT: TimelineScrollSnapshot = {
  kind: "bottom",
};

export function isTimelineScrollSnapshot(
  value: unknown,
): value is TimelineScrollSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const snapshot = value as Record<string, unknown>;

  if (snapshot.kind === "bottom") return true;

  return (
    snapshot.kind === "anchor" &&
    typeof snapshot.rowId === "string" &&
    snapshot.rowId.length > 0 &&
    (snapshot.descendantIndex === null ||
      (typeof snapshot.descendantIndex === "number" &&
        Number.isInteger(snapshot.descendantIndex) &&
        snapshot.descendantIndex >= 0)) &&
    typeof snapshot.offset === "number" &&
    Number.isFinite(snapshot.offset)
  );
}

const viewportTopInsetCache = new WeakMap<
  HTMLElement,
  { inset: number; dpr: number }
>();

export function invalidateTimelineViewportTopInset(
  viewport: HTMLElement,
): void {
  viewportTopInsetCache.delete(viewport);
}

/** The desktop transcript scrolls behind the title. Its top padding reserves
 * that covered strip, so reading offsets stay relative to the visible area. */
export function timelineViewportTop(
  viewport: HTMLElement,
  rect = viewport.getBoundingClientRect(),
): number {
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const cached = viewportTopInsetCache.get(viewport);

  if (cached !== undefined && cached.dpr === dpr) {
    return rect.top + cached.inset;
  }

  const viewportPadding =
    Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;

  const contentInset =
    viewportPadding > 0 || !(viewport.firstElementChild instanceof HTMLElement)
      ? 0
      : Number.parseFloat(
          getComputedStyle(viewport.firstElementChild).paddingTop,
        ) || 0;

  const inset = viewportPadding + contentInset;
  viewportTopInsetCache.set(viewport, { inset, dpr });

  return rect.top + inset;
}

export function findFirstVisibleRow<T extends Element>(
  rows: ArrayLike<T>,
  viewportTop: number,
): { element: T; top: number } | null {
  let low = 0;
  let high = rows.length - 1;
  let found: { element: T; top: number } | null = null;

  while (low <= high) {
    const index = low + Math.floor((high - low) / 2);
    const row = rows[index];

    if (!row) break;

    const rect = row.getBoundingClientRect();

    if (rect.bottom <= viewportTop + 1) {
      low = index + 1;
    } else {
      found = { element: row, top: rect.top };
      high = index - 1;
    }
  }

  return found;
}

export function anchorScrollSnapshot({
  rowId,
  descendantIndex,
  elementTop,
  viewportTop,
}: {
  rowId: string;
  descendantIndex: number | null;
  elementTop: number;
  viewportTop: number;
}): TimelineScrollSnapshot {
  return {
    kind: "anchor",
    rowId,
    descendantIndex,
    offset: Math.round(elementTop - viewportTop),
  };
}

/**
 * The scroll offset that puts an element's top `offset` pixels below the
 * viewport top, within the scroll range.
 */
export function scrollTopForSnapshotOffset({
  scrollTop,
  elementTop,
  viewportTop,
  offset,
  maxScrollTop,
}: {
  scrollTop: number;
  elementTop: number;
  viewportTop: number;
  offset: number;
  maxScrollTop: number;
}): number {
  const target = scrollTop + (elementTop - viewportTop) - offset;

  return Math.min(Math.max(0, target), Math.max(0, maxScrollTop));
}

export function findTimelineRow(
  scrollArea: HTMLElement,
  rowId: string,
): HTMLElement | null {
  for (const row of scrollArea.querySelectorAll<HTMLElement>(
    TIMELINE_ROW_ID_SELECTOR,
  )) {
    if (row.dataset.timelineRowId === rowId) return row;
  }

  return null;
}

/**
 * Saved snapshots fall back to the row. Live readers have separate row and
 * descendant offsets, so they need to know when the descendant disappeared.
 */
export function resolveAnchorElement(
  scrollArea: HTMLElement,
  rowId: string,
  descendantIndex: number | null,
  missingDescendant: "row" | "none" = "row",
): HTMLElement | null {
  const row = findTimelineRow(scrollArea, rowId);

  if (row === null || descendantIndex === null) return row;

  return (
    row.querySelectorAll<HTMLElement>(READING_ANCHOR_SELECTOR)[
      descendantIndex
    ] ?? (missingDescendant === "row" ? row : null)
  );
}
