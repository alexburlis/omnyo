import type { ComponentProps, ReactNode } from "react";
import type { TerminalCreateTarget } from "@omnyo/server-contract";
import { PluginPanelTabContent } from "@/components/plugin/PluginPanelActions";
import {
  createFileOpenerOriginalTab,
  type FileOpenerOriginalTab,
} from "@/components/plugin/file-opener-tabs";
import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";
import type {
  PluginPanelFixedPanelTab,
  SecondaryFileFixedPanelTab,
  TerminalFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import {
  LazyFilePreviewTabContent,
  LazyNewTabPage,
  LazyThreadTerminalPanel,
} from "./lazySecondaryPanelComponents";

interface SecondaryPanelTabContentSwitchProps {
  panelTerminals?: Pick<
    import("./usePanelTerminals").PanelTerminals,
    "end" | "background"
  >;
  activeTabId: string | null;
  autoFocusTerminalId: string | null;
  getTerminalTarget: (
    tab: TerminalFixedPanelTab,
  ) => TerminalCreateTarget | null;
  isPanelOpen: boolean;
  isPanelPersistedOpen: boolean;
  newTabProps: ComponentProps<typeof LazyNewTabPage>;
  onAutoFocusTerminalHandled: () => void;
  onOpenLink?: MarkdownPreviewLinkHandler;
  onSelectionAddToChat?: (text: string) => void;
  pluginContext: ComponentProps<typeof PluginPanelTabContent>["context"];
  renderFilePreview: (
    tab: FileOpenerOriginalTab,
    pluginPanelTab?: PluginPanelFixedPanelTab,
  ) => ReactNode;
  tab: SecondaryFileFixedPanelTab;
  terminalAutoFocusRequiresActiveTab?: boolean;
  wrapPluginPanel?: (content: ReactNode) => ReactNode;
}

export function SecondaryPanelTabContentSwitch({
  panelTerminals,
  activeTabId,
  autoFocusTerminalId,
  getTerminalTarget,
  isPanelOpen,
  isPanelPersistedOpen,
  newTabProps,
  onAutoFocusTerminalHandled,
  onOpenLink,
  onSelectionAddToChat,
  pluginContext,
  renderFilePreview,
  tab,
  terminalAutoFocusRequiresActiveTab = true,
  wrapPluginPanel,
}: SecondaryPanelTabContentSwitchProps): ReactNode {
  switch (tab.kind) {
    case "browser":
      return null;
    case "terminal": {
      const target = getTerminalTarget(tab);

      if (target === null) return null;

      return (
        <LazyThreadTerminalPanel
          onEndTerminal={panelTerminals?.end}
          autoFocus={
            (!terminalAutoFocusRequiresActiveTab || tab.id === activeTabId) &&
            tab.terminalId === autoFocusTerminalId
          }
          isPanelOpen={isPanelOpen}
          isPanelPersistedOpen={isPanelPersistedOpen}
          onAutoFocusHandled={onAutoFocusTerminalHandled}
          onOpenLink={onOpenLink}
          onSelectionAddToChat={onSelectionAddToChat}
          target={target}
          terminalId={tab.terminalId}
        />
      );
    }

    case "new-tab":
      return (
        <LazyNewTabPage
          {...newTabProps}
          backgroundTerminals={panelTerminals?.background}
        />
      );
    case "attachment-file-preview":
      return (
        <LazyFilePreviewTabContent
          variant="attachment"
          isPanelOpen={isPanelOpen}
          name={tab.name}
          onSelectionAddToChat={onSelectionAddToChat}
          path={tab.path}
          projectId={tab.projectId}
        />
      );
    case "workspace-file-preview":
    case "host-file-preview":
    case "thread-storage-file-preview":
      return renderFilePreview(tab);
    case "plugin-panel": {
      const originalTab = createFileOpenerOriginalTab(tab);

      const fileOpenerOriginal =
        originalTab === null ? undefined : renderFilePreview(originalTab, tab);

      const content = (
        <PluginPanelTabContent
          tab={tab}
          context={pluginContext}
          fileOpenerOriginal={fileOpenerOriginal}
        />
      );

      return wrapPluginPanel ? wrapPluginPanel(content) : content;
    }
  }
}
