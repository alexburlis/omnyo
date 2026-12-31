import { useLayoutEffect, useState, type RefObject } from "react";
import { Panel, type PanelProps } from "react-resizable-panels";
import {
  clampSecondaryPanelWidthPercent,
  CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT,
  type SecondaryPanelWidthLimits,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";

export const inspectorSeamClassName =
  "pointer-events-none absolute inset-y-0 z-10 w-px bg-(--card-edge) [mask-image:linear-gradient(to_bottom,transparent,black_2.5rem,black_calc(100%_-_2.5rem),transparent)]";

type SecondaryPanelSizedPanelProps = Omit<
  PanelProps,
  "defaultSize" | "minSize" | "maxSize"
> & {
  isConversationCollapsed: boolean;
  isOpen: boolean;
  openSize: number;
  minimumSizeRef?: RefObject<SecondaryPanelWidthLimits>;
};

/**
 * The trailing secondary panel's resizable Panel. Its width limits follow the
 * workspace width on every resize frame. The imperative resize handlers share
 * the committed limits through the ref without subscribing the panel content.
 */
export function SecondaryPanelSizedPanel({
  isConversationCollapsed,
  isOpen,
  minimumSizeRef,
  openSize,
  ...props
}: SecondaryPanelSizedPanelProps) {
  const minimumSize = useSecondaryPanelMinimum();

  // INVARIANT: Changing a v4 default reflows this pane when a sibling saves a shared width.
  const [initialWidth] = useState(openSize);
  useLayoutEffect(() => {
    if (minimumSizeRef !== undefined) minimumSizeRef.current = minimumSize;
  }, [minimumSize, minimumSizeRef]);

  const defaultSize = isOpen
    ? isConversationCollapsed
      ? CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT
      : clampSecondaryPanelWidthPercent(initialWidth, minimumSize)
    : 0;

  // INVARIANT: The main panel enforces its own minimum. A matching maxSize here would cap full-screen requests until v4 registers the new constraints.
  return (
    <Panel
      {...props}
      defaultSize={`${defaultSize}%`}
      minSize={`${(1 - minimumSize.max) * 100}%`}
    />
  );
}
