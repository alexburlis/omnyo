import {
  createContext,
  useContext,
  useMemo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { ThreadRoutePathArgs } from "@/lib/route-paths";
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
  isFocused: boolean;
  isSplitPane: boolean;
  isRightPanelOpen?: boolean;
  onToggleRightPanel?: (() => void) | null;
  /**
   * Publishes the right panel this pane hosts beside its content, or null
   * when it has none, so the pane header and window state can follow it.
   */
  reportRightPanel?: (state: PaneRightPanelState | null) => void;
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
      isFocused,
      isSplitPane: false,
      isRightPanelOpen: false,
      onToggleRightPanel: null,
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
