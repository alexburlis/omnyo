import { defineSplit } from "@/lib/define-split";
import { ThreadMetadataLoadingSkeleton } from "@/components/secondary-panel/ThreadMetadataCard";
import type { ThreadDetailInspectorProps } from "./ThreadDetailInspectorBody";
import { chatFileDropSurfaceProps } from "@/lib/chat-file-drop";
import { memo, useState, type ComponentProps, type ReactNode } from "react";
import { PluginComposerHostScopeProvider } from "@/components/plugin/plugin-composer-host";
import { PluginThreadView } from "@/components/plugin/PluginThreadView";
import { SecondaryPanelLayout } from "@/components/secondary-panel/SecondaryPanelLayout";
import {
  LazyThreadSecondaryPanel,
  preloadThreadSecondaryPanel,
} from "@/components/secondary-panel/lazySecondaryPanelComponents";
import type { ThreadMetadataContentProps } from "@/components/secondary-panel/ThreadMetadataContent";
import {
  PageShellFooter,
  threadPageFrameClassName,
} from "@/components/ui/page-shell.js";
import { EditReview } from "./EditReview";
import { useThreadGit } from "./ThreadGitContext";
import { useThreadInspector } from "./thread-inspector-context";
import { resolveReplacement } from "@/lib/plugin-slot-resolvers";
import { usePluginSlots } from "@/lib/plugin-slots";
import { useChatWidthClassName } from "@/lib/chat-width-preference";
import { useOptionalPaneContext } from "./PaneContext";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { ThreadTimelinePane } from "./ThreadTimelinePane";

const ThreadDetailInspector = defineSplit<ThreadDetailInspectorProps>({
  id: "thread-detail-inspector",
  load: () =>
    import("./ThreadDetailInspectorBody").then(
      (module) => module.ThreadDetailInspectorBody,
    ),
  loading: ThreadMetadataLoadingSkeleton,
  mountWhen: (props) => props.isSecondaryPanelOpen && props.isInfoTab,
  keepMounted: true,
});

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
  decision?: ReactNode;
  header: ReactNode;
  isMetadataLoading: boolean;
  isSecondaryPanelOpen: boolean;
  isConversationCollapsed: boolean;
  isBoundedPane: boolean;
  onToggleSecondaryPanel: () => void;
  onToggleConversationCollapse: () => void;
  metadata: ThreadMetadataContentProps;
  secondaryPanel: ThreadSecondaryPanelProps;
  timeline: ThreadTimelinePaneProps;
  activeInspectorSubTab?: "details" | "comments";
  onActiveInspectorSubTabChange?: (tab: "details" | "comments") => void;
  commentFocusRequestCount?: number;
}

export const ThreadDetailSecondaryContent = memo(
  function ThreadDetailSecondaryContent(
    props: ThreadDetailSecondaryContentProps,
  ) {
    return (
      <PluginComposerHostScopeProvider>
        <ThreadDetailSecondaryContentBody {...props} />
      </PluginComposerHostScopeProvider>
    );
  },
);

function ThreadDetailSecondaryContentBody({
  footer,
  decision,
  header,
  isMetadataLoading,
  isSecondaryPanelOpen,
  isConversationCollapsed,
  isBoundedPane,
  onToggleSecondaryPanel,
  onToggleConversationCollapse,
  metadata,
  secondaryPanel,
  timeline,
  activeInspectorSubTab,
  onActiveInspectorSubTabChange,
  commentFocusRequestCount = 0,
}: ThreadDetailSecondaryContentProps) {
  const chatWidthClassName = useChatWidthClassName();
  const pane = useOptionalPaneContext();
  const isCompactViewport = useIsCompactViewport();
  const git = useThreadGit();
  const inspector = useThreadInspector();
  const { threadViews } = usePluginSlots();
  const hasPluginThreadView = resolveReplacement(threadViews).kind === "plugin";

  const [localSubTab, setLocalSubTab] = useState<"details" | "comments">(
    "details",
  );

  const { renderBrowserDeck, ...threadSecondaryPanelProps } = secondaryPanel;

  const metadataContent = isSecondaryPanelOpen ? (
    <ThreadDetailInspector
      metadata={metadata}
      git={git}
      inspector={inspector}
      threadId={timeline.threadId}
      isMetadataLoading={isMetadataLoading}
      isSecondaryPanelOpen={isSecondaryPanelOpen}
      isInfoTab={
        threadSecondaryPanelProps.activeTab == null ||
        threadSecondaryPanelProps.activeTab.kind === "thread-info"
      }
      activeInspectorSubTab={activeInspectorSubTab}
      localSubTab={localSubTab}
      setLocalSubTab={setLocalSubTab}
      onActiveInspectorSubTabChange={onActiveInspectorSubTabChange}
      commentFocusRequestCount={commentFocusRequestCount}
    />
  ) : null;

  const isInactiveSplitBody = pane?.isSplitPane === true && !pane.isFocused;

  const handlePreloadSecondaryPanel = () => {
    preloadThreadSecondaryPanel();
    void ThreadDetailInspector.preload();
  };

  return (
    <div
      className={threadPageFrameClassName(isBoundedPane)}
      data-chat-scroll-under={
        !isCompactViewport && !hasPluginThreadView ? "" : undefined
      }
      {...chatFileDropSurfaceProps}
    >
      <SecondaryPanelLayout
        open={isSecondaryPanelOpen}
        onToggle={onToggleSecondaryPanel}
        onClose={threadSecondaryPanelProps.onClose}
        onPreloadPanel={handlePreloadSecondaryPanel}
        panelGroupKey="thread-detail"
        widthThreadId={timeline.threadId}
        resetKey={timeline.threadId}
        drawerLabel="Thread details"
        drawerFallback={<ThreadMetadataLoadingSkeleton />}
        mainPanelId="thread-detail-timeline-panel"
        mainHeader={header}
        main={
          <div
            data-pane-inactive-content={isInactiveSplitBody ? "" : undefined}
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              isInactiveSplitBody && "opacity-[0.82]",
            )}
          >
            <PluginThreadView
              threadId={timeline.threadId}
              projectId={metadata.thread.projectId}
              defaultView={
                <ThreadTimelinePane
                  {...timeline}
                  footer={
                    <>
                      {hasPluginThreadView ? null : decision}
                      {footer}
                    </>
                  }
                />
              }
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
          </div>
        }
        collapse={{
          active: isConversationCollapsed,
          onToggle: onToggleConversationCollapse,
        }}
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
            inlinePanelToggle="hidden"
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
            editReview={
              metadata.workspaceStatus?.editReview ? (
                <EditReview status={metadata.workspaceStatus} />
              ) : null
            }
          />
        )}
      />
    </div>
  );
}
