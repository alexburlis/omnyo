import { ComposerPanelsProvider } from "@/components/promptbox/ComposerPanels";
import { isCompactSidebarDrawerShowing } from "@/components/ui/sidebar-mobile-drawer-visibility";
import { pendingSideChatTab, usePendingSideChat } from "./usePendingSideChat";
import { MobileNeedsYouProvider } from "@/components/thread/mobile-needs-you";
import { useDesktopMenuTitle } from "@/components/commands/AppCommandProvider";
import { usePublishVisiblePanel } from "@/lib/visible-app-context";
import { blocksTurn } from "@/components/thread/pending-interactions/interaction-request";
import { useProjectCommandCatalog } from "@/hooks/queries/project-queries";
import { useSidebarThreadEntry } from "@/lib/plugin-sidebar-hooks";
import { useQueryClient } from "@tanstack/react-query";
import {
  environmentPullRequestQueryKey,
  threadListQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  focusThreadViewScope,
  keepThreadView,
  releaseThreadViewScope,
  resolveThreadViewIntent,
  showThreadView,
  THREAD_VIEW_INTENT_DELAY_MS,
  useKeptThreadViews,
  useStableThreadViewOrder,
} from "@/lib/kept-thread-views";
import { KeptThreadLifecycleScope } from "@/lib/kept-thread-lifecycle";
import {
  AfterThreadReadPaint,
  ThreadInitialLoad,
  useThreadInitialLoadPending,
} from "@/components/thread/ThreadInitialLoad";
import {
  hasPersistedThreadTimelineDisplay,
  hasThreadOpenDisplay,
  peekPersistedThreadTimelineDisplay,
} from "@/hooks/cache-owners/thread-open-cache-owner";
import { getPanelTabHistoryKey } from "@/components/secondary-panel/recentlyClosedPanelTabs";
import type { ThreadTimelineAddToChatHandler } from "@/components/thread/timeline";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { nanoid } from "nanoid";
import { useSystemProviderInfo } from "@/hooks/queries/system-queries";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import { useAtom, useSetAtom } from "jotai";
import { useDesktopBrowserReveal } from "@/lib/use-desktop-browser-reveal";
import { atomWithStorage } from "jotai/utils";
import {
  isRunningThreadRuntimeDisplayStatus,
  type ThreadTimelineEditMessageHandler,
  type ThreadTimelineEditMessageTarget,
  type ThreadTimelineInlineMessageEditor,
  type ThreadTimelineForkMessageHandler,
  type ThreadTimelineLinkHandler,
  type ThreadTimelineLocalFileLink,
  type ThreadTimelineLocalFileLinkHandler,
  type TimelineTitleActionResolver,
  useThreadTimelineController,
} from "@/components/thread/timeline";
import { ThreadProviderContext } from "@/components/thread/thread-provider-context";
import {
  defaultAppSettings,
  resolveEnvironmentMergeBaseBranch,
  type ThreadListEntry,
  type ThreadWithRuntime,
} from "@omnyo/domain";
import type {
  PullRequestMergeMethod,
  TerminalSession,
  ThreadTimelineResponse,
  TimelineRow,
} from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { OmnyoHttpError } from "@/lib/sdk";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import {
  buildLocalFileContextMenuItems,
  matchingFileOpeners,
} from "@/components/ui/file-context-menu-items";
import type { ThreadSecondaryPanel as ThreadSecondaryPanelTab } from "@/lib/thread-secondary-panel";
import {
  PluginDetailPanelContext,
  usePluginDetailPanelState,
} from "@/components/plugin/plugin-detail-navigation";
import { useForkThreadFromMessage } from "@/hooks/useForkThreadFromMessage";
import { isThreadForkable, isThreadRead } from "@omnyo/client-core";
import { useRequestEnvironmentAction } from "../../hooks/mutations/environment-mutations";
import {
  useMarkThreadRead,
  useUpdateThread,
} from "../../hooks/mutations/thread-state-mutations";
import { hasWarmPromptEditor } from "@/components/promptbox/editor/prompt-editor-pool";
import {
  useCreateThreadQueuedMessage,
  useEditThreadMessage,
  useSendThreadMessageActions,
} from "../../hooks/mutations/thread-runtime-mutations";
import { useUpdateEnvironment } from "../../hooks/mutations/environment-mutations";
import {
  useEnvironment,
  getEnvironmentPullRequestFromResponse,
  useEnvironmentPullRequest,
  useEnvironmentWorkStatus,
} from "../../hooks/queries/environment-queries";
import { useChildThreadPendingAttention } from "../../hooks/queries/child-thread-pending-interactions";
import {
  didThreadDetailBootstrapRefreshAfterMount,
  useChildThreads,
  useProjectThreadSubset,
  useThread,
  useThreadDetailBootstrap,
  useThreadPluginBootstrap,
  useThreadPendingInteractions,
  useThreads,
  useThreadStorageLocation,
  type ProjectThreadSubsetFilters,
} from "../../hooks/queries/thread-queries";
import { isTransientReadError } from "@/hooks/queries/query-helpers";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { subscribeComposerFocusRequests } from "@/lib/composer-focus-requests";
import { ThreadGitActionDialog } from "@/components/dialogs/ThreadGitActionDialog";
import {
  PageShell,
  THREAD_TIMELINE_SHELL_PROPS,
  threadPageFrameClassName,
} from "@/components/ui/page-shell.js";
import { ThreadDetailPromptArea } from "./LazyThreadDetailPromptArea";
import { ThreadComposerPlaceholder } from "./ThreadComposerPlaceholder";
import { seedMarkdownImageBoxes } from "@/components/ui/markdown-image-box-memory";
import {
  recallComposerPanelsHeight,
  recallInlineCompanionHeight,
  rememberComposerBoxHeight,
  rememberComposerPanelsHeight,
  rememberDefaultComposerBoxHeight,
  rememberInlineCompanionHeight,
  rememberReadOnlyFooterHeight,
} from "@/lib/composer-footer-height-memory";
import { useChatWidthClassName } from "@/lib/chat-width-preference";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { RouteLoadingHeader } from "@/components/ui/route-loading-skeleton";
import { ThreadRouteLoadingSkeleton } from "./ThreadRouteLoadingSkeleton";
import { ThreadTimelineLoadingSkeleton } from "@/components/thread/timeline/ThreadTimelineLoadingSkeleton";
import { HEADER_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import type { PluginThreadActionsInlineItem } from "@omnyo/plugin-sdk";
import { ThreadActionsMenu } from "@/components/thread/ThreadActionsMenu";
import { toThreadActionTarget } from "@/lib/thread-actions/thread-action-target";
import { Button } from "@omnyo/shared-ui/button";
import { ThreadOwnerRecovery } from "@/components/thread/ThreadOwnerRecovery";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { PluginThreadHeaderActions } from "@/components/plugin/PluginThreadHeaderActions";

import {
  buildThreadHeaderMenuItems,
  THREAD_HEADER_ACTIONS_GROUP,
} from "./thread-header-menu-items";
import { ThreadWorkspaceOpenButton } from "@/components/thread/ThreadWorkspaceOpenButton";
import {
  formatEnvironmentDisplay,
  type EnvironmentDisplayHostContext,
} from "@omnyo/domain/core-ui";
import { assertNever } from "@omnyo/thread-view";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import { useDefaultRequestRename } from "@/lib/thread-actions/thread-action-registry";
import { SharePopover } from "@/components/sharing/SharePopover";
import { useTeamMe } from "@/lib/team";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useConnectionAwareQueryState } from "@/hooks/queries/connection-aware-query-state";
import { useThreadTerminals } from "@/hooks/queries/thread-terminal-queries";
import { usePanelBrowser } from "@/components/secondary-panel/usePanelBrowser";
import { usePanelPluginPanels } from "@/components/secondary-panel/usePanelPluginPanels";
import { usePanelFiles } from "@/components/secondary-panel/usePanelFiles";
import { usePanelTerminals } from "@/components/secondary-panel/usePanelTerminals";
import {
  findEnvironmentDisplayProvider,
  getEnvironmentWorkspaceSummaryDisplay,
  isHostAmbiguous,
} from "@/lib/environment-workspace-display";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { formatWorkspaceCheckoutDisplay } from "@/lib/workspace-checkout-display";
import {
  getAbsoluteDirname,
  isAbsoluteFilePathWithinRoot,
  resolveAbsoluteFilePath,
} from "@/lib/absolute-file-path";
import { getGitStatusDisplay } from "@/components/workspace/workspace-status";
import {
  selectWorkspaceChangedFilesSection,
  type WorkspaceChangedFileSelection,
} from "@/components/workspace/workspace-change-summary";
import { ThreadGoal } from "@/components/promptbox/banner/ThreadGoalCard";
import { resolveComposerWorkingState } from "@/components/promptbox/composer-activity";
import {
  ThreadCompanionHost,
  ThreadPaneTopOverlay,
} from "@/components/thread-companion/ThreadCompanions";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { hasThreadProvisioningFailure } from "@/lib/thread-provisioning-failure";
import {
  getMutationErrorMessage,
  showMutationErrorToast,
} from "@/lib/mutation-errors";
import { promptInputToDraft, type PromptDraftState } from "@omnyo/client-core";
import { createLocalStorageEnumStorage } from "@/lib/browser-storage";
import {
  getProjectComposeRoutePath,
  getThreadRoutePath,
  type ThreadRoutePathArgs,
} from "@/lib/route-paths";
import { useGitDiffPanel } from "@/components/secondary-panel/git-diff/useGitDiffPanel";
import {
  createGitDiffFixedTabDestination,
  GIT_DIFF_FIXED_TAB_REFERENCE,
} from "@/components/secondary-panel/git-diff/git-diff-fixed-tab-navigation";
import {
  createThreadInfoFixedTabDestination,
  THREAD_INFO_FIXED_TAB_REFERENCE,
} from "@/components/secondary-panel/thread-info-fixed-tab-navigation";
import { ComposerThreadDetailsContext } from "@/components/promptbox/ComposerThreadDetailsContext";
import {
  createThreadComposerDetails,
  ThreadDetailHeader,
} from "./ThreadDetailHeader";
import {
  buildThreadGit,
  ThreadGitProvider,
  type ThreadGitContextValue,
  type ThreadMergeBaseConfig,
} from "./ThreadGitContext";
import { ThreadInspectorProvider } from "./thread-inspector-context";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { PendingChatRoute } from "./PendingChatRoute";
import type {
  SentMessageEditExecutionOverrides,
  ThreadDetailSentMessageEdit,
} from "./ThreadDetailPromptArea";
import type { ThreadPromptParentThreadSection } from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { selectComposerChildThreads } from "@/components/promptbox/child-thread-activity";
import { ThreadDetailSecondaryContent } from "./ThreadDetailSecondaryContent";
import {
  DecisionTimelineProvider,
  type DecisionTimelineContextValue,
} from "@/components/thread/decision-view/DecisionTimelineContext";
import { ThreadDecisionViewLayer } from "@/components/thread/decision-view/ThreadDecisionViewLayer";
import { useThreadInboxReasonData } from "@/components/thread/ThreadInboxReason";
import { useSharingRealtimeSignals } from "@/lib/sharing";
import {
  useThreadSecondaryPanelDrawerVisibility,
  useThreadSecondaryPanelVisibility,
  type ThreadSecondaryPanelFileOpenOptions,
} from "./useThreadSecondaryPanelVisibility";
import {
  ThreadTimelineSurface,
  type HostConnectionNotice,
} from "@/components/thread/timeline/ThreadTimelineSurface";
import {
  shouldLoadThreadStorageFileList,
  useThreadStorageViewer,
} from "@/components/secondary-panel/useThreadStorageViewer";
import {
  getThreadConversationCollapsedAtom,
  widenSecondaryPanelForPreviewAtom,
} from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import { LazyFilePreviewTabContent } from "@/components/secondary-panel/lazySecondaryPanelComponents";
import { SecondaryPanelTabContentSwitch } from "@/components/secondary-panel/SecondaryPanelTabContentSwitch";
import {
  SIDE_CHAT_PLUGIN_ID,
  SIDE_CHAT_PLUGIN_PANEL_ACTION_ID,
} from "@/lib/side-chat-plugin";
import { buildSecondaryPanelRenderableTabs } from "@/components/secondary-panel/buildSecondaryPanelRenderableTabs";
import { usePluginPanelActions } from "@/components/plugin/PluginPanelActions";
import { PluginThreadPanelNavigationProvider } from "@/components/plugin/plugin-thread-panel-navigation";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import { AttachmentOpenerContext } from "@/components/secondary-panel/AttachmentOpenerContext";
import { usePluginSlots } from "@/lib/plugin-slots";
import { usePluginFrontendsSettledOnce } from "@/lib/plugin-frontend-boot-state";
import { INITIAL_TIMELINE_ROWS } from "@/components/thread/timeline/useInitialTimelineWindow";
import { timelineTailHasUnmeasuredMermaid } from "@/components/thread/timeline/unmeasured-tail-mermaid";
import { Icon } from "@omnyo/shared-ui/icon";
import { ProjectIcon } from "@/components/sidebar/ProjectFace";
import { ThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { CompactScrollTitle } from "@/components/thread/CompactScrollTitle";
import {
  getOmnyoDesktopInfo,
  isDesktopBrowserAvailable,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { onDesktopCloseWindowRequest } from "@/lib/desktop-close-window-request";
import { UrlOpenRoutingProvider } from "@/lib/url-open-routing";
import {
  AppNavigationHostProvider,
  type AppFixedTabOpenIntent,
} from "@/lib/app-navigation-host";
import { openAppFixedTabFromDestinations } from "@/lib/app-fixed-tab-navigation";
import { getFilePreviewLineRangeStart } from "@omnyo/client-core";
import {
  useThreadStorageBrowser,
  type ThreadStoragePathSelectHandler,
} from "@/components/secondary-panel/useThreadStorageBrowser";
import { useThreadFileTabs } from "@/components/secondary-panel/useThreadFileTabs";
import { useSecondaryPanelCommands } from "@/components/secondary-panel/useSecondaryPanelCommands";
import { useThreadOpenFileSignal } from "@/components/secondary-panel/useThreadOpenFileSignal";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import type { SecondaryPanelFixedTab } from "@/components/secondary-panel/ThreadSecondaryPanel";
import { useEnvironmentMergeBase } from "@/components/secondary-panel/git-diff/useEnvironmentMergeBase";
import { useThreadGitActions } from "./useThreadGitActions";
import { useThreadReadTracking } from "@/hooks/useThreadReadTracking";
import { useThreadUnreadDividerState } from "./useThreadUnreadDividerState";
import {
  buildOpenInEditorHandler,
  resolveEnvironmentOpenContext,
  resolveWorkspaceChangedFileOpenTarget,
  resolveThreadWorkspaceOpenPath,
} from "./threadWorkspaceOpenPath";
import {
  resolveThreadLocalFileLink,
  type ThreadLocalFileLinkResolution,
} from "@/lib/thread-local-file-links";
import {
  MarkdownLocalFileContextMenuContext,
  MarkdownLocalFileOpenTargetsContext,
  type MarkdownLinkRouting,
  type MarkdownLocalFileLinkRouting,
} from "@/components/ui/markdown-link-routing";
import {
  useFixedPanelTabsStorageMaintenance,
  useReconciledFixedPanelTabsState,
  useTouchFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs";
import {
  createGitDiffFixedPanelTab,
  createThreadInfoFixedPanelTab,
  type SecondaryFileFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { resolveGitDiffTabStatus } from "@/components/secondary-panel/gitDiffTabEligibility";
import { isRootThread } from "./threadParentSelectorOptions";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  getActiveFixedSecondaryTab,
  useSetThreadSecondaryPanelSelection,
  useToggleThreadSecondaryPanelSelection,
} from "./threadSecondaryPanelSelection";
import { useRouteState } from "@/hooks/useRouteState";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { useWindowRightPanel } from "@/components/layout/WindowRightPanelToggle";
import { usePaneContext } from "./PaneContext";
import { ThreadArchiveCommandHandler } from "./ThreadArchiveCommandHandler";
import { ThreadCopyLinkCommandHandler } from "./ThreadCopyLinkCommandHandler";
import { ThreadShelveCommandHandler } from "./ThreadShelveCommandHandler";

const EMPTY_PARENT_THREADS: readonly ThreadListEntry[] = [];

const EMPTY_PROJECT_THREAD_SUBSET_FILTERS =
  {} satisfies ProjectThreadSubsetFilters;

const EMPTY_TERMINAL_SESSIONS: readonly TerminalSession[] = [];

const DEFAULT_PULL_REQUEST_MERGE_METHOD: PullRequestMergeMethod = "merge";

const PULL_REQUEST_MERGE_METHOD_STORAGE_KEY = "omnyo.pullRequest.mergeMethod";

function isPullRequestMergeMethod(
  value: string,
): value is PullRequestMergeMethod {
  return value === "merge" || value === "squash" || value === "rebase";
}

const pullRequestMergeMethodAtom = atomWithStorage<PullRequestMergeMethod>(
  PULL_REQUEST_MERGE_METHOD_STORAGE_KEY,
  DEFAULT_PULL_REQUEST_MERGE_METHOD,
  createLocalStorageEnumStorage<PullRequestMergeMethod>(
    isPullRequestMergeMethod,
  ),
  { getOnInit: true },
);

type MergeBasePickerOpenChangeHandler = NonNullable<
  ThreadMergeBaseConfig["onPickerOpenChange"]
>;

type SecondaryPanelChangeHandler = (panel: ThreadSecondaryPanelTab) => void;

type OpenInEditorHandler = NonNullable<
  ReturnType<typeof buildOpenInEditorHandler>
>;

type OpenFilePreviewHandler = (relativePath: string) => void;

interface SentMessageEditSession {
  draft: PromptDraftState;
  execution: SentMessageEditExecutionOverrides;
  operationId: string;
  target: ThreadTimelineEditMessageTarget;
  threadId: string;
}

function hasTimelineRowId(
  rows: readonly TimelineRow[],
  rowId: string,
): boolean {
  return rows.some(
    (row) =>
      row.id === rowId ||
      (row.kind === "turn" &&
        row.children !== null &&
        hasTimelineRowId(row.children, rowId)),
  );
}

function getPullRequestMergeLoadingTitle(
  method: PullRequestMergeMethod,
): string {
  switch (method) {
    case "merge":
      return "Merging pull request";
    case "squash":
      return "Squash merging pull request";
    case "rebase":
      return "Rebase merging pull request";
  }
}

interface ThreadDetailViewPageProps {
  surface: "page";
}

interface ThreadDetailViewPaneProps extends ThreadRoutePathArgs {
  surface: "pane";
  timelineEnabled: boolean;
  visible?: boolean;
}

type ThreadDetailViewProps =
  | ThreadDetailViewPageProps
  | ThreadDetailViewPaneProps;

function buildHostConnectionNotice(
  thread: ThreadWithRuntime,
  hostName: string | null,
): HostConnectionNotice | null {
  if (thread.runtime.displayStatus !== "waiting-for-host") {
    return null;
  }

  return { label: `${hostName ?? "Host"} disconnected` };
}

function buildMarkdownPreviewLinkRouting(
  rootPath: string | null | undefined,
  baseDir: string | undefined,
  onOpenLink: ThreadTimelineLinkHandler,
  onOpenLocalFileLink: ThreadTimelineLocalFileLinkHandler,
): MarkdownLinkRouting {
  if (rootPath === null || rootPath === undefined) {
    return { onOpenLink };
  }

  const localFileRouting: MarkdownLocalFileLinkRouting = {
    absoluteLinks: { kind: "contained", rootPath },
    onOpenLink: onOpenLocalFileLink,
  };

  if (baseDir !== undefined) {
    localFileRouting.relativeLinks = { baseDir, rootPath };
  }

  return {
    localFile: localFileRouting,
    onOpenLink,
  };
}

function resolveHostFilePreviewLinkRootPath(
  baseDir: string | undefined,
  workspaceRootPath: string | null,
  threadStorageRootPath: string | null,
): string | null {
  if (baseDir === undefined) {
    return null;
  }

  for (const rootPath of [workspaceRootPath, threadStorageRootPath]) {
    if (
      rootPath !== null &&
      isAbsoluteFilePathWithinRoot({ candidatePath: baseDir, rootPath })
    ) {
      return rootPath;
    }
  }

  return null;
}

function ThreadDetailNotFound() {
  return (
    <PageShell contentClassName="min-h-full items-center justify-center">
      <p className="py-12 text-center text-sm text-destructive-text">
        Not found
      </p>
    </PageShell>
  );
}

function useThreadViewIntent(currentThreadId: string, isFocused: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!isFocused) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let pendingThreadId: string | null = null;
    let preparedThreadId: string | null = null;
    let touchOrigin: { threadId: string; x: number; y: number } | null = null;

    const prepareThreadView = (threadId: string) => {
      timer = null;

      const view = resolveThreadViewIntent(queryClient, threadId);

      if (view !== null) {
        preparedThreadId = threadId;
        keepThreadView(view);
      }
    };

    const handleIntent = (event: PointerEvent | FocusEvent) => {
      if (!(event.target instanceof Element)) return;

      const threadId =
        event.target
          .closest<HTMLElement>("[data-sidebar-thread-id]")
          ?.getAttribute("data-sidebar-thread-id") ?? null;

      if ("pointerType" in event && event.pointerType === "touch") {
        if (isCompactSidebarDrawerShowing()) {
          touchOrigin = null;

          return;
        }

        if (
          event.type === "pointerdown" &&
          event.isPrimary &&
          threadId !== null &&
          threadId !== currentThreadId
        ) {
          touchOrigin = { threadId, x: event.clientX, y: event.clientY };
        }

        return;
      }

      if (
        "pointerType" in event &&
        event.type === "pointerdown" &&
        (!event.isPrimary || event.button !== 0)
      ) {
        return;
      }

      const immediate = event.type !== "pointerover";

      if (threadId === pendingThreadId) {
        if (!immediate || preparedThreadId === threadId) return;
      } else {
        pendingThreadId = threadId;
        preparedThreadId = null;
      }

      if (timer !== null) clearTimeout(timer);
      timer = null;

      if (threadId === null || threadId === currentThreadId) return;

      if (immediate) prepareThreadView(threadId);
      else
        timer = setTimeout(
          () => prepareThreadView(threadId),
          THREAD_VIEW_INTENT_DELAY_MS,
        );
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (
        touchOrigin !== null &&
        Math.hypot(
          event.clientX - touchOrigin.x,
          event.clientY - touchOrigin.y,
        ) > 8
      ) {
        touchOrigin = null;
      }
    };

    const handlePointerCancel = () => {
      touchOrigin = null;
    };

    const handlePointerUp = (event: PointerEvent) => {
      const origin = touchOrigin;
      touchOrigin = null;

      if (
        event.pointerType !== "touch" ||
        isCompactSidebarDrawerShowing() ||
        origin === null ||
        !(event.target instanceof Element)
      ) {
        return;
      }

      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8) {
        return;
      }

      const threadId =
        event.target
          .closest<HTMLElement>("[data-sidebar-thread-id]")
          ?.getAttribute("data-sidebar-thread-id") ?? origin.threadId;

      if (
        threadId &&
        threadId !== currentThreadId &&
        preparedThreadId !== threadId
      ) {
        prepareThreadView(threadId);
      }
    };

    document.addEventListener("pointerover", handleIntent, {
      passive: true,
    });

    document.addEventListener("focusin", handleIntent);
    document.addEventListener("pointerdown", handleIntent, {
      passive: true,
    });
    document.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    document.addEventListener("pointerup", handlePointerUp, {
      passive: true,
    });
    document.addEventListener("pointercancel", handlePointerCancel, {
      passive: true,
    });

    return () => {
      document.removeEventListener("pointerover", handleIntent);
      document.removeEventListener("focusin", handleIntent);
      document.removeEventListener("pointerdown", handleIntent);
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("pointercancel", handlePointerCancel);

      if (timer !== null) clearTimeout(timer);
    };
  }, [currentThreadId, isFocused, queryClient]);
}

const KeptThreadDetailView = memo(function KeptThreadDetailView(
  props: ThreadRoutePathArgs & { timelineEnabled: boolean },
) {
  return <LoadingThreadDetailView {...props} />;
});

function KeptThreadDetailViews({
  projectId,
  threadId,
  timelineEnabled,
  visible = true,
}: ThreadRoutePathArgs & { timelineEnabled: boolean; visible?: boolean }) {
  const { paneId, isFocused } = usePaneContext();

  const current = useMemo(
    () => ({ projectId, threadId }),
    [projectId, threadId],
  );

  const kept = useKeptThreadViews(paneId, current);
  const views = useStableThreadViewOrder(kept);

  useThreadViewIntent(threadId, isFocused && visible);
  useEffect(() => {
    if (visible) showThreadView(paneId, current);
  }, [current, paneId, visible]);
  useEffect(() => {
    if (isFocused && visible) focusThreadViewScope(paneId);
  }, [isFocused, paneId, visible]);
  useEffect(() => () => releaseThreadViewScope(paneId), [paneId]);

  return views.map((view) => (
    <KeptThreadLifecycleScope
      key={view.threadId}
      visible={visible && view.threadId === threadId}
    >
      <KeptThreadDetailView
        projectId={view.projectId}
        threadId={view.threadId}
        timelineEnabled={visible && timelineEnabled}
      />
    </KeptThreadLifecycleScope>
  ));
}

function useDeferredThreadSupportReady(
  resetKey: string,
  immediatelyReady: boolean,
  delayMs: number,
): boolean {
  const [readyKey, setReadyKey] = useState<string | null>(() =>
    immediatelyReady ? resetKey : null,
  );

  useEffect(() => {
    if (immediatelyReady) {
      setReadyKey(resetKey);

      return;
    }

    if (readyKey === resetKey) return;

    const timer = setTimeout(() => {
      setReadyKey(resetKey);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [delayMs, immediatelyReady, readyKey, resetKey]);

  return immediatelyReady || readyKey === resetKey;
}

function RoutedThreadDetailView() {
  const { projectId, threadId } = useRouteState();

  if (!projectId || !threadId) {
    return <ThreadDetailNotFound />;
  }

  if (isPendingChatId(threadId))
    return <PendingChatRoute projectId={projectId} threadId={threadId} />;

  return (
    <KeptThreadDetailViews
      projectId={projectId}
      threadId={threadId}
      timelineEnabled
    />
  );
}

function isTrailingTerminalErrorRow(row: TimelineRow): boolean {
  if (row.kind !== "system") return false;

  return (
    row.systemKind === "error" ||
    row.systemKind === "reconnect" ||
    (row.systemKind === "operation" &&
      row.operationKind === "thread-interrupted")
  );
}

/**
 * Strips trailing terminal error rows while the unified recovery card owns displaying the failure.
 */
export function suppressTrailingTerminalErrorRows(
  rows: TimelineRow[],
  active: boolean,
): TimelineRow[] {
  if (!active || rows.length === 0) return rows;

  let end = rows.length;

  while (end > 0 && isTrailingTerminalErrorRow(rows[end - 1]!)) {
    end -= 1;
  }

  return end === rows.length ? rows : rows.slice(0, end);
}

export function ThreadDetailView(props: ThreadDetailViewProps) {
  if (props.surface === "pane") {
    if (isPendingChatId(props.threadId))
      return (
        <PendingChatRoute
          projectId={props.projectId}
          threadId={props.threadId}
        />
      );

    return (
      <KeptThreadDetailViews
        projectId={props.projectId}
        threadId={props.threadId}
        timelineEnabled={props.timelineEnabled}
        visible={props.visible ?? true}
      />
    );
  }

  return <RoutedThreadDetailView />;
}

function LoadingThreadDetailView(
  props: ThreadRoutePathArgs & { timelineEnabled: boolean },
) {
  const { isBoundedPane } = usePaneContext();
  const queryClient = useQueryClient();

  const timelineState = queryClient.getQueryState<ThreadTimelineResponse>(
    threadTimelineQueryKey(props.threadId),
  );

  const hasOpenDisplay = hasThreadOpenDisplay(
    queryClient,
    props.projectId,
    props.threadId,
  );

  const fallbackToPersistedDisplay =
    !hasOpenDisplay &&
    props.timelineEnabled &&
    timelineState?.fetchStatus !== "fetching" &&
    timelineState?.status === "error" &&
    hasPersistedThreadTimelineDisplay(props.threadId);

  const cachedRows = hasOpenDisplay
    ? timelineState?.data?.rows
    : fallbackToPersistedDisplay && typeof window !== "undefined"
      ? peekPersistedThreadTimelineDisplay({
          origin: window.location.origin,
          threadId: props.threadId,
        })?.rows
      : undefined;

  const initiallyReady =
    (hasOpenDisplay || fallbackToPersistedDisplay) &&
    !timelineTailHasUnmeasuredMermaid(cachedRows, INITIAL_TIMELINE_ROWS);

  return (
    <ThreadInitialLoad
      key={props.threadId}
      threadId={props.threadId}
      initiallyReady={initiallyReady}
      fallback={
        <ThreadRouteLoadingSkeleton isBoundedPane={isBoundedPane}>
          <ThreadTimelineLoadingSkeleton />
        </ThreadRouteLoadingSkeleton>
      }
    >
      <ThreadDetailViewInternal {...props} />
    </ThreadInitialLoad>
  );
}

function ThreadLoadFailure({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex w-full max-w-xl flex-col items-start gap-2 px-4 py-6 text-sm text-destructive-text"
    >
      <p>Couldn't load this thread.</p>
      {error ? (
        <ErrorDetail
          text={formatErrorForDisplay(error, "The server did not say why.")}
        />
      ) : null}
      {onRetry ? (
        <Button type="button" size="xs" variant="soft" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

function ThreadDetailViewInternal(
  props: ThreadRoutePathArgs & { timelineEnabled: boolean },
) {
  return (
    <MobileNeedsYouProvider>
      <ThreadDetailViewContent {...props} />
    </MobileNeedsYouProvider>
  );
}

function ThreadDetailViewContent(
  props: ThreadRoutePathArgs & { timelineEnabled: boolean },
) {
  const { projectId, threadId, timelineEnabled } = props;

  const { isFocused, navigateInPane, onRequestClose, isBoundedPane } =
    usePaneContext();

  const queryClient = useQueryClient();
  const navigate = useImmediateRouteNavigate();
  useFixedPanelTabsStorageMaintenance();
  const systemConfigQuery = useSystemConfig();
  const threadDetailBootstrapQuery = useThreadDetailBootstrap(threadId);
  useThreadPluginBootstrap(threadId);

  const hasThreadDetailBootstrapSettled =
    threadDetailBootstrapQuery.isSuccess || threadDetailBootstrapQuery.isError;

  const {
    data: thread,
    isFetching,
    isLoading: threadIsLoading,
    isLoadingError,
    isPlaceholderData,
    error,
    refetch: refetchThread,
  } = useThread(threadId, {
    enabled: hasThreadDetailBootstrapSettled,
    refetchOnMount: didThreadDetailBootstrapRefreshAfterMount(
      threadDetailBootstrapQuery,
    )
      ? false
      : true,
  });

  const handleRetryThreadLoad = useCallback(() => {
    void threadDetailBootstrapQuery.refetch();
    void refetchThread();
  }, [refetchThread, threadDetailBootstrapQuery]);

  const confirmedThreadNotFound =
    (threadDetailBootstrapQuery.error instanceof OmnyoHttpError &&
      threadDetailBootstrapQuery.error.status === 404) ||
    (error instanceof OmnyoHttpError && error.status === 404);

  const environmentQuery = useEnvironment(thread?.environmentId, {
    enabled: Boolean(thread?.environmentId),
  });

  const environment = environmentQuery.data;

  const bootstrapEnvironment =
    threadDetailBootstrapQuery.data?.id === threadId
      ? threadDetailBootstrapQuery.data.environment
      : null;

  const bootstrapEnvironmentHostId =
    bootstrapEnvironment && bootstrapEnvironment.id === thread?.environmentId
      ? bootstrapEnvironment.hostId
      : undefined;

  const environmentHostId = environment?.hostId ?? bootstrapEnvironmentHostId;

  const hostLifecycle =
    environment === undefined || environment.hostLifecycle === "active"
      ? null
      : environment.hostLifecycle;

  const executionUnavailable =
    hostLifecycle !== null || environment?.status === "destroyed";

  const gitDiffTabStatus = resolveGitDiffTabStatus({
    environmentId: thread?.environmentId ?? null,
    environmentIsGitRepo: environment?.isGitRepo,
    environmentLoadFailed: environmentQuery.isError,
    environmentOwnsPath: environment?.managed,
    hasResolvedThread: thread !== undefined,
    threadArchived: thread?.archivedAt != null || executionUnavailable,
  });

  const threadFixedViewTabs = useMemo(
    () => [
      createThreadInfoFixedPanelTab(),
      ...(gitDiffTabStatus === "ineligible"
        ? []
        : [createGitDiffFixedPanelTab()]),
    ],
    [gitDiffTabStatus],
  );

  const fixedPanelTabsState = useReconciledFixedPanelTabsState({
    fixedTabs: threadFixedViewTabs,
    isAuthoritative:
      gitDiffTabStatus === "eligible" || gitDiffTabStatus === "ineligible",
    panelStateId: threadId,
    syncThreadId: threadId,
  });

  const isPersistedSecondaryPanelOpen = fixedPanelTabsState.secondary.isOpen;

  const activeFixedSecondaryTab = getActiveFixedSecondaryTab({
    fixedPanelTabsState,
  });

  const openFixedSecondaryTab = isPersistedSecondaryPanelOpen
    ? activeFixedSecondaryTab
    : null;

  const activeFixedSecondaryTabId = activeFixedSecondaryTab?.id ?? null;
  const renderSecondaryPanelAsDrawer = useIsCompactViewport();
  const isCoarsePointer = usePointerCoarse();
  const chatWidthClassName = useChatWidthClassName();
  const hasThreadCompanions = usePluginSlots().threadCompanions.length > 0;
  const pluginFrontendsSettledOnce = usePluginFrontendsSettledOnce();

  const secondaryPanelDrawerVisibility =
    useThreadSecondaryPanelDrawerVisibility({
      isCompactViewport: renderSecondaryPanelAsDrawer,
      threadId,
    });

  const pluginDetails = usePluginDetailPanelState(
    threadId,
    isFocused,
    getPanelTabHistoryKey({
      environmentId: thread?.environmentId,
      fileOwnerThreadId: threadId ?? null,
      panelStateId: threadId ?? null,
    }),
  );

  const isWorkspacePanelOpen = renderSecondaryPanelAsDrawer
    ? secondaryPanelDrawerVisibility.isDrawerVisible
    : isPersistedSecondaryPanelOpen;

  const {
    pending: sideChatPending,
    runSideChat,
    dismiss: dismissSideChat,
  } = usePendingSideChat(threadId, activeFixedSecondaryTabId);

  const isSecondaryPanelOpen =
    sideChatPending ||
    isWorkspacePanelOpen ||
    pluginDetails.activePluginId !== null;

  const inspectorTab =
    activeFixedSecondaryTab?.kind === "thread-info" ||
    activeFixedSecondaryTab?.kind === "git-diff"
      ? activeFixedSecondaryTab.kind
      : activeFixedSecondaryTabId;

  const inspectorState = useMemo(
    () => ({
      open: isSecondaryPanelOpen,
      activeTab: isSecondaryPanelOpen
        ? pluginDetails.activePluginId === null
          ? inspectorTab
          : `plugin:${pluginDetails.activePluginId}`
        : null,
    }),
    [isSecondaryPanelOpen, pluginDetails.activePluginId, inspectorTab],
  );

  usePublishVisiblePanel({
    tab:
      pluginDetails.activePluginId === null
        ? activeFixedSecondaryTab
        : {
            kind: "marketplace-plugin-detail",
            id: pluginDetails.activePluginId,
          },
    isOpen: isSecondaryPanelOpen,
    isFocused,
  });

  const touchFixedPanelTabsState = useTouchFixedPanelTabsState(
    threadId,
    threadId,
  );

  const setThreadSecondaryPanel = useSetThreadSecondaryPanelSelection(
    threadId,
    threadId,
  );

  const toggleDefaultPersistedSecondaryPanel =
    useToggleThreadSecondaryPanelSelection(threadId, threadId);

  const threadQueryState = useConnectionAwareQueryState({
    hasResolvedData: thread !== undefined,
    isFetching: threadDetailBootstrapQuery.isFetching || isFetching,
    isLoadingError,
    isRecoverableLoadingError: isTransientReadError(error),
  });

  const threadOriginKind = thread?.originKind ?? null;

  const threadSourceThreadId =
    thread?.sourceThreadId ??
    (thread && threadOriginKind ? thread.parentThreadId : null);

  const ownerThreadId =
    thread?.parentThreadId ?? thread?.lifecycleOwnerThreadId;

  const ownerThreadQuery = useThread(ownerThreadId ?? "");
  const ownerThread = ownerThreadQuery.data;
  const parentThread = thread?.parentThreadId ? ownerThread : undefined;
  const { data: sourceThread } = useThread(threadSourceThreadId ?? "");

  const pendingInteractionsQuery = useThreadPendingInteractions(
    thread?.id ?? "",
    {
      enabled: threadQueryState.status === "ready" && Boolean(thread?.id),
    },
  );

  const pendingInteractions = pendingInteractionsQuery.data ?? [];
  const hasPendingInteraction = pendingInteractions.some(blocksTurn);

  const unreadDividerState = useThreadUnreadDividerState({
    routeThreadId: threadId,
    thread,
  });

  const [hasRequestedMergeBaseOptions, setHasRequestedMergeBaseOptions] =
    useState(false);

  const [shouldAutoFocusNewTab, setShouldAutoFocusNewTab] = useState(false);

  const hasTeam = useTeamMe().data?.hasTeam;
  const requestRenameDialog = useDefaultRequestRename();
  const [compactShareOpen, setCompactShareOpen] = useState(false);

  const handleNewTabAutoFocusHandled = useCallback(
    () => setShouldAutoFocusNewTab(false),
    [],
  );

  const shouldLoadThreadStorageFiles = shouldLoadThreadStorageFileList({
    hasThread: thread !== undefined,
    isSecondaryPanelOpen,
    activeTabKind:
      pluginDetails.activePluginId !== null
        ? null
        : sideChatPending
          ? pendingSideChatTab.kind
          : (activeFixedSecondaryTab?.kind ?? null),
    secondaryTabs: fixedPanelTabsState.secondary.tabs,
  });

  const { threadStorageFiles, threadStorageFilesError } =
    useThreadStorageViewer({
      fileListEnabled: shouldLoadThreadStorageFiles,
      threadId,
    });

  const threadStorageReady = useDeferredThreadSupportReady(
    threadId,
    isSecondaryPanelOpen,
    500,
  );

  const threadStorageLocationQuery = useThreadStorageLocation(threadId, {
    enabled:
      Boolean(thread?.environmentId) &&
      (isSecondaryPanelOpen ||
        (!renderSecondaryPanelAsDrawer && threadStorageReady)),
  });

  const threadStorageRootPath =
    threadStorageLocationQuery.data?.storageRootPath ?? null;

  const terminalsListQuery = useThreadTerminals(threadId, {
    enabled: isSecondaryPanelOpen,
  });

  const {
    activeBrowserTab,
    activeHostFileLineRange,
    activeHostFilePath,
    activeStorageFilePath,
    activeWorkspaceFilePath,
    browserTabs,
    clearActiveFileTabs,
    activateTab,
    closeTab,
    openTab,
    openPluginPanel,
    orderedSecondaryFileTabs,
    reopenClosedTab,
    reorderTab,
    selectFileSearchResult,
    updateBrowserTab,
  } = useThreadFileTabs({
    panelStateId: threadId,
    syncThreadId: threadId,
    environmentId: thread?.environmentId,
    onCloseLastTab: secondaryPanelDrawerVisibility.closeDrawer,
    storageFiles: threadStorageFiles,
    terminalSessions: terminalsListQuery.data?.sessions,
  });

  const panelBrowser = usePanelBrowser({
    available: isDesktopBrowserAvailable(),
    browserTabs,
    isFocused,
    openTab,
    reveal: secondaryPanelDrawerVisibility.openDrawer,
  });

  const openBrowser = panelBrowser.open;
  const openBrowserUrl = panelBrowser.openUrl;

  const pluginPanelActions = usePluginPanelActions({
    runSideChat,
    openPluginPanel,
    threadId,
  });

  const {
    fileOpeners: pluginFileOpeners,
    threadPanelActions: pluginThreadPanelActions,
  } = usePluginSlots();

  useThreadOpenFileSignal({
    threadId,
    environmentId: thread?.environmentId,
    openTab,
  });

  const panelFiles = usePanelFiles({
    available: true,
    openTab,
    reveal: secondaryPanelDrawerVisibility.openDrawer,
    scope: {
      threadId: thread?.id ?? null,
      environmentId: thread?.environmentId ?? null,
      hostId: environmentHostId ?? null,
    },
  });

  const openLiveFilePreview = panelFiles.openFilePreview;

  const openNewTab = useCallback(() => {
    openTab({ kind: "new-tab" });
  }, [openTab]);

  const isThreadRoot = isRootThread(thread);

  const [
    parentThreadsRequestedForThreadId,
    setParentThreadsRequestedForThreadId,
  ] = useState<string | null>(null);

  const shouldLoadParentThreads =
    threadQueryState.status === "ready" &&
    isThreadRoot &&
    parentThreadsRequestedForThreadId === thread?.id;

  const parentThreadSubsetQuery = useProjectThreadSubset({
    enabled: shouldLoadParentThreads,
    filters: EMPTY_PROJECT_THREAD_SUBSET_FILTERS,
    projectId,
  });

  const childThreadSubsetQuery = useChildThreads({
    enabled: threadQueryState.status === "ready" && Boolean(thread?.id),
    parentThreadId: thread?.id,
  });

  const handoffFilter = thread
    ? {
        archived: false as const,
        originKind: "handoff" as const,
        projectId: thread.projectId,
        sourceThreadId: thread.id,
      }
    : null;

  const hasCachedHandoffThreads =
    handoffFilter !== null &&
    queryClient.getQueryData(threadListQueryKey(handoffFilter)) !== undefined;

  const handoffThreadsReady = useDeferredThreadSupportReady(
    threadId,
    hasCachedHandoffThreads,
    250,
  );

  const handoffThreadsQuery = useThreads(
    handoffFilter ?? {
      archived: false,
      originKind: "handoff",
    },
    { enabled: threadQueryState.status === "ready" && handoffThreadsReady },
  );

  const parentThreads = useMemo(
    () =>
      shouldLoadParentThreads
        ? (parentThreadSubsetQuery.data ?? EMPTY_PARENT_THREADS)
        : EMPTY_PARENT_THREADS,
    [parentThreadSubsetQuery.data, shouldLoadParentThreads],
  );

  const handleParentSelectorOpenChange = useCallback(
    (open: boolean) => {
      if (open && thread?.id) {
        setParentThreadsRequestedForThreadId(thread.id);
      }
    },
    [thread?.id],
  );

  const handleRetryParentThreads = parentThreadSubsetQuery.retry;

  const {
    activePromptMode,
    activeThinking,
    activeWorkflows,
    activeBackgroundCommands,
    contextBoundarySeq,
    contextWindowUsage,
    goal,
    providerCommands,
    sessionOptions,
    hasPagedHistory,
    hasOlderTimelineRows,
    isCatchingUpTimeline,
    isLoadingOlderTimelineRows,
    loadOlderTimelineRows,
    modelFallback,
    pendingTodos,
    refetchLatestTimeline,
    timelineError,
    timelineLoading,
    isReadOnlyDisplay,
    imageDimensions,
    timelineRows,
    threadNotFound,
  } = useThreadTimelineController({
    threadId,
    enabled: timelineEnabled,
    notFound: confirmedThreadNotFound,
  });

  useLayoutEffect(() => {
    seedMarkdownImageBoxes(imageDimensions);
  }, [imageDimensions]);

  const completionWork = useSidebarThreadEntry(threadId)?.work ?? undefined;

  const completion =
    !isReadOnlyDisplay &&
    !isRunningThreadRuntimeDisplayStatus(
      thread?.runtime.displayStatus ?? "idle",
    )
      ? completionWork
      : undefined;

  const sendMessage = useSendThreadMessageActions();

  const goalCommands = useProjectCommandCatalog(
    {
      projectId,
      providerId: thread?.providerId,
      environmentId: thread?.environmentId ?? null,
      hostId: null,
    },
    { enabled: Boolean(goal && /[/$]/u.test(goal.objective)) },
  );

  const goalSkills = useMemo(
    () => [...(goalCommands.data?.commands ?? []), ...(providerCommands ?? [])],
    [goalCommands.data?.commands, providerCommands],
  );

  const editMessage = useEditThreadMessage();
  const createQueuedMessage = useCreateThreadQueuedMessage();
  const requestEnvironmentAction = useRequestEnvironmentAction();

  const [pullRequestMergeMethod, setPullRequestMergeMethod] = useAtom(
    pullRequestMergeMethodAtom,
  );

  const markThreadRead = useMarkThreadRead();
  const updateEnvironment = useUpdateEnvironment();

  const updateThread = useUpdateThread({
    errorMessage: "Failed to assign parent thread.",
  });

  const loadedTerminalSessions = terminalsListQuery.data?.sessions;
  const terminalSessions = loadedTerminalSessions ?? EMPTY_TERMINAL_SESSIONS;

  const terminalsById = useMemo(
    () => new Map(terminalSessions.map((session) => [session.id, session])),
    [terminalSessions],
  );

  const hostsQuery = useHosts({
    enabled:
      thread?.environmentId !== null && thread?.environmentId !== undefined,
  });

  const connectedHostIds = useMemo(
    () =>
      new Set(
        (hostsQuery.data ?? [])
          .filter((host) => host.status === "connected")
          .map((host) => host.id),
      ),
    [hostsQuery.data],
  );

  const resolvedThreadEnvironmentHost = useMemo(() => {
    const hosts = hostsQuery.data ?? [];

    if (!environmentHostId) return null;

    return hosts.find((host) => host.id === environmentHostId) ?? null;
  }, [environmentHostId, hostsQuery.data]);

  const hasMultipleMachines =
    selectHosts(hostsQuery.data, "persistent").length > 1;

  const threadEnvironmentHost = isHostAmbiguous(
    hasMultipleMachines,
    resolvedThreadEnvironmentHost?.type ?? null,
  )
    ? resolvedThreadEnvironmentHost
    : null;

  const hostConnectionNotice = useMemo(
    () =>
      thread
        ? buildHostConnectionNotice(thread, threadEnvironmentHost?.name ?? null)
        : null,
    [thread, threadEnvironmentHost],
  );

  const forkThreadFromMessage = useForkThreadFromMessage({
    isFocused,
    navigateInPane,
    sourceThread: thread ?? null,
  });

  const handleForkMessage = useCallback<ThreadTimelineForkMessageHandler>(
    (target) => {
      void forkThreadFromMessage(target);
    },
    [forkThreadFromMessage],
  );

  const threadProviderInfo = useSystemProviderInfo(
    environmentHostId !== undefined
      ? {
          enabled: thread !== undefined,
          hostId: environmentHostId,
          providerId: thread?.providerId,
        }
      : {
          enabled:
            thread !== undefined &&
            (!thread.environmentId || environmentQuery.isError),
          providerId: thread?.providerId,
        },
  );

  const threadProviderPluginId = threadProviderInfo?.pluginId ?? null;

  const threadProviderContextValue = useMemo(
    () => ({
      providerId: thread?.providerId ?? null,
      pluginId: threadProviderPluginId,
    }),
    [thread?.providerId, threadProviderPluginId],
  );

  const isForkAvailable = isThreadForkable(
    thread ?? null,
    threadProviderInfo?.capabilities.supportsFork ?? false,
  );

  const dismissCompactKeyboard = useCallback(() => {
    if (!renderSecondaryPanelAsDrawer) {
      return;
    }

    const activeElement = document.activeElement;

    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }
  }, [renderSecondaryPanelAsDrawer]);

  const selectionPromptDraftProjectId = thread?.projectId ?? projectId;
  const selectionPromptDraftThreadId = thread?.id ?? "";

  const selectionPromptDraft = useMemo(
    () =>
      getPromptDraftAccessor({
        kind: "thread",
        projectId: selectionPromptDraftProjectId,
        threadId: selectionPromptDraftThreadId,
      }),
    [selectionPromptDraftProjectId, selectionPromptDraftThreadId],
  );

  const [composerFocusRequestNonce, setComposerFocusRequestNonce] = useState(0);

  const [sentMessageEditSession, setSentMessageEditSession] =
    useState<SentMessageEditSession | null>(null);

  const [sentMessageEditHostElement, setSentMessageEditHostElement] =
    useState<HTMLDivElement | null>(null);

  const activeSentMessageEditSession =
    sentMessageEditSession?.threadId === thread?.id
      ? sentMessageEditSession
      : null;

  const canEditSentMessages =
    thread !== undefined &&
    (threadProviderInfo?.capabilities.supportsSessionRewind ?? false) &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    !hasPendingInteraction &&
    sentMessageEditSession === null &&
    !createQueuedMessage.isPending &&
    !editMessage.isPending &&
    !(timelineLoading && timelineRows.length === 0) &&
    activeWorkflows.length === 0 &&
    thread.activeBackgroundAgentCount === 0 &&
    activeBackgroundCommands.length === 0;

  const sentMessageEditEntryRef = useRef({ canEditSentMessages, thread });
  sentMessageEditEntryRef.current = { canEditSentMessages, thread };

  const handleEditSentMessage = useCallback<ThreadTimelineEditMessageHandler>(
    (target: ThreadTimelineEditMessageTarget) => {
      const current = sentMessageEditEntryRef.current;

      if (!current.thread || !current.canEditSentMessages) {
        return;
      }

      const editDraft = promptInputToDraft(target.input);
      setSentMessageEditHostElement(null);
      setSentMessageEditSession({
        draft: editDraft,
        execution: {},
        operationId: nanoid(),
        target,
        threadId: current.thread.id,
      });
    },
    [],
  );

  const sentMessageEditThreadId = sentMessageEditSession?.threadId ?? null;

  const sentMessageEditTargetMessageId =
    sentMessageEditSession?.target.messageId ?? null;

  const currentThreadId = thread?.id ?? null;

  const sentMessageEditTargetStillPresent =
    sentMessageEditThreadId === currentThreadId &&
    sentMessageEditTargetMessageId !== null
      ? hasTimelineRowId(timelineRows, sentMessageEditTargetMessageId)
      : true;

  const shouldDiscardMissingSentMessageEdit =
    sentMessageEditThreadId !== null &&
    sentMessageEditThreadId === currentThreadId &&
    !timelineLoading &&
    !sentMessageEditTargetStillPresent;

  useEffect(() => {
    if (!shouldDiscardMissingSentMessageEdit) {
      return;
    }

    setSentMessageEditHostElement(null);
    setSentMessageEditSession(null);
    appToast.warning("The message being edited is no longer available.");
  }, [shouldDiscardMissingSentMessageEdit]);

  const activeSentMessageEditOperationId =
    activeSentMessageEditSession?.operationId ?? null;

  const updateSentMessageEditDraft = useCallback(
    (update: (current: PromptDraftState) => PromptDraftState) => {
      setSentMessageEditSession((current) =>
        current?.operationId === activeSentMessageEditOperationId
          ? { ...current, draft: update(current.draft) }
          : current,
      );
    },
    [activeSentMessageEditOperationId],
  );

  const updateSentMessageEditExecution = useCallback(
    (
      update: (
        current: SentMessageEditExecutionOverrides,
      ) => SentMessageEditExecutionOverrides,
    ) => {
      setSentMessageEditSession((current) =>
        current?.operationId === activeSentMessageEditOperationId
          ? { ...current, execution: update(current.execution) }
          : current,
      );
    },
    [activeSentMessageEditOperationId],
  );

  const closeSentMessageEdit = useCallback((operationId: string) => {
    setSentMessageEditSession((current) =>
      current?.operationId === operationId ? null : current,
    );
  }, []);

  const cancelSentMessageEdit = useCallback(() => {
    if (!activeSentMessageEditSession) {
      return;
    }

    closeSentMessageEdit(activeSentMessageEditSession.operationId);
  }, [activeSentMessageEditSession, closeSentMessageEdit]);

  const submitSentMessageEdit = useCallback<
    ThreadDetailSentMessageEdit["onSubmit"]
  >(
    (target) => {
      if (!activeSentMessageEditSession) {
        return;
      }

      const session = activeSentMessageEditSession;
      const execution = target.execution;
      closeSentMessageEdit(session.operationId);
      void editMessage
        .mutateAsync({
          id: session.threadId,
          messageId: session.target.messageId,
          operationId: session.operationId,
          expectedRequestSequence: session.target.expectedRequestSequence,
          input: target.input,
          ...(execution
            ? {
                model: execution.model,
                permissionMode: execution.permissionMode,
                reasoningLevel: execution.reasoningLevel,
                executionInputSources: execution.executionInputSources,
                ...(execution.supportsServiceTier && execution.serviceTier
                  ? { serviceTier: execution.serviceTier }
                  : {}),
              }
            : {}),
        })
        .catch((error) => {
          setSentMessageEditSession((current) => current ?? session);
          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to edit the message",
            lifecycleOperation: "edit_message",
          });
        });
    },
    [activeSentMessageEditSession, closeSentMessageEdit, editMessage],
  );

  const activeSentMessageEditTargetMessageId =
    activeSentMessageEditSession?.target.messageId ?? null;

  const inlineMessageEditor = useMemo<
    ThreadTimelineInlineMessageEditor | undefined
  >(
    () =>
      activeSentMessageEditTargetMessageId !== null
        ? {
            messageId: activeSentMessageEditTargetMessageId,
            onHostElementChange: setSentMessageEditHostElement,
          }
        : undefined,
    [activeSentMessageEditTargetMessageId],
  );

  const sentMessageEdit = useMemo<ThreadDetailSentMessageEdit | undefined>(
    () =>
      activeSentMessageEditSession
        ? {
            draft: activeSentMessageEditSession.draft,
            execution: activeSentMessageEditSession.execution,
            hostElement: sentMessageEditHostElement,
            isSubmitting: editMessage.isPending,
            operationId: activeSentMessageEditSession.operationId,
            onCancel: cancelSentMessageEdit,
            onSubmit: submitSentMessageEdit,
            updateDraft: updateSentMessageEditDraft,
            updateExecution: updateSentMessageEditExecution,
          }
        : undefined,
    [
      activeSentMessageEditSession,
      cancelSentMessageEdit,
      editMessage.isPending,
      sentMessageEditHostElement,
      submitSentMessageEdit,
      updateSentMessageEditDraft,
      updateSentMessageEditExecution,
    ],
  );

  useEffect(
    () =>
      subscribeComposerFocusRequests(selectionPromptDraft.storageKey, () =>
        setComposerFocusRequestNonce((nonce) => nonce + 1),
      ),
    [selectionPromptDraft.storageKey],
  );

  const composerActions = useMemo(
    () =>
      createCoreComposerActions({
        ...selectionPromptDraft,
        focus: () => setComposerFocusRequestNonce((nonce) => nonce + 1),
      }),
    [selectionPromptDraft],
  );

  const handleSelectionAddToChat = useCallback<ThreadTimelineAddToChatHandler>(
    (text, attachments, mentions) => {
      dismissCompactKeyboard();
      composerActions.addQuote(text, attachments, mentions);
      composerActions.focus();
    },
    [composerActions, dismissCompactKeyboard],
  );

  const canUseGitUi = !executionUnavailable && gitDiffTabStatus === "eligible";

  const canCreateTerminal =
    !executionUnavailable &&
    thread?.environmentId !== null &&
    thread?.environmentId !== undefined &&
    environment?.status === "ready" &&
    connectedHostIds.has(environment.hostId);

  const { providers: registeredEnvironmentProviders } =
    useSystemEnvironmentProviders();

  const environmentMergeBaseBranch =
    resolveEnvironmentMergeBaseBranch(environment);

  const {
    clearPendingGitDiffIntent,
    closeThreadSecondaryPanel,
    isLoadingMergeBaseBranchOptions,
    mergeBaseBranchOptions,
    mergeBaseRemoteBranchOptions,
    openCommitDiff: openPersistedCommitDiff,
    openDiffFile: openPersistedDiffFile,
    openThreadDiffPanel: openPersistedDiffPanel,
    pendingGitDiffCommitSha,
    pendingGitDiffScrollPath,
    requestedMergeBaseBranch,
    selectedMergeBaseBranch,
    selectedMergeBaseBranchRef,
    setMergeBaseBranchSearchQuery,
    setSelectedMergeBaseBranch,
  } = useGitDiffPanel({
    activeSecondaryTab: openFixedSecondaryTab,
    clearActiveFileTabs,
    defaultMergeBaseBranch: environmentMergeBaseBranch,
    environmentId: canUseGitUi
      ? (thread?.environmentId ?? undefined)
      : undefined,
    mergeBaseBranchOptionsEnabled: hasRequestedMergeBaseOptions,
    setThreadSecondaryPanel,
    threadId,
  });

  const {
    closePanel: closeWorkspacePanel,
    openCommitDiff: openGitDiffCommitDestination,
    openCompactDrawer,
    openDiffFile: openGitDiffFileDestination,
    openDiffPanel: openGitDiffDestination,
    openHostFile,
    openPanel: openFixedViewDestination,
    openStorageFile,
    openWorkspaceFile,
    togglePanel: toggleWorkspacePanel,
  } = useThreadSecondaryPanelVisibility({
    closePersistedPanel: closeThreadSecondaryPanel,
    drawerVisibility: secondaryPanelDrawerVisibility,
    isPersistedOpen: isPersistedSecondaryPanelOpen,
    isCompactViewport: renderSecondaryPanelAsDrawer,
    openPersistedCommitDiff,
    openPersistedDiffFile,
    openPersistedDiffPanel,
    openPersistedHostFile: panelFiles.openHostFile,
    openPersistedPanel: setThreadSecondaryPanel,
    openPersistedStorageFile: panelFiles.openStorageFile,
    openPersistedWorkspaceFile: panelFiles.openWorkspaceFile,
    togglePersistedPanel: toggleDefaultPersistedSecondaryPanel,
  });

  const dismissPluginDetails = pluginDetails.dismiss;

  const closeSecondaryPanel = useCallback(() => {
    dismissSideChat();
    dismissPluginDetails();
    closeWorkspacePanel();
  }, [dismissPluginDetails, dismissSideChat, closeWorkspacePanel]);

  const toggleSecondaryPanel = useCallback(() => {
    if (sideChatPending || pluginDetails.activePluginId !== null)
      closeSecondaryPanel();
    else toggleWorkspacePanel();
  }, [
    sideChatPending,
    pluginDetails.activePluginId,
    closeSecondaryPanel,
    toggleWorkspacePanel,
  ]);

  const fixedTabDestinations = useMemo(
    () => [
      createThreadInfoFixedTabDestination(() =>
        openFixedViewDestination("thread-info"),
      ),
      createGitDiffFixedTabDestination({
        eligible: canUseGitUi,
        openCommit: openGitDiffCommitDestination,
        openFile: openGitDiffFileDestination,
        openOrdinary: openGitDiffDestination,
      }),
    ],
    [
      canUseGitUi,
      openFixedViewDestination,
      openGitDiffCommitDestination,
      openGitDiffDestination,
      openGitDiffFileDestination,
    ],
  );

  const openFixedTab = useCallback(
    (intent: AppFixedTabOpenIntent): boolean =>
      openAppFixedTabFromDestinations(fixedTabDestinations, intent),
    [fixedTabDestinations],
  );

  const openSecondaryPanel = useCallback(
    (panel: ThreadSecondaryPanelTab) =>
      openFixedTab({
        surface: { kind: "current" },
        tab:
          panel === "git-diff"
            ? GIT_DIFF_FIXED_TAB_REFERENCE
            : THREAD_INFO_FIXED_TAB_REFERENCE,
      }),
    [openFixedTab],
  );

  useSharingRealtimeSignals({
    resourceKind: "thread",
    resourceId: threadId,
  });

  const [inspectorSubTabState, setInspectorSubTabState] = useState<{
    threadId: string;
    tab: "details" | "comments";
  }>({ threadId, tab: "details" });

  const [commentFocusRequestCount, setCommentFocusRequestCount] = useState(0);

  const activeInspectorSubTab =
    inspectorSubTabState.threadId === threadId
      ? inspectorSubTabState.tab
      : "details";

  const handleInspectorSubTabChange = useCallback(
    (tab: "details" | "comments") => {
      setInspectorSubTabState({ threadId, tab });
    },
    [threadId],
  );

  const handleReplyWithComment = useCallback(() => {
    setInspectorSubTabState({ threadId, tab: "comments" });
    setCommentFocusRequestCount((count) => count + 1);
    openSecondaryPanel("thread-info");

    if (renderSecondaryPanelAsDrawer) {
      openCompactDrawer();
    }
  }, [
    openCompactDrawer,
    openSecondaryPanel,
    renderSecondaryPanelAsDrawer,
    threadId,
  ]);

  const openSecondaryPanelDiffPanel = useCallback(
    () =>
      openFixedTab({
        surface: { kind: "current" },
        tab: GIT_DIFF_FIXED_TAB_REFERENCE,
      }),
    [openFixedTab],
  );

  const openSecondaryPanelDiffFile = useCallback(
    (path: string) =>
      openFixedTab({
        surface: { kind: "current" },
        tab: GIT_DIFF_FIXED_TAB_REFERENCE,
        target: { kind: "file", path },
      }),
    [openFixedTab],
  );

  const openSecondaryPanelCommitDiff = useCallback(
    (sha: string) =>
      openFixedTab({
        surface: { kind: "current" },
        tab: GIT_DIFF_FIXED_TAB_REFERENCE,
        target: { kind: "commit", sha },
      }),
    [openFixedTab],
  );

  const openTimelinePanel = usePanelPluginPanels({
    actions: pluginThreadPanelActions,
    isFocused,
    openPluginPanel,
    reveal: openCompactDrawer,
    slot: "threadPanelAction",
  });

  const handleOpenTimelinePluginPanel = useMemo(
    () =>
      Object.assign(
        (...args: Parameters<typeof openTimelinePanel>) =>
          openTimelinePanel(...args),
        { runSideChat },
      ),
    [runSideChat, openTimelinePanel],
  );

  const acceptsThreadTerminal = useCallback(
    (session: TerminalSession) => session.threadId === threadId,
    [threadId],
  );

  const terminals = usePanelTerminals({
    sessions: loadedTerminalSessions,
    panelStateId: threadId,
    syncThreadId: threadId,
    createTarget:
      canCreateTerminal && threadId !== undefined
        ? { kind: "thread", threadId }
        : null,
    isFocused,
    acceptsSession: acceptsThreadTerminal,
    tabsCarryTarget: false,
    reveal: openCompactDrawer,
    onCloseLastTab: secondaryPanelDrawerVisibility.closeDrawer,
  });

  const onAfterOpenNewTab = useCallback(() => {
    setShouldAutoFocusNewTab(true);
  }, []);

  const {
    appNavigationCapabilities,
    handleActivateFileTab,
    handleCloseWindowRequest,
    handleOpenNewTab,
    handleSelectFileSearchResult,
    openAttachment,
    renderBrowserDeck,
  } = useSecondaryPanelCommands({
    isFocused,
    isPanelOpen: isSecondaryPanelOpen,
    activeTab: sideChatPending ? pendingSideChatTab : activeFixedSecondaryTab,
    pluginDetails,
    terminals,
    openTab,
    openNewTab,
    reopenClosedTab,
    closeTab: sideChatPending ? dismissSideChat : closeTab,
    closePanel: closeSecondaryPanel,
    activateTab,
    selectFileSearchResult,
    reveal: openCompactDrawer,
    onAfterOpenNewTab,
    openFilePreview: openLiveFilePreview,
    openFixedTab,
    browserDeck: {
      activeBrowserTabId: activeBrowserTab?.id ?? null,
      browserTabs,
      environmentId: thread?.environmentId ?? null,
      panelBrowser,
      threadId: thread?.id ?? null,
      updateBrowserTab,
    },
  });

  const widenPanelForPreview = useSetAtom(widenSecondaryPanelForPreviewAtom);

  const handleRevealBrowserTab = useCallback(
    (tabId: string) => {
      handleActivateFileTab(tabId);
      widenPanelForPreview(threadId);
    },
    [handleActivateFileTab, threadId, widenPanelForPreview],
  );

  useDesktopBrowserReveal({
    threadId,
    isFocused,
    browserTabs,
    activateTab: handleRevealBrowserTab,
  });

  const handleSelectStorageBrowserPath =
    useCallback<ThreadStoragePathSelectHandler>(
      (path) => {
        openStorageFile({
          lineRange: null,
          path,
        });
      },
      [openStorageFile],
    );

  const storageBrowserController = useThreadStorageBrowser({
    files: threadStorageFiles?.files,
    onSelectPath: handleSelectStorageBrowserPath,
    selectedPath: activeStorageFilePath,
    threadId,
  });

  const [storedConversationCollapsed, setStoredConversationCollapsed] = useAtom(
    getThreadConversationCollapsedAtom(threadId),
  );

  const isConversationCollapsed = storedConversationCollapsed;

  const toggleConversationCollapse = useCallback(() => {
    setStoredConversationCollapsed((collapsed) => !collapsed);
  }, [setStoredConversationCollapsed]);

  useEffect(() => {
    setHasRequestedMergeBaseOptions(false);
  }, [thread?.environmentId]);

  const handleMergeBasePickerOpenChange =
    useCallback<MergeBasePickerOpenChangeHandler>((open) => {
      if (open) {
        setHasRequestedMergeBaseOptions(true);
      }
    }, []);

  const handleSecondaryPanelChange = useCallback<SecondaryPanelChangeHandler>(
    (panel) => {
      dismissSideChat();
      clearActiveFileTabs();
      openSecondaryPanel(panel);
    },
    [clearActiveFileTabs, dismissSideChat, openSecondaryPanel],
  );

  const secondaryPanelFixedTabs = useMemo<readonly SecondaryPanelFixedTab[]>(
    () =>
      threadFixedViewTabs.map((tab) =>
        tab.kind === "thread-info"
          ? {
              ariaLabel: "Show thread info panel",
              label: "Info",
              leadingVisual: <Icon name="Info" />,
              onSelect: () => handleSecondaryPanelChange("thread-info"),
              tab,
              title: "Thread info",
            }
          : {
              ariaLabel: "Show diff panel",
              label: "Diff",
              leadingVisual: <Icon name="FileDiff" />,
              onSelect: () => handleSecondaryPanelChange("git-diff"),
              tab,
              title: "Diff",
            },
      ),
    [handleSecondaryPanelChange, threadFixedViewTabs],
  );

  const navigateInPaneRef = useLatestRef(navigateInPane);

  const resolveMentionLink = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind === "thread") {
        const targetProjectId = resource.projectId ?? projectId;

        if (!targetProjectId) return null;

        return () =>
          navigateInPaneRef.current({
            projectId: targetProjectId,
            threadId: resource.threadId,
          });
      }

      if (resource.kind === "project") {
        return () => navigate(getProjectComposeRoutePath(resource.projectId));
      }

      if (resource.kind === "attachment") {
        const attachmentProjectId = projectId;

        if (!attachmentProjectId) return null;

        return () =>
          openAttachment({
            name: resource.label,
            path: resource.path,
            projectId: attachmentProjectId,
          });
      }

      if (resource.kind !== "path" || resource.entryKind !== "file") {
        return null;
      }

      if (resource.source === "thread-storage") {
        return () =>
          openStorageFile({
            lineRange: null,
            path: resource.path,
          });
      }

      if (!thread?.environmentId) return null;

      return () =>
        openWorkspaceFile({
          lineRange: null,
          path: resource.path,
          source: { kind: "working-tree" },
          statusLabel: null,
        });
    },
    [
      openAttachment,
      navigate,
      navigateInPaneRef,
      openStorageFile,
      openWorkspaceFile,
      projectId,
      thread?.environmentId,
    ],
  );

  useEffect(() => {
    if (!isFocused) {
      return;
    }

    const desktopInfo = getOmnyoDesktopInfo();

    if (
      desktopInfo === null ||
      desktopInfo.onAppCommand !== undefined ||
      desktopInfo.onOpenNewTab === undefined
    ) {
      return;
    }

    return desktopInfo.onOpenNewTab(handleOpenNewTab);
  }, [handleOpenNewTab, isFocused]);

  useAppCommandHandler("panel.toggle", () => {
    if (!isFocused) return false;
    toggleSecondaryPanel();

    return true;
  });
  useWindowRightPanel({ isOpen: isSecondaryPanelOpen, enabled: isFocused });
  useAppCommandHandler("panel.fullScreen.toggle", () => {
    if (!isFocused || !isSecondaryPanelOpen || renderSecondaryPanelAsDrawer) {
      return false;
    }

    toggleConversationCollapse();

    return true;
  });
  useAppCommandHandler("panel.close", () => {
    if (!isFocused) return false;

    return handleCloseWindowRequest();
  });
  useDesktopMenuTitle(
    "diff.toggle",
    isSecondaryPanelOpen && activeFixedSecondaryTab?.kind === "git-diff"
      ? "Hide Diff"
      : "Show Diff",
    isFocused,
  );
  useAppCommandHandler("diff.toggle", () => {
    if (!isFocused || !canUseGitUi) {
      return false;
    }

    if (isSecondaryPanelOpen && activeFixedSecondaryTab?.kind === "git-diff") {
      closeSecondaryPanel();
    } else {
      openSecondaryPanelDiffPanel();
    }

    return true;
  });
  useEffect(() => {
    if (!isFocused) {
      return;
    }

    return onDesktopCloseWindowRequest(handleCloseWindowRequest);
  }, [handleCloseWindowRequest, isFocused]);

  const handleChangedFileClick = useCallback(
    (selection: WorkspaceChangedFileSelection) => {
      const openTarget = resolveWorkspaceChangedFileOpenTarget(selection);

      if (openTarget.kind === "preview") {
        openWorkspaceFile({
          lineRange: null,
          path: selection.file.path,
          source: openTarget.source,
          statusLabel: openTarget.statusLabel,
        });

        return;
      }

      openSecondaryPanelDiffFile(selection.file.path);
    },
    [openSecondaryPanelDiffFile, openWorkspaceFile],
  );

  const workStatusQuery = useEnvironmentWorkStatus(
    thread?.environmentId,
    requestedMergeBaseBranch,
    {
      enabled: canUseGitUi && environment !== undefined,
    },
  );

  const workspaceStatusError = workStatusQuery.error;

  const workStatusResponse = workStatusQuery.data;

  const workspaceStatus =
    workStatusResponse?.outcome === "available"
      ? workStatusResponse.workspace
      : undefined;

  const workspaceUnavailable =
    workStatusResponse?.outcome === "unavailable"
      ? workStatusResponse.failure
      : undefined;

  const pullRequestEnvironmentId = thread?.environmentId;

  const hasCachedPullRequest =
    Boolean(pullRequestEnvironmentId) &&
    queryClient.getQueryData(
      environmentPullRequestQueryKey(pullRequestEnvironmentId),
    ) !== undefined;

  const pullRequestReady = useDeferredThreadSupportReady(
    `${threadId}:${pullRequestEnvironmentId ?? ""}`,
    hasCachedPullRequest,
    300,
  );

  const pullRequestQuery = useEnvironmentPullRequest(thread?.environmentId, {
    enabled: canUseGitUi && environment !== undefined && pullRequestReady,
  });

  const pullRequest = getEnvironmentPullRequestFromResponse(
    pullRequestQuery.data,
  );

  const requestEnvironmentActionAsync = requestEnvironmentAction.mutateAsync;

  const runPullRequestAction = useCallback(
    async ({
      beforeStart,
      errorTitle,
      fallbackMessage,
      loadingTitle,
      payload,
    }: {
      beforeStart?: () => void;
      errorTitle: string;
      fallbackMessage: string;
      loadingTitle: string;
      payload:
        | { action: "pull_request_ready" }
        | { action: "pull_request_draft" }
        | {
            action: "pull_request_merge";
            options: { method: PullRequestMergeMethod };
          };
    }) => {
      const environmentId = thread?.environmentId;

      if (!environmentId) {
        return;
      }

      beforeStart?.();
      const isServerConfirmed = payload.action === "pull_request_merge";

      const toastId = isServerConfirmed
        ? appToast.loading(loadingTitle)
        : undefined;

      try {
        const response = await requestEnvironmentActionAsync({
          id: environmentId,
          ...payload,
        });

        if (response.action !== payload.action) {
          appToast.error(errorTitle, {
            ...(toastId !== undefined ? { id: toastId } : {}),
            description: `Expected ${payload.action} action response.`,
          });

          return;
        }

        if (toastId !== undefined) {
          appToast.success(response.message, { id: toastId });
        }
      } catch (error) {
        appToast.error(errorTitle, {
          ...(toastId !== undefined ? { id: toastId } : {}),
          description: getMutationErrorMessage({
            error,
            fallbackMessage,
          }),
        });
      }
    },
    [requestEnvironmentActionAsync, thread?.environmentId],
  );

  const workspaceBranch = workspaceStatus?.branch;

  const workspaceChangedFilesSection = useMemo(
    () => selectWorkspaceChangedFilesSection(workspaceStatus),
    [workspaceStatus],
  );

  const workingTreeChangedFilesSection = useMemo(() => {
    if (
      workspaceChangedFilesSection === null ||
      workspaceChangedFilesSection.kind === "committed"
    ) {
      return null;
    }

    return workspaceChangedFilesSection;
  }, [workspaceChangedFilesSection]);

  const { isLocalDaemonHost } = useHostDaemon();

  const threadEnvironmentIsLocal = environment
    ? isLocalDaemonHost(environment.hostId)
    : false;

  const removedEnvironmentHostName =
    environment !== undefined && environment.hostLifecycle !== "active"
      ? (threadDetailBootstrapQuery.data?.environmentHostName ?? null)
      : null;

  const environmentDisplayHostContext = useMemo<EnvironmentDisplayHostContext>(
    () => ({
      locality: threadEnvironmentIsLocal ? "local" : "remote",
      identity: threadEnvironmentHost
        ? {
            name: threadEnvironmentHost.name,
            connected: threadEnvironmentHost.status === "connected",
          }
        : removedEnvironmentHostName
          ? {
              name: removedEnvironmentHostName,
              connected: false,
            }
          : null,
    }),
    [
      removedEnvironmentHostName,
      threadEnvironmentIsLocal,
      threadEnvironmentHost,
    ],
  );

  const workspacePreviewRootPath = environment?.path ?? null;

  const threadOpenContext = executionUnavailable
    ? null
    : resolveEnvironmentOpenContext({
        environment,
        serverOrigin: window.location.origin,
        threadEnvironmentIsLocal,
      });

  const {
    canOpenPreferredDirectoryTarget,
    canOpenPreferredFileTarget,
    directoryOpenTargets,
    fileOpenTargets,
    openPathInDirectoryTarget,
    openPathInFileTarget,
    openPathInPreferredDirectoryTarget,
    openPathInPreferredFileTarget,
    preferredDirectoryTarget,
  } = useLocalOpenTargets({
    enabled: threadOpenContext !== null,
    ...(threadOpenContext ? { openContext: threadOpenContext } : {}),
  });

  const parentThreadSection: ThreadPromptParentThreadSection | null =
    useMemo(() => {
      const relatedThreadId =
        threadOriginKind !== null
          ? threadSourceThreadId
          : thread?.parentThreadId;

      if (!thread || !relatedThreadId) return null;
      const relationship = threadOriginKind ?? "parent";

      const relatedThread =
        relationship === "parent" ? parentThread : sourceThread;

      const href = getThreadRoutePath({
        projectId: relatedThread?.projectId ?? thread.projectId,
        threadId: relatedThreadId,
      });

      if (relatedThread === undefined) {
        return {
          parentThreadTitle: relatedThreadId.slice(0, 8),
          href,
          relationship,
        };
      }

      if (
        (relatedThread.archivedAt !== null && relationship !== "handoff") ||
        relatedThread.deletedAt !== null ||
        (relationship !== "parent" &&
          relatedThread.projectId !== thread.projectId)
      ) {
        return null;
      }

      return {
        parentThreadTitle: getThreadDisplayTitle(relatedThread),
        href,
        relationship,
      };
    }, [
      parentThread,
      sourceThread,
      thread,
      threadOriginKind,
      threadSourceThreadId,
    ]);

  const continuationDestinations = useMemo(
    () =>
      (handoffThreadsQuery.data ?? [])
        .filter(
          (entry) => entry.archivedAt === null && entry.deletedAt === null,
        )
        .sort((left, right) => right.createdAt - left.createdAt)
        .map((entry) => ({
          title: getThreadDisplayTitle(entry),
          href: getThreadRoutePath({
            projectId: entry.projectId,
            threadId: entry.id,
          }),
        })),
    [handoffThreadsQuery.data],
  );

  const childThreads = useMemo(
    () =>
      selectComposerChildThreads(
        childThreadSubsetQuery.data ?? [],
        thread?.work,
      ),
    [childThreadSubsetQuery.data, thread?.work],
  );

  const childPendingInteractions = useChildThreadPendingAttention(childThreads);

  const isThreadTimelinePending = timelineLoading && timelineRows.length === 0;
  useThreadReadTracking({
    markThreadRead,
    thread: timelineEnabled ? thread : undefined,
  });

  const {
    effectiveMergeBaseBranch,
    handleMergeBaseBranchChange,
    showBranchComparisonUi,
    showMergeBase,
  } = useEnvironmentMergeBase({
    environment,
    selectedMergeBaseBranch,
    setSelectedMergeBaseBranch,
    thread,
    updateEnvironment,
    workspaceStatus,
  });

  const gitActions = useThreadGitActions({
    environment,
    thread,
    workspaceStatus,
  });

  const showGitChanges =
    systemConfigQuery.data?.generalSettings.showGitChanges ?? false;

  const threadGitPhase =
    !showGitChanges || thread?.archivedAt != null || executionUnavailable
      ? "off"
      : gitDiffTabStatus === "loading" ||
          (canUseGitUi && workStatusQuery.isLoading)
        ? "loading"
        : canUseGitUi
          ? "ready"
          : "off";

  const openThreadGitActionDialog = gitActions.threadGitActionDialog.onOpen;

  const threadGit = useMemo(
    () =>
      buildThreadGit({
        phase: threadGitPhase,
        workspaceStatus,
        pullRequest,
        pullRequestHandlers: {
          isPending:
            requestEnvironmentAction.isPending &&
            requestEnvironmentAction.variables?.action === "pull_request_merge",
          mergeMethod: pullRequestMergeMethod,
          onMarkReady: () =>
            runPullRequestAction({
              payload: { action: "pull_request_ready" },
              loadingTitle: "Marking pull request ready",
              errorTitle: "Failed to update pull request",
              fallbackMessage: "Pull request was not updated",
            }),
          onMerge: (method) =>
            runPullRequestAction({
              payload: { action: "pull_request_merge", options: { method } },
              beforeStart: () => setPullRequestMergeMethod(method),
              loadingTitle: getPullRequestMergeLoadingTitle(method),
              errorTitle: "Failed to merge pull request",
              fallbackMessage: "Pull request was not merged",
            }),
          onConvertToDraft: () =>
            runPullRequestAction({
              payload: { action: "pull_request_draft" },
              loadingTitle: "Converting pull request to draft",
              errorTitle: "Failed to update pull request",
              fallbackMessage: "Pull request was not updated",
            }),
        },
        onCommit: gitActions.canCommit
          ? () => openThreadGitActionDialog({ kind: "commit" })
          : null,
        onOpenChangedFile: handleChangedFileClick,
        onOpenDiffPanel: openSecondaryPanelDiffPanel,
      }),
    [
      gitActions.canCommit,
      handleChangedFileClick,
      openSecondaryPanelDiffPanel,
      openThreadGitActionDialog,
      pullRequest,
      pullRequestMergeMethod,
      requestEnvironmentAction.isPending,
      requestEnvironmentAction.variables?.action,
      runPullRequestAction,
      setPullRequestMergeMethod,
      threadGitPhase,
      workspaceStatus,
    ],
  );

  const threadMergeBase = useMemo<ThreadMergeBaseConfig | null>(
    () =>
      threadGit?.status === "ready" && showMergeBase && effectiveMergeBaseBranch
        ? {
            branch: effectiveMergeBaseBranch,
            branchRef: selectedMergeBaseBranchRef,
            options: mergeBaseBranchOptions,
            remoteOptions: mergeBaseRemoteBranchOptions,
            optionsLoading: isLoadingMergeBaseBranchOptions,
            onChange: handleMergeBaseBranchChange,
            onPickerOpenChange: handleMergeBasePickerOpenChange,
            onSearchQueryChange: setMergeBaseBranchSearchQuery,
          }
        : null,
    [
      effectiveMergeBaseBranch,
      handleMergeBaseBranchChange,
      handleMergeBasePickerOpenChange,
      isLoadingMergeBaseBranchOptions,
      mergeBaseBranchOptions,
      mergeBaseRemoteBranchOptions,
      selectedMergeBaseBranchRef,
      setMergeBaseBranchSearchQuery,
      showMergeBase,
      threadGit?.status,
    ],
  );

  const threadGitContextValue = useMemo<ThreadGitContextValue>(
    () => ({ git: threadGit, mergeBase: threadMergeBase }),
    [threadGit, threadMergeBase],
  );

  const parentThreadId = thread?.parentThreadId;

  const parentThreadDisplayName =
    parentThread?.title && parentThread.title.trim().length > 0
      ? parentThread.title
      : parentThreadId;

  const handleAssignParent = useCallback(
    (nextParentThreadId: string | null) => {
      if (!thread || updateThread.isPending) {
        return;
      }

      updateThread.mutate({
        id: thread.id,
        parentThreadId: nextParentThreadId,
      });
    },
    [thread, updateThread],
  );

  const handleTimelineLocalFileLinkResolution = useCallback(
    (
      resolution: ThreadLocalFileLinkResolution,
      options?: ThreadSecondaryPanelFileOpenOptions,
    ) => {
      if (resolution.kind === "app-route") {
        return false;
      }

      if (resolution.kind === "error") {
        appToast.error("Failed to open file locally", {
          description: resolution.description,
        });

        return true;
      }

      if (resolution.kind === "open-directory") {
        void openPathInPreferredDirectoryTarget({
          path: resolution.path,
          lineNumber: null,
        });

        return true;
      }

      if (resolution.kind === "open-in-target") {
        void openPathInFileTarget({
          lineNumber: getFilePreviewLineRangeStart({
            lineRange: resolution.request.lineRange,
          }),
          path: resolution.request.path,
          rememberTarget: false,
          targetId: resolution.request.targetId,
        });

        return true;
      }

      if (resolution.kind === "open-workspace-path") {
        openWorkspaceFile(
          {
            lineRange: resolution.request.lineRange,
            path: resolution.request.relativePath,
            source: { kind: "working-tree" },
            statusLabel: null,
          },
          options,
        );

        return true;
      }

      if (resolution.kind === "open-thread-storage-path") {
        openStorageFile(
          {
            lineRange: resolution.request.lineRange,
            path: resolution.request.relativePath,
          },
          options,
        );

        return true;
      }

      openHostFile(
        {
          lineRange: resolution.request.lineRange,
          path: resolution.request.path,
        },
        options,
      );

      return true;
    },
    [
      openHostFile,
      openPathInFileTarget,
      openPathInPreferredDirectoryTarget,
      openStorageFile,
      openWorkspaceFile,
    ],
  );

  const fileOpenTargetIds = useMemo(
    () => fileOpenTargets.map((target) => target.id),
    [fileOpenTargets],
  );

  const localFileLinkContextRef = useLatestRef({
    fileOpenTargetIds,
    hostFileLinksAvailable:
      thread?.environmentId !== null && thread?.environmentId !== undefined,
    threadStorageRootPath,
    workspacePreviewRootPath,
  });

  const handleOpenTimelineLocalFileLink = useCallback(
    (
      link: ThreadTimelineLocalFileLink,
      options?: ThreadSecondaryPanelFileOpenOptions,
    ) => {
      const context = localFileLinkContextRef.current;

      return handleTimelineLocalFileLinkResolution(
        resolveThreadLocalFileLink({
          fileOpenTargetIds: context.fileOpenTargetIds,
          hostFileLinksAvailable: context.hostFileLinksAvailable,
          link,
          threadStorageRootPath: context.threadStorageRootPath,
          workspaceRootPath: context.workspacePreviewRootPath,
        }),
        options,
      );
    },
    [handleTimelineLocalFileLinkResolution, localFileLinkContextRef],
  );

  const handleOpenTimelineLink = useCallback<ThreadTimelineLinkHandler>(
    ({ href }) => openBrowserUrl(href),
    [openBrowserUrl],
  );

  const handleTimelineTitleAction = useCallback<TimelineTitleActionResolver>(
    (action) => {
      switch (action.kind) {
        case "open-file-diff":
          return () => {
            openSecondaryPanelDiffFile(action.path);
          };

        case "open-plugin-side-chat":
          return () => {
            handleOpenTimelinePluginPanel({
              pluginId: SIDE_CHAT_PLUGIN_ID,
              actionId: SIDE_CHAT_PLUGIN_PANEL_ACTION_ID,
              params: { threadId: action.threadId, sourceThreadId: threadId },
            });
          };

        default:
          return assertNever(action);
      }
    },
    [openSecondaryPanelDiffFile, handleOpenTimelinePluginPanel, threadId],
  );

  const metadataStorage = useMemo(
    () =>
      resolvedThreadEnvironmentHost?.status === "connected"
        ? {
            controller: storageBrowserController,
            filesError: threadStorageFilesError,
          }
        : undefined,
    [
      resolvedThreadEnvironmentHost?.status,
      storageBrowserController,
      threadStorageFilesError,
    ],
  );

  const handleOpenFileInEditor = useMemo(
    () =>
      buildOpenInEditorHandler({
        rootPath: workspacePreviewRootPath,
        canOpenPreferredTarget: canOpenPreferredFileTarget,
        openInPreferredTarget: openPathInPreferredFileTarget,
      }),
    [
      canOpenPreferredFileTarget,
      openPathInPreferredFileTarget,
      workspacePreviewRootPath,
    ],
  );

  const handleOpenStorageFileInEditor = useMemo(
    () =>
      buildOpenInEditorHandler({
        rootPath: threadStorageRootPath,
        canOpenPreferredTarget: canOpenPreferredFileTarget,
        openInPreferredTarget: openPathInPreferredFileTarget,
      }),
    [
      canOpenPreferredFileTarget,
      openPathInPreferredFileTarget,
      threadStorageRootPath,
    ],
  );

  const handleOpenHostFileInEditor = useMemo<
    OpenInEditorHandler | undefined
  >(() => {
    if (!canOpenPreferredFileTarget) {
      return undefined;
    }

    return (path) => {
      void openPathInPreferredFileTarget({
        lineNumber: getFilePreviewLineRangeStart({
          lineRange: activeHostFileLineRange,
        }),
        path,
      });
    };
  }, [
    activeHostFileLineRange,
    canOpenPreferredFileTarget,
    openPathInPreferredFileTarget,
  ]);

  const workspaceOpenPath = executionUnavailable
    ? null
    : resolveThreadWorkspaceOpenPath({
        canOpenWorkspace: canOpenPreferredDirectoryTarget,
        environment,
        hasWorkspaceOpenTargets: directoryOpenTargets.length > 0,
      });

  const openWorkspaceDirectoryInTarget = useCallback(
    async (targetId: string) => {
      if (!workspaceOpenPath || !preferredDirectoryTarget) return;

      if (targetId === preferredDirectoryTarget.id) {
        await openPathInPreferredDirectoryTarget({
          lineNumber: null,
          path: workspaceOpenPath,
        });

        return;
      }

      await openPathInDirectoryTarget({
        lineNumber: null,
        path: workspaceOpenPath,
        rememberTarget: true,
        targetId,
      });
    },
    [
      openPathInDirectoryTarget,
      openPathInPreferredDirectoryTarget,
      preferredDirectoryTarget,
      workspaceOpenPath,
    ],
  );

  useAppCommandHandler("workspace.openPreferred", () => {
    if (!isFocused) return false;

    if (activeWorkspaceFilePath && handleOpenFileInEditor) {
      handleOpenFileInEditor(activeWorkspaceFilePath);

      return true;
    }

    if (activeHostFilePath && handleOpenHostFileInEditor) {
      handleOpenHostFileInEditor(activeHostFilePath);

      return true;
    }

    if (activeStorageFilePath && handleOpenStorageFileInEditor) {
      handleOpenStorageFileInEditor(activeStorageFilePath);

      return true;
    }

    if (workspaceOpenPath && preferredDirectoryTarget) {
      void openPathInPreferredDirectoryTarget({
        lineNumber: null,
        path: workspaceOpenPath,
      });

      return true;
    }

    return false;
  });

  const getLocalFileContextMenuItems = useCallback(
    (link: ThreadTimelineLocalFileLink) => {
      const directory = link.kind === "directory";

      const matching = directory
        ? []
        : matchingFileOpeners(pluginFileOpeners, link.path);

      const lineNumber = getFilePreviewLineRangeStart({
        lineRange: link.lineRange,
      });

      return buildLocalFileContextMenuItems({
        path: link.path,
        directory,
        fileOpenTargets: directory ? directoryOpenTargets : fileOpenTargets,
        matchingOpeners: matching,
        onOpenInTarget: (target) => {
          const open = directory
            ? openPathInDirectoryTarget
            : openPathInFileTarget;

          void open({
            lineNumber,
            path: directory ? link.path + "/" : link.path,
            rememberTarget: false,
            targetId: target.id,
          });
        },
        onOpenBuiltinPreview: () => {
          handleOpenTimelineLocalFileLink(link, { viewer: "builtin" });
        },
        onOpenWithOpener: (opener) => {
          handleOpenTimelineLocalFileLink(link, {
            viewer: { pluginId: opener.pluginId, openerId: opener.id },
          });
        },
      });
    },
    [
      directoryOpenTargets,
      fileOpenTargets,
      handleOpenTimelineLocalFileLink,
      openPathInDirectoryTarget,
      openPathInFileTarget,
      pluginFileOpeners,
    ],
  );

  const handleOpenFilePreview = useCallback<OpenFilePreviewHandler>(
    (relativePath) => {
      if (
        thread?.environmentId === null ||
        thread?.environmentId === undefined
      ) {
        return;
      }

      openLiveFilePreview({
        target: {
          kind: "workspace",
          environmentId: thread.environmentId,
          path: relativePath,
        },
        location: null,
      });
    },
    [openLiveFilePreview, thread?.environmentId],
  );

  const inboxReasonParentId =
    thread?.parentThreadId ?? thread?.lifecycleOwnerThreadId ?? null;

  const inboxReasonData = useThreadInboxReasonData(
    threadId,
    inboxReasonParentId,
  );

  const agentUpdates = inboxReasonData.entry?.running?.agents;

  const liveChildren = useMemo(() => {
    if (!agentUpdates?.length) return childThreads;

    const notes = new Map(
      agentUpdates.map((update) => [update.threadId, update.note]),
    );

    return childThreads.map((child) => {
      const note = notes.get(child.id);

      return note && !child.paused && !child.hasPendingInteraction
        ? { ...child, progress: note }
        : child;
    });
  }, [agentUpdates, childThreads]);

  const [dismissedProseKey, setDismissedProseKey] = useState<string | null>(
    null,
  );

  const decisionProseAsk = useMemo(() => {
    const needsYou = inboxReasonData.needsYou;

    if (needsYou === null) {
      return null;
    }

    const dismissKey = `${threadId}:${needsYou.latch}`;

    if (dismissedProseKey === dismissKey) {
      return null;
    }

    return {
      needsYou,
      askedAt: Math.max(
        inboxReasonData.entry?.card?.since ?? 0,
        inboxReasonData.entry?.sortAt ?? 0,
      ),
      onDismiss: () => setDismissedProseKey(dismissKey),
    };
  }, [
    dismissedProseKey,
    inboxReasonData.entry,
    inboxReasonData.needsYou,
    threadId,
  ]);

  const decisionTimeline = useMemo<DecisionTimelineContextValue>(
    () => ({
      timelineRows,
      projectId,
      workspaceRootPath: environment?.path ?? undefined,
      onOpenLink: handleOpenTimelineLink,
      onOpenLocalFileLink: handleOpenTimelineLocalFileLink,
      onOpenPluginPanel: handleOpenTimelinePluginPanel,
    }),
    [
      environment?.path,
      handleOpenTimelineLink,
      handleOpenTimelineLocalFileLink,
      handleOpenTimelinePluginPanel,
      projectId,
      timelineRows,
    ],
  );

  useThreadInitialLoadPending(
    !hasThreadDetailBootstrapSettled ||
      threadIsLoading ||
      (isPlaceholderData && !error && !threadDetailBootstrapQuery.isError) ||
      (thread !== undefined &&
        !confirmedThreadNotFound &&
        isThreadTimelinePending &&
        !timelineError),
    true,
  );

  useThreadInitialLoadPending(pendingInteractionsQuery.isLoading);

  const timelineNotFound =
    timelineError instanceof OmnyoHttpError && timelineError.status === 404;

  const hasUnifiedRecoveryCard =
    thread?.status === "error" &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    !isReadOnlyDisplay;

  const displayedTimelineRows = useMemo(
    () =>
      suppressTrailingTerminalErrorRows(timelineRows, hasUnifiedRecoveryCard),
    [timelineRows, hasUnifiedRecoveryCard],
  );

  if (threadNotFound || confirmedThreadNotFound || timelineNotFound) {
    return (
      <PageShell contentClassName="min-h-full items-center justify-center">
        <p className="py-12 text-center text-sm text-destructive-text">
          Not found
        </p>
      </PageShell>
    );
  }

  const threadLoadError = error ?? threadDetailBootstrapQuery.error;

  const isThreadBootstrapUnavailable =
    threadDetailBootstrapQuery.isError &&
    threadDetailBootstrapQuery.data === undefined &&
    (thread === undefined || isPlaceholderData);

  const hasCachedThreadSnapshot =
    thread?.id === threadId && thread.projectId === projectId;

  const showReadOnlyCachedTimeline =
    !hasCachedThreadSnapshot &&
    (!hasThreadDetailBootstrapSettled ||
      isThreadBootstrapUnavailable ||
      threadQueryState.status === "loading" ||
      (threadQueryState.status === "unavailable" &&
        !thread &&
        timelineRows.length > 0));

  if (showReadOnlyCachedTimeline) {
    const showLoadFailure =
      isThreadBootstrapUnavailable || threadQueryState.status === "unavailable";

    if (timelineRows.length === 0) {
      return (
        <ThreadRouteLoadingSkeleton isBoundedPane={isBoundedPane}>
          {showLoadFailure ? (
            <ThreadLoadFailure
              error={threadLoadError}
              onRetry={handleRetryThreadLoad}
            />
          ) : null}
          <ThreadTimelineLoadingSkeleton />
        </ThreadRouteLoadingSkeleton>
      );
    }

    const cachedFooter = (
      <ThreadComposerPlaceholder
        threadId={threadId}
        hasComposer={thread !== undefined && thread.archivedAt === null}
        isCompactViewport={renderSecondaryPanelAsDrawer}
        isCoarsePointer={isCoarsePointer}
        isRoomyPane={!isBoundedPane}
      />
    );

    return (
      <div
        className={threadPageFrameClassName(isBoundedPane)}
        data-cached-thread-timeline-display=""
        data-chat-scroll-under={
          !renderSecondaryPanelAsDrawer && !showLoadFailure ? "" : undefined
        }
      >
        <RouteLoadingHeader isBoundedPane={isBoundedPane} chat />
        {showLoadFailure ? (
          <ThreadLoadFailure
            error={threadLoadError}
            onRetry={handleRetryThreadLoad}
          />
        ) : null}
        <PageShell
          scrollBehavior="bottom-anchor"
          {...THREAD_TIMELINE_SHELL_PROPS}
          maxWidthClassName={chatWidthClassName}
          footer={cachedFooter}
          animateFollowLatest
        >
          <ThreadTimelineSurface
            activeThinking={null}
            contextBoundarySeq={null}
            isThreadTimelinePending={false}
            timelineError={timelineError !== null}
            timelineErrorText={
              timelineError === null
                ? undefined
                : formatErrorForDisplay(
                    timelineError,
                    "The server did not say why.",
                  )
            }
            onRetry={() => {
              void refetchLatestTimeline();
            }}
            projectId={projectId}
            includePluginMessageActions={false}
            showOngoingIndicator={false}
            timelineRows={timelineRows}
            threadId={threadId}
            readOnly
            unreadDividerPlacement={null}
            workspaceRootPath={undefined}
          />
        </PageShell>
      </div>
    );
  }

  if (!thread || thread.projectId !== projectId) {
    return (
      <PageShell contentClassName="min-h-full items-center justify-center">
        {threadLoadError ? (
          <ThreadLoadFailure
            error={threadLoadError}
            onRetry={handleRetryThreadLoad}
          />
        ) : (
          <p className="py-12 text-center text-sm text-destructive-text">
            Not found
          </p>
        )}
      </PageShell>
    );
  }

  const canAssignToParent = isThreadRoot;
  const canTakeOverThread = Boolean(thread.parentThreadId);

  const environmentProvisioningFailure =
    thread.status === "error" && thread.environmentId === null
      ? hasThreadProvisioningFailure(timelineRows)
      : false;

  const threadEnvironmentProviderLookup = findEnvironmentDisplayProvider(
    registeredEnvironmentProviders,
    environment?.environmentProviderId ?? null,
  );

  const threadEnvironmentDisplay = environment
    ? formatEnvironmentDisplay({
        environment,
        host: environmentDisplayHostContext,
        providerLookup: threadEnvironmentProviderLookup,
      })
    : undefined;

  const threadEnvironmentLabel = threadEnvironmentDisplay
    ? getEnvironmentWorkspaceSummaryDisplay({
        display: threadEnvironmentDisplay,
        providerLookup: threadEnvironmentProviderLookup,
        hasMultipleMachines,
        hostName: resolvedThreadEnvironmentHost?.name ?? null,
        hostType: resolvedThreadEnvironmentHost?.type ?? null,
      })?.label
    : undefined;

  const isThreadOnReusableEnvironment =
    !executionUnavailable &&
    environment !== undefined &&
    environment.status === "ready" &&
    environment.path !== null;

  const threadBranchName = workspaceBranch?.currentBranch ?? undefined;

  const threadCheckoutDisplay = workspaceStatus
    ? formatWorkspaceCheckoutDisplay({ checkout: workspaceStatus.checkout })
    : undefined;

  const isWorkspaceDeleted = environment?.status === "destroyed";

  const threadEnvironmentGoneStatus =
    hostLifecycle ??
    (environment?.status === "destroyed" ? environment.status : null);

  const threadGitStatusDisplay = getGitStatusDisplay(workspaceStatus, {
    mergeBaseBranch: effectiveMergeBaseBranch,
    showBranchComparison: showBranchComparisonUi,
    error: workspaceStatusError,
    workspaceUnavailable,
    workspaceDeleted: isWorkspaceDeleted,
  });

  const threadTitle = getThreadDisplayTitle(thread);

  const responsiveWorkspaceActions: PluginThreadActionsInlineItem[] =
    workspaceOpenPath && preferredDirectoryTarget
      ? [
          {
            key: "workspace/open",
            group: THREAD_HEADER_ACTIONS_GROUP,
            action: {
              icon: "FolderOpen",
              label: "Open workspace in…",
              detail: preferredDirectoryTarget.label,
              choices: {
                heading: "Open workspace in",
                items: [
                  preferredDirectoryTarget,
                  ...directoryOpenTargets.filter(
                    (target) => target.id !== preferredDirectoryTarget.id,
                  ),
                ].map((target) => ({
                  id: target.id,
                  label: target.label,
                  selected: target.id === preferredDirectoryTarget.id,
                })),
              },
              run: async ({ value }) => {
                if (value !== undefined) {
                  await openWorkspaceDirectoryInTarget(value);
                }
              },
            },
          },
        ]
      : [];

  const threadActionTarget = toThreadActionTarget(
    thread,
    isThreadOnReusableEnvironment && thread.environmentId !== null
      ? { id: thread.environmentId, path: environment.path }
      : null,
  );

  const workspaceOpenButton =
    workspaceOpenPath && preferredDirectoryTarget ? (
      <ThreadWorkspaceOpenButton
        preferredTarget={preferredDirectoryTarget}
        targets={directoryOpenTargets}
        onOpenPreferredTarget={() =>
          openWorkspaceDirectoryInTarget(preferredDirectoryTarget.id)
        }
        onOpenTarget={openWorkspaceDirectoryInTarget}
      />
    ) : undefined;

  const hasComposer =
    thread.archivedAt === null &&
    threadEnvironmentGoneStatus === null &&
    !isReadOnlyDisplay;

  const chatDetails = createThreadComposerDetails({
    threadId: thread.id,
    checkout: threadCheckoutDisplay,
    environmentLabel: threadEnvironmentLabel,
    host: resolvedThreadEnvironmentHost,
  });

  const renderThreadActionsMenu = ({
    includeResponsiveActions,
    isCompactViewport,
    paneItems,
    requestRename,
    requestShare,
    onCloseAutoFocus,
  }: {
    includeResponsiveActions: boolean;
    isCompactViewport: boolean;
    paneItems: readonly PluginThreadActionsInlineItem[];
    requestRename: (id: string) => void;
    requestShare?: () => void;
    onCloseAutoFocus?: (event: Event) => void;
  }) => (
    <ThreadActionsMenu
      thread={threadActionTarget}
      trigger={(triggerProps) => (
        <Button
          {...triggerProps}
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            triggerProps.className,
            "relative rounded-md p-0",
            HEADER_ICON_BUTTON_CLASS,
            CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
          )}
          aria-label="Thread actions"
          onClick={(event) => {
            triggerProps.onClick?.(event);
            event.stopPropagation();
          }}
        >
          <Icon
            name="MoreHorizontal"
            className={COARSE_POINTER_ICON_SIZE_CLASS}
          />
          {isCompactViewport &&
          threadGit?.status === "ready" &&
          (threadGit.workingTree.fileCount > 0 ||
            (threadGit.comparison?.changes.fileCount ?? 0) > 0) ? (
            <span
              aria-hidden="true"
              data-thread-actions-changes-dot=""
              className="pointer-events-none absolute right-1.5 top-1.5 size-1.5 rounded-full bg-(--timeline-accent)"
            />
          ) : null}
        </Button>
      )}
      inline={buildThreadHeaderMenuItems({
        threadId: thread.id,
        isCompactViewport,
        executionHost: resolvedThreadEnvironmentHost
          ? {
              name: resolvedThreadEnvironmentHost.name,
              connected: resolvedThreadEnvironmentHost.status === "connected",
            }
          : null,
        git: threadGit?.status === "ready" ? threadGit : null,
        lineageSource: parentThreadSection,
        lineageDestinations: continuationDestinations,
        navigate,
        requestShare,
        responsiveItems: includeResponsiveActions
          ? responsiveWorkspaceActions
          : [],
        paneItems,
      })}
      requestRename={requestRename}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );

  const compactHeaderActions =
    hasComposer && renderSecondaryPanelAsDrawer ? (
      <>
        {renderThreadActionsMenu({
          includeResponsiveActions: true,
          isCompactViewport: true,
          paneItems: [],
          requestRename: requestRenameDialog,
          requestShare: hasTeam ? () => setCompactShareOpen(true) : undefined,
        })}
        <SharePopover
          threadId={thread.id}
          open={compactShareOpen}
          onOpenChange={setCompactShareOpen}
          trigger="hidden"
        />
      </>
    ) : undefined;

  const timelineHeader = (
    <div data-chat-header="" className="contents">
      <ThreadDetailHeader
        hasComposer={hasComposer}
        actionsMenu={renderThreadActionsMenu}
        details={
          <>
            {completionWork?.primary.reason.code.startsWith("delegated-") && (
              <span
                className="min-w-0 max-w-48 truncate text-xs text-muted-foreground"
                title={completionWork.primary.reason.text}
              >
                {completionWork.primary.reason.text}
              </span>
            )}
            {hasComposer ? null : chatDetails.content}
          </>
        }
        isSecondaryPanelOpen={isSecondaryPanelOpen}
        onClosePane={onRequestClose ?? undefined}
        onToggleSecondaryPanel={toggleSecondaryPanel}
        pluginActions={
          <>
            <PluginThreadHeaderActions
              threadId={thread.id}
              projectId={thread.projectId}
            />
          </>
        }
        threadId={thread.id}
        threadTitle={threadTitle}
        workspaceOpenButton={workspaceOpenButton}
      />
      <ThreadPaneTopOverlay
        goal={
          hasComposer ? null : (
            <ThreadGoal
              key={thread.id}
              placement="header"
              commands={goalSkills}
              goal={goal}
              threadId={thread.id}
            />
          )
        }
        goalShown={!hasComposer && goal != null && goal.status !== "complete"}
      />
    </div>
  );

  const ownerUnavailable =
    (ownerThreadQuery.error instanceof OmnyoHttpError &&
      ownerThreadQuery.error.status === 404) ||
    (ownerThread !== undefined &&
      (ownerThread.archivedAt !== null || ownerThread.deletedAt !== null));

  let ownerRecovery: ReactNode = null;

  if (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    ownerThreadId != null &&
    !ownerThreadQuery.isPlaceholderData
  ) {
    if (ownerUnavailable) {
      ownerRecovery = (
        <ThreadOwnerRecovery
          recovery={
            thread.parentThreadId !== null &&
            thread.lifecycleOwnerThreadId == null
              ? {
                  kind: "lost-parent",
                  pending: false,
                  takeOver: () => handleAssignParent(null),
                }
              : { kind: "unavailable-workflow" }
          }
        />
      );
    } else if (ownerThread?.status === "error") {
      ownerRecovery = (
        <ThreadOwnerRecovery
          recovery={{
            kind: "failed",
            href: getThreadRoutePath({
              projectId: ownerThread.projectId,
              threadId: ownerThread.id,
            }),
            title: getThreadDisplayTitle(ownerThread),
          }}
        />
      );
    }
  }

  const showOngoingIndicator =
    thread.status !== "stopping" &&
    !hasPendingInteraction &&
    isRunningThreadRuntimeDisplayStatus(thread.runtime.displayStatus) &&
    !isThreadTimelinePending;

  const timelineTodos =
    thread.archivedAt === null && threadEnvironmentGoneStatus === null
      ? pendingTodos
      : null;

  const composerWorking = showOngoingIndicator
    ? resolveComposerWorkingState({
        activeThinking,
        rows: displayedTimelineRows,
        pendingTodos: timelineTodos,
      })
    : null;

  const loadingComposer = (
    <ThreadComposerPlaceholder
      threadId={thread.id}
      hasComposer={hasComposer}
      isCompactViewport={renderSecondaryPanelAsDrawer}
      isCoarsePointer={isCoarsePointer}
      isRoomyPane={!isBoundedPane}
      includePanelsSlot={hasComposer}
      models={
        hasComposer &&
        timelineEnabled &&
        !isPlaceholderData &&
        thread.id === threadId &&
        thread.deletedAt === null &&
        !executionUnavailable
          ? {
              environmentId: thread.environmentId,
              environmentHostId,
              providerId: thread.providerId,
              claudeProfileId: thread.claudeProfileBinding?.profileId,
            }
          : undefined
      }
      reply={
        hasComposer &&
        thread.deletedAt === null &&
        !isPlaceholderData &&
        !hasPendingInteraction &&
        !(
          renderSecondaryPanelAsDrawer &&
          (pendingInteractions.length > 0 || inboxReasonData.needsYou !== null)
        )
          ? { thread, draft: selectionPromptDraft, hasTeam }
          : undefined
      }
    />
  );

  const composerFooter = (
    <AfterThreadReadPaint
      fallback={loadingComposer}
      preload={ThreadDetailPromptArea.preload}
      isEditorLoaded={ThreadDetailPromptArea.isLoaded}
      isEditorWarm={() =>
        ThreadDetailPromptArea.isLoaded() && hasWarmPromptEditor()
      }
    >
      <MountedFooterHeightRecorder
        threadId={thread.id}
        hasComposer={hasComposer}
        panelsSettled={
          pluginFrontendsSettledOnce && hasThreadDetailBootstrapSettled
        }
        isCompactViewport={renderSecondaryPanelAsDrawer}
        isCoarsePointer={isCoarsePointer}
        isRoomyPane={!isBoundedPane}
      />
      <ComposerThreadDetailsContext.Provider
        value={hasComposer ? chatDetails : null}
      >
        <ThreadDetailPromptArea
          loadingComposer={loadingComposer}
          goalBanner={null}
          activeBackgroundAgentCount={thread.activeBackgroundAgentCount}
          contextWindowUsage={contextWindowUsage}
          canRestoreEnvironment={thread.canRestoreEnvironment}
          environmentGoneStatus={threadEnvironmentGoneStatus}
          environmentHostId={environmentHostId}
          projectId={projectId}
          resolveMentionLink={resolveMentionLink}
          composerFocusRequestNonce={composerFocusRequestNonce}
          onReplyWithComment={handleReplyWithComment}
          sendMessage={sendMessage}
          sentMessageEdit={sentMessageEdit}
          steerActiveThreadOnEnter={
            systemConfigQuery.data?.generalSettings.steerActiveThreadOnEnter ??
            defaultAppSettings.steerActiveThreadOnEnter
          }
          pendingInteractions={pendingInteractions}
          queuedMessageCount={thread.queuedMessageCount}
          pendingTodos={pendingTodos}
          activePromptMode={activePromptMode}
          providerCommands={providerCommands}
          sessionOptions={sessionOptions}
          modelFallback={modelFallback}
          activeWorkflows={activeWorkflows}
          activeBackgroundCommands={activeBackgroundCommands}
          ownerRecovery={ownerRecovery}
          parentThreadSection={parentThreadSection}
          childPendingInteractions={childPendingInteractions}
          childThreads={liveChildren}
          dismissedNeedsYouKey={dismissedProseKey}
          onDismissNeedsYou={setDismissedProseKey}
          thread={thread}
          working={composerWorking}
          hostConnectionNotice={hostConnectionNotice}
        />
      </ComposerThreadDetailsContext.Provider>
    </AfterThreadReadPaint>
  );

  const renderSecondaryTabContent = (
    tab: SecondaryFileFixedPanelTab,
  ): ReactNode => (
    <SecondaryPanelTabContentSwitch
      panelTerminals={terminals}
      activeTabId={activeFixedSecondaryTabId}
      autoFocusTerminalId={terminals.autoFocusTerminalId}
      getTerminalTarget={() => ({ kind: "thread", threadId: thread.id })}
      isPanelOpen={isSecondaryPanelOpen}
      isPanelPersistedOpen={isPersistedSecondaryPanelOpen}
      newTabProps={{
        autoFocus:
          tab.id === activeFixedSecondaryTabId && shouldAutoFocusNewTab,
        projectId: projectId ?? undefined,
        environmentId: thread.environmentId ?? null,
        currentThreadId: thread.id,
        onAutoFocusHandled: handleNewTabAutoFocusHandled,
        onSelect: handleSelectFileSearchResult,
        onOpenBrowser: () => {
          activateTab(tab.id);
          openBrowser?.();
        },
        onStartTerminal: canCreateTerminal
          ? () => {
              activateTab(tab.id);
              terminals.start();
            }
          : undefined,
        pluginActions: pluginPanelActions,
      }}
      onAutoFocusTerminalHandled={terminals.handleAutoFocusHandled}
      onOpenLink={handleOpenTimelineLink}
      onSelectionAddToChat={handleSelectionAddToChat}
      pluginContext={{ kind: "thread", threadId: thread.id }}
      renderFilePreview={(fileTab) => {
        switch (fileTab.kind) {
          case "workspace-file-preview": {
            const copyPath = resolveAbsoluteFilePath({
              path: fileTab.path,
              rootPath: workspacePreviewRootPath,
            });

            return (
              <LazyFilePreviewTabContent
                variant="workspace"
                activePath={fileTab.path}
                copyPath={copyPath}
                environmentId={fileTab.environmentId}
                isPanelOpen={isSecondaryPanelOpen}
                lineRange={fileTab.lineRange}
                markdownLinkRouting={buildMarkdownPreviewLinkRouting(
                  workspacePreviewRootPath,
                  copyPath ? getAbsoluteDirname({ path: copyPath }) : undefined,
                  handleOpenTimelineLink,
                  handleOpenTimelineLocalFileLink,
                )}
                onOpenInEditor={handleOpenFileInEditor}
                onSelectionAddToChat={handleSelectionAddToChat}
                source={fileTab.source}
                statusLabel={fileTab.statusLabel}
                threadId={thread.id}
              />
            );
          }

          case "host-file-preview": {
            const baseDir = getAbsoluteDirname({ path: fileTab.path });

            return (
              <LazyFilePreviewTabContent
                variant="host"
                activePath={fileTab.path}
                copyPath={fileTab.path}
                environmentId={fileTab.environmentId}
                isPanelOpen={isSecondaryPanelOpen}
                lineRange={fileTab.lineRange}
                markdownLinkRouting={buildMarkdownPreviewLinkRouting(
                  resolveHostFilePreviewLinkRootPath(
                    baseDir,
                    workspacePreviewRootPath,
                    threadStorageRootPath,
                  ),
                  baseDir,
                  handleOpenTimelineLink,
                  handleOpenTimelineLocalFileLink,
                )}
                onOpenInEditor={handleOpenHostFileInEditor}
                onSelectionAddToChat={handleSelectionAddToChat}
                threadId={thread.id}
              />
            );
          }

          case "thread-storage-file-preview": {
            const copyPath = resolveAbsoluteFilePath({
              path: fileTab.path,
              rootPath: threadStorageRootPath,
            });

            return (
              <LazyFilePreviewTabContent
                variant="thread-storage"
                activePath={fileTab.path}
                copyPath={copyPath}
                isPanelOpen={isSecondaryPanelOpen}
                lineRange={fileTab.lineRange}
                markdownLinkRouting={buildMarkdownPreviewLinkRouting(
                  threadStorageRootPath,
                  copyPath ? getAbsoluteDirname({ path: copyPath }) : undefined,
                  handleOpenTimelineLink,
                  handleOpenTimelineLocalFileLink,
                )}
                onOpenInEditor={handleOpenStorageFileInEditor}
                onSelectionAddToChat={handleSelectionAddToChat}
                threadId={thread.id}
              />
            );
          }
        }
      }}
      tab={tab}
      wrapPluginPanel={(content) => (
        <ThreadTimelineNavigationProvider
          environmentId={thread.environmentId}
          onOpenLink={handleOpenTimelineLink}
          onOpenLocalFileLink={handleOpenTimelineLocalFileLink}
          resolveMentionLink={resolveMentionLink}
          threadId={thread.id}
          workspaceRootPath={environment?.path ?? undefined}
        >
          {content}
        </ThreadTimelineNavigationProvider>
      )}
    />
  );

  const panelTabs = buildSecondaryPanelRenderableTabs({
    tabs: orderedSecondaryFileTabs,
    pluginActions: pluginThreadPanelActions,
    terminalsById,
    terminals,
    onActivateTab: (id) => {
      dismissSideChat();
      handleActivateFileTab(id);
    },
    onCloseTab: closeTab,
    renderTabContent: (tab) => renderSecondaryTabContent(tab),
  });

  if (sideChatPending) {
    panelTabs.push({
      tab: pendingSideChatTab,
      transient: true,
      label: pendingSideChatTab.title,
      leadingVisual: <Icon name="SideChat" />,
      statusLabel: null,
      onSelect: () => {},
      onClose: dismissSideChat,
      renderContent: () => (
        <div
          role="status"
          aria-busy="true"
          className="p-4 text-sm text-muted-foreground"
        >
          {pendingSideChatTab.title}…
        </div>
      ),
    });
  }

  const threadDetailContent = (
    <MarkdownLocalFileContextMenuContext.Provider
      value={getLocalFileContextMenuItems}
    >
      <UrlOpenRoutingProvider openInAppBrowser={openBrowser}>
        <AppNavigationHostProvider capabilities={appNavigationCapabilities}>
          <DecisionTimelineProvider value={decisionTimeline}>
            <ThreadDetailSecondaryContent
              footer={composerFooter}
              takeover={
                <ThreadDecisionViewLayer
                  threadId={thread.id}
                  threadTitle={threadTitle}
                  providerName={
                    threadProviderInfo?.displayName ?? thread.providerId
                  }
                  pendingInteractions={pendingInteractions}
                  proseAsk={decisionProseAsk}
                  enabled={
                    threadEnvironmentGoneStatus === null &&
                    thread.archivedAt === null
                  }
                  deleted={thread.deletedAt !== null}
                />
              }
              header={timelineHeader}
              activeInspectorSubTab={activeInspectorSubTab}
              onActiveInspectorSubTabChange={handleInspectorSubTabChange}
              commentFocusRequestCount={commentFocusRequestCount}
              isMetadataLoading={
                !hasThreadDetailBootstrapSettled || environmentQuery.isLoading
              }
              isSecondaryPanelOpen={isSecondaryPanelOpen}
              isConversationCollapsed={isConversationCollapsed}
              isBoundedPane={isBoundedPane}
              onToggleSecondaryPanel={toggleSecondaryPanel}
              onToggleConversationCollapse={toggleConversationCollapse}
              metadata={{
                thread,
                projectId,
                parentThreadProjectId: parentThread?.projectId ?? null,
                parentThreadDisplayName: parentThreadDisplayName ?? null,
                parentThreads,
                canAssignToParent,
                canTakeOverThread,
                isLoadingParentThreads: parentThreadSubsetQuery.isLoading,
                isParentThreadsError: parentThreadSubsetQuery.isError,
                environment: environment ?? null,
                environmentProvisioningFailure,
                environmentDisplayHost: environmentDisplayHostContext,
                workspaceStatus,
                workspaceStatusError: workspaceStatusError ?? null,
                workspaceUnavailable,
                pullRequest,
                selectedMergeBaseBranch,
                mergeBaseBranchRef: selectedMergeBaseBranchRef,
                mergeBaseBranchOptions,
                mergeBaseRemoteBranchOptions,
                isLoadingMergeBaseBranchOptions,
                updateThreadPending: false,
                storage: metadataStorage,
                onAssignParent: handleAssignParent,
                onParentSelectorOpenChange: handleParentSelectorOpenChange,
                onRetryParentThreads: handleRetryParentThreads,
                onMergeBaseBranchChange: handleMergeBaseBranchChange,
                onMergeBasePickerOpenChange: handleMergeBasePickerOpenChange,
                onMergeBaseBranchSearchQueryChange:
                  setMergeBaseBranchSearchQuery,
                onChangedFileClick: canUseGitUi
                  ? handleChangedFileClick
                  : undefined,
                onCommitClick: canUseGitUi
                  ? openSecondaryPanelCommitDiff
                  : undefined,
                onOpenChangedFile: canUseGitUi
                  ? handleOpenFilePreview
                  : undefined,
              }}
              secondaryPanel={{
                canNavigateTabs: isFocused,
                activeTab: sideChatPending
                  ? pendingSideChatTab
                  : activeFixedSecondaryTab,
                canUseGitUi,
                gitDiffTabStatus,
                environmentId: thread.environmentId ?? undefined,
                workspaceRootPath: environment?.path,
                tabs: panelTabs,
                fixedTabs: secondaryPanelFixedTabs,
                splitPanelStateId: thread.id,
                renderBrowserDeck,
                isOpen: isSecondaryPanelOpen,
                showFullScreenShortcut: true,
                onClose: closeSecondaryPanel,
                onCollapse: closeSecondaryPanel,
                onClearPendingGitDiffIntent: clearPendingGitDiffIntent,
                onOpenFileInEditor: handleOpenFileInEditor,
                onTabReorder: reorderTab,
                onOpenNewTab: () => {
                  dismissSideChat();
                  handleOpenNewTab();
                },
                onRetryGitDiffEligibility: () => {
                  void environmentQuery.refetch();
                },
                onOpenFilePreview: handleOpenFilePreview,
                onSelectionAddToChat: handleSelectionAddToChat,
                pendingGitDiffCommitSha,
                pendingGitDiffScrollPath,
                requestedMergeBaseBranch,
                onPanelFocus: touchFixedPanelTabsState,
                compactHeaderActions,
              }}
              timeline={{
                topOverlay:
                  hasComposer &&
                  renderSecondaryPanelAsDrawer &&
                  !shouldUseMacosDesktopChrome(getOmnyoDesktopInfo()) ? (
                    <CompactScrollTitle
                      enabled
                      resetKey={thread.id}
                      accessibleTitle={threadTitle}
                      leading={
                        <ProjectIcon
                          projectId={thread.projectId}
                          className="size-3.5 shrink-0 opacity-80"
                        />
                      }
                      title={<ThreadTitle title={threadTitle} />}
                    />
                  ) : null,
                displayedPendingInteractions:
                  threadEnvironmentGoneStatus === null &&
                  thread.archivedAt === null
                    ? pendingInteractions
                    : undefined,
                completion,
                activeThinking,
                canSpawnChild: thread.canSpawnChild,
                contextBoundarySeq,
                hasPagedHistory,
                hasOlderTimelineRows,
                hostConnectionNotice: hasComposer ? null : hostConnectionNotice,
                isCatchingUpTimeline,
                isLoadingOlderTimelineRows,
                isThreadTimelinePending,
                timelineError: Boolean(timelineError),
                timelineErrorText: timelineError
                  ? formatErrorForDisplay(
                      timelineError,
                      "The server did not say why.",
                    )
                  : undefined,
                onForkMessage: isForkAvailable ? handleForkMessage : undefined,
                onEditMessage: canEditSentMessages
                  ? handleEditSentMessage
                  : undefined,
                inlineMessageEditor,
                onMessageAddToChat: handleSelectionAddToChat,
                onSelectionAddToChat: handleSelectionAddToChat,
                onLoadOlderRows: loadOlderTimelineRows,
                onOpenLink: handleOpenTimelineLink,
                onOpenLocalFileLink: handleOpenTimelineLocalFileLink,
                onOpenPluginPanel: handleOpenTimelinePluginPanel,
                onRetry: () => {
                  void refetchLatestTimeline();
                },
                onTitleAction: handleTimelineTitleAction,
                projectId,
                resolveMentionLink,
                readOnly: isReadOnlyDisplay,
                showOngoingIndicator,
                ongoingIndicatorPlacement: hasComposer
                  ? "composer"
                  : composerWorking === "timeline"
                    ? "timeline"
                    : "composer",
                pendingTodos: timelineTodos,
                timelineRows: displayedTimelineRows,
                isStopping: thread.status === "stopping",
                stoppingAnchorAt: thread.updatedAt,
                threadId: thread.id,
                threadRuntimeDisplayStatus: thread.runtime.displayStatus,
                unreadDividerPlacement: unreadDividerState.placement,
                /** Kept views can retain an old divider after the thread is read. */
                unreadSince:
                  renderSecondaryPanelAsDrawer && !isThreadRead(thread)
                    ? (thread.lastReadAt ?? 0)
                    : null,
                workspaceRootPath: environment?.path ?? undefined,
              }}
            />
          </DecisionTimelineProvider>
          {canUseGitUi ? (
            <ThreadGitActionDialog
              target={gitActions.threadGitActionDialog.target}
              branchName={threadBranchName}
              gitStatusDisplay={threadGitStatusDisplay}
              changedFilesSection={workingTreeChangedFilesSection}
              onOpenChange={(open) => {
                if (!open) {
                  gitActions.threadGitActionDialog.onClose();
                }
              }}
              onCommit={gitActions.handleCommitThread}
            />
          ) : null}
        </AppNavigationHostProvider>
      </UrlOpenRoutingProvider>
    </MarkdownLocalFileContextMenuContext.Provider>
  );

  const inlineCompanionBucket = {
    compact: renderSecondaryPanelAsDrawer,
    coarse: isCoarsePointer,
    roomy: !isBoundedPane,
  };

  const recalledInlineCompanionHeight =
    !hasComposer && renderSecondaryPanelAsDrawer
      ? recallInlineCompanionHeight(thread.id, inlineCompanionBucket)
      : null;

  const reservedInlineCompanionHeight =
    !hasComposer && renderSecondaryPanelAsDrawer
      ? pluginFrontendsSettledOnce && !hasThreadCompanions
        ? 0
        : (recalledInlineCompanionHeight ??
          (thread.work != null &&
          (hasThreadCompanions ||
            recallComposerPanelsHeight(thread.id, inlineCompanionBucket) !==
              null)
            ? isCoarsePointer
              ? 36
              : 32
            : 0))
      : 0;

  return (
    <ThreadGitProvider value={threadGitContextValue}>
      <ThreadArchiveCommandHandler thread={threadActionTarget} />
      <ThreadShelveCommandHandler thread={threadActionTarget} />
      <ThreadCopyLinkCommandHandler thread={threadActionTarget} />
      <ThreadProviderContext.Provider value={threadProviderContextValue}>
        <PluginThreadPanelNavigationProvider
          projectId={projectId}
          threadId={threadId}
          openThreadPanel={handleOpenTimelinePluginPanel}
        >
          <PluginDetailPanelContext.Provider value={pluginDetails}>
            <MarkdownLocalFileOpenTargetsContext.Provider
              value={fileOpenTargets}
            >
              <AttachmentOpenerContext.Provider value={openAttachment}>
                <ComposerPanelsProvider
                  enabled={hasComposer}
                  reservedHeight={
                    hasComposer &&
                    (!pluginFrontendsSettledOnce ||
                      !hasThreadDetailBootstrapSettled)
                      ? (() => {
                          const recalled = recallComposerPanelsHeight(
                            thread.id,
                            {
                              compact: renderSecondaryPanelAsDrawer,
                              coarse: isCoarsePointer,
                              roomy: !isBoundedPane,
                            },
                          );

                          if (recalled !== null) {
                            return Math.min(recalled, 48);
                          }

                          return goal != null ||
                            (hasThreadCompanions && thread.work != null)
                            ? renderSecondaryPanelAsDrawer
                              ? 40
                              : 36
                            : 0;
                        })()
                      : 0
                  }
                >
                  {hasComposer && goal ? (
                    <ThreadGoal
                      key={thread.id}
                      placement="composer"
                      commands={goalSkills}
                      pendingStatus={sendMessage.isPending}
                      onStatusChange={(action) => {
                        void sendMessage
                          .mutateAsync({
                            id: thread.id,
                            mode: "steer-if-active",
                            input: [
                              {
                                type: "text",
                                text: "/goal " + action,
                                mentions: [],
                              },
                            ],
                          })
                          .catch(() => {});
                      }}
                      goal={goal}
                      threadId={thread.id}
                      activity={
                        composerWorking === "timeline"
                          ? (timelineTodos?.items.find(
                              (item) => item.status === "in_progress",
                            )?.text ?? (activeThinking ? "Thinking" : null))
                          : composerWorking?.label
                      }
                    />
                  ) : null}
                  <ThreadCompanionHost
                    secondaryPanelOpen={isSecondaryPanelOpen}
                    reservedInlineHeight={reservedInlineCompanionHeight}
                    threadId={thread.id}
                    projectId={thread.projectId}
                    focused={isFocused}
                  >
                    <ThreadInspectorProvider value={inspectorState}>
                      {threadDetailContent}
                    </ThreadInspectorProvider>
                  </ThreadCompanionHost>
                </ComposerPanelsProvider>
              </AttachmentOpenerContext.Provider>
            </MarkdownLocalFileOpenTargetsContext.Provider>
          </PluginDetailPanelContext.Provider>
        </PluginThreadPanelNavigationProvider>
      </ThreadProviderContext.Provider>
    </ThreadGitProvider>
  );
}

function MountedFooterHeightRecorder({
  threadId,
  hasComposer,
  panelsSettled,
  isCompactViewport,
  isCoarsePointer,
  isRoomyPane,
}: {
  threadId: string;
  hasComposer: boolean;
  panelsSettled: boolean;
  isCompactViewport: boolean;
  isCoarsePointer: boolean;
  isRoomyPane: boolean;
}) {
  const markerRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const promptBox =
      markerRef.current?.closest<HTMLElement>(".chat-prompt-box");

    if (!promptBox) return;

    const bucket = {
      compact: isCompactViewport,
      coarse: isCoarsePointer,
      roomy: isRoomyPane,
    };

    const observed = new Set<Element>();

    const observe = (
      observer: ResizeObserver | null,
      element: Element | null,
    ) => {
      if (!observer || !element || observed.has(element)) return;
      observed.add(element);
      observer.observe(element);
    };

    let observer: ResizeObserver | null = null;
    let pendingBoxHeight: number | null = null;
    let pendingDefaultBoxHeight: number | null = null;
    let boxHeightTimer: number | null = null;

    const flushPendingBoxHeight = () => {
      if (boxHeightTimer !== null) {
        window.clearTimeout(boxHeightTimer);
        boxHeightTimer = null;
      }

      if (pendingBoxHeight !== null) {
        rememberComposerBoxHeight(threadId, bucket, pendingBoxHeight);
        pendingBoxHeight = null;
      }

      if (pendingDefaultBoxHeight !== null) {
        rememberDefaultComposerBoxHeight(bucket, pendingDefaultBoxHeight);
        pendingDefaultBoxHeight = null;
      }
    };

    const scheduleBoxHeightPersist = (
      bodyHeight: number,
      defaultHeight: number | null,
    ) => {
      pendingBoxHeight = bodyHeight;

      if (defaultHeight !== null) pendingDefaultBoxHeight = defaultHeight;

      if (boxHeightTimer !== null) window.clearTimeout(boxHeightTimer);
      boxHeightTimer = window.setTimeout(flushPendingBoxHeight, 250);
    };

    const record = () => {
      if (document.documentElement.hasAttribute("data-software-keyboard")) {
        return;
      }

      if (hasComposer) {
        const role = promptBox.querySelector<HTMLElement>(
          '[data-app-composer-role="primary"]',
        );

        if (!role || role.querySelector("[data-composer-prompt-placeholder]")) {
          return;
        }

        const panels = role.querySelector<HTMLElement>(
          "[data-composer-panels]",
        );

        const toggle = role.querySelector<HTMLElement>("[data-panel-toggle]");

        const anchor = role.querySelector<HTMLElement>(
          "[data-follow-up-composer-anchor]",
        );

        const band =
          anchor?.querySelector<HTMLElement>("[data-composer-banner-band]") ??
          null;

        observe(observer, role);
        observe(observer, panels);
        observe(observer, toggle);
        observe(observer, anchor);
        observe(observer, band);

        const roleHeight = role.getBoundingClientRect().height;
        const panelsHeight = toggle?.getBoundingClientRect().height ?? 0;

        if (panelsHeight > 0) {
          rememberComposerPanelsHeight(threadId, bucket, panelsHeight);
        } else if (panelsSettled) {
          rememberComposerPanelsHeight(threadId, bucket, 0);
        }

        const bodyHeight = isCompactViewport
          ? roleHeight
          : roleHeight - panelsHeight;

        if (bodyHeight <= 0) return;

        const anchorHeight = anchor?.getBoundingClientRect().height ?? 0;

        const panelsInAnchor =
          anchor !== null &&
          ((toggle !== null && anchor.contains(toggle)) ||
            (panels !== null && anchor.contains(panels)));

        const anchorBodyHeight =
          panelsInAnchor && !isCompactViewport
            ? anchorHeight - panelsHeight
            : anchorHeight;

        const bandHeight = band?.getBoundingClientRect().height ?? 0;

        const hasExtraBanner =
          Math.abs(bandHeight - (panelsInAnchor ? panelsHeight : 0)) >= 1;

        const editor = anchor?.querySelector<HTMLElement>(".ProseMirror");

        const isDefaultBaseline =
          anchor !== null &&
          anchor.hasAttribute("data-composer-prompt-visible") &&
          Math.abs(bodyHeight - anchorBodyHeight) < 1 &&
          !hasExtraBanner &&
          (editor === null ||
            editor === undefined ||
            (editor.textContent ?? "").trim().length === 0);

        scheduleBoxHeightPersist(
          bodyHeight,
          isDefaultBaseline ? bodyHeight : null,
        );

        return;
      }

      if (
        promptBox.querySelector(
          '[role="status"][aria-label="Loading chat controls"]',
        ) ||
        promptBox.querySelector(
          '[role="status"][aria-label="Loading composer"]',
        )
      ) {
        return;
      }

      const styles = window.getComputedStyle(promptBox);
      const padTop = Number.parseFloat(styles.paddingTop) || 0;
      const padBottom = Number.parseFloat(styles.paddingBottom) || 0;

      const innerHeight =
        promptBox.getBoundingClientRect().height - padTop - padBottom;

      if (innerHeight > 0) {
        rememberReadOnlyFooterHeight(threadId, bucket, innerHeight);
      }

      const inlineEl = promptBox.querySelector<HTMLElement>(
        "[data-thread-companion-inline]",
      );

      observe(observer, inlineEl);

      if (inlineEl && inlineEl.childElementCount > 0) {
        const inlineHeight = inlineEl.getBoundingClientRect().height;

        if (inlineHeight > 0) {
          rememberInlineCompanionHeight(threadId, bucket, inlineHeight);
        }
      }
    };

    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(record);
      observe(observer, promptBox);
    } else {
      record();
    }

    return () => {
      observer?.disconnect();
      flushPendingBoxHeight();
    };
  }, [
    hasComposer,
    isCoarsePointer,
    isCompactViewport,
    isRoomyPane,
    panelsSettled,
    threadId,
  ]);

  return <span ref={markerRef} hidden aria-hidden="true" />;
}
