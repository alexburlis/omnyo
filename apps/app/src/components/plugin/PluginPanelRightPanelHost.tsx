import { PluginChromePortalContent } from "@/lib/plugin-portal-retention";
import { usePublishVisiblePanel } from "@/lib/visible-app-context";
import { getPanelTabHistoryKey } from "@/components/secondary-panel/recentlyClosedPanelTabs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { atom, useAtom, useAtomValue, useStore } from "jotai";
import { atomFamily } from "jotai-family";
import { registerBoundedAtomFamily } from "@/lib/thread-ui-state-cleanup";
import type { Host, JsonValue } from "@omnyo/domain";
import { jsonValueSchema } from "@omnyo/domain";
import type { PluginFixedTabDeclaration } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { PluginIcon, PluginItemIcon } from "@/components/plugin/PluginIcon";
import { PluginPageLoad } from "./PluginPageLoad";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { RIGHT_PANEL_TOGGLE_ICON_NAME } from "@/components/secondary-panel/panelToggleControlState";
import { useWindowRightPanel } from "@/components/layout/WindowRightPanelToggle";
import { SecondaryPanelLayout } from "@/components/secondary-panel/SecondaryPanelLayout";
import {
  LazyFilePreviewTabContent,
  LazyThreadSecondaryPanel,
  preloadThreadSecondaryPanel,
} from "@/components/secondary-panel/lazySecondaryPanelComponents";
import { buildSecondaryPanelRenderableTabs } from "@/components/secondary-panel/buildSecondaryPanelRenderableTabs";
import { SecondaryPanelTabContentSwitch } from "@/components/secondary-panel/SecondaryPanelTabContentSwitch";
import type {
  SecondaryPanelFixedTab,
  SecondaryPanelRenderableTab,
} from "@/components/secondary-panel/ThreadSecondaryPanel";
import { useThreadFileTabs } from "@/components/secondary-panel/useThreadFileTabs";
import { useSecondaryPanelCommands } from "@/components/secondary-panel/useSecondaryPanelCommands";
import {
  useCloseFixedSecondaryPanel,
  useReconciledFixedPanelTabsState,
  useUpdateFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs";
import {
  createPluginPageFixedPanelTab,
  type PluginPageFixedPanelTab,
  type SecondaryFileFixedPanelTab,
  type TerminalFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { activateSecondaryPanelTabInState } from "@omnyo/client-core";
import {
  terminalQueryScopeForTarget,
  useTerminals,
} from "@/hooks/queries/thread-terminal-queries";
import { usePanelBrowser } from "@/components/secondary-panel/usePanelBrowser";
import { usePanelFiles } from "@/components/secondary-panel/usePanelFiles";
import { usePanelTerminals } from "@/components/secondary-panel/usePanelTerminals";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { isDesktopBrowserAvailable } from "@/lib/omnyo-desktop";
import { UrlOpenRoutingProvider } from "@/lib/url-open-routing";
import { usePluginSlots } from "@/lib/plugin-slots";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import {
  AppFixedTabTargetProvider,
  getPluginFixedTabOwnerId,
  openAppFixedTabFromDestinations,
  type AppFixedTabDestination,
  type AppFixedTabTargetState,
} from "@/lib/app-fixed-tab-navigation";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  resolveTerminalHost,
  TerminalHostSelector,
} from "@/components/secondary-panel/TerminalHostSelector";
import { getPluginPagePanelStateId } from "./plugin-page-panel-state";
import { PluginDetailRouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { usePluginCatalogSearch } from "@/hooks/queries/plugin-catalog-queries";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  PluginDetailTabContent,
  usePluginDetailPanelState,
} from "./plugin-detail-navigation";

const MARKETPLACE_PLUGIN_DETAIL_TAB_PREFIX = "marketplace-plugin:";

const EMPTY_TERMINAL_HOSTS: readonly Host[] = [];

const PLUGIN_PANEL_FILL_REGION_TAB_KINDS = new Set<
  SecondaryFileFixedPanelTab["kind"]
>(["terminal", "plugin-panel"]);

const RIGHT_PANEL_TOGGLE_CLASS = `${COARSE_POINTER_HEADER_ICON_BUTTON_CLASS} ${CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS}`;

interface PluginDetailTabMetadata {
  icon: string | null;
  label: string;
}

const compactDrawerOpenAtomFamily = atomFamily((_panelStateId: string) =>
  atom(false),
);

const touchCompactDrawerOpenFamily = registerBoundedAtomFamily(
  compactDrawerOpenAtomFamily,
  64,
);

interface FixedTabSessionTarget {
  sequence: number;
  target: JsonValue;
}

const fixedTabTargetAtomFamily = atomFamily((_targetId: string) =>
  atom<FixedTabSessionTarget | null>(null),
);

const touchFixedTabTargetFamily = registerBoundedAtomFamily(
  fixedTabTargetAtomFamily,
  64,
);

function marketplacePluginDetailTab(pluginId: string) {
  return {
    id: `${MARKETPLACE_PLUGIN_DETAIL_TAB_PREFIX}${pluginId}`,
    kind: "marketplace-plugin-detail" as const,
  };
}

function PluginFixedTabContent({
  fixedTabOwnerId,
  isOpen,
  panelGeneration,
  panelId,
  panelStateId,
  pluginId,
  registration,
  subPath,
}: {
  fixedTabOwnerId: string;
  isOpen: boolean;
  panelGeneration: number;
  panelId: string;
  panelStateId: string;
  pluginId: string;
  registration: PluginFixedTabDeclaration;
  subPath: string;
}) {
  const targetStore = useStore();

  const targetId = `${panelStateId}\0${registration.id}`;
  touchFixedTabTargetFamily(targetId);
  const targetAtom = fixedTabTargetAtomFamily(targetId);

  const targetSnapshot = useAtomValue(targetAtom);

  const targetState = useMemo<AppFixedTabTargetState | null>(() => {
    if (targetSnapshot === null) return null;
    const { sequence } = targetSnapshot;

    return {
      ...targetSnapshot,
      ownerId: fixedTabOwnerId,
      tabId: registration.id,
      clear: () => {
        targetStore.set(targetAtom, (current) =>
          current?.sequence === sequence ? null : current,
        );
      },
    };
  }, [
    fixedTabOwnerId,
    registration.id,
    targetAtom,
    targetSnapshot,
    targetStore,
  ]);

  if (!isOpen) return null;
  const FixedTabComponent = registration.component;

  return (
    <PluginPageLoad
      key={`${pluginId}/${panelId}/${registration.id}/${panelGeneration}`}
    >
      <PluginSlotMount
        pluginId={pluginId}
        slotKind="navPanelFixedTab"
        slotId={registration.id}
        instanceId={panelId}
      >
        <AppFixedTabTargetProvider state={targetState}>
          <FixedTabComponent subPath={subPath} />
        </AppFixedTabTargetProvider>
      </PluginSlotMount>
    </PluginPageLoad>
  );
}

function findPluginRightPanelTogglePortal(
  panelStateId: string,
): HTMLElement | null {
  for (const candidate of document.querySelectorAll<HTMLElement>(
    "[data-plugin-right-panel-toggle-portal]",
  )) {
    if (
      candidate.getAttribute("data-plugin-right-panel-toggle-portal") ===
      panelStateId
    ) {
      return candidate;
    }
  }

  return null;
}

export function PluginPanelRightPanelHost({
  children,
  panelPath,
  pluginId,
  subPath,
  flushPageInsets = false,
  paneId,
}: {
  children: ReactNode;
  panelPath: string;
  pluginId: string;
  subPath: string;
  flushPageInsets?: boolean;
  paneId?: string;
}) {
  const { navPanels } = usePluginSlots();

  const panel =
    navPanels.find(
      (candidate) =>
        candidate.pluginId === pluginId && candidate.path === panelPath,
    ) ?? null;

  const paneContext = useOptionalPaneContext();
  const hasPaneContext = paneContext !== null;
  const isFocused = paneContext?.isFocused ?? true;
  const resolvedPaneId = paneId ?? paneContext?.paneId;
  const panelHostId = resolvedPaneId ?? "standalone";

  const panelStateId = getPluginPagePanelStateId({
    panelPath,
    paneId: resolvedPaneId,
    pluginId,
  });

  const historyContextKey = getPanelTabHistoryKey({
    panelStateId,
    environmentId: null,
    fileOwnerThreadId: null,
  });

  const fixedViewTabs = useMemo<readonly PluginPageFixedPanelTab[]>(
    () =>
      (panel?.fixedTabs ?? []).map((fixedTab) =>
        createPluginPageFixedPanelTab({
          fixedTabId: fixedTab.id,
          pageId: panel?.id ?? panelPath,
          pluginId,
        }),
      ),
    [panel, panelPath, pluginId],
  );

  const panelState = useReconciledFixedPanelTabsState({
    fixedTabs: fixedViewTabs,
    isAuthoritative: panel !== null,
    openFirstFixedTabWhenEmpty: true,
    panelStateId,
    syncThreadId: null,
  });

  const updatePanelState = useUpdateFixedPanelTabsState(panelStateId, null);
  const closePersistedPanel = useCloseFixedSecondaryPanel(panelStateId, null);

  const pluginDetails = usePluginDetailPanelState(
    panelStateId,
    isFocused,
    historyContextKey,
    false,
  );

  const activePluginDetailId = pluginDetails.activePluginId;
  const openedPluginDestinations = pluginDetails.destinations;

  const [isPluginDetailPanelOpen, setIsPluginDetailPanelOpen] = useState(false);
  const [isPanelFullPage, setIsPanelFullPage] = useState(false);

  const [pluginDetailTabMetadata, setPluginDetailTabMetadata] = useState<
    Record<string, PluginDetailTabMetadata>
  >({});

  const pluginListQuery = usePluginList({
    enabled: openedPluginDestinations.length > 0,
  });

  const activePluginCatalogQuery = usePluginCatalogSearch(
    activePluginDetailId ?? "",
    {
      enabled: activePluginDetailId !== null,
    },
  );

  useEffect(() => {
    if (activePluginDetailId === null) return;

    const catalogEntry = activePluginCatalogQuery.data?.entries.find(
      (entry) => entry.pluginId === activePluginDetailId,
    );

    if (catalogEntry === undefined) return;
    setPluginDetailTabMetadata((current) => {
      const previous = current[activePluginDetailId];

      if (
        previous?.icon === catalogEntry.icon &&
        previous.label === catalogEntry.displayName
      ) {
        return current;
      }

      return {
        ...current,
        [activePluginDetailId]: {
          icon: catalogEntry.icon,
          label: catalogEntry.displayName,
        },
      };
    });
  }, [
    activePluginCatalogQuery.data,
    activePluginDetailId,
    setPluginDetailTabMetadata,
  ]);

  touchCompactDrawerOpenFamily(panelStateId);

  const [isCompactDrawerOpen, setCompactDrawerOpen] = useAtom(
    compactDrawerOpenAtomFamily(panelStateId),
  );

  const closeCompactDrawer = useCallback(() => {
    setCompactDrawerOpen(false);
  }, [setCompactDrawerOpen]);

  const isCompactViewport = useIsCompactViewport();

  const persistedPanelOpen = isCompactViewport
    ? isCompactDrawerOpen
    : panelState.secondary.isOpen;

  const isOpen =
    activePluginDetailId === null
      ? persistedPanelOpen
      : isPluginDetailPanelOpen;

  const activeTab =
    activePluginDetailId === null
      ? (panelState.secondary.tabs.find(
          (tab) => tab.id === panelState.secondary.activeTabId,
        ) ?? null)
      : marketplacePluginDetailTab(activePluginDetailId);

  usePublishVisiblePanel({ tab: activeTab, isOpen, isFocused });

  const activeTerminalTab: TerminalFixedPanelTab | null =
    activeTab?.kind === "terminal" && activeTab.target !== undefined
      ? activeTab
      : null;

  const activeTerminalTarget = activeTerminalTab?.target ?? null;

  const activeTerminalQuery = useTerminals(
    activeTerminalTarget === null
      ? null
      : terminalQueryScopeForTarget(activeTerminalTarget),
    { enabled: isOpen },
  );

  const terminalSessions = activeTerminalQuery.data?.sessions;

  const terminalsById = useMemo(
    () =>
      new Map((terminalSessions ?? []).map((session) => [session.id, session])),
    [terminalSessions],
  );

  const {
    activateTab,
    activeBrowserTab,
    browserTabs,
    closeTab,
    openTab,
    orderedSecondaryFileTabs,
    reopenClosedTab,
    reorderTab,
    updateBrowserTab,
  } = useThreadFileTabs({
    panelStateId,
    syncThreadId: null,
    environmentId: null,
    fileOwnerThreadId: null,
    onCloseLastTab: closeCompactDrawer,
    preserveWorkspaceTabsAcrossContexts: true,
    storageFiles: undefined,
    terminalSessions: undefined,
  });

  const hostsQuery = useHosts();
  const primaryHostId = useSystemConfig().data?.primaryHostId ?? null;

  const [preferredTerminalHostId, setPreferredTerminalHostId] = useState<
    string | null
  >(null);

  const terminalHosts = hostsQuery.data ?? EMPTY_TERMINAL_HOSTS;

  const selectedTerminalHost = useMemo(
    () =>
      resolveTerminalHost({
        hosts: terminalHosts,
        preferredHostId: preferredTerminalHostId,
        primaryHostId,
      }),
    [preferredTerminalHostId, primaryHostId, terminalHosts],
  );

  useEffect(() => {
    if (
      activeTerminalTab === null ||
      activeTerminalQuery.isLoading ||
      activeTerminalQuery.error !== null ||
      terminalSessions === undefined ||
      terminalsById.has(activeTerminalTab.terminalId)
    ) {
      return;
    }

    closeTab(activeTerminalTab.id);
  }, [
    activeTerminalQuery.error,
    activeTerminalQuery.isLoading,
    activeTerminalTab,
    closeTab,
    terminalSessions,
    terminalsById,
  ]);

  useEffect(() => {
    closeCompactDrawer();
  }, [closeCompactDrawer, subPath]);

  const revealPanel = useCallback(() => {
    setIsPluginDetailPanelOpen(true);

    if (isCompactViewport) {
      setCompactDrawerOpen(true);

      return;
    }

    updatePanelState((state) => ({
      ...state,
      secondary: { ...state.secondary, isOpen: true },
    }));
  }, [isCompactViewport, setCompactDrawerOpen, updatePanelState]);

  const selectPersistedPanelTab = useCallback(() => {
    pluginDetails.dismiss();
    setIsPluginDetailPanelOpen(false);
    setIsPanelFullPage(false);
  }, [pluginDetails]);

  const openPluginDetail = useCallback(
    (nextPluginId: string) => {
      pluginDetails.open({
        pluginId: nextPluginId,
        title: pluginDetailTabMetadata[nextPluginId]?.label ?? nextPluginId,
      });
      setIsPluginDetailPanelOpen(true);
      revealPanel();

      return true;
    },
    [pluginDetailTabMetadata, pluginDetails, revealPanel],
  );

  const targetStore = useStore();

  const fixedTabOwnerId = getPluginFixedTabOwnerId(
    pluginId,
    panel?.id ?? panelPath,
  );

  const fixedTabDestinations = useMemo<readonly AppFixedTabDestination[]>(
    () =>
      (panel?.fixedTabs ?? []).flatMap((registration) => {
        const tab = fixedViewTabs.find(
          (candidate) => candidate.fixedTabId === registration.id,
        );

        if (tab === undefined) return [];

        return [
          {
            tab: {
              ownerId: fixedTabOwnerId,
              tabId: registration.id,
            },
            open: (target) => {
              if (target !== undefined) {
                const result = jsonValueSchema.safeParse(target);

                if (
                  !result.success ||
                  registration.experimental_target === undefined
                ) {
                  return false;
                }

                try {
                  if (!registration.experimental_target.validate(result.data)) {
                    return false;
                  }
                } catch {
                  return false;
                }

                targetStore.set(
                  fixedTabTargetAtomFamily(
                    `${panelStateId}\0${registration.id}`,
                  ),
                  (current) => ({
                    sequence: (current?.sequence ?? 0) + 1,
                    target: result.data,
                  }),
                );
              }

              selectPersistedPanelTab();
              updatePanelState((state) =>
                activateSecondaryPanelTabInState(state, tab.id),
              );
              revealPanel();

              return true;
            },
          },
        ];
      }),
    [
      fixedViewTabs,
      fixedTabOwnerId,
      panelStateId,
      panel?.fixedTabs,
      revealPanel,
      selectPersistedPanelTab,
      targetStore,
      updatePanelState,
    ],
  );

  const openFixedTab = useCallback(
    (intent: Parameters<typeof openAppFixedTabFromDestinations>[1]) =>
      openAppFixedTabFromDestinations(fixedTabDestinations, intent),
    [fixedTabDestinations],
  );

  const revealPersistedPanel = useCallback(() => {
    selectPersistedPanelTab();
    revealPanel();
  }, [revealPanel, selectPersistedPanelTab]);

  const panelFiles = usePanelFiles({
    available: panel !== null,
    openTab,
    reveal: revealPersistedPanel,
    scope: null,
  });

  const openLiveFilePreview = panelFiles.openFilePreview;
  const acceptsSession = () => panel !== null;

  const terminals = usePanelTerminals({
    sessions: terminalSessions,
    panelStateId,
    syncThreadId: null,
    createTarget:
      panel !== null && selectedTerminalHost?.status === "connected"
        ? { kind: "host_path", hostId: selectedTerminalHost.id, cwd: null }
        : null,
    isFocused,
    acceptsSession,
    tabsCarryTarget: true,
    reveal: revealPersistedPanel,
    onCloseLastTab: closeCompactDrawer,
  });

  const hidePanel = useCallback(() => {
    setIsPluginDetailPanelOpen(false);
    setIsPanelFullPage(false);

    if (isCompactViewport) {
      closeCompactDrawer();

      return;
    }

    closePersistedPanel();
  }, [closeCompactDrawer, closePersistedPanel, isCompactViewport]);

  const panelBrowser = usePanelBrowser({
    available: isDesktopBrowserAvailable(),
    browserTabs,
    isFocused,
    openTab,
    reveal: revealPersistedPanel,
  });

  const openBrowser = panelBrowser.open;

  const closePluginDetailTab = useCallback(
    (closingPluginId: string) => {
      const remainingCount = pluginDetails.close(closingPluginId);

      if (activePluginDetailId !== closingPluginId) return;

      setIsPanelFullPage(false);

      if (
        remainingCount === 0 &&
        fixedViewTabs.length === 0 &&
        panelState.secondary.tabs.length === 0
      ) {
        hidePanel();
      }
    },
    [
      activePluginDetailId,
      fixedViewTabs.length,
      hidePanel,
      panelState.secondary.tabs.length,
      pluginDetails,
    ],
  );

  const {
    appNavigationCapabilities: navigationCapabilities,
    handleOpenNewTab: openNewTab,
    renderBrowserDeck,
  } = useSecondaryPanelCommands({
    isFocused,
    isEnabled: panel !== null,
    isPanelOpen: isOpen,
    activeTab:
      activeTab !== null && activeTab.kind !== "marketplace-plugin-detail"
        ? activeTab
        : null,
    pluginDetails,
    terminals,
    openTab,
    reopenClosedTab,
    closeTab,
    closePanel: hidePanel,
    activateTab,
    reveal: revealPanel,
    onBeforeOpenNewTab: selectPersistedPanelTab,
    onClosePluginDetail: closePluginDetailTab,
    enableQuickOpen: false,
    openFilePreview: openLiveFilePreview,
    openFixedTab,
    browserDeck: {
      activeBrowserTabId: activeBrowserTab?.id ?? null,
      browserTabs,
      environmentId: null,
      panelBrowser,
      requireNonEmpty: true,
      threadId: panelStateId,
      updateBrowserTab,
    },
  });

  const togglePanel = useCallback(() => {
    if (isOpen) {
      hidePanel();

      return;
    }

    if (activeTab === null) openTab({ kind: "new-tab" });
    revealPanel();
  }, [activeTab, hidePanel, isOpen, openTab, revealPanel]);

  useAppCommandHandler("panel.toggle", () => {
    if (!isFocused || panel === null) return false;
    togglePanel();

    return true;
  });
  useWindowRightPanel({ isOpen, enabled: isFocused && panel !== null });

  const [togglePortalTarget, setTogglePortalTarget] =
    useState<HTMLElement | null>(null);

  const togglePortalTargetRef = useRef<HTMLElement | null>(null);
  togglePortalTargetRef.current = togglePortalTarget;

  useLayoutEffect(() => {
    let frame: number | null = null;

    const syncPortalTarget = () => {
      const next = findPluginRightPanelTogglePortal(panelStateId);
      togglePortalTargetRef.current = next;
      setTogglePortalTarget((current) => (current === next ? current : next));
    };

    const scheduleSync = () => {
      const currentTarget = togglePortalTargetRef.current;

      if (
        currentTarget !== null &&
        currentTarget.isConnected &&
        panelStateId !== undefined &&
        currentTarget.getAttribute("data-plugin-right-panel-toggle-portal") ===
          panelStateId
      ) {
        return;
      }

      if (frame !== null) return;

      frame =
        typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(() => {
              frame = null;
              syncPortalTarget();
            })
          : null;

      if (frame === null) syncPortalTarget();
    };

    syncPortalTarget();

    if (
      typeof MutationObserver === "undefined" ||
      typeof document === "undefined"
    ) {
      return;
    }

    const observer = new MutationObserver((records) => {
      const currentTarget = togglePortalTargetRef.current;

      if (
        currentTarget !== null &&
        currentTarget.isConnected &&
        panelStateId !== undefined &&
        currentTarget.getAttribute("data-plugin-right-panel-toggle-portal") ===
          panelStateId &&
        records.every((record) => record.type !== "attributes")
      ) {
        return;
      }

      scheduleSync();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-plugin-right-panel-toggle-portal"],
    });

    return () => {
      if (
        frame !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(frame);
      }

      observer.disconnect();
    };
  }, [panel, panelStateId]);

  const pluginDetailTabs = useMemo<readonly SecondaryPanelRenderableTab[]>(
    () =>
      openedPluginDestinations.map((destination) => {
        const tabPluginId = destination.pluginId;
        const catalogEntry = pluginDetailTabMetadata[tabPluginId];

        const installedPlugin = pluginListQuery.data?.plugins.find(
          (entry) => entry.id === tabPluginId,
        );

        const label =
          catalogEntry?.label ??
          installedPlugin?.name ??
          installedPlugin?.id ??
          destination.title;

        return {
          contentFillsRegion: true,
          label,
          leadingVisual: (
            <PluginIcon
              pluginId={tabPluginId}
              icon={catalogEntry?.icon ?? installedPlugin?.icon ?? null}
              compactIconUrl={installedPlugin?.compactIconUrl}
              className="size-3.5"
            />
          ),
          onClose: () => closePluginDetailTab(tabPluginId),
          onSelect: () => {
            pluginDetails.open({ pluginId: tabPluginId, title: label });
            setIsPluginDetailPanelOpen(true);
            revealPanel();
          },
          renderContent: () => (
            <PluginDetailTabContent pluginId={tabPluginId} />
          ),
          statusLabel: null,
          tab: marketplacePluginDetailTab(tabPluginId),
        };
      }),
    [
      closePluginDetailTab,
      openedPluginDestinations,
      pluginDetailTabMetadata,
      pluginDetails,
      pluginListQuery.data?.plugins,
      revealPanel,
    ],
  );

  const fixedTabs = useMemo<readonly SecondaryPanelFixedTab[]>(
    () =>
      (panel?.fixedTabs ?? []).flatMap((registration) => {
        const tab = fixedViewTabs.find(
          (candidate) => candidate.fixedTabId === registration.id,
        );

        if (tab === undefined) return [];

        return [
          {
            ariaLabel: registration.title,
            contentFillsRegion: registration.layout === "flush",
            label: registration.title,
            leadingVisual: (
              <PluginItemIcon
                pluginId={pluginId}
                icon={registration.icon}
                className="size-3.5"
              />
            ),
            onSelect: () => {
              selectPersistedPanelTab();
              openFixedTab({
                surface: { kind: "current" },
                tab: {
                  ownerId: fixedTabOwnerId,
                  tabId: registration.id,
                },
              });
            },
            renderContent: () =>
              panel === null ? null : (
                <PluginFixedTabContent
                  fixedTabOwnerId={fixedTabOwnerId}
                  isOpen={isOpen}
                  panelGeneration={panel.generation}
                  panelId={panel.id}
                  panelStateId={panelStateId}
                  pluginId={pluginId}
                  registration={registration}
                  subPath={subPath}
                />
              ),
            tab,
            title: registration.title,
          },
        ];
      }),
    [
      fixedViewTabs,
      fixedTabOwnerId,
      isOpen,
      openFixedTab,
      panel,
      panelStateId,
      pluginId,
      selectPersistedPanelTab,
      subPath,
    ],
  );

  const renderPanelTabContent = useCallback(
    function renderTabContent(tab: SecondaryFileFixedPanelTab): ReactNode {
      return (
        <SecondaryPanelTabContentSwitch
          panelTerminals={terminals}
          activeTabId={activeTab?.id ?? null}
          autoFocusTerminalId={terminals.autoFocusTerminalId}
          getTerminalTarget={(terminalTab) => terminalTab.target ?? null}
          isPanelOpen={isOpen}
          isPanelPersistedOpen={panelState.secondary.isOpen}
          newTabProps={{
            autoFocus: false,
            projectId: undefined,
            environmentId: null,
            currentThreadId: "",
            onAutoFocusHandled: () => undefined,
            onSelect: () => undefined,
            onOpenBrowser:
              openBrowser === null
                ? undefined
                : () => {
                    activateTab(tab.id);
                    openBrowser?.();
                  },
            onStartTerminal: () => {
              activateTab(tab.id);
              terminals.start();
            },
            showFileSearch: false,
            startTerminalDisabled: !terminals.canStart,
            startTerminalTrailing: (
              <TerminalHostSelector
                disabled={terminals.isStarting}
                hosts={terminalHosts}
                isLoading={hostsQuery.isLoading}
                onChange={setPreferredTerminalHostId}
                selectedHostId={selectedTerminalHost?.id ?? null}
              />
            ),
          }}
          onAutoFocusTerminalHandled={terminals.handleAutoFocusHandled}
          pluginContext={{ kind: "new-thread", projectId: null }}
          renderFilePreview={(fileTab) => {
            switch (fileTab.kind) {
              case "workspace-file-preview":
                return fileTab.environmentId === null ? null : (
                  <LazyFilePreviewTabContent
                    variant="workspace"
                    activePath={fileTab.path}
                    environmentId={fileTab.environmentId}
                    isPanelOpen={isOpen}
                    lineRange={fileTab.lineRange}
                    source={fileTab.source}
                    statusLabel={fileTab.statusLabel}
                  />
                );
              case "host-file-preview":
                return fileTab.hostId === null ? null : (
                  <LazyFilePreviewTabContent
                    variant="host-scoped"
                    activePath={fileTab.path}
                    hostId={fileTab.hostId}
                    isPanelOpen={isOpen}
                    lineRange={fileTab.lineRange}
                  />
                );
              case "thread-storage-file-preview":
                return fileTab.threadId === null ? null : (
                  <LazyFilePreviewTabContent
                    variant="thread-storage"
                    activePath={fileTab.path}
                    isPanelOpen={isOpen}
                    lineRange={fileTab.lineRange}
                    threadId={fileTab.threadId}
                  />
                );
            }
          }}
          tab={tab}
          terminalAutoFocusRequiresActiveTab={false}
        />
      );
    },
    [
      activateTab,
      activeTab?.id,
      hostsQuery.isLoading,
      isOpen,
      openBrowser,
      panelState.secondary.isOpen,
      selectedTerminalHost,
      terminalHosts,
      terminals,
    ],
  );

  const handleActivatePanelTab = useCallback(
    (tabId: string) => {
      selectPersistedPanelTab();
      activateTab(tabId);
      revealPanel();
    },
    [activateTab, revealPanel, selectPersistedPanelTab],
  );

  const visibleSecondaryFileTabs = useMemo(
    () =>
      orderedSecondaryFileTabs.filter(
        (tab) => !(tab.kind === "terminal" && tab.target === undefined),
      ),
    [orderedSecondaryFileTabs],
  );

  const panelTabs = useMemo<readonly SecondaryPanelRenderableTab[]>(
    () =>
      buildSecondaryPanelRenderableTabs({
        tabs: visibleSecondaryFileTabs,
        pluginActions: [],
        terminalsById,
        terminals,
        onActivateTab: handleActivatePanelTab,
        onCloseTab: closeTab,
        fillRegionTabKinds: PLUGIN_PANEL_FILL_REGION_TAB_KINDS,
        renderTabContent: renderPanelTabContent,
      }),
    [
      closeTab,
      handleActivatePanelTab,
      renderPanelTabContent,
      terminals,
      terminalsById,
      visibleSecondaryFileTabs,
    ],
  );

  const tabs = useMemo<readonly SecondaryPanelRenderableTab[]>(
    () => [...pluginDetailTabs, ...panelTabs],
    [panelTabs, pluginDetailTabs],
  );

  const renderPanel = useCallback(
    ({
      presentation,
      canShowNativeBrowserView,
      isMainCollapsed,
      onToggleMainCollapse,
      resizablePanelId,
    }: {
      presentation: "inline" | "drawer";
      canShowNativeBrowserView: boolean;
      isMainCollapsed: boolean;
      onToggleMainCollapse: () => void;
      resizablePanelId?: string;
    }) => {
      const drawerFallback = renderBrowserDeck({
        activeBrowserTabId: activeBrowserTab?.id ?? null,
        canHandleBrowserCommands: canShowNativeBrowserView,
        canShowNativeBrowserView,
      });

      return (
        <LazyThreadSecondaryPanel
          drawerFallback={drawerFallback}
          appearance="inspector"
          inlinePanelToggle={hasPaneContext ? "hidden" : "button"}
          canNavigateTabs={isFocused}
          activeTab={activeTab}
          canUseGitUi={false}
          metadataContent={null}
          tabs={tabs}
          splitPanelStateId={
            activePluginDetailId === null ? panelStateId : undefined
          }
          onTabReorder={reorderTab}
          renderBrowserDeck={(activeBrowserTabId, pane) =>
            renderBrowserDeck({
              activeBrowserTabId,
              canHandleBrowserCommands:
                canShowNativeBrowserView && pane.isFocused,
              canShowNativeBrowserView,
              onNativeFocus: pane.onFocusPane,
            })
          }
          isOpen={isOpen}
          fixedTabs={fixedTabs}
          showConversationCollapseControl={activePluginDetailId !== null}
          showNewTabButton={activePluginDetailId === null}
          onPanelFocus={() => undefined}
          onCollapse={hidePanel}
          onClose={hidePanel}
          onOpenNewTab={openNewTab}
          isConversationCollapsed={isMainCollapsed}
          onToggleConversationCollapse={onToggleMainCollapse}
          renderAsDrawer={presentation === "drawer"}
          resizablePanelId={resizablePanelId}
        />
      );
    },
    [
      activeBrowserTab,
      activePluginDetailId,
      activeTab,
      fixedTabs,
      hasPaneContext,
      hidePanel,
      isFocused,
      isOpen,
      openNewTab,
      panelStateId,
      renderBrowserDeck,
      reorderTab,
      tabs,
    ],
  );

  const toggleLabel = isOpen ? "Hide right panel" : "Show right panel";
  const toggleIconName = RIGHT_PANEL_TOGGLE_ICON_NAME;

  const page = (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${
        flushPageInsets
          ? "-m-4 h-[calc(100%+2rem)] md:-m-5 md:h-[calc(100%+2.5rem)]"
          : "h-full"
      }`}
    >
      <SecondaryPanelLayout
        open={isOpen}
        onToggle={togglePanel}
        onClose={hidePanel}
        onPreloadPanel={preloadThreadSecondaryPanel}
        reportToPane={panel !== null}
        panelGroupKey={`plugin-panel-host:${panelHostId}`}
        resetKey={panelStateId}
        drawerLabel="Right panel"
        drawerFallback={null}
        mainPanelId={`plugin-panel-main-${panelHostId}`}
        collapse={{
          active: isPanelFullPage,
          onToggle: () => setIsPanelFullPage((current) => !current),
        }}
        main={children}
        renderPanel={renderPanel}
      />
    </div>
  );

  const routedPage = (
    <>
      {panel !== null &&
      togglePortalTarget !== null &&
      !isOpen &&
      paneContext === null
        ? createPortal(
            <PluginChromePortalContent>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={RIGHT_PANEL_TOGGLE_CLASS}
                    aria-label={toggleLabel}
                    aria-pressed={isOpen}
                    onPointerEnter={preloadThreadSecondaryPanel}
                    onFocus={preloadThreadSecondaryPanel}
                    onPointerDown={preloadThreadSecondaryPanel}
                    onClick={togglePanel}
                  >
                    <Icon name={toggleIconName} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{toggleLabel}</TooltipContent>
              </Tooltip>
            </PluginChromePortalContent>,
            togglePortalTarget,
          )
        : null}
      {page}
    </>
  );

  return (
    <UrlOpenRoutingProvider openInAppBrowser={openBrowser}>
      <AppNavigationHostProvider capabilities={navigationCapabilities}>
        <PluginDetailRouteNavigationProvider
          onOpenPluginDetail={openPluginDetail}
        >
          {routedPage}
        </PluginDetailRouteNavigationProvider>
      </AppNavigationHostProvider>
    </UrlOpenRoutingProvider>
  );
}
