import type {
  ThreadTimelineResponse,
  TimelinePaginationCursor,
  TimelineRow,
} from "@omnyo/server-contract";
import {
  prependOlderTimelineRows,
  readTimelineHistoryIdentity,
} from "@omnyo/client-core";

const MAX_HISTORY_RANGES = 128;

const MAX_HISTORY_ROWS = 600;

const MAX_HISTORY_BYTES = 32 * 1024 * 1024;

function countRangeRows(rows: readonly TimelineRow[]): number {
  let count = 0;

  for (const row of rows) {
    const children = nestedRows(row);

    if (children && children.length > 0) count += countRangeRows(children);
    else count += 1;
  }

  return count;
}

function estimateValueBytes(
  value: unknown,
  seen = new WeakSet<object>(),
): number {
  if (typeof value === "string") return value.length * 2;

  if (typeof value !== "object" || value === null) return 8;

  if (seen.has(value)) return 0;
  seen.add(value);

  if (Array.isArray(value)) {
    let total = 16;

    for (const item of value) total += estimateValueBytes(item, seen);

    return total;
  }

  let total = 32;

  for (const [key, entry] of Object.entries(value)) {
    total += key.length * 2 + estimateValueBytes(entry, seen);
  }

  return total;
}

function estimateRangeBytes(range: MountedTimelineRange): number {
  return estimateValueBytes(range.rows);
}

export interface MountedTimelineRange {
  id: string;
  rows: TimelineRow[];
  start: number;
  end: number;
  olderCursor: TimelinePaginationCursor | null;
  historySnapshot: string | undefined;
}

function nestedRows(row: TimelineRow): TimelineRow[] | null {
  if (row.kind === "turn") return row.children;

  if (row.kind === "work" && row.workKind === "delegation")
    return row.childRows;

  return null;
}

function withNestedRows(row: TimelineRow, rows: TimelineRow[]): TimelineRow {
  if (row.kind === "turn") return { ...row, children: rows };

  if (row.kind === "work" && row.workKind === "delegation")
    return { ...row, childRows: rows };

  return row;
}

function leafRows(row: TimelineRow): TimelineRow[] {
  const children = nestedRows(row);

  return children && children.length > 0 ? children.flatMap(leafRows) : [row];
}

export function mountedRangeFromPage(
  response: ThreadTimelineResponse,
  id: string,
): MountedTimelineRange {
  let start = Infinity;
  let end = -Infinity;

  for (const leaf of response.rows.flatMap(leafRows)) {
    start = Math.min(start, leaf.sourceSeqStart);
    end = Math.max(end, leaf.sourceSeqEnd);
  }

  return {
    id,
    rows: response.rows,
    start: Number.isFinite(start) ? start : response.maxSeq,
    end: Number.isFinite(end) ? end : response.maxSeq,
    olderCursor: response.timelinePage.olderCursor,
    historySnapshot: response.timelinePage.historySnapshot,
  };
}

function trimRows(
  rows: TimelineRow[],
  excluded: ReadonlySet<string>,
  coveredFrom = Infinity,
  retainedIds?: ReadonlySet<string>,
): TimelineRow[] {
  let changed = false;
  const result: TimelineRow[] = [];

  for (const row of rows) {
    if (
      excluded.has(row.id) ||
      (row.sourceSeqStart >= coveredFrom && !retainedIds?.has(row.id))
    ) {
      changed = true;
      continue;
    }

    const children = nestedRows(row);

    if (children && children.length > 0) {
      // INVARIANT: Nested fragments can span a page boundary. Only replace matching leaves.
      const retained = trimRows(children, excluded);

      if (retained.length === 0) {
        changed = true;
        continue;
      }

      const next = retained === children ? row : withNestedRows(row, retained);
      changed ||= next !== row;
      result.push(next);
    } else result.push(row);
  }

  return changed ? result : rows;
}

function reconcileRowsBeforeHead(head: ThreadTimelineResponse) {
  const { contentPage, olderCursor, olderRowUpdates, olderRowsSourceSeqEnd } =
    head.timelinePage;

  const ids = new Set(head.rows.flatMap(leafRows).map((leaf) => leaf.id));
  const updates = new Map(olderRowUpdates?.map((row) => [row.id, row]));
  const retainedIds = new Set(updates.keys());

  for (const row of head.rows) {
    if (nestedRows(row)?.length) retainedIds.add(row.id);
  }

  // INVARIANT: A completed turn can replace live rows with new summary IDs.

  const anchor = olderCursor?.anchorSeq ?? 0;

  const coveredFrom = contentPage?.start
    ? Math.max(anchor, (olderRowsSourceSeqEnd ?? Infinity) + 1)
    : anchor;

  return (rows: TimelineRow[]) =>
    trimRows(rows, ids, coveredFrom, retainedIds).map((row) =>
      updateFragment(row, updates),
    );
}

export function mountedOlderRangeFromPage(
  response: ThreadTimelineResponse,
  id: string,
  latest: ThreadTimelineResponse,
): MountedTimelineRange {
  // INVARIANT: A live cursor can still return rows from before the turn collapsed.
  const snapshot = latest.timelinePage.historySnapshot;

  if (
    response.timelinePage.historySnapshot === snapshot ||
    readTimelineHistoryIdentity(snapshot) === null
  )
    return mountedRangeFromPage(response, id);

  return mountedRangeFromPage(
    { ...response, rows: reconcileRowsBeforeHead(latest)(response.rows) },
    id,
  );
}

function updateFragment(
  row: TimelineRow,
  updates: ReadonlyMap<string, TimelineRow>,
): TimelineRow {
  const update = updates.get(row.id);
  const children = nestedRows(row);
  const incomingChildren = update ? nestedRows(update) : null;

  if (!children?.length) return update ?? row;
  const childUpdates = new Map(updates);

  for (const child of incomingChildren ?? []) childUpdates.set(child.id, child);

  const nextChildren = children.map((child) =>
    updateFragment(child, childUpdates),
  );

  if (
    !update &&
    nextChildren.every((child, index) => child === children[index])
  )
    return row;

  return withNestedRows(update ?? row, nextChildren);
}

function compactMountedHistory(
  input: MountedTimelineRange[],
): MountedTimelineRange[] {
  const ranges = [...input];

  while (ranges.length > MAX_HISTORY_RANGES) {
    const [older, newer] = ranges;

    if (!older || !newer) break;
    ranges.splice(0, 2, {
      ...older,
      rows: prependOlderTimelineRows({
        olderRows: older.rows,
        loadedRows: newer.rows,
      }),
      end: newer.end,
      historySnapshot: newer.historySnapshot,
    });
  }

  if (ranges.length <= 1) return ranges;

  let totalRows = 0;
  let totalBytes = 0;
  const counts: number[] = [];
  const sizes: number[] = [];

  for (const range of ranges) {
    const rowCount = countRangeRows(range.rows);
    const byteSize = estimateRangeBytes(range);
    counts.push(rowCount);
    sizes.push(byteSize);
    totalRows += rowCount;
    totalBytes += byteSize;
  }

  while (
    ranges.length > 1 &&
    (totalRows > MAX_HISTORY_ROWS || totalBytes > MAX_HISTORY_BYTES)
  ) {
    const evicted = ranges.shift();
    const evictedRows = counts.shift() ?? 0;
    const evictedBytes = sizes.shift() ?? 0;

    if (!evicted) break;
    totalRows -= evictedRows;
    totalBytes -= evictedBytes;

    const first = ranges[0];

    if (first && first.olderCursor === null && evicted.olderCursor !== null) {
      ranges[0] = { ...first, olderCursor: evicted.olderCursor };
    }
  }

  return ranges;
}

export function reconcileMountedHistory(
  ranges: readonly MountedTimelineRange[],
  response: ThreadTimelineResponse,
  previousTip: number | null,
): MountedTimelineRange[] {
  const head = mountedRangeFromPage(response, `head:${response.maxSeq}`);

  if (
    head.olderCursor === null ||
    (previousTip !== null && head.start > previousTip + 1)
  )
    return [head];

  const reconcile = reconcileRowsBeforeHead(response);
  const retained: MountedTimelineRange[] = [];

  for (const range of ranges) {
    const rows = reconcile(range.rows);

    if (rows.length === 0) continue;

    if (
      rows.length === range.rows.length &&
      rows.every((row, index) => row === range.rows[index])
    ) {
      retained.push(range);
      continue;
    }

    retained.push(
      mountedRangeFromPage(
        {
          ...response,
          rows,
          timelinePage: {
            ...response.timelinePage,
            historySnapshot: range.historySnapshot,
            olderCursor: range.olderCursor,
          },
        },
        range.id,
      ),
    );
  }

  const previousCursor = ranges[0]?.olderCursor ?? null;

  const keepsPreviousCursor =
    retained.length === 0 &&
    previousCursor !== null &&
    previousCursor.anchorSeq <= head.olderCursor.anchorSeq;

  retained.push(
    keepsPreviousCursor ? { ...head, olderCursor: previousCursor } : head,
  );

  return compactMountedHistory(retained);
}

export function prependMountedHistoryPage(
  ranges: readonly MountedTimelineRange[],
  page: MountedTimelineRange,
): MountedTimelineRange[] {
  // INVARIANT: A fully superseded page still advances the pagination cursor.

  const first = ranges[0];

  if (page.rows.length === 0 && first)
    return [{ ...first, olderCursor: page.olderCursor }, ...ranges.slice(1)];

  return compactMountedHistory([page, ...ranges]);
}

function mergeOverlappingRanges(
  ranges: readonly MountedTimelineRange[],
): TimelineRow[] {
  const byId = new Map<string, TimelineRow>();

  for (const range of ranges) {
    const seenInRange = new Set<string>();

    for (const row of range.rows) {
      const id = row.id;

      if (seenInRange.has(id)) continue;
      seenInRange.add(id);

      const older = byId.get(id);

      if (older === undefined) {
        byId.set(id, row);
        continue;
      }

      byId.delete(id);
      byId.set(
        id,
        prependOlderTimelineRows({ olderRows: [older], loadedRows: [row] })[0]!,
      );
    }
  }

  return [...byId.values()];
}

export function rowsFromMountedHistory(
  ranges: readonly MountedTimelineRange[],
): TimelineRow[] {
  const seenIds = new Set<string>();
  const rows: TimelineRow[] = [];

  for (const range of ranges) {
    for (const row of range.rows) {
      if (seenIds.has(row.id)) return mergeOverlappingRanges(ranges);
      seenIds.add(row.id);
      rows.push(row);
    }
  }

  return rows;
}
