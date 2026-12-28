export const SECTION_VIRTUALIZE_THRESHOLD = 32;

export const SECTION_VIRTUALIZE_OVERSCAN = 12;

export const DEFAULT_ROW_HEIGHT = 34;

export interface SectionWindowItem {
  key: string;
  estimatedHeight: number;
  pinned: boolean;
}

export type SectionWindowSegment =
  | {
      kind: "spacer";
      key: string;
      height: number;
    }
  | {
      kind: "item";
      index: number;
      key: string;
    };

export interface SectionWindowInput {
  measuredHeights: ReadonlyMap<string, number>;
  viewportStart: number;
  viewportEnd: number;
  threshold?: number;
  overscan?: number;
}

export interface SectionWindowResult {
  virtualized: boolean;
  totalHeight: number;
  offsets: number[];
  heights: number[];
  visibleStart: number;
  visibleEnd: number;
  segments: SectionWindowSegment[];
}

function validHeight(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function firstIntersectingIndex(
  offsets: readonly number[],
  heights: readonly number[],
  viewportStart: number,
): number {
  let low = 0;
  let high = heights.length;

  while (low < high) {
    const mid = (low + high) >>> 1;

    if (offsets[mid] + heights[mid] <= viewportStart) low = mid + 1;
    else high = mid;
  }

  return low;
}

function lastIntersectingIndex(offsets: readonly number[], viewportEnd: number): number {
  let low = 0;
  let high = offsets.length - 1;

  while (low < high) {
    const mid = (low + high) >>> 1;

    if (offsets[mid] < viewportEnd) low = mid + 1;
    else high = mid;
  }

  return low - 1;
}

export function computeSectionWindow(
  items: readonly SectionWindowItem[],
  input: SectionWindowInput,
): SectionWindowResult {
  const n = items.length;
  const threshold = input.threshold ?? SECTION_VIRTUALIZE_THRESHOLD;
  const overscan = Math.max(0, input.overscan ?? SECTION_VIRTUALIZE_OVERSCAN);

  if (n === 0) {
    return {
      virtualized: false,
      totalHeight: 0,
      offsets: [0],
      heights: [],
      visibleStart: -1,
      visibleEnd: -1,
      segments: [],
    };
  }

  const heights = new Array<number>(n);
  const offsets = new Array<number>(n + 1);
  offsets[0] = 0;

  for (let i = 0; i < n; i++) {
    const item = items[i];
    const estimated = validHeight(item.estimatedHeight, DEFAULT_ROW_HEIGHT);
    const height = validHeight(input.measuredHeights.get(item.key), estimated);
    heights[i] = height;
    offsets[i + 1] = offsets[i] + height;
  }

  const totalHeight = offsets[n];

  if (n <= threshold) {
    const segments: SectionWindowSegment[] = new Array(n);

    for (let i = 0; i < n; i++) {
      segments[i] = { kind: "item", index: i, key: items[i].key };
    }

    return {
      virtualized: false,
      totalHeight,
      offsets,
      heights,
      visibleStart: 0,
      visibleEnd: n - 1,
      segments,
    };
  }

  const rawStart = firstIntersectingIndex(offsets, heights, input.viewportStart);
  const rawEnd = lastIntersectingIndex(offsets, input.viewportEnd);
  const overscanDistance = overscan * DEFAULT_ROW_HEIGHT;

  let winStart = 0;
  let winEnd = -1;

  if (rawStart <= rawEnd) {
    winStart = Math.max(0, rawStart - overscan);
    winEnd = Math.min(n - 1, rawEnd + overscan);
  } else if (input.viewportEnd <= 0 && -input.viewportEnd < overscanDistance) {
    winStart = 0;
    winEnd = Math.min(n - 1, overscan - 1);
  } else if (
    input.viewportStart >= totalHeight &&
    input.viewportStart - totalHeight < overscanDistance
  ) {
    winStart = Math.max(0, n - overscan);
    winEnd = n - 1;
  }

  const segments: SectionWindowSegment[] = [];
  let cursor = 0;

  const pushSpacer = (from: number, to: number) => {
    if (to <= from) return;
    const height = offsets[to] - offsets[from];

    if (height <= 0) return;

    const key = from === 0 ? "__ctf-v-top" : to === n ? "__ctf-v-bottom" : `__ctf-v-gap-${from}`;
    segments.push({ kind: "spacer", key, height });
  };

  for (let i = 0; i < n; i++) {
    const inWindow = winStart <= winEnd && i >= winStart && i <= winEnd;

    if (!inWindow && !items[i].pinned) continue;
    pushSpacer(cursor, i);
    segments.push({ kind: "item", index: i, key: items[i].key });
    cursor = i + 1;
  }

  pushSpacer(cursor, n);

  return {
    virtualized: true,
    totalHeight,
    offsets,
    heights,
    visibleStart: winStart,
    visibleEnd: winEnd,
    segments,
  };
}

export function sectionWindowSegmentsEqual(
  a: readonly SectionWindowSegment[],
  b: readonly SectionWindowSegment[],
): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];

    if (left.kind !== right.kind || left.key !== right.key) return false;

    if (left.kind === "spacer" && right.kind === "spacer" && left.height !== right.height) {
      return false;
    }

    if (left.kind === "item" && right.kind === "item" && left.index !== right.index) {
      return false;
    }
  }

  return true;
}
