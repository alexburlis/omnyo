import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useAtom } from "jotai";
import { pluginWorkspaceAtom } from "@/components/plugin/plugin-workspace-state";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import "@omnyo/shared-ui/icon-extended";
import { resolvePluginDetailKey } from "@/components/plugin/management/installed-plugin-catalog";
import {
  pluginDetailLocation,
  withoutPluginListing,
} from "@/components/plugin/plugin-detail-key";
import { LazyPluginsOverview } from "@/components/plugin/PluginsOverviewSplit";
import { usePluginCatalogSearch } from "@/hooks/queries/plugin-catalog-queries";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { getPluginsRoutePath } from "@/lib/route-paths";
import { LazyPluginDetailPaneView } from "./ToolsViewSplits";
import { ResourceBodyFallback } from "./ResourceBodyFallback";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import {
  SecondaryPanelLayout,
  type SecondaryPanelRenderArgs,
} from "@/components/secondary-panel/SecondaryPanelLayout";
import { ThreadSecondaryPanel } from "@/components/secondary-panel/ThreadSecondaryPanel";
import type {
  SecondaryPanelRenderableTab,
  SecondaryPanelTabReorderHandler,
} from "@/components/secondary-panel/secondaryPanelTab";

export function PluginsView({ detailKey }: { detailKey?: string } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const focusReturnRef = useRef<HTMLButtonElement | null>(null);
  const [isPluginDetailFullPage, setIsPluginDetailFullPage] = useState(false);
  const [workspace, setWorkspace] = useAtom(pluginWorkspaceAtom);
  const isCompact = useIsCompactViewport();
  const activePluginId = detailKey ?? workspace.activePluginId;

  const isPanelOpen =
    activePluginId !== null && (!isCompact || detailKey !== undefined);

  const [hasOpened, setHasOpened] = useState(isPanelOpen);
  const mountTabs = isPanelOpen || hasOpened;

  useEffect(() => {
    if (isPanelOpen) setHasOpened(true);
  }, [isPanelOpen]);

  const catalogQuery = usePluginCatalogSearch("", { enabled: isPanelOpen });
  const listQuery = usePluginList({ enabled: true, full: true });

  const openIds = useMemo(
    () =>
      detailKey !== undefined && !workspace.tabs.includes(detailKey)
        ? [...workspace.tabs, detailKey]
        : workspace.tabs,
    [detailKey, workspace.tabs],
  );

  useEffect(() => {
    if (detailKey === undefined) return;
    setWorkspace((current) =>
      current.activePluginId === detailKey && current.tabs.includes(detailKey)
        ? current
        : {
            tabs: current.tabs.includes(detailKey)
              ? current.tabs
              : [...current.tabs, detailKey],
            activePluginId: detailKey,
          },
    );
  }, [detailKey, setWorkspace]);

  const selectPlugin = useCallback(
    (nextDetailKey: string) => {
      const params = new URLSearchParams(location.search);
      params.delete("configure");
      navigate(pluginDetailLocation(nextDetailKey, params.toString()));
    },
    [location.search, navigate],
  );

  const openPlugin = useCallback(
    (nextDetailKey: string, trigger: HTMLButtonElement) => {
      focusReturnRef.current = trigger;
      selectPlugin(nextDetailKey);
    },
    [selectPlugin],
  );

  const restoreFocus = useCallback(() => {
    const target = focusReturnRef.current;
    window.requestAnimationFrame(() => {
      if (target?.isConnected) target.focus({ preventScroll: true });
    });
  }, []);

  const closePanel = useCallback(() => {
    setIsPluginDetailFullPage(false);
    setWorkspace((current) => ({ ...current, activePluginId: null }));
    const params = new URLSearchParams(withoutPluginListing(location.search));
    params.delete("configure");
    navigate({ pathname: getPluginsRoutePath(), search: params.toString() });
    restoreFocus();
  }, [location.search, navigate, restoreFocus, setWorkspace]);

  const closeTab = useCallback(
    (closedPluginId: string) => {
      const tabs = openIds.filter((id) => id !== closedPluginId);
      const closedIndex = openIds.indexOf(closedPluginId);

      const next =
        activePluginId === closedPluginId
          ? (tabs[Math.min(closedIndex, tabs.length - 1)] ?? null)
          : activePluginId;

      setWorkspace({ tabs, activePluginId: next });

      if (next !== null) selectPlugin(next);
      else closePanel();
    },
    [activePluginId, closePanel, openIds, selectPlugin, setWorkspace],
  );

  const reorderTab = useCallback<SecondaryPanelTabReorderHandler>(
    ({ activeTabId, overTabId }) => {
      const tabs = [...openIds];

      const from = tabs.findIndex(
        (id) => `marketplace-plugin:${id}` === activeTabId,
      );

      const to = tabs.findIndex(
        (id) => `marketplace-plugin:${id}` === overTabId,
      );

      if (from < 0 || to < 0 || from === to) return;
      const moving = tabs.splice(from, 1)[0];

      if (moving === undefined) return;
      tabs.splice(to, 0, moving);
      setWorkspace((current) => ({ ...current, tabs }));
    },
    [openIds, setWorkspace],
  );

  const panelTabs = useMemo<readonly SecondaryPanelRenderableTab[]>(
    () =>
      openIds.map((id) => {
        const { plugin, entry } = resolvePluginDetailKey(
          id,
          listQuery.data?.plugins ?? [],
          catalogQuery.data?.entries ?? [],
        );

        return {
          contentFillsRegion: true,
          label: plugin?.name ?? entry?.displayName ?? id,
          leadingVisual: (
            <PluginIcon
              pluginId={plugin?.id ?? entry?.pluginId ?? id}
              icon={entry?.icon ?? plugin?.icon ?? null}
              compactIconUrl={plugin?.compactIconUrl}
              className="size-3.5"
            />
          ),
          onClose: () => closeTab(id),
          onSelect: () => selectPlugin(id),
          renderContent: () => (
            <div className="flex h-full flex-col">
              <LazyPluginDetailPaneView key={id} pluginId={id} />
            </div>
          ),
          statusLabel: null,
          tab: {
            id: `marketplace-plugin:${id}`,
            kind: "marketplace-plugin-detail",
          },
        };
      }),
    [
      catalogQuery.data?.entries,
      closeTab,
      listQuery.data?.plugins,
      openIds,
      selectPlugin,
    ],
  );

  const activeTab =
    panelTabs.find(
      (tab) => tab.tab.id === `marketplace-plugin:${activePluginId}`,
    )?.tab ?? null;

  const mainContent = (
    <div className="min-h-0 flex-1 overflow-hidden">
      <Suspense fallback={<ResourceBodyFallback />}>
        <div className="box-border h-full w-full pb-4 pt-3 md:pt-4">
          <LazyPluginsOverview onOpenPlugin={openPlugin} />
        </div>
      </Suspense>
    </div>
  );

  const renderPanel = useCallback(
    ({
      presentation,
      isMainCollapsed,
      onToggleMainCollapse,
      resizablePanelId,
    }: SecondaryPanelRenderArgs) => (
      <ThreadSecondaryPanel
        activeTab={activeTab}
        canUseGitUi={false}
        metadataContent={null}
        tabs={mountTabs ? panelTabs : []}
        fixedTabs={[]}
        onTabReorder={reorderTab}
        isOpen={isPanelOpen}
        showConversationCollapseControl
        showNewTabButton={false}
        onPanelFocus={() => undefined}
        onCollapse={closePanel}
        onClose={closePanel}
        onOpenNewTab={() => undefined}
        isConversationCollapsed={isMainCollapsed}
        onToggleConversationCollapse={onToggleMainCollapse}
        renderAsDrawer={presentation === "drawer"}
        resizablePanelId={resizablePanelId}
      />
    ),
    [activeTab, closePanel, isPanelOpen, mountTabs, panelTabs, reorderTab],
  );

  return (
    <div className="-mx-4 -mb-4 -mt-4 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mb-5 md:-mt-5">
      <SecondaryPanelLayout
        open={isPanelOpen}
        onToggle={isPanelOpen ? closePanel : () => undefined}
        onClose={closePanel}
        panelGroupKey="extensions-plugin-details"
        resetKey="extensions-plugin-details"
        drawerLabel="Plugin details"
        drawerFallback={<ResourceBodyFallback />}
        mainPanelId="extensions-main-panel"
        main={mainContent}
        collapse={{
          active: isPluginDetailFullPage,
          onToggle: () => setIsPluginDetailFullPage((current) => !current),
        }}
        renderPanel={renderPanel}
      />
    </div>
  );
}
