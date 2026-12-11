import type { Ref } from "react";
import {
  Panel,
  type ImperativePanelHandle,
  type PanelProps,
} from "react-resizable-panels";
import {
  clampSecondaryPanelWidthPercent,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";

type SecondaryPanelSizedPanelProps = Omit<PanelProps, "minSize" | "maxSize"> & {
  isConversationCollapsed: boolean;
  ref?: Ref<ImperativePanelHandle>;
};

/**
 * The trailing secondary panel's resizable Panel. Its width limits follow the
 * workspace width on every resize frame, so only this wrapper reads them; the
 * panel content passed as children does not re-render.
 */
export function SecondaryPanelSizedPanel({
  defaultSize,
  isConversationCollapsed,
  ...props
}: SecondaryPanelSizedPanelProps) {
  const minimumSize = useSecondaryPanelMinimum();

  const clampedDefaultSize =
    defaultSize !== undefined && defaultSize > 0 && !isConversationCollapsed
      ? clampSecondaryPanelWidthPercent(defaultSize, minimumSize)
      : defaultSize;

  return (
    <Panel
      {...props}
      defaultSize={clampedDefaultSize}
      minSize={(1 - minimumSize.max) * 100}
      maxSize={isConversationCollapsed ? 100 : (1 - minimumSize.min) * 100}
    />
  );
}
