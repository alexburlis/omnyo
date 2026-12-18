import type { MouseEvent as ReactMouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { getPluginsRouteIntent } from "@/lib/route-intent-preload";
import {
  SectionSidebar,
  SectionSidebarRow,
} from "@/components/sidebar/SectionSidebar";
import {
  PLUGIN_PAGES,
  resolveToolsActivePage,
  type ToolsSectionId,
} from "./tools-navigation";

export function ResourceSidebar({
  workspace,
  isResizing,
  onResizeMouseDown,
  onResetSidebarWidth,
}: {
  workspace: ToolsSectionId;
  isResizing: boolean;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
}) {
  const location = useLocation();
  const activePage = resolveToolsActivePage(location.pathname, location.search);

  return (
    <SectionSidebar
      isResizing={isResizing}
      onResizeMouseDown={onResizeMouseDown}
      onResetSidebarWidth={onResetSidebarWidth}
      testIdPrefix={workspace}
      title="Plugins"
    >
      <div className="mt-1 space-y-0.5">
        {PLUGIN_PAGES.map((page) => (
          <SectionSidebarRow
            key={page.id}
            active={activePage === page.id}
            intent={getPluginsRouteIntent()}
            label={page.label}
            to={page.to}
          />
        ))}
      </div>
    </SectionSidebar>
  );
}
