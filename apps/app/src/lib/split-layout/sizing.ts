import type { LayoutNode } from "./types";

export const PANE_MIN_WIDTH_PX = 240;

export const SPLIT_OPEN_MIN_PANE_WIDTH_PX = 300;

export const SPLIT_DIVIDER_WIDTH_PX = 1;

export function canSplitRootAtWidth(
  nextRoot: LayoutNode,
  workspaceWidth: number | null,
  dividerWidth = SPLIT_DIVIDER_WIDTH_PX,
): boolean {
  if (
    workspaceWidth === null ||
    !Number.isFinite(workspaceWidth) ||
    workspaceWidth <= 0
  ) {
    return true;
  }

  return (
    splitTreeMinimumWidth(
      nextRoot,
      SPLIT_OPEN_MIN_PANE_WIDTH_PX,
      dividerWidth,
    ) <= workspaceWidth
  );
}

export function splitWidthLimits(
  width: number,
  leadingMinimum = PANE_MIN_WIDTH_PX,
  trailingMinimum = PANE_MIN_WIDTH_PX,
) {
  const total = leadingMinimum + trailingMinimum;
  const available = Math.max(width, total);

  return {
    min: leadingMinimum / available,
    max: 1 - trailingMinimum / available,
  };
}

export function secondaryPanelWidthLimits(
  width: number,
  leadingMinimum = PANE_MIN_WIDTH_PX,
) {
  const leading = Math.max(
    PANE_MIN_WIDTH_PX,
    Math.min(leadingMinimum, width - PANE_MIN_WIDTH_PX),
  );

  return splitWidthLimits(width, leading);
}

export function splitTreeMinimumWidth(
  node: LayoutNode,
  paneMinimum = PANE_MIN_WIDTH_PX,
  dividerWidth = SPLIT_DIVIDER_WIDTH_PX,
): number {
  if (node.type === "pane") return paneMinimum;

  const childMinimums = node.children.map((child) =>
    splitTreeMinimumWidth(child, paneMinimum, dividerWidth),
  );

  if (node.dir === "col") return Math.max(paneMinimum, ...childMinimums);

  const grows = node.children.map((_, index) => {
    const size = node.sizes[index] ?? 1;

    return Number.isFinite(size) && size > 0 ? size : 1;
  });

  const totalGrow = grows.reduce((sum, grow) => sum + grow, 0);

  const contentMinimum = Math.max(
    paneMinimum,
    ...childMinimums.map(
      (minimum, index) => (minimum * totalGrow) / (grows[index] ?? 1),
    ),
  );

  return contentMinimum + dividerWidth * Math.max(0, node.children.length - 1);
}
