import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_ROW_HEIGHT,
  SECTION_VIRTUALIZE_OVERSCAN,
  SECTION_VIRTUALIZE_THRESHOLD,
  computeSectionWindow,
  sectionWindowSegmentsEqual,
  type SectionWindowItem,
  type SectionWindowResult,
} from "../components/feed-window.ts";

function makeItems(
  count: number,
  options?: { pinned?: readonly number[]; estimatedHeight?: number },
): SectionWindowItem[] {
  const pinnedSet = new Set(options?.pinned ?? []);

  return Array.from({ length: count }, (_, index) => ({
    key: `row-${index}`,
    estimatedHeight: options?.estimatedHeight ?? DEFAULT_ROW_HEIGHT,
    pinned: pinnedSet.has(index),
  }));
}

function accountedHeight(result: SectionWindowResult): number {
  let sum = 0;

  for (const seg of result.segments) {
    sum += seg.kind === "spacer" ? seg.height : result.heights[seg.index];
  }

  return sum;
}

function mountedIndices(result: SectionWindowResult): number[] {
  return result.segments.flatMap((seg) => (seg.kind === "item" ? [seg.index] : []));
}

describe("computeSectionWindow", () => {
  it("handles an empty section without spacers", () => {
    const result = computeSectionWindow([], {
      measuredHeights: new Map(),
      viewportStart: 0,
      viewportEnd: 500,
    });

    assert.equal(result.virtualized, false);
    assert.equal(result.totalHeight, 0);
    assert.deepEqual(result.segments, []);
    assert.deepEqual(result.offsets, [0]);
  });

  it("bypasses virtualization at or below the threshold (32 rows)", () => {
    const items = makeItems(SECTION_VIRTUALIZE_THRESHOLD);

    const result = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 0,
      viewportEnd: 120,
    });

    assert.equal(result.virtualized, false);
    assert.equal(result.segments.length, SECTION_VIRTUALIZE_THRESHOLD);
    assert.equal(
      result.segments.some((seg) => seg.kind === "spacer"),
      false,
    );
    assert.equal(accountedHeight(result), result.totalHeight);
  });

  it("virtualizes sections above the threshold with overscan and exact spacer math", () => {
    const count = 100;
    const rowHeight = 40;
    const items = makeItems(count, { estimatedHeight: rowHeight });

    const result = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 50 * rowHeight,
      viewportEnd: 60 * rowHeight,
    });

    assert.equal(result.virtualized, true);
    assert.equal(result.visibleStart, 50 - SECTION_VIRTUALIZE_OVERSCAN);
    assert.equal(result.visibleEnd, 59 + SECTION_VIRTUALIZE_OVERSCAN);

    const indices = mountedIndices(result);
    assert.equal(indices[0], 38);
    assert.equal(indices[indices.length - 1], 71);
    assert.equal(indices.length, 34);

    assert.equal(result.segments[0].kind, "spacer");
    assert.equal(result.segments[0].key, "__ctf-v-top");
    assert.equal(result.segments[0].kind === "spacer" ? result.segments[0].height : -1, 38 * 40);

    const last = result.segments[result.segments.length - 1];
    assert.equal(last.kind, "spacer");
    assert.equal(last.key, "__ctf-v-bottom");
    assert.equal(last.kind === "spacer" ? last.height : -1, (100 - 72) * 40);

    assert.equal(accountedHeight(result), count * rowHeight);
  });

  it("retains pinned rows outside the visible window in exact order without overlap", () => {
    const count = 120;
    const rowHeight = 30;

    const items = makeItems(count, {
      estimatedHeight: rowHeight,
      pinned: [3, 110],
    });

    const result = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 50 * rowHeight,
      viewportEnd: 55 * rowHeight,
    });

    assert.equal(result.virtualized, true);

    const indices = mountedIndices(result);
    assert.equal(indices.includes(3), true);
    assert.equal(indices.includes(110), true);

    for (let i = 1; i < indices.length; i++) {
      assert.equal(indices[i] > indices[i - 1], true);
    }

    assert.equal(accountedHeight(result), count * rowHeight);
    assert.deepEqual(
      result.segments.filter((seg) => seg.kind === "spacer").map((seg) => seg.key),
      ["__ctf-v-top", "__ctf-v-gap-4", "__ctf-v-gap-67", "__ctf-v-bottom"],
    );
  });

  it("uses measured heights over estimates and preserves totalHeight", () => {
    const items = makeItems(40, { estimatedHeight: 34 });

    const measured = new Map<string, number>([
      ["row-0", 100],
      ["row-5", 68],
      ["row-39", 0],
    ]);

    const result = computeSectionWindow(items, {
      measuredHeights: measured,
      viewportStart: 100,
      viewportEnd: 300,
    });

    assert.equal(result.heights[0], 100);
    assert.equal(result.heights[5], 68);
    assert.equal(result.heights[39], 34);
    assert.equal(result.offsets[1], 100);
    assert.equal(accountedHeight(result), result.totalHeight);
  });

  it("collapses far-offscreen sections to a single spacer while keeping pinned rows mounted", () => {
    const items = makeItems(50, { estimatedHeight: 40, pinned: [12] });

    const belowFold = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: -3000,
      viewportEnd: -2000,
    });

    assert.equal(belowFold.virtualized, true);
    assert.deepEqual(mountedIndices(belowFold), [12]);
    assert.equal(accountedHeight(belowFold), 50 * 40);

    const noPins = computeSectionWindow(makeItems(50, { estimatedHeight: 40 }), {
      measuredHeights: new Map(),
      viewportStart: -3000,
      viewportEnd: -2000,
    });

    assert.equal(noPins.segments.length, 1);
    assert.equal(noPins.segments[0].kind, "spacer");
    assert.equal(accountedHeight(noPins), 50 * 40);
  });

  it("compares segment lists accurately with sectionWindowSegmentsEqual", () => {
    const items = makeItems(50);

    const a = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 0,
      viewportEnd: 200,
    });

    const b = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 10,
      viewportEnd: 202,
    });

    const c = computeSectionWindow(items, {
      measuredHeights: new Map(),
      viewportStart: 700,
      viewportEnd: 900,
    });

    assert.equal(sectionWindowSegmentsEqual(a.segments, b.segments), true);
    assert.equal(sectionWindowSegmentsEqual(a.segments, c.segments), false);
  });
});
