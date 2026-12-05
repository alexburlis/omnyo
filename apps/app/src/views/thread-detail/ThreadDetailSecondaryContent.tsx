import { chatFileDropSurfaceProps } from "@/lib/chat-file-drop";
import { useMemo, type ComponentProps, type ReactNode } from "react";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PluginComposerHostScopeProvider,
  usePluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { PluginThreadView } from "@/components/plugin/PluginThreadView";
import { SecondaryPanelLayout } from "@/components/secondary-panel/SecondaryPanelLayout";
import { LazyThreadSecondaryPanel } from "@/components/secondary-panel/lazySecondaryPanelComponents";
import {
  ThreadMetadataCard,
  ThreadMetadataContent,
  hasAnyThreadMetadata,
  type ThreadMetadataContentProps,
} from "@/components/secondary-panel/ThreadMetadataContent";
import { DETAIL_GRID_CLASS } from "@/components/ui/detail-card.js";
import {
  PageShellFooter,
  threadPageFrameClassName,
} from "@/components/ui/page-shell.js";
import { useThreads } from "@/hooks/queries/thread-queries";
import { ThreadGitProvider, useThreadGit } from "./ThreadGitContext";
import {
  ThreadInspectorProvider,
  useThreadInspector,
} from "./thread-inspector-context";
import { usePluginSlots } from "@/lib/plugin-slots";
import { useChatWidthClassName } from "@/lib/chat-width-preference";
import { useOptionalPaneContext } from "./PaneContext";
import { ThreadTimelinePane } from "./ThreadTimelinePane";

type ThreadTimelinePaneProps = Omit<
  ComponentProps<typeof ThreadTimelinePane>,
  "footer"
>;

type ThreadSecondaryPanelProps = Omit<
  ComponentProps<typeof LazyThreadSecondaryPanel>,
  | "metadataContent"
  | "renderAsDrawer"
  | "isConversationCollapsed"
  | "onToggleConversationCollapse"
  | "renderBrowserDeck"
  | "drawerFallback"
> & {
  renderBrowserDeck?: (args: {
    activeBrowserTabId?: string | null;
    canHandleBrowserCommands?: boolean;
    canShowNativeBrowserView: boolean;
    onNativeFocus?: () => void;
  }) => ReactNode;
};

interface ThreadDetailSecondaryContentProps {
  footer: ReactNode;
  header: ReactNode;
  isMetadataLoading: boolean;
  isSecondaryPanelOpen: boolean;
  isConversationCollapsed: boolean;
  isBoundedPane: boolean;
  onToggleSecondaryPanel: () => void;
  onToggleConversationCollapse: () => void;
  renderHostedPanel: (panel: ReactNode) => ReactNode;
  metadata: ThreadMetadataContentProps;
  secondaryPanel: ThreadSecondaryPanelProps;
  timeline: ThreadTimelinePaneProps;
}

export function ThreadDetailSecondaryContent(
  props: ThreadDetailSecondaryContentProps,
) {
  return (
    <PluginComposerHostScopeProvider>
      <ThreadDetailSecondaryContentBody {...props} />
    </PluginComposerHostScopeProvider>
  );
}

function ThreadDetailSecondaryContentBody({
  footer,
  header,
  isMetadataLoading,
  isSecondaryPanelOpen,
  isConversationCollapsed,
  isBoundedPane,
  onToggleSecondaryPanel,
  onToggleConversationCollapse,
  renderHostedPanel,
  metadata,
  secondaryPanel,
  timeline,
}: ThreadDetailSecondaryContentProps) {
  const composerHost = usePluginComposerHost();
  const chatWidthClassName = useChatWidthClassName();
  const pane = useOptionalPaneContext();
  const git = useThreadGit();
  const inspector = useThreadInspector();
  const hasInfoSections = usePluginSlots().threadInfoSections.length > 0;
  const { renderBrowserDeck, ...threadSecondaryPanelProps } = secondaryPanel;

  const forksQuery = useThreads(
    {
      projectId: metadata.thread.projectId,
      sourceThreadId: metadata.thread.id,
      originKind: "fork",
      archived: false,
    },
    {
      enabled:
        isSecondaryPanelOpen &&
        (threadSecondaryPanelProps.activeTab == null ||
          threadSecondaryPanelProps.activeTab.kind === "thread-info"),
    },
  );

  const hasForks = (forksQuery.data?.length ?? 0) > 0;

  const metadataContent = useMemo(
    () =>
      hasAnyThreadMetadata(metadata, hasForks) || hasInfoSections ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ThreadGitProvider value={{ git, mergeBase: null }}>
            <ThreadInspectorProvider value={inspector}>
              <ThreadMetadataContent {...metadata} />
            </ThreadInspectorProvider>
          </ThreadGitProvider>
        </div>
      ) : isMetadataLoading ? (
        <ThreadMetadataLoadingSkeleton />
      ) : (
        <div className="px-4 pt-1 text-sm text-muted-foreground">
          No thread details available.
        </div>
      ),
    [git, hasForks, hasInfoSections, inspector, isMetadataLoading, metadata],
  );

  return (
    <div
      className={threadPageFrameClassName(isBoundedPane)}
      {...chatFileDropSurfaceProps}
    >
      <SecondaryPanelLayout
        open={isSecondaryPanelOpen}
        onToggle={onToggleSecondaryPanel}
        onClose={threadSecondaryPanelProps.onClose}
        panelGroupKey="thread-detail"
        resetKey={timeline.threadId}
        contentKey={timeline.threadId}
        drawerLabel="Thread details"
        drawerFallback={<ThreadMetadataLoadingSkeleton />}
        mainPanelId="thread-detail-timeline-panel"
        mainHeader={header}
        main={
          <PluginThreadView
            threadId={timeline.threadId}
            projectId={metadata.thread.projectId}
            defaultView={<ThreadTimelinePane {...timeline} footer={footer} />}
            transcript={<ThreadTimelinePane {...timeline} footer={null} />}
            composer={
              <PageShellFooter
                footerClassName="chat-prompt-box"
                maxWidthClassName={chatWidthClassName}
              >
                {footer}
              </PageShellFooter>
            }
          />
        }
        collapse={{
          active: isConversationCollapsed,
          onToggle: onToggleConversationCollapse,
        }}
        composerHost={composerHost}
        renderHostedPanel={renderHostedPanel}
        renderPanel={({
          presentation,
          canShowNativeBrowserView,
          isMainCollapsed,
          onToggleMainCollapse,
          resizablePanelId,
        }) => (
          <LazyThreadSecondaryPanel
            {...threadSecondaryPanelProps}
            appearance="inspector"
            inlinePanelToggle={
              pane?.secondaryPanelHost || isConversationCollapsed
                ? "button"
                : "hidden"
            }
            drawerFallback={<ThreadMetadataLoadingSkeleton />}
            renderBrowserDeck={(activeBrowserTabId, pane) =>
              renderBrowserDeck?.({
                activeBrowserTabId,
                canHandleBrowserCommands:
                  canShowNativeBrowserView && pane.isFocused,
                canShowNativeBrowserView,
                onNativeFocus: pane.onFocusPane,
              })
            }
            renderAsDrawer={presentation === "drawer"}
            isConversationCollapsed={
              presentation === "inline" && isMainCollapsed
            }
            onToggleConversationCollapse={onToggleMainCollapse}
            resizablePanelId={resizablePanelId}
            metadataContent={metadataContent}
          />
        )}
      />
    </div>
  );
}

const METADATA_SKELETON_ROW_VALUE_WIDTHS = ["w-40", "w-28", "w-36", "w-24"];

function ThreadMetadataLoadingSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ThreadMetadataCard>
        {METADATA_SKELETON_ROW_VALUE_WIDTHS.map((valueWidth, index) => (
          <div
            key={index}
            className={cn(DETAIL_GRID_CLASS, "items-center py-0.5")}
          >
            <Skeleton className="h-3 w-14 rounded-sm" />
            <Skeleton className={`h-3 ${valueWidth} max-w-full rounded-sm`} />
          </div>
        ))}
      </ThreadMetadataCard>
    </div>
  );
}
