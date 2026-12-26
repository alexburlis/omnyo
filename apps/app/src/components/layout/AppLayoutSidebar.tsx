import {
  Activity,
  memo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { AppNavRail } from "@/components/sidebar/AppNavRail";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import {
  SidebarHeaderActionsProvider,
  useSidebarHeaderActions,
} from "@/components/sidebar/SidebarHeaderActions";
import { SidebarFooterStateProvider } from "@/components/sidebar/SidebarFooterState";
import { SettingsSidebar } from "@/components/settings/SettingsSidebar";
import { ResourceSidebar } from "@/components/tools/ResourceSidebar";
import { SectionSidebar } from "@/components/sidebar/SectionSidebar";
import {
  LIST_MEMORY_MAX_MOUNTED,
  touchListMemoryOrder,
} from "@/components/sidebar/listMemory";
import { isSettingsRoutePath } from "@/hooks/useAppSettingsRouteMemory";
import { useSidebarScope } from "@/components/sidebar/sidebarScope";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";
import { ThreadActionSurfaceVisibility } from "@/lib/thread-actions/thread-action-registry";
import {
  useCloseMobileSidebar,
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

const PLUGIN_PANEL_SPACE_KEYS: Readonly<Record<string, string>> = {
  "chat-topics/inbox": "inbox",
  "automations/automations": "bots",
  "team-chat/chat": "team",
  "tasks/tasks": "work",
  "canvas/p": "canvas",
};

function pluginSidebarAppKey(panel: PluginNavPanelSlot): string {
  const composite = `${panel.pluginId}/${panel.id}`;

  return PLUGIN_PANEL_SPACE_KEYS[composite] ?? composite;
}

interface CachedPluginListEntry {
  key: string;
  pluginSidebar: ActivePluginPageSidebar;
}

interface ListCacheState {
  order: readonly string[];
  pluginEntries: Readonly<Record<string, CachedPluginListEntry>>;
}

function PluginPageSidebarBody({
  isActive,
  panel,
  subPath,
  scrollMemoryKey,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
}: {
  isActive: boolean;
  panel: PluginNavPanelSlot;
  subPath: string;
  scrollMemoryKey: string;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
}) {
  const closeOnMobile = useCloseMobileSidebar();
  const headerActions = useSidebarHeaderActions();
  const SidebarComponent = panel.experimental_sidebar;

  if (!SidebarComponent) return null;

  return (
    <SidebarHeaderActionsProvider value={isActive ? headerActions : null}>
      <SectionSidebar
        testIdPrefix={`plugin-${panel.pluginId}`}
        scrollMemoryKey={scrollMemoryKey}
        isResizing={isResizing}
        onResizeMouseDown={onResizeMouseDown}
        onResetSidebarWidth={onResetSidebarWidth}
      >
        <PluginSlotMount
          pluginId={panel.pluginId}
          slotKind="navPanelSidebar"
          slotId={panel.id}
          crashResetKey={String(panel.generation)}
        >
          <SidebarComponent subPath={subPath} onNavigate={closeOnMobile} />
        </PluginSlotMount>
      </SectionSidebar>
    </SidebarHeaderActionsProvider>
  );
}

/**
 * Caches recently visited plugin sidebars and keeps the navigation rail mounted
 * while switching between app, settings, and plugin modes.
 */
export const AppLayoutSidebar = memo(function AppLayoutSidebar({
  mode,
  pluginSidebar = null,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  settingsToggleRoutePath,
}: AppLayoutSidebarProps) {
  const sidebarScope = useSidebarScope();
  const compact = useIsSidebarCompactViewport();

  const bodyMode = compact && mode === "settings" ? "app" : mode;

  const scopeKey =
    sidebarScope.kind === "inbox" ? "inbox" : sidebarScope.projectId;

  const showingPluginSidebar =
    bodyMode === "app" &&
    pluginSidebar?.panel.experimental_sidebar !== undefined;

  const activeCacheKey =
    bodyMode !== "app"
      ? null
      : showingPluginSidebar && pluginSidebar
        ? `${scopeKey}:${pluginSidebarAppKey(pluginSidebar.panel)}`
        : `${scopeKey}:agents`;

  const [listCache, setListCache] = useState<ListCacheState>({
    order: [],
    pluginEntries: {},
  });

  if (activeCacheKey !== null) {
    const existingPlugin = listCache.pluginEntries[activeCacheKey];
    const orderChanged = listCache.order.at(-1) !== activeCacheKey;

    const pluginChanged =
      showingPluginSidebar &&
      pluginSidebar !== null &&
      (existingPlugin?.pluginSidebar.panel !== pluginSidebar.panel ||
        existingPlugin?.pluginSidebar.subPath !== pluginSidebar.subPath);

    if (orderChanged || pluginChanged) {
      const nextOrder = touchListMemoryOrder(
        listCache.order,
        activeCacheKey,
        LIST_MEMORY_MAX_MOUNTED,
      );

      const retained = new Set(nextOrder);
      const nextEntries: Record<string, CachedPluginListEntry> = {};

      for (const [key, entry] of Object.entries(listCache.pluginEntries)) {
        if (retained.has(key)) nextEntries[key] = entry;
      }

      if (showingPluginSidebar && pluginSidebar !== null) {
        nextEntries[activeCacheKey] = {
          key: activeCacheKey,
          pluginSidebar: pluginSidebar,
        };
      }

      setListCache({ order: nextOrder, pluginEntries: nextEntries });
    }
  }

  const cachedPluginList = Object.values(listCache.pluginEntries);

  return (
    <SidebarFooterStateProvider>
      <AppSidebar
        onResizeMouseDown={onResizeMouseDown}
        onResetSidebarWidth={onResetSidebarWidth}
        isResizing={isResizing}
        isBodyHidden={bodyMode !== "app" || showingPluginSidebar}
        renderRail={(customize, browser) => (
          <AppNavRail
            isAppMode={mode === "app"}
            settingsToggleRoutePath={settingsToggleRoutePath}
            customize={customize}
            browser={browser}
          />
        )}
        isAppMode={bodyMode === "app"}
        isSettingsActive={
          mode === "settings" && !isSettingsRoutePath(settingsToggleRoutePath)
        }
        settingsToggleRoutePath={settingsToggleRoutePath}
        alternateBody={
          <>
            {bodyMode === "settings" ? (
              <SettingsSidebar
                onResizeMouseDown={onResizeMouseDown}
                onResetSidebarWidth={onResetSidebarWidth}
                isResizing={isResizing}
              />
            ) : mode === "plugins" ? (
              <ResourceSidebar
                key={mode}
                workspace={mode}
                onResizeMouseDown={onResizeMouseDown}
                onResetSidebarWidth={onResetSidebarWidth}
                isResizing={isResizing}
              />
            ) : null}
            {cachedPluginList.map((entry) => {
              const isActive =
                showingPluginSidebar && entry.key === activeCacheKey;

              return (
                <div
                  key={entry.key}
                  data-cached-list-key={entry.key}
                  className="flex min-h-0 min-w-0 flex-1 flex-col"
                  style={isActive ? undefined : { display: "none" }}
                >
                  <Activity mode={isActive ? "visible" : "hidden"}>
                    <ThreadActionSurfaceVisibility visible={isActive}>
                      <PluginPageSidebarBody
                        isActive={isActive}
                        panel={entry.pluginSidebar.panel}
                        subPath={entry.pluginSidebar.subPath}
                        scrollMemoryKey={entry.key}
                        onResizeMouseDown={onResizeMouseDown}
                        onResetSidebarWidth={onResetSidebarWidth}
                        isResizing={isResizing}
                      />
                    </ThreadActionSurfaceVisibility>
                  </Activity>
                </div>
              );
            })}
          </>
        }
      />
    </SidebarFooterStateProvider>
  );
});
