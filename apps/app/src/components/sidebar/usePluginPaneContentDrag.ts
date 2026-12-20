import { useCallback, type PointerEvent } from "react";
import { encodePluginPanelSubPath } from "@omnyo/client-core/route-paths";
import type {
  ExperimentalPaneContentDrag,
  ExperimentalPaneContentDragOptions,
} from "@omnyo/plugin-sdk";
import { usePluginId } from "@/components/plugin/plugin-context";
import { usePluginSlots } from "@/lib/plugin-slots";
import {
  useOpenBesideLabel,
  usePaneContentSplitDrag,
} from "./usePaneContentSplitDrag";

export function usePluginPaneContentDrag({
  panelPath,
  subPath,
  title,
}: ExperimentalPaneContentDragOptions): ExperimentalPaneContentDrag {
  const pluginId = usePluginId();
  const { navPanels } = usePluginSlots();
  const openBesideLabel = useOpenBesideLabel();

  const registered = navPanels.some(
    (panel) => panel.pluginId === pluginId && panel.path === panelPath,
  );

  const { onPointerDown, openInSplit } = usePaneContentSplitDrag({
    content: {
      kind: "plugin-panel",
      pluginId,
      panelPath,
      subPath: encodePluginPanelSubPath(subPath),
    },
    enabled: registered,
    label: title,
    fromContent: true,
  });

  const startDrag = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      const target = event.target;

      if (target instanceof Element) {
        const control = target.closest(
          "button,a,input,textarea,select,[role=menuitem]",
        );

        if (
          control !== null &&
          control !== event.currentTarget &&
          event.currentTarget.contains(control)
        )
          return;
      }

      onPointerDown?.(event);
    },
    [onPointerDown],
  );

  return {
    canOpenBeside: onPointerDown !== undefined,
    openBesideLabel,
    onPointerDown: onPointerDown === undefined ? undefined : startDrag,
    openBeside: () => {
      if (onPointerDown !== undefined) openInSplit();
    },
  };
}
