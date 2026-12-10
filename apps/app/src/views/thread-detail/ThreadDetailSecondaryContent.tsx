import { chatFileDropSurfaceProps } from "@/lib/chat-file-drop";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { ThreadCommentsPanel } from "@/components/sharing/ThreadCommentsPanel";
import { useThreadComments } from "@/lib/sharing";
import { useTeamMe } from "@/lib/team";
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
import { resolveReplacement } from "@/lib/plugin-slot-resolvers";
import { usePluginSlots } from "@/lib/plugin-slots";
import { useChatWidthClassName } from "@/lib/chat-width-preference";
import { useOptionalPaneContext } from "./PaneContext";
import { ThreadTimelinePane } from "./ThreadTimelinePane";

type ThreadTimelinePaneProps = Omit<
  ComponentProps<typeof ThreadTimelinePane>,
  "footer" | "takeover"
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
  takeover?: ReactNode;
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
  activeInspectorSubTab?: "details" | "comments";
  onActiveInspectorSubTabChange?: (tab: "details" | "comments") => void;
  commentFocusRequestCount?: number;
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
  takeover,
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
  activeInspectorSubTab,
  onActiveInspectorSubTabChange,
  commentFocusRequestCount = 0,
}: ThreadDetailSecondaryContentProps) {
  const composerHost = usePluginComposerHost();
  const chatWidthClassName = useChatWidthClassName();
  const pane = useOptionalPaneContext();
  const git = useThreadGit();
  const inspector = useThreadInspector();
  const pluginSlots = usePluginSlots();
  const hasInfoSections = pluginSlots.threadInfoSections.length > 0;

  const hasPluginThreadView =
    resolveReplacement(pluginSlots.threadViews).kind === "plugin";

  const teamMe = useTeamMe().data;
  const hasTeam = Boolean(teamMe?.hasTeam);

  const commentsQuery = useThreadComments(timeline.threadId, {
    enabled: hasTeam,
  });

  const activeCommentCount = useMemo(
    () =>
      (commentsQuery.data?.comments ?? []).filter(
        (comment) => comment.deletedAt === null,
      ).length,
    [commentsQuery.data?.comments],
  );

  const showCommentsTab = hasTeam || activeCommentCount > 0;

  const [localSubTab, setLocalSubTab] = useState<"details" | "comments">(
    "details",
  );

  const effectiveSubTab = showCommentsTab
    ? (activeInspectorSubTab ?? localSubTab)
    : "details";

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

  const metadataContent = useMemo(() => {
    const detailsView =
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
      );

    if (!showCommentsTab) {
      return detailsView;
    }

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 border-b border-border-hairline px-3 py-2">
          <SegmentedControl
            ariaLabel="Thread panel view"
            size="sm"
            fullWidth
            value={effectiveSubTab}
            onValueChange={(nextTab) => {
              setLocalSubTab(nextTab);
              onActiveInspectorSubTabChange?.(nextTab);
            }}
            options={[
              { value: "details", label: "Details" },
              {
                value: "comments",
                label:
                  activeCommentCount > 0
                    ? `Comments (${activeCommentCount})`
                    : "Comments",
              },
            ]}
          />
        </div>
        {effectiveSubTab === "comments" ? (
          <ThreadCommentsPanel
            threadId={timeline.threadId}
            focusRequestCount={commentFocusRequestCount}
          />
        ) : (
          detailsView
        )}
      </div>
    );
  }, [
    activeCommentCount,
    commentFocusRequestCount,
    effectiveSubTab,
    git,
    hasForks,
    hasInfoSections,
    inspector,
    isMetadataLoading,
    metadata,
    onActiveInspectorSubTabChange,
    showCommentsTab,
    timeline.threadId,
  ]);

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
        mainTakeover={hasPluginThreadView ? undefined : takeover}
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
