// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  anchorScrollSnapshot,
  isTimelineScrollSnapshot,
  resolveAnchorElement,
  scrollTopForSnapshotOffset,
  timelineViewportTop,
} from "./bottom-anchored-scroll-snapshot";

describe("timeline scroll snapshots", () => {
  it("records an anchor's distance below the viewport top", () => {
    expect(
      anchorScrollSnapshot({
        rowId: "row_2",
        descendantIndex: 1,
        elementTop: 240.4,
        viewportTop: 100,
      }),
    ).toEqual({
      kind: "anchor",
      rowId: "row_2",
      descendantIndex: 1,
      offset: 140,
    });
  });

  it("restores the anchor to the same distance below the viewport top", () => {
    expect(
      scrollTopForSnapshotOffset({
        scrollTop: 1_000,
        elementTop: 600,
        viewportTop: 100,
        offset: 140,
        maxScrollTop: 5_000,
      }),
    ).toBe(1_360);
  });

  it("clamps the restored offset to the scroll range", () => {
    const base = { elementTop: 100, viewportTop: 100, maxScrollTop: 800 };

    expect(
      scrollTopForSnapshotOffset({ ...base, scrollTop: 0, offset: 300 }),
    ).toBe(0);
    expect(
      scrollTopForSnapshotOffset({ ...base, scrollTop: 790, offset: -50 }),
    ).toBe(800);
    expect(
      scrollTopForSnapshotOffset({
        ...base,
        scrollTop: 0,
        offset: 0,
        maxScrollTop: -10,
      }),
    ).toBe(0);
  });

  it("accepts only well-formed snapshots", () => {
    expect(isTimelineScrollSnapshot({ kind: "bottom" })).toBe(true);
    expect(
      isTimelineScrollSnapshot({
        kind: "anchor",
        rowId: "row_1",
        descendantIndex: null,
        offset: -12,
      }),
    ).toBe(true);

    for (const value of [
      null,
      "bottom",
      { kind: "anchor", rowId: "", descendantIndex: null, offset: 0 },
      { kind: "anchor", rowId: "row_1", descendantIndex: -1, offset: 0 },
      { kind: "anchor", rowId: "row_1", descendantIndex: 1.5, offset: 0 },
      { kind: "anchor", rowId: "row_1", descendantIndex: null, offset: NaN },
      { kind: "anchor", rowId: "row_1", offset: 0 },
      { kind: "top" },
    ]) {
      expect(isTimelineScrollSnapshot(value)).toBe(false);
    }
  });

  it("finds an anchor's row and reading element, falling back to the row", () => {
    const scrollArea = document.createElement("div");
    scrollArea.innerHTML = `
      <div data-timeline-row-id="row_1"><p>one</p></div>
      <div data-timeline-row-id="row_2"><p>first</p><pre>second</pre></div>
    `;

    const row = scrollArea.querySelector<HTMLElement>(
      '[data-timeline-row-id="row_2"]',
    );

    expect(resolveAnchorElement(scrollArea, "row_2", null)).toBe(row);
    expect(resolveAnchorElement(scrollArea, "row_2", 1)?.tagName).toBe("PRE");
    expect(resolveAnchorElement(scrollArea, "row_2", 5)).toBe(row);
    expect(resolveAnchorElement(scrollArea, "row_2", 5, "none")).toBeNull();
    expect(resolveAnchorElement(scrollArea, "row_9", 0)).toBeNull();
  });

  it("reads viewport top padding or falls back to the first child's paddingTop", () => {
    const viewport = document.createElement("div");
    const content = document.createElement("div");
    viewport.append(content);
    document.body.append(viewport);
    viewport.getBoundingClientRect = () => new DOMRect(0, 12, 400, 600);

    try {
      viewport.style.paddingTop = "48px";
      content.style.paddingTop = "20px";
      expect(timelineViewportTop(viewport)).toBe(60);

      viewport.style.paddingTop = "0px";
      content.style.paddingTop = "40px";
      expect(timelineViewportTop(viewport)).toBe(52);
    } finally {
      viewport.remove();
    }
  });
});
