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
 * The element an anchor names: the row's nth reading anchor, else the row
 * itself when it no longer has that many; null while the row is not rendered.
 */
export function resolveAnchorElement(
  scrollArea: HTMLElement,
  rowId: string,
  descendantIndex: number | null,
): HTMLElement | null {
  const row = findTimelineRow(scrollArea, rowId);

  if (row === null || descendantIndex === null) return row;

  return (
    row.querySelectorAll<HTMLElement>(READING_ANCHOR_SELECTOR)[
      descendantIndex
    ] ?? row
  );
}
