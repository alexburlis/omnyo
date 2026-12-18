import {
  Activity,
  memo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { AppNavRail } from "@/components/sidebar/AppNavRail";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import { SidebarHeaderActionsProvider } from "@/components/sidebar/SidebarHeaderActions";
import { SidebarFooterStateProvider } from "@/components/sidebar/SidebarFooterState";
import { SettingsSidebar } from "@/components/settings/SettingsSidebar";
import { ResourceSidebar } from "@/components/tools/ResourceSidebar";
import { SectionSidebar } from "@/components/sidebar/SectionSidebar";
import {
  LIST_MEMORY_MAX_MOUNTED,
  touchListMemoryOrder,
} from "@/components/sidebar/listMemory";
import { useSidebarScope } from "@/components/sidebar/sidebarScope";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";
import { ThreadActionSurfaceVisibility } from "@/lib/thread-actions/thread-action-registry";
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

const PLUGIN_PANEL_SPACE_KEYS: Readonly<Record<string, string>> = {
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
  panel,
  subPath,
  scrollMemoryKey,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
}: {
  panel: PluginNavPanelSlot;
  subPath: string;
  scrollMemoryKey: string;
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
  );
}

/**
 * Holds the drawer's content still while it slides shut. Only this wrapper
 * follows the closing flag, so a tap that closes the drawer does not render
 * the whole sidebar ahead of the first frame.
 */
export function AppLayoutSidebar({
  mode,
  pluginSidebar = null,
  ...props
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

  return (
    <AppLayoutSidebarContent
      {...props}
      mode={mode}
      renderedMode={lastVisible.mode}
      renderedPluginSidebar={lastVisible.pluginSidebar}
    />
  );
}

const AppLayoutSidebarContent = memo(function AppLayoutSidebarContent({
  mode,
  renderedMode,
  renderedPluginSidebar,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  settingsToggleRoutePath,
}: Omit<AppLayoutSidebarProps, "pluginSidebar"> & {
  renderedMode: AppLayoutSidebarMode;
  renderedPluginSidebar: ActivePluginPageSidebar | null;
}) {
  const sidebarScope = useSidebarScope();

  const scopeKey =
    sidebarScope.kind === "inbox" ? "inbox" : sidebarScope.projectId;

  const showingPluginSidebar =
    renderedMode === "app" &&
    renderedPluginSidebar?.panel.experimental_sidebar !== undefined;

  const activeCacheKey =
    renderedMode !== "app"
      ? null
      : showingPluginSidebar && renderedPluginSidebar
        ? `${scopeKey}:${pluginSidebarAppKey(renderedPluginSidebar.panel)}`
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
      renderedPluginSidebar !== null &&
      (existingPlugin?.pluginSidebar.panel !== renderedPluginSidebar.panel ||
        existingPlugin?.pluginSidebar.subPath !==
          renderedPluginSidebar.subPath);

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

      if (showingPluginSidebar && renderedPluginSidebar !== null) {
        nextEntries[activeCacheKey] = {
          key: activeCacheKey,
          pluginSidebar: renderedPluginSidebar,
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
        isBodyHidden={renderedMode !== "app" || showingPluginSidebar}
        renderRail={(customize) => (
          <AppNavRail isAppMode={mode === "app"} customize={customize} />
        )}
        isAppMode={mode === "app"}
        isSettingsActive={mode === "settings"}
        settingsToggleRoutePath={settingsToggleRoutePath}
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
          ) : cachedPluginList.length > 0 ? (
            <>
              {cachedPluginList.map((entry) => {
                const isActive =
                  showingPluginSidebar && entry.key === activeCacheKey;

                const body = (
                  <Activity mode={isActive ? "visible" : "hidden"}>
                    <ThreadActionSurfaceVisibility visible={isActive}>
                      <PluginPageSidebarBody
                        panel={entry.pluginSidebar.panel}
                        subPath={entry.pluginSidebar.subPath}
                        scrollMemoryKey={entry.key}
                        onResizeMouseDown={onResizeMouseDown}
                        onResetSidebarWidth={onResetSidebarWidth}
                        isResizing={isResizing}
                      />
                    </ThreadActionSurfaceVisibility>
                  </Activity>
                );

                return isActive ? (
                  <div
                    key={entry.key}
                    data-cached-list-key={entry.key}
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                  >
                    {body}
                  </div>
                ) : (
                  <div
                    key={entry.key}
                    data-cached-list-key={entry.key}
                    style={{ display: "none" }}
                  >
                    <SidebarHeaderActionsProvider value={null}>
                      {body}
                    </SidebarHeaderActionsProvider>
                  </div>
                );
              })}
            </>
          ) : null
        }
      />
    </SidebarFooterStateProvider>
  );
});
