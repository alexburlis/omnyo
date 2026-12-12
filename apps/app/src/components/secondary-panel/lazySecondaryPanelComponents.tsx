import { loadTerminalCore } from "@/components/thread/terminal/terminal-core";
import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import { type ComponentProps, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { FilePreviewLoading } from "./FilePreviewChrome";
import {
  PANEL_SLIDE_OPEN_CLASS,
  useVisibleInlinePanelPlaceholder,
} from "./panelTransitionTokens";
import { CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT } from "./secondaryPanelSizing";
import { SecondaryPanelSizedPanel } from "./SecondaryPanelSizedPanel";
import { secondaryPanelWidthPercentAtom } from "./threadSecondaryPanelAtoms";

type ThreadSecondaryPanelModule = typeof import("./ThreadSecondaryPanel");

export function SecondaryPanelContentSkeleton() {
  return (
    <div
      className="space-y-2 px-4 py-4"
      data-testid="secondary-panel-content-skeleton"
    >
      <Skeleton className="h-3 w-3/4 rounded-sm" />
      <Skeleton className="h-3 w-full rounded-sm" />
      <Skeleton className="h-3 w-5/6 rounded-sm" />
      <Skeleton className="h-3 w-2/3 rounded-sm" />
    </div>
  );
}

interface ThreadSecondaryPanelInlinePlaceholderProps {
  isOpen: boolean;
  isConversationCollapsed: boolean;
  resizablePanelId: string | undefined;
  children?: ReactNode;
}

function ThreadSecondaryPanelInlinePlaceholder({
  isOpen,
  isConversationCollapsed,
  resizablePanelId,
  children,
}: ThreadSecondaryPanelInlinePlaceholderProps) {
  const persistedWidthPercent = useAtomValue(secondaryPanelWidthPercentAtom);
  useVisibleInlinePanelPlaceholder(isOpen);

  return (
    <SecondaryPanelSizedPanel
      id={resizablePanelId}
      collapsible
      collapsedSize={0}
      defaultSize={
        isOpen
          ? isConversationCollapsed
            ? CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT
            : persistedWidthPercent
          : 0
      }
      isConversationCollapsed={isConversationCollapsed}
      order={2}
      className={cn(
        "relative min-w-0 overflow-clip",
        isOpen && !isConversationCollapsed && "border-l border-border-seam",
      )}
      data-testid="thread-secondary-panel-placeholder"
    >
      {isOpen ? (
        <div
          className={cn(
            "flex h-full min-h-0 flex-col overflow-hidden bg-sidebar pt-12",
            PANEL_SLIDE_OPEN_CLASS,
          )}
        >
          {children ?? <SecondaryPanelContentSkeleton />}
        </div>
      ) : null}
    </SecondaryPanelSizedPanel>
  );
}

function ThreadSecondaryPanelPlaceholderContent({
  activeTab,
  metadataContent,
}: Pick<LazyThreadSecondaryPanelProps, "activeTab" | "metadataContent">) {
  switch (activeTab?.kind) {
    case "thread-info":
      return (
        <div className="flex min-h-0 flex-1 flex-col">{metadataContent}</div>
      );
    case "workspace-file-preview":
    case "host-file-preview":
    case "thread-storage-file-preview":
      return <FilePreviewLoading path={activeTab.path} copyPath={null} />;
    default:
      return <SecondaryPanelContentSkeleton />;
  }
}

type LazyThreadSecondaryPanelProps = ComponentProps<
  ThreadSecondaryPanelModule["ThreadSecondaryPanel"]
> & {
  drawerFallback: ReactNode;
};

export const LazyThreadSecondaryPanel =
  defineSplit<LazyThreadSecondaryPanelProps>({
    id: "thread-secondary-panel",
    load: () =>
      import("./ThreadSecondaryPanel").then(
        (module) => module.ThreadSecondaryPanel,
      ),
    loading: ({ drawerFallback, ...props }) =>
      props.renderAsDrawer ? (
        drawerFallback
      ) : (
        <ThreadSecondaryPanelInlinePlaceholder
          isOpen={props.isOpen}
          isConversationCollapsed={props.isConversationCollapsed}
          resizablePanelId={props.resizablePanelId}
        >
          <ThreadSecondaryPanelPlaceholderContent
            activeTab={props.activeTab}
            metadataContent={props.metadataContent}
          />
        </ThreadSecondaryPanelInlinePlaceholder>
      ),
    error: (props) =>
      props.renderAsDrawer ? (
        <SplitLoadFailure retry={props.retry} />
      ) : (
        <ThreadSecondaryPanelInlinePlaceholder
          isOpen={props.isOpen}
          isConversationCollapsed={props.isConversationCollapsed}
          resizablePanelId={props.resizablePanelId}
        >
          <SplitLoadFailure retry={props.retry} />
        </ThreadSecondaryPanelInlinePlaceholder>
      ),
    unmounted: (props) =>
      props.renderAsDrawer ? null : (
        <ThreadSecondaryPanelInlinePlaceholder
          isOpen={false}
          isConversationCollapsed={props.isConversationCollapsed}
          resizablePanelId={props.resizablePanelId}
        />
      ),
    mountWhen: (props) => props.isOpen,
    keepMounted: true,
  });

export function preloadThreadSecondaryPanel(): void {
  void LazyThreadSecondaryPanel.preload();
}

export const LazyThreadTerminalPanel = defineSplit({
  id: "thread-terminal-panel",
  load: () =>
    import("@/components/thread/terminal/ThreadTerminalPanel").then(
      (module) => module.ThreadTerminalPanel,
    ),
  loading: () => (
    <div role="status" aria-label="Loading terminal">
      <SecondaryPanelContentSkeleton />
    </div>
  ),
});

export function preloadThreadTerminal(): void {
  void LazyThreadTerminalPanel.preload();

  void loadTerminalCore().catch(() => undefined);
}

export const LazyBrowserTabDeck = defineSplit({
  id: "browser-tab-deck",
  load: () =>
    import("./BrowserTabDeck").then((module) => module.BrowserTabDeck),
  loading: () => null,
  error: (props) =>
    props.activeBrowserTabId === null ? null : (
      <SplitLoadFailure retry={props.retry} />
    ),
  mountWhen: (props) => props.activeBrowserTabId !== null,
  keepMounted: true,
});

export const LazyNewTabPage = defineSplit({
  id: "new-tab-page",
  load: () => import("./NewTabPage").then((module) => module.NewTabPage),
  loading: () => (
    <div role="status" aria-label="Loading new tab">
      <SecondaryPanelContentSkeleton />
    </div>
  ),
});

export const LazyFilePreview = defineSplit({
  id: "file-preview",
  load: () => import("./FilePreview").then((module) => module.FilePreview),
  loading: ({ path, copyPath, headerMode }) => (
    <FilePreviewLoading
      path={path}
      copyPath={copyPath ?? null}
      showHeader={(headerMode ?? "file") === "file"}
    />
  ),
});

export const LazyFilePreviewTabContent = defineSplit({
  id: "file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.FilePreviewTabContent,
    ),
  loading: (props) => (
    <FilePreviewLoading
      path={props.variant === "attachment" ? props.name : props.activePath}
      copyPath={
        props.variant === "attachment"
          ? null
          : props.variant === "host-scoped"
            ? props.activePath
            : (props.copyPath ?? null)
      }
    />
  ),
});
