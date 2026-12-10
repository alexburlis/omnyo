import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type { PaneTab, SplitSide } from "@/lib/split-layout";

export interface PaneNavigationOptions {
  replace?: boolean;
}

export interface PaneRightPanelState {
  isOpen: boolean;
  onToggle: () => void;
}

export interface PaneContextValue {
  paneId: string;
  tabs?: readonly PaneTab[];
  activeTabId?: string;
  paneCount?: number;
  isLastPane?: boolean;
  isFocused: boolean;
  isSplitPane: boolean;
  isRightPanelOpen?: boolean;
  onToggleRightPanel?: (() => void) | null;
  secondaryPanelHost: PaneSecondaryPanelRegistration | null;
  reservesWindowPanelToggle: boolean;
  onRequestClose: (() => void) | null;
  onSelectTab?: (tabId: string) => void;
  onCloseTab?: (tabId: string) => void;
  onCloseOtherTabs?: () => void;
  onNewTab?: () => void;
  onSplitRight?: () => void;
  canSplitRight?: boolean;
  isMaximized?: boolean;
  onToggleMaximize?: (() => void) | null;
  onMoveToSide?: (side: SplitSide) => void;
  isBoundedPane: boolean;
  isTopRow: boolean;
  ownsWindowTopLeft: boolean;
  navigateInPane: (
    thread: ThreadRoutePathArgs,
    options?: PaneNavigationOptions,
  ) => void;
  beginPaneDrag?: (event: ReactPointerEvent, label: string) => void;
  reportSinglePaneRightPanel?: (state: PaneRightPanelState | null) => void;
}

export interface PaneSecondaryPanelViewModel {
  composerHost: PluginComposerHost | null;
  contentKey: string;
  isMainCollapsed: boolean;
  isOpen: boolean;
  panel: ReactNode;
  onToggle: () => void;
  transitionsReady: boolean;
}

export interface PaneSecondaryPanelRegistration {
  clear: () => void;
  publish: (model: PaneSecondaryPanelViewModel) => void;
}

type PaneSecondaryPanelRegistryListener = () => void;

export interface PaneSecondaryPanelRegistry {
  clear: (paneId: string) => void;
  getSnapshot: (paneId: string) => PaneSecondaryPanelViewModel | null;
  publish: (paneId: string, model: PaneSecondaryPanelViewModel) => void;
  subscribe: (
    paneId: string,
    listener: PaneSecondaryPanelRegistryListener,
  ) => () => void;
}

export function createPaneSecondaryPanelRegistry(): PaneSecondaryPanelRegistry {
  const models = new Map<string, PaneSecondaryPanelViewModel>();
  const listeners = new Map<string, Set<PaneSecondaryPanelRegistryListener>>();

  const notify = (paneId: string) => {
    listeners.get(paneId)?.forEach((listener) => listener());
  };

  return {
    clear: (paneId) => {
      if (!models.delete(paneId)) return;
      notify(paneId);
    },
    getSnapshot: (paneId) => models.get(paneId) ?? null,
    publish: (paneId, model) => {
      models.set(paneId, model);
      notify(paneId);
    },
    subscribe: (paneId, listener) => {
      const paneListeners = listeners.get(paneId) ?? new Set();
      paneListeners.add(listener);
      listeners.set(paneId, paneListeners);

      return () => {
        paneListeners.delete(listener);

        if (paneListeners.size === 0) listeners.delete(paneId);
      };
    },
  };
}

export function usePaneSecondaryPanelModel(
  registry: PaneSecondaryPanelRegistry,
  paneId: string,
): PaneSecondaryPanelViewModel | null {
  const subscribe = useCallback(
    (listener: PaneSecondaryPanelRegistryListener) =>
      registry.subscribe(paneId, listener),
    [paneId, registry],
  );

  const getSnapshot = useCallback(
    () => registry.getSnapshot(paneId),
    [paneId, registry],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePaneSecondaryPanelRegistration(
  registration: PaneSecondaryPanelRegistration | null,
  model: PaneSecondaryPanelViewModel,
): void {
  useLayoutEffect(() => {
    if (registration === null) return;
    registration.publish(model);
  }, [model, registration]);
  useLayoutEffect(
    () => (registration === null ? undefined : registration.clear),
    [registration],
  );
}

export const PaneContext = createContext<PaneContextValue | null>(null);

export function usePaneContext(): PaneContextValue {
  const context = useContext(PaneContext);

  if (context === null) {
    throw new Error("usePaneContext must be used within a <PaneContext>");
  }

  return context;
}

export function useOptionalPaneContext(): PaneContextValue | null {
  return useContext(PaneContext);
}

interface DefaultPaneContextProviderProps {
  children: ReactNode;
  isFocused?: boolean;
  onRequestClose: (() => void) | null;
  navigateInPane: PaneContextValue["navigateInPane"];
}

export function DefaultPaneContextProvider({
  children,
  isFocused = true,
  onRequestClose,
  navigateInPane,
}: DefaultPaneContextProviderProps) {
  const value = useMemo<PaneContextValue>(
    () => ({
      paneId: "main",
      tabs: [],
      activeTabId: "",
      paneCount: 1,
      isLastPane: true,
      isFocused,
      isSplitPane: false,
      isRightPanelOpen: false,
      onToggleRightPanel: null,
      secondaryPanelHost: null,
      reservesWindowPanelToggle: false,
      onRequestClose,
      isBoundedPane: false,
      isTopRow: true,
      ownsWindowTopLeft: true,
      navigateInPane,
    }),
    [isFocused, navigateInPane, onRequestClose],
  );

  return <PaneContext.Provider value={value}>{children}</PaneContext.Provider>;
}
