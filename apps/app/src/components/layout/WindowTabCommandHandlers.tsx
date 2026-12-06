import { useEffect } from "react";
import { useAtomValue } from "jotai";
import { useLocation } from "react-router-dom";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { onDesktopCloseWindowRequest } from "@/lib/desktop-close-window-request";
import {
  useWindowTabActions,
  useWindowTabCount,
  useWindowTabsRouteSync,
} from "@/lib/window-tabs/hooks";
import { MAX_WINDOW_TABS } from "@/lib/window-tabs/ops";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { resourceRouteLabelAtom } from "./resourceRouteLabelAtom";

interface WindowTabCommandHandlersProps {
  activeTitle: string;
}

const LOWEST_PANEL_CLOSE_PRIORITY = -1;

function useActivePlaceTitle(activeTitle: string): string {
  const { pathname } = useLocation();
  const resourceRouteLabel = useAtomValue(resourceRouteLabelAtom);
  const content = paneContentForPathname(pathname);

  return content?.kind === "plugin-panel" &&
    resourceRouteLabel !== null &&
    resourceRouteLabel.length > 0
    ? resourceRouteLabel
    : activeTitle;
}

export function WindowTabCommandHandlers({
  activeTitle,
}: WindowTabCommandHandlersProps) {
  useWindowTabsRouteSync(useActivePlaceTitle(activeTitle));
  const tabCount = useWindowTabCount();
  const actions = useWindowTabActions();
  const isCompactViewport = useIsCompactViewport();
  const hasSeveralTabs = !isCompactViewport && tabCount > 1;

  const canOpenTab =
    !isCompactViewport && tabCount > 0 && tabCount < MAX_WINDOW_TABS;

  const { closeActive } = actions;

  useAppCommandHandler(
    "windowTab.new",
    () => actions.openNew(),
    0,
    true,
    () => canOpenTab,
  );
  useAppCommandHandler(
    "windowTab.close",
    () => closeActive(),
    0,
    true,
    () => hasSeveralTabs,
  );
  useAppCommandHandler(
    "windowTab.next",
    () => actions.cycle("next"),
    0,
    true,
    () => hasSeveralTabs,
  );
  useAppCommandHandler(
    "windowTab.previous",
    () => actions.cycle("previous"),
    0,
    true,
    () => hasSeveralTabs,
  );
  useAppCommandHandler(
    "panel.close",
    () => closeActive(),
    LOWEST_PANEL_CLOSE_PRIORITY,
    true,
    () => hasSeveralTabs,
  );
  useEffect(() => {
    if (!hasSeveralTabs) return;

    return onDesktopCloseWindowRequest(closeActive, { fallback: true });
  }, [closeActive, hasSeveralTabs]);

  return null;
}
