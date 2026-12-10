import { useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  AppNavRail,
  NavRailSettingsButton,
} from "@/components/sidebar/AppNavRail";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import { SidebarFooterStateProvider } from "@/components/sidebar/SidebarFooterState";
import { SettingsSidebar } from "@/components/settings/SettingsSidebar";
import { ResourceSidebar } from "@/components/tools/ResourceSidebar";
import { SectionSidebar } from "@/components/sidebar/SectionSidebar";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";
import {
  useCloseMobileSidebar,
  useIsMobileSidebarClosing,
  useIsSidebarCompactViewport,
} from "@/components/ui/sidebar.js";

export type AppLayoutSidebarMode = "app" | "settings" | "plugins";

export interface ActivePluginPageSidebar {
  panel: PluginNavPanelSlot;
  subPath: string;
}

interface AppLayoutSidebarProps {
  mode: AppLayoutSidebarMode;
  pluginSidebar?: ActivePluginPageSidebar | null;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
  settingsToggleRoutePath: string;
}

function PluginPageSidebarBody({
  panel,
  subPath,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
}: {
  panel: PluginNavPanelSlot;
  subPath: string;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
}) {
  const closeOnMobile = useCloseMobileSidebar();
  const SidebarComponent = panel.experimental_sidebar;

  if (!SidebarComponent) return null;

  return (
    <SectionSidebar
      testIdPrefix={`plugin-${panel.pluginId}`}
      isResizing={isResizing}
      onResizeMouseDown={onResizeMouseDown}
      onResetSidebarWidth={onResetSidebarWidth}
    >
      <PluginSlotMount
        pluginId={panel.pluginId}
        slotKind="navPanelSidebar"
        slotId={panel.id}
        crashResetKey={`${panel.generation}:${subPath}`}
      >
        <SidebarComponent subPath={subPath} onNavigate={closeOnMobile} />
      </PluginSlotMount>
    </SectionSidebar>
  );
}

export function AppLayoutSidebar({
  mode,
  pluginSidebar = null,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  settingsToggleRoutePath,
}: AppLayoutSidebarProps) {
  const isCompactViewport = useIsSidebarCompactViewport();
  const isMobileSidebarClosing = useIsMobileSidebarClosing();
  const holdCurrentMode = isCompactViewport && isMobileSidebarClosing;

  const [lastVisible, setLastVisible] = useState<{
    mode: AppLayoutSidebarMode;
    pluginSidebar: ActivePluginPageSidebar | null;
  }>({ mode, pluginSidebar });

  if (
    !holdCurrentMode &&
    (lastVisible.mode !== mode ||
      lastVisible.pluginSidebar?.panel !== pluginSidebar?.panel ||
      lastVisible.pluginSidebar?.subPath !== pluginSidebar?.subPath)
  ) {
    setLastVisible({ mode, pluginSidebar });
  }

  const renderedMode = holdCurrentMode ? lastVisible.mode : mode;

  const renderedPluginSidebar = holdCurrentMode
    ? lastVisible.pluginSidebar
    : pluginSidebar;

  const showingPluginSidebar =
    renderedMode === "app" &&
    renderedPluginSidebar?.panel.experimental_sidebar !== undefined;

  return (
    <SidebarFooterStateProvider>
      <AppSidebar
        onResizeMouseDown={onResizeMouseDown}
        onResetSidebarWidth={onResetSidebarWidth}
        isResizing={isResizing}
        isBodyHidden={renderedMode !== "app" || showingPluginSidebar}
        renderRail={(customize) => (
          <AppNavRail
            isAppMode={mode === "app"}
            customize={customize}
            isSettingsActive={mode === "settings"}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
        )}
        railFooter={
          <NavRailSettingsButton
            isSettingsActive={mode === "settings"}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
        }
        alternateBody={
          renderedMode === "settings" ? (
            <SettingsSidebar
              onResizeMouseDown={onResizeMouseDown}
              onResetSidebarWidth={onResetSidebarWidth}
              isResizing={isResizing}
            />
          ) : renderedMode === "plugins" ? (
            <ResourceSidebar
              key={renderedMode}
              workspace={renderedMode}
              onResizeMouseDown={onResizeMouseDown}
              onResetSidebarWidth={onResetSidebarWidth}
              isResizing={isResizing}
            />
          ) : showingPluginSidebar && renderedPluginSidebar ? (
            <PluginPageSidebarBody
              key={`${renderedPluginSidebar.panel.pluginId}/${renderedPluginSidebar.panel.id}`}
              panel={renderedPluginSidebar.panel}
              subPath={renderedPluginSidebar.subPath}
              onResizeMouseDown={onResizeMouseDown}
              onResetSidebarWidth={onResetSidebarWidth}
              isResizing={isResizing}
            />
          ) : null
        }
      />
    </SidebarFooterStateProvider>
  );
}
