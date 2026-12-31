import { createContext, useContext, useMemo } from "react";
import { useElementWidth } from "@/hooks/useElementWidth";
import {
  PANE_MIN_WIDTH_PX,
  secondaryPanelWidthLimits,
} from "@/lib/split-layout/sizing";

export type SecondaryPanelWidthLimits = ReturnType<
  typeof secondaryPanelWidthLimits
>;

export const DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS: SecondaryPanelWidthLimits = {
  min: 0,
  max: 1,
};

export const SecondaryPanelMinimumContext = createContext(
  DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
);

export function useSecondaryPanelMinimum() {
  return useContext(SecondaryPanelMinimumContext);
}

export function useSecondaryPanelSizing(
  dividerWidth = 0,
  leadingMinimum = PANE_MIN_WIDTH_PX,
) {
  const { ref, width } = useElementWidth();

  const minimum = useMemo(
    () =>
      width > 0
        ? secondaryPanelWidthLimits(width - dividerWidth, leadingMinimum)
        : DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
    [width, dividerWidth, leadingMinimum],
  );

  return { ref, minimum };
}

export const CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT = 100;

export const SECONDARY_PANEL_ID = "thread-detail-secondary-panel";

/**
 * The narrowest the chat (or page) beside an open panel may get while the
 * pane is wide enough to also give the panel its own minimum.
 */
export const CHAT_WITH_PANEL_MIN_WIDTH_PX = 360;

/**
 * Clamps a stored or requested secondary-panel width percentage into the legal
 * `[minSecondary, maxSecondary]` bounds for the current pane width so
 * `react-resizable-panels` never snaps a collapsible panel to `0%`.
 */
export function clampSecondaryPanelWidthPercent(
  percent: number,
  minimum: SecondaryPanelWidthLimits,
): number {
  const minSecondary = Math.max(1, (1 - minimum.max) * 100);
  const maxSecondary = Math.min(99, (1 - minimum.min) * 100);

  if (minSecondary > maxSecondary) {
    return Math.min(99, Math.max(1, minSecondary));
  }

  const resolvedPercent = Number.isFinite(percent) ? percent : minSecondary;

  return Math.min(maxSecondary, Math.max(minSecondary, resolvedPercent));
}
