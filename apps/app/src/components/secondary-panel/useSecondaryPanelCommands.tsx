import { useCallback, useMemo, type ReactNode } from "react";
import { isSecondaryFileTab } from "@omnyo/client-core";
import type { TerminalSession } from "@omnyo/server-contract";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { openAppFixedTabFromDestinations } from "@/lib/app-fixed-tab-navigation";
import type {
  AppFilePreviewIntent,
  AppFixedTabOpenIntent,
} from "@/lib/app-navigation-host";
import type {
  BrowserFixedPanelTab,
  SecondaryFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import type { OpenAttachmentRequest } from "./AttachmentOpenerContext";
import { LazyBrowserTabDeck } from "./lazySecondaryPanelComponents";
import type { PluginDetailHistoryTarget } from "./recentlyClosedPanelTabs";
import type { usePanelBrowser } from "./usePanelBrowser";
import type {
  FileSearchSelection,
  OpenSecondaryPanelTabRequest,
  UpdateBrowserTabArgs,
} from "./useThreadFileTabs";

export interface SecondaryPanelBrowserDeckRenderArgs {
  activeBrowserTabId?: string | null;
  canHandleBrowserCommands?: boolean;
  canShowNativeBrowserView: boolean;
  onNativeFocus?: () => void;
}

export interface SecondaryPanelBrowserDeckConfig {
  activeBrowserTabId?: string | null;
  browserTabs: readonly BrowserFixedPanelTab[];
  environmentId: string | null;
  panelBrowser: Pick<
    ReturnType<typeof usePanelBrowser>,
    "addressFocusRequest" | "handleAddressFocusRequestConsumed"
  >;
  requireNonEmpty?: boolean;
  threadId: string | null;
  updateBrowserTab: (args: UpdateBrowserTabArgs) => void;
}

export interface SecondaryPanelPluginDetailsHandle extends PluginDetailHistoryTarget {
  activePluginId: string | null;
  close: (pluginId: string) => unknown;
}

export interface UseSecondaryPanelCommandsArgs {
  isFocused: boolean;
  isEnabled?: boolean;
  isPanelOpen: boolean;
  activeTab: SecondaryFixedPanelTab | null;
  pluginDetails: SecondaryPanelPluginDetailsHandle;
  terminals: {
    close: (terminalId: string) => void;
    open: (session: TerminalSession) => boolean;
  };
  openTab: (request: OpenSecondaryPanelTabRequest) => unknown;
  openNewTab?: () => void;
  reopenClosedTab: (pluginDetails?: PluginDetailHistoryTarget) => boolean;
  closeTab: (tabId: string) => void;
  closePanel: () => void;
  activateTab: (tabId: string) => void;
  selectFileSearchResult?: (selection: FileSearchSelection) => void;
  reveal: () => void;
  onBeforeOpenNewTab?: () => void;
  onAfterOpenNewTab?: () => void;
  onClosePluginDetail?: (pluginId: string) => void;
  enableQuickOpen?: boolean;
  openFilePreview: (intent: AppFilePreviewIntent) => boolean;
  openFixedTab?: (intent: AppFixedTabOpenIntent) => boolean;
  browserDeck: SecondaryPanelBrowserDeckConfig;
}

export function useSecondaryPanelCommands({
  isFocused,
  isEnabled = true,
  isPanelOpen,
  activeTab,
  pluginDetails,
  terminals,
  openTab,
  openNewTab,
  reopenClosedTab,
  closeTab,
  closePanel,
  activateTab,
  selectFileSearchResult,
  reveal,
  onBeforeOpenNewTab,
  onAfterOpenNewTab,
  onClosePluginDetail,
  enableQuickOpen = true,
  openFilePreview,
  openFixedTab,
  browserDeck,
}: UseSecondaryPanelCommandsArgs) {
  const openAttachment = useCallback(
    (attachment: OpenAttachmentRequest) => {
      openTab({ kind: "attachment-file-preview", ...attachment });
      reveal();
    },
    [openTab, reveal],
  );

  const handleSelectFileSearchResult = useCallback(
    (selection: FileSearchSelection) => {
      selectFileSearchResult?.(selection);
      reveal();
    },
    [reveal, selectFileSearchResult],
  );

  const handleActivateFileTab = useCallback(
    (tabId: string) => {
      activateTab(tabId);
      reveal();
    },
    [activateTab, reveal],
  );

  const handleOpenNewTab = useCallback(() => {
    onBeforeOpenNewTab?.();

    if (openNewTab !== undefined) {
      openNewTab();
    } else {
      openTab({ kind: "new-tab" });
    }

    reveal();
    onAfterOpenNewTab?.();
  }, [onAfterOpenNewTab, onBeforeOpenNewTab, openNewTab, openTab, reveal]);

  useAppCommandHandler("panel.newTab", () => {
    if (!isFocused || !isEnabled) return false;
    handleOpenNewTab();

    return true;
  });

  useAppCommandHandler("panel.reopenClosedTab", () => {
    if (!isFocused || !isEnabled || !reopenClosedTab(pluginDetails))
      return false;
    reveal();

    return true;
  });

  useAppCommandHandler("file.quickOpen", () => {
    if (!enableQuickOpen || !isFocused || !isEnabled) return false;
    handleOpenNewTab();

    return true;
  });

  const handleCloseWindowRequest = useCallback(() => {
    if (pluginDetails.activePluginId !== null) {
      if (onClosePluginDetail !== undefined) {
        onClosePluginDetail(pluginDetails.activePluginId);
      } else {
        pluginDetails.close(pluginDetails.activePluginId);
      }

      return true;
    }

    if (!isPanelOpen) {
      return false;
    }

    if (activeTab !== null && isSecondaryFileTab(activeTab)) {
      if (activeTab.kind === "terminal") {
        terminals.close(activeTab.terminalId);
      } else {
        closeTab(activeTab.id);
      }

      return true;
    }

    closePanel();

    return true;
  }, [
    activeTab,
    closePanel,
    closeTab,
    isPanelOpen,
    onClosePluginDetail,
    pluginDetails,
    terminals,
  ]);

  const appNavigationCapabilities = useMemo(
    () => ({
      openFilePreview,
      openFixedTab:
        openFixedTab ??
        ((intent: AppFixedTabOpenIntent) =>
          openAppFixedTabFromDestinations([], intent)),
      openTerminal: terminals.open,
    }),
    [openFilePreview, openFixedTab, terminals.open],
  );

  const {
    activeBrowserTabId: defaultActiveBrowserTabId = null,
    browserTabs,
    environmentId,
    panelBrowser,
    requireNonEmpty = false,
    threadId,
    updateBrowserTab,
  } = browserDeck;

  const { addressFocusRequest, handleAddressFocusRequestConsumed } =
    panelBrowser;

  const renderBrowserDeck = useCallback(
    ({
      activeBrowserTabId = defaultActiveBrowserTabId,
      canHandleBrowserCommands,
      canShowNativeBrowserView,
      onNativeFocus,
    }: SecondaryPanelBrowserDeckRenderArgs): ReactNode => {
      if (threadId === null || (requireNonEmpty && browserTabs.length === 0)) {
        return null;
      }

      return (
        <LazyBrowserTabDeck
          browserTabs={browserTabs}
          activeBrowserTabId={activeBrowserTabId}
          addressFocusRequest={addressFocusRequest}
          onAddressFocusRequestConsumed={handleAddressFocusRequestConsumed}
          environmentId={environmentId}
          canShowNativeBrowserView={canShowNativeBrowserView}
          canHandleBrowserCommands={canHandleBrowserCommands}
          onNativeFocus={onNativeFocus}
          threadId={threadId}
          onUpdate={updateBrowserTab}
        />
      );
    },
    [
      addressFocusRequest,
      browserTabs,
      defaultActiveBrowserTabId,
      environmentId,
      handleAddressFocusRequestConsumed,
      requireNonEmpty,
      threadId,
      updateBrowserTab,
    ],
  );

  return {
    appNavigationCapabilities,
    handleActivateFileTab,
    handleCloseWindowRequest,
    handleOpenNewTab,
    handleSelectFileSearchResult,
    openAttachment,
    renderBrowserDeck,
  };
}
