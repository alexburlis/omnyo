import { describe, expect, it } from "vitest";
import {
  PANE_MIN_WIDTH_PX,
  secondaryPanelWidthLimits,
  SPLIT_DIVIDER_WIDTH_PX,
  splitTreeMinimumWidth,
  splitWidthLimits,
} from "./sizing";
import type { LayoutNode, PaneNode } from "./types";

function pane(paneId: string): PaneNode {
  return {
    type: "pane",
    paneId,
    tabs: [{ tabId: "tab-1", content: { kind: "new-thread" } }],
    activeTabId: "tab-1",
  };
}

function paneWidths(
  node: LayoutNode,
  width: number,
  out = new Map<string, number>(),
): Map<string, number> {
  if (node.type === "pane") {
    out.set(node.paneId, width);

    return out;
  }

  const total = node.sizes.reduce((sum, size) => sum + size, 0);

  const content =
    node.dir === "row"
      ? width - SPLIT_DIVIDER_WIDTH_PX * (node.children.length - 1)
      : width;

  node.children.forEach((child, index) => {
    paneWidths(
      child,
      node.dir === "row" ? (content * (node.sizes[index] ?? 0)) / total : width,
      out,
    );
  });

  return out;
}

describe("secondary panel width limits", () => {
  it.each([480, 960, 2400])(
    "keeps both panels at least 240px wide in a %ipx container",
    (width) => {
      const limits = splitWidthLimits(width);
      expect(limits.min * width).toBeCloseTo(240);
      expect((1 - limits.max) * width).toBeCloseTo(240);
    },
  );

  it("shares insufficient width evenly", () => {
    expect(splitWidthLimits(300)).toEqual({ min: 0.5, max: 0.5 });
  });

  it("matches the default limits for a single pane", () => {
    expect(secondaryPanelWidthLimits(1100)).toEqual(splitWidthLimits(1100));
    expect(secondaryPanelWidthLimits(300, 900)).toEqual(splitWidthLimits(300));
  });

  it("keeps the panel at its own minimum when the panes cannot all fit", () => {
    const limits = secondaryPanelWidthLimits(1000, 900);

    expect((1 - limits.max) * 1000).toBeCloseTo(PANE_MIN_WIDTH_PX);
    expect(limits.min * 1000).toBeCloseTo(1000 - PANE_MIN_WIDTH_PX);
  });
});

describe("split tree minimum width", () => {
  it("needs one pane minimum for a single pane", () => {
    expect(splitTreeMinimumWidth(pane("a"))).toBe(PANE_MIN_WIDTH_PX);
  });

  it("sums equal row panes and their dividers", () => {
    expect(
      splitTreeMinimumWidth({
        type: "split",
        dir: "row",
        sizes: [1, 1, 1],
        children: [pane("a"), pane("b"), pane("c")],
      }),
    ).toBe(PANE_MIN_WIDTH_PX * 3 + SPLIT_DIVIDER_WIDTH_PX * 2);
  });

  it("uses the widest column child", () => {
    expect(
      splitTreeMinimumWidth({
        type: "split",
        dir: "col",
        sizes: [1, 1],
        children: [
          pane("a"),
          {
            type: "split",
            dir: "row",
            sizes: [1, 1],
            children: [pane("b"), pane("c")],
          },
        ],
      }),
    ).toBe(PANE_MIN_WIDTH_PX * 2 + SPLIT_DIVIDER_WIDTH_PX);
  });

  it("keeps the narrow last pane at its minimum when the right panel opens at its persisted width", () => {
    const root: LayoutNode = {
      type: "split",
      dir: "row",
      sizes: [7, 4],
      children: [pane("first"), pane("last")],
    };

    const hostWidth = 1100 - SPLIT_DIVIDER_WIDTH_PX;
    const persistedPanelWidth = 555;

    const limits = secondaryPanelWidthLimits(
      hostWidth,
      splitTreeMinimumWidth(root),
    );

    const panelWidth = Math.min(
      persistedPanelWidth,
      (1 - limits.min) * hostWidth,
    );

    const widths = paneWidths(root, hostWidth - panelWidth);

    expect(widths.get("last")).toBeGreaterThanOrEqual(PANE_MIN_WIDTH_PX - 0.01);
    expect(widths.get("first")).toBeGreaterThanOrEqual(PANE_MIN_WIDTH_PX);
    expect(panelWidth).toBeGreaterThanOrEqual(PANE_MIN_WIDTH_PX);
  });
});
