import { usePluginDetailPanelProps } from "@/components/plugin/plugin-detail-navigation";
import {
  type ComponentPropsWithRef,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAtomValue } from "jotai";
import type { DiffFileEntry } from "@omnyo/server-contract";
import { Icon } from "@omnyo/shared-ui/icon";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Separator, type PanelSize } from "react-resizable-panels";
import { Button } from "@omnyo/shared-ui/button";
import { HEADER_PANE_ACTION_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
} from "@omnyo/shared-ui/coarse-pointer-sizing";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PANEL_SCROLL_SLOT_CLASS,
  PANEL_TAB_CONTROL_CLASS,
  SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS,
} from "./panelChromeClasses";
import {
  clampSecondaryPanelWidthPercent,
  SECONDARY_PANEL_ID,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";
import {
  inspectorSeamClassName,
  SecondaryPanelSizedPanel,
} from "./SecondaryPanelSizedPanel";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  RIGHT_PANEL_TOGGLE_ICON_NAME,
  resolveConversationCollapseControl,
} from "./panelToggleControlState";
import { MobilePanelTabPager } from "./MobilePanelTabPager";
import { SecondaryPanelTabStrip } from "./SecondaryPanelTabStrip";
import { ImageTabLightboxProvider } from "./ImageTabLightboxContext";
import { FilePreviewScrollPositionContext } from "./filePreviewScrollPositionContext";
import type {
  MarketplacePluginDetailPanelTab,
  SecondaryPanelPaneRenderContext,
  SecondaryPanelRenderableTab,
  SecondaryPanelTabReorderHandler,
} from "./secondaryPanelTab";
import {
  useEnvironment,
  useEnvironmentDiffFiles,
} from "@/hooks/queries/environment-queries";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { useGitDiffLineOverflowModePreference } from "@/lib/git-diff-view-preferences";
import type { DiffPresentation } from "@/components/code/code-rendering";
import { useGitDiffPanelState } from "./git-diff/useGitDiffPanelState";
import { useResponsiveGitDiffPanelDisplay } from "./git-diff/useResponsiveGitDiffPanelDisplay";
import {
  summarizeDiffFileEntries,
  useDiffFilesCollapseControls,
} from "./git-diff/diffFilesStore";
import {
  buildGitDiffIdentity,
  filterDiffFilesByPath,
} from "./git-diff/gitDiffPanelHelpers";
import { useSecondaryPanelResize } from "./useSecondaryPanelResize";
import { resizingSecondaryPanelIdAtom } from "./threadSecondaryPanelAtoms";
import { GitDiffToolbar } from "./GitDiffToolbar";
import {
  GitDiffLoadingSkeleton,
  GitDiffTabContent,
} from "./ThreadSecondaryPanelTabContent";
import {
  CHROME_ROW_CLASS,
  getOmnyoDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { useDesktopIsFullScreen } from "@/hooks/useDesktopIsFullScreen";
import { useOptionalIsSidebarShowing } from "@/components/ui/sidebar.js";
import { IframeDragGuardOverlay } from "@/lib/iframe-drag-guard";
import { APP_COMPOSER_SELECTOR } from "@/lib/composer-command-ownership";
import { focusPaneComposer } from "@/lib/pane-composer-focus";
import type {
  FixedPanelViewTab,
  SecondaryFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { appCommandTarget } from "@/lib/app-command-targets";
import type { AppShortcutPresentation } from "@/lib/app-keybindings";
import type { KeyboardCommandId } from "@omnyo/domain";
import { TabPill } from "@/components/ui/tab-pill";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { registerThreadUiStateCleanup } from "@/lib/thread-ui-state-cleanup";
import type { SplitSide } from "@/lib/split-layout";
import { PaneArrangementButton } from "@/views/thread-detail/PaneMaximizeButton";
import {
  SidebarSplitContainer,
  type SidebarSplitPaneRenderArgs,
  type SidebarSplitTabDescriptor,
} from "./SidebarSplitContainer";
import { SIDEBAR_FIXED_INFO_TAB_ID } from "./sidebarSplitLayout";
import type { GitDiffTabStatus } from "./gitDiffTabEligibility";

export type {
  SecondaryPanelPaneRenderContext,
  SecondaryPanelRenderableTab,
} from "./secondaryPanelTab";

const SECONDARY_PANEL_STYLE: CSSProperties = {
  pointerEvents: "auto",
  overflow: "visible",
};

const SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS = `${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} shrink-0 ${CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS}`;

const SECONDARY_PANEL_HIDE_ICON_BUTTON_CLASS = `${COARSE_POINTER_HEADER_ICON_BUTTON_CLASS} shrink-0 ${CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS}`;

const EMPTY_DIFF_FILES: readonly DiffFileEntry[] = [];

type FilePreviewScrollPositions = Map<string, { scrollTop: number }>;

const MAX_FILE_PREVIEW_SCROLL_THREADS = 32;

const scopedFilePreviewScrollPositions = new Map<
  string,
  FilePreviewScrollPositions
>();

export function clearThreadFilePreviewScrollPositions(
  panelStateId: string,
): void {
  scopedFilePreviewScrollPositions.delete(panelStateId);
}

registerThreadUiStateCleanup(clearThreadFilePreviewScrollPositions);

function getScopedFilePreviewScrollPositions(
  panelStateId: string,
): FilePreviewScrollPositions {
  const existing = scopedFilePreviewScrollPositions.get(panelStateId);

  if (existing !== undefined) {
    scopedFilePreviewScrollPositions.delete(panelStateId);
    scopedFilePreviewScrollPositions.set(panelStateId, existing);

    return existing;
  }

  const positions: FilePreviewScrollPositions = new Map();
  scopedFilePreviewScrollPositions.set(panelStateId, positions);

  while (
    scopedFilePreviewScrollPositions.size > MAX_FILE_PREVIEW_SCROLL_THREADS
  ) {
    const oldest = scopedFilePreviewScrollPositions.keys().next().value;

    if (oldest === undefined) break;
    scopedFilePreviewScrollPositions.delete(oldest);
  }

  return positions;
}

export function getSecondaryPanelChromeStackClassName(
  hasGitDiffToolbar: boolean,
  isInspector = false,
): string {
  return cn(
    "shrink-0 select-none",
    hasGitDiffToolbar && "flex flex-col",
    isInspector ? "bg-background" : SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS,
  );
}

interface CollapsedPanelTrafficLightReserveArgs {
  isConversationCollapsed: boolean;
  renderAsDrawer: boolean;
  isSidebarShowing: boolean | null;
  reserveMacosTrafficLights: boolean;
}

export function resolveCollapsedPanelTrafficLightReserveClassName({
  isConversationCollapsed,
  renderAsDrawer,
  isSidebarShowing,
  reserveMacosTrafficLights,
}: CollapsedPanelTrafficLightReserveArgs): string | false {
  if (!reserveMacosTrafficLights) return false;

  if (renderAsDrawer) return MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS;

  return (
    isConversationCollapsed &&
    isSidebarShowing === false &&
    MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS
  );
}

const HIDE_PANEL_LABEL = "Hide right panel";

const PANEL_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function isFocusableRestoreTarget(
  element: HTMLElement | null,
  excludedSubtree?: HTMLElement | null,
): element is HTMLElement {
  if (element === null || !element.isConnected) return false;

  if (excludedSubtree?.contains(element)) return false;

  return element.closest('[aria-hidden="true"], [inert]') === null;
}

function tryFocusElement(element: HTMLElement | null): boolean {
  if (element === null) return false;
  element.focus({ preventScroll: true });

  return element.ownerDocument.activeElement === element;
}

function focusFirstFocusableDescendant(
  container: HTMLElement | null,
  excludedSubtree?: HTMLElement | null,
): HTMLElement | null {
  if (container === null) return null;

  for (const candidate of container.querySelectorAll<HTMLElement>(
    PANEL_FOCUSABLE_SELECTOR,
  )) {
    if (!isFocusableRestoreTarget(candidate, excludedSubtree)) continue;
    focusPaneComposer(candidate);

    if (candidate.ownerDocument.activeElement === candidate) return candidate;

    if (tryFocusElement(candidate)) return candidate;
  }

  return null;
}

function restoreFocusOutsidePanel(
  panel: HTMLElement,
  lastOutsideFocus: HTMLElement | null,
): HTMLElement | null {
  const ownerDocument = panel.ownerDocument;

  if (
    isFocusableRestoreTarget(lastOutsideFocus, panel) &&
    tryFocusElement(lastOutsideFocus)
  ) {
    return lastOutsideFocus;
  }

  const gridRoot = panel.closest(
    '[data-split-resize-grid-root], [data-group], [data-testid="panel-group"]',
  );

  const composerShell =
    gridRoot?.querySelector<HTMLElement>(
      `${APP_COMPOSER_SELECTOR}:not([data-app-composer-role="secondary"])`,
    ) ??
    gridRoot?.querySelector<HTMLElement>(APP_COMPOSER_SELECTOR) ??
    null;

  if (
    composerShell instanceof HTMLElement &&
    isFocusableRestoreTarget(composerShell, panel)
  ) {
    const composerFocusable = focusFirstFocusableDescendant(
      composerShell,
      panel,
    );

    if (composerFocusable !== null) {
      return composerFocusable;
    }
  }

  if (gridRoot !== null) {
    for (const candidatePanel of gridRoot.querySelectorAll<HTMLElement>(
      '[data-panel], [data-testid="panel"]',
    )) {
      if (candidatePanel.contains(panel) || panel.contains(candidatePanel)) {
        continue;
      }

      if (!isFocusableRestoreTarget(candidatePanel, panel)) continue;

      const mainFocusable = focusFirstFocusableDescendant(
        candidatePanel,
        panel,
      );

      if (mainFocusable !== null) {
        return mainFocusable;
      }
    }
  }

  const active = ownerDocument.activeElement;

  if (active instanceof HTMLElement && panel.contains(active)) {
    active.blur();
  }

  return null;
}

function restoreFocusInsidePanel(
  panel: HTMLElement,
  lastInsideFocus: HTMLElement | null,
): HTMLElement | null {
  if (
    lastInsideFocus !== null &&
    panel.contains(lastInsideFocus) &&
    isFocusableRestoreTarget(lastInsideFocus) &&
    tryFocusElement(lastInsideFocus)
  ) {
    return lastInsideFocus;
  }

  const firstFocusable = focusFirstFocusableDescendant(panel);

  if (firstFocusable !== null) {
    return firstFocusable;
  }

  if (isFocusableRestoreTarget(panel) && tryFocusElement(panel)) {
    return panel;
  }

  return null;
}

export interface SecondaryPanelFixedTab {
  ariaLabel: string;
  contentFillsRegion?: boolean;
  label: string;
  leadingVisual: ReactNode;
  onSelect: () => void;
  renderContent?: (pane: SecondaryPanelPaneRenderContext) => ReactNode;
  tab: FixedPanelViewTab;
  title: string;
}

export interface ThreadSecondaryPanelProps {
  appearance?: "sidebar" | "inspector";
  activeTab: SecondaryFixedPanelTab | MarketplacePluginDetailPanelTab | null;
  canUseGitUi: boolean;
  canNavigateTabs?: boolean;
  gitDiffTabStatus?: GitDiffTabStatus;
  onRetryGitDiffEligibility?: () => void;
  requestedMergeBaseBranch?: string;
  environmentId?: string;
  metadataContent: ReactNode;
  editReview?: ReactNode;
  tabs: readonly SecondaryPanelRenderableTab[];
  fixedTabs: readonly SecondaryPanelFixedTab[];
  onTabReorder: SecondaryPanelTabReorderHandler;
  renderBrowserDeck?: (
    activeBrowserTabId: string | null,
    pane: SecondaryPanelPaneRenderContext,
  ) => ReactNode;
  splitPanelStateId?: string;
  isOpen: boolean;
  showConversationCollapseControl?: boolean;
  showFullScreenShortcut?: boolean;
  showNewTabButton?: boolean;
  inlinePanelToggle?: "button" | "hidden";
  resizablePanelId?: string;
  onPanelFocus: () => void;
  onCollapse: () => void;
  onClose: () => void;
  onClearPendingGitDiffIntent?: () => void;
  onOpenNewTab: () => void;
  pendingGitDiffCommitSha?: string | null;
  pendingGitDiffScrollPath?: string | null;
  workspaceRootPath?: string | null;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onSelectionAddToChat?: (text: string) => void;
  compactHeaderActions?: ReactNode;
  isConversationCollapsed: boolean;
  onToggleConversationCollapse: () => void;
  renderAsDrawer: boolean;
}

/**
 * The Git eligibility check is the environment lookup in the thread view; this
 * reads the same cached query so the failure's own message is shown.
 */
function GitDiffEligibilityError({
  environmentId,
  onRetry,
}: {
  environmentId: string | undefined;
  onRetry: (() => void) | undefined;
}) {
  const environmentQuery = useEnvironment(environmentId);

  return (
    <div role="status">
      <EmptyStateBlock
        icon="FolderGit"
        tone="error"
        title="Couldn’t check this workspace for Git"
        description={
          <div className="w-full text-left">
            <ErrorDetail
              text={formatErrorForDisplay(
                environmentQuery.error,
                "No error message returned.",
              )}
            />
          </div>
        }
        actions={
          onRetry ? (
            <Button type="button" size="sm" onClick={onRetry}>
              <Icon name="RotateCcw" aria-hidden />
              Retry
            </Button>
          ) : undefined
        }
        className="py-14"
      />
    </div>
  );
}

export function ThreadSecondaryPanel(props: ThreadSecondaryPanelProps) {
  const panelProps = usePluginDetailPanelProps(props);

  return <ThreadSecondaryPanelContent {...panelProps} />;
}

function SecondaryPanelAside({
  swipeWidthPercent,
  ...props
}: Omit<ComponentPropsWithRef<"aside">, "style"> & {
  swipeWidthPercent: number | "full" | undefined;
}) {
  const minimumSize = useSecondaryPanelMinimum();
  let width: string | undefined;

  if (swipeWidthPercent === "full") {
    width = "100%";
  } else if (swipeWidthPercent !== undefined) {
    const clampedPercent = clampSecondaryPanelWidthPercent(
      swipeWidthPercent,
      minimumSize,
    );

    width = `var(--secondary-swipe-width, ${clampedPercent}cqw)`;
  }

  return (
    <aside {...props} style={width === undefined ? undefined : { width }} />
  );
}

function ThreadSecondaryPanelContent({
  appearance = "sidebar",
  activeTab,
  canUseGitUi,
  canNavigateTabs = true,
  gitDiffTabStatus,
  requestedMergeBaseBranch,
  environmentId,
  metadataContent,
  editReview,
  tabs,
  fixedTabs,
  onTabReorder,
  renderBrowserDeck,
  splitPanelStateId,
  isOpen,
  showConversationCollapseControl = true,
  showFullScreenShortcut = false,
  showNewTabButton = true,
  inlinePanelToggle = "button",
  resizablePanelId = SECONDARY_PANEL_ID,
  onPanelFocus,
  onCollapse,
  onClose,
  onClearPendingGitDiffIntent,
  onOpenNewTab,
  onRetryGitDiffEligibility,
  pendingGitDiffCommitSha,
  pendingGitDiffScrollPath,
  workspaceRootPath,
  onOpenFileInEditor,
  onOpenFilePreview,
  onSelectionAddToChat,
  compactHeaderActions,
  isConversationCollapsed,
  onToggleConversationCollapse,
  renderAsDrawer,
}: ThreadSecondaryPanelProps) {
  const outerPaneContext = useOptionalPaneContext();
  const isInspector = appearance === "inspector" && !renderAsDrawer;

  const resolvedGitDiffTabStatus =
    gitDiffTabStatus ?? (canUseGitUi ? "eligible" : "ineligible");

  const newTabShortcut = useAppCommandShortcut("panel.newTab");
  const togglePanelShortcut = useAppCommandShortcut("panel.toggle");

  const boundFullScreenShortcut = useAppCommandShortcut(
    "panel.fullScreen.toggle",
  );

  const fullScreenShortcut = showFullScreenShortcut
    ? boundFullScreenShortcut
    : null;

  const diffShortcut = useAppCommandShortcut("diff.toggle");

  const visibleTabs = useMemo(
    () => tabs.filter((tab) => tab.isHidden !== true),
    [tabs],
  );

  const [instanceScrollPositions] = useState<FilePreviewScrollPositions>(
    () => new Map(),
  );

  const filePreviewScrollPositions =
    splitPanelStateId === undefined
      ? instanceScrollPositions
      : getScopedFilePreviewScrollPositions(splitPanelStateId);

  useLayoutEffect(() => {
    const openTabIds = new Set(tabs.map((tab) => tab.tab.id));

    for (const tabId of filePreviewScrollPositions.keys()) {
      if (!openTabIds.has(tabId)) filePreviewScrollPositions.delete(tabId);
    }
  }, [tabs, filePreviewScrollPositions]);

  const activeRenderableTab =
    tabs.find((tab) => tab.tab.id === activeTab?.id) ??
    (activeTab === null && fixedTabs.length === 0 ? visibleTabs[0] : undefined);

  const hasActiveRenderableTab = activeRenderableTab !== undefined;

  const conversationCollapseControl =
    renderAsDrawer || !showConversationCollapseControl
      ? null
      : resolveConversationCollapseControl({
          isConversationCollapsed,
          onToggleConversationCollapse,
        });

  const {
    gitDiffDisplayMode,
    handleGitDiffDisplayModeChange,
    handleSecondaryPanelWidthChange,
  } = useResponsiveGitDiffPanelDisplay({ isSecondaryPanelOpen: isOpen });

  const {
    handleSecondaryPanelResize,
    minimumSizeRef,
    resizeHitTargetRef,
    persistedWidthPercent,
    secondaryPanelRef: panelRef,
    secondaryResizablePanelRef: resizablePanelRef,
  } = useSecondaryPanelResize({
    isConversationCollapsed,
    isSecondaryPanelOpen: isOpen,
    onPanelWidthChange: handleSecondaryPanelWidthChange,
    panelId: resizablePanelId,
    renderAsDrawer,
  });

  const hasPanelExpandedRef = useRef(false);
  useLayoutEffect(() => {
    hasPanelExpandedRef.current = false;
  }, [splitPanelStateId]);

  const handlePanelResize = useCallback(
    (size: PanelSize) => {
      if (size.asPercentage > 0) {
        hasPanelExpandedRef.current = true;
      } else if (
        isOpen &&
        hasPanelExpandedRef.current &&
        resizablePanelRef.current?.isCollapsed()
      ) {
        hasPanelExpandedRef.current = false;
        onCollapse();
      }

      handleSecondaryPanelResize(size);
    },
    [handleSecondaryPanelResize, isOpen, onCollapse, resizablePanelRef],
  );

  useLayoutEffect(() => {
    if (!renderAsDrawer && isOpen) dispatchBrowserViewBoundsSync();
  }, [isConversationCollapsed, isOpen, renderAsDrawer]);

  const activeFixedTab =
    fixedTabs.find((fixedTab) => fixedTab.tab.id === activeTab?.id) ??
    (!hasActiveRenderableTab ? fixedTabs[0] : undefined);

  const isDiffPanelActive =
    resolvedGitDiffTabStatus === "eligible" &&
    activeFixedTab?.tab.kind === "git-diff";

  const isDiffPanelLive = isDiffPanelActive && isOpen;

  const isGitDiffEligibilityPending = (
    kind: FixedPanelViewTab["kind"] | undefined,
  ) =>
    kind === "git-diff" &&
    (resolvedGitDiffTabStatus === "loading" ||
      resolvedGitDiffTabStatus === "error");

  const {
    gitDiffFileFilter,
    gitDiffTarget,
    gitDiffSelectOptions,
    gitDiffSelectValue,
    onGitDiffSelectionChange,
    setGitDiffFileFilter,
  } = useGitDiffPanelState({
    environmentId,
    isDiffPanelActive: isDiffPanelLive,
    requestedMergeBaseBranch,
    onClearPendingGitDiffIntent,
    pendingGitDiffCommitSha,
    pendingGitDiffScrollPath,
  });

  const { data: diffFilesResponse, isLoading: isDiffFilesLoading } =
    useEnvironmentDiffFiles(environmentId ?? "", {
      enabled:
        isDiffPanelLive &&
        Boolean(environmentId) &&
        gitDiffTarget !== undefined,
      target: gitDiffTarget,
    });

  const diffFiles = useMemo(
    () =>
      diffFilesResponse?.outcome === "available"
        ? diffFilesResponse.files
        : EMPTY_DIFF_FILES,
    [diffFilesResponse],
  );

  const diffMergeBaseRef =
    diffFilesResponse?.outcome === "available"
      ? diffFilesResponse.mergeBaseRef
      : null;

  const isGitDiffTruncated =
    diffFilesResponse?.outcome === "available" && diffFilesResponse.truncated;

  const diffIdentity = useMemo(
    () =>
      buildGitDiffIdentity({
        environmentId,
        mergeBaseRef: diffMergeBaseRef,
        target: gitDiffTarget,
      }),
    [diffMergeBaseRef, environmentId, gitDiffTarget],
  );

  const filteredDiffFiles = useMemo(
    () => filterDiffFilesByPath(diffFiles, gitDiffFileFilter ?? ""),
    [diffFiles, gitDiffFileFilter],
  );

  const gitDiffStats = useMemo(
    () => summarizeDiffFileEntries(filteredDiffFiles),
    [filteredDiffFiles],
  );

  const { areAllCollapsed, toggleAllCollapsed, hasFiles } =
    useDiffFilesCollapseControls(
      diffIdentity,
      filteredDiffFiles,
      diffFiles.length,
    );

  const isSecondaryPanelResizing =
    useAtomValue(resizingSecondaryPanelIdAtom) === resizablePanelId;

  const [desktopInfo] = useState(getOmnyoDesktopInfo);

  const [gitDiffLineOverflowMode, setGitDiffLineOverflowMode] =
    useGitDiffLineOverflowModePreference();

  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const desktopWindowState = { isFullScreen: useDesktopIsFullScreen() };
  const isSidebarShowing = useOptionalIsSidebarShowing();

  const collapsedPanelTrafficLightReserveClassName =
    resolveCollapsedPanelTrafficLightReserveClassName({
      isConversationCollapsed,
      renderAsDrawer,
      isSidebarShowing,
      reserveMacosTrafficLights:
        !isInspector &&
        outerPaneContext?.isTopRow !== false &&
        shouldReserveMacosTrafficLights({
          desktopInfo,
          windowState: desktopWindowState,
        }),
    });

  const gitDiffPresentation = useMemo<DiffPresentation>(
    () => ({
      view: gitDiffDisplayMode,
      overflow: gitDiffLineOverflowMode,
      showLineNumbers: true,
    }),
    [gitDiffDisplayMode, gitDiffLineOverflowMode],
  );

  const handlePanelFocusCapture = (event: FocusEvent<HTMLElement>) => {
    const previousTarget = event.relatedTarget;

    if (
      previousTarget instanceof Node &&
      event.currentTarget.contains(previousTarget)
    ) {
      return;
    }

    onPanelFocus();
  };

  const lastInsideFocusRef = useRef<HTMLElement | null>(null);
  const lastOutsideFocusRef = useRef<HTMLElement | null>(null);
  const wasFocusInsidePanelRef = useRef(false);
  const shouldRestorePanelFocusRef = useRef(false);
  const restoredOutsideFocusRef = useRef<HTMLElement | null>(null);
  const prevIsOpenRef = useRef(isOpen);
  const prevSplitPanelStateIdRef = useRef(splitPanelStateId);

  useEffect(() => {
    if (renderAsDrawer) {
      wasFocusInsidePanelRef.current = false;
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;

      return;
    }

    const panel = panelRef.current;

    if (panel === null) return;
    const ownerDocument = panel.ownerDocument;
    const active = ownerDocument.activeElement;

    if (active instanceof HTMLElement) {
      if (panel.contains(active)) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = active;
      } else if (
        active !== ownerDocument.body &&
        active !== ownerDocument.documentElement
      ) {
        lastOutsideFocusRef.current = active;
      }
    }

    const handleFocusIn = (event: globalThis.FocusEvent) => {
      const target = event.target;

      if (!(target instanceof HTMLElement)) return;
      const currentPanel = panelRef.current;

      if (currentPanel === null) return;

      if (currentPanel.contains(target)) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = target;
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;

        if (
          event.relatedTarget instanceof HTMLElement &&
          !currentPanel.contains(event.relatedTarget) &&
          event.relatedTarget !== ownerDocument.body &&
          event.relatedTarget !== ownerDocument.documentElement
        ) {
          lastOutsideFocusRef.current = event.relatedTarget;
        }

        return;
      }

      wasFocusInsidePanelRef.current = false;

      if (
        target !== ownerDocument.body &&
        target !== ownerDocument.documentElement
      ) {
        lastOutsideFocusRef.current = target;
      }

      if (
        restoredOutsideFocusRef.current !== null &&
        target !== restoredOutsideFocusRef.current
      ) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (!(target instanceof Node)) return;
      const currentPanel = panelRef.current;

      if (currentPanel === null || currentPanel.contains(target)) return;
      wasFocusInsidePanelRef.current = false;

      if (
        restoredOutsideFocusRef.current !== null &&
        !restoredOutsideFocusRef.current.contains(target)
      ) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
      }
    };

    ownerDocument.addEventListener("focusin", handleFocusIn, true);
    ownerDocument.addEventListener("pointerdown", handlePointerDown, true);

    return () => {
      ownerDocument.removeEventListener("focusin", handleFocusIn, true);
      ownerDocument.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [panelRef, renderAsDrawer]);

  useLayoutEffect(() => {
    if (prevSplitPanelStateIdRef.current !== splitPanelStateId) {
      prevSplitPanelStateIdRef.current = splitPanelStateId;
      prevIsOpenRef.current = isOpen;
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;
      lastInsideFocusRef.current = null;

      return;
    }

    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (renderAsDrawer || wasOpen === isOpen) {
      return;
    }

    const panel = panelRef.current;

    if (panel === null) {
      return;
    }

    const ownerDocument = panel.ownerDocument;

    if (wasOpen && !isOpen) {
      const activeElement = ownerDocument.activeElement;

      const focusWasInside =
        panel.contains(activeElement) ||
        (wasFocusInsidePanelRef.current &&
          (activeElement === null ||
            activeElement === ownerDocument.body ||
            activeElement === ownerDocument.documentElement));

      if (!focusWasInside) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;

        return;
      }

      wasFocusInsidePanelRef.current = false;
      shouldRestorePanelFocusRef.current = true;
      restoredOutsideFocusRef.current = restoreFocusOutsidePanel(
        panel,
        lastOutsideFocusRef.current,
      );

      return;
    }

    if (!wasOpen && isOpen && shouldRestorePanelFocusRef.current) {
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;

      const restored = restoreFocusInsidePanel(
        panel,
        lastInsideFocusRef.current,
      );

      if (restored !== null) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = restored;
      }
    }
  }, [isOpen, panelRef, renderAsDrawer, splitPanelStateId]);

  interface PanelSurfaceArgs {
    activeSurfaceFixedTab: SecondaryPanelFixedTab | undefined;
    activeSurfaceTabId: string | null;
    surfaceTabs: readonly SecondaryPanelRenderableTab[];
    fixedSurfaceTabs: readonly SecondaryPanelFixedTab[];
    isFocused: boolean;
    isFullScreen?: boolean;
    isSurfaceDiffEligibilityPending: boolean;
    onBeginTabDrag?: (
      tabId: string,
      event: ReactPointerEvent<HTMLElement>,
    ) => void;
    onMoveActiveTabToSide?: (side: SplitSide) => void;
    onRemoveSplit?: () => void;
    onToggleFullScreen?: () => void;
    onFocusPane: () => void;
    onSurfaceTabReorder: SecondaryPanelTabReorderHandler;
    paneId: string | null;
    reserveLeadingChrome: boolean;
    reserveNewTabControl: boolean;
    showNewTabControl: boolean;
    showOuterControls: boolean;
    usesPaneArrangementControl: boolean;
    usesWindowChrome: boolean;
  }

  interface PanelTabGroupArgs {
    activeSurfaceFixedTab: SecondaryPanelFixedTab | undefined;
    activeSurfaceTabId: string | null;
    surfaceTabs: readonly SecondaryPanelRenderableTab[];
    fixedSurfaceTabs: readonly SecondaryPanelFixedTab[];
    onBeginTabDrag?: (
      tabId: string,
      event: ReactPointerEvent<HTMLElement>,
    ) => void;
    newTabAriaLabel: string;
    onSurfaceTabReorder: SecondaryPanelTabReorderHandler;
    reserveNewTabButton: boolean;
    showNewTabButton: boolean;
  }

  const renderHidePanelButton = () => (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        renderAsDrawer
          ? PANEL_TAB_CONTROL_CLASS
          : SECONDARY_PANEL_HIDE_ICON_BUTTON_CLASS,
        CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
        "relative",
        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
      )}
      onClick={onClose}
      {...appCommandTarget("panel.toggle")}
      aria-label={
        togglePanelShortcut
          ? `${HIDE_PANEL_LABEL} (${togglePanelShortcut.label})`
          : HIDE_PANEL_LABEL
      }
      aria-keyshortcuts={togglePanelShortcut?.ariaKeyshortcuts}
    >
      <Icon name={RIGHT_PANEL_TOGGLE_ICON_NAME} />
      <AppCommandShortcutHint
        shortcut={togglePanelShortcut}
        className="absolute right-full mr-1"
      />
    </Button>
  );

  const renderRemoveSplitButton = (onRemoveSplit?: () => void) =>
    onRemoveSplit ? (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          renderAsDrawer
            ? PANEL_TAB_CONTROL_CLASS
            : HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
          CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
          "shrink-0",
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
        aria-label="Remove split"
        onClick={onRemoveSplit}
      >
        <Icon name="CloseThreadPane" />
      </Button>
    ) : null;

  const renderConversationCollapseButton = ({
    isFullScreen,
    onMoveActiveTabToSide,
    onToggleFullScreen,
    usesPaneArrangementControl,
  }: {
    isFullScreen?: boolean;
    onMoveActiveTabToSide?: (side: SplitSide) => void;
    onToggleFullScreen?: () => void;
    usesPaneArrangementControl: boolean;
  }) => {
    if (usesPaneArrangementControl) {
      if (onToggleFullScreen === undefined) return null;

      return (
        <PaneArrangementButton
          className={cn(
            renderAsDrawer ? PANEL_TAB_CONTROL_CLASS : "shrink-0",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
          command="panel.fullScreen.toggle"
          isFullScreen={isFullScreen ?? false}
          onMoveToSide={onMoveActiveTabToSide}
          onToggleFullScreen={onToggleFullScreen}
          shortcut={fullScreenShortcut ?? undefined}
        />
      );
    }

    if (conversationCollapseControl === null) return null;

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              renderAsDrawer
                ? PANEL_TAB_CONTROL_CLASS
                : HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
              "shrink-0",
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
            )}
            onClick={conversationCollapseControl.onClick}
            {...appCommandTarget("panel.fullScreen.toggle")}
            aria-label={
              fullScreenShortcut
                ? `${conversationCollapseControl.label} (${fullScreenShortcut.label})`
                : conversationCollapseControl.label
            }
            aria-keyshortcuts={fullScreenShortcut?.ariaKeyshortcuts}
            aria-pressed={conversationCollapseControl.isFullScreen}
          >
            <Icon name={conversationCollapseControl.iconName} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <span>{conversationCollapseControl.label}</span>
          {fullScreenShortcut ? ` (${fullScreenShortcut.label})` : ""}
        </TooltipContent>
      </Tooltip>
    );
  };

  const renderPanelTabGroup = ({
    activeSurfaceFixedTab,
    activeSurfaceTabId,
    surfaceTabs,
    fixedSurfaceTabs,
    newTabAriaLabel,
    onBeginTabDrag,
    onSurfaceTabReorder,
    reserveNewTabButton,
    showNewTabButton: showGroupNewTabButton,
  }: PanelTabGroupArgs) => {
    const activeSurfaceTab = surfaceTabs.find(
      (tab) => tab.tab.id === activeSurfaceTabId,
    );

    const visibleSurfaceTabs = surfaceTabs.filter(
      (tab) => tab.isHidden !== true,
    );

    const hasActiveSurfaceTab = activeSurfaceTab !== undefined;

    const newTabControl = showGroupNewTabButton ? (
      <NewTabButton
        ariaLabel={newTabAriaLabel}
        onOpenNewTab={onOpenNewTab}
        shortcut={newTabShortcut}
        usesDesktopChrome={usesDesktopChrome}
        compact={renderAsDrawer}
      />
    ) : reserveNewTabButton ? (
      <div
        aria-hidden
        data-new-tab-control-reserved=""
        className={cn(
          renderAsDrawer
            ? PANEL_TAB_CONTROL_CLASS
            : SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS,
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
      />
    ) : null;

    if (renderAsDrawer) {
      return (
        <MobilePanelTabPager
          activeTabId={
            activeSurfaceTabId ?? activeSurfaceFixedTab?.tab.id ?? null
          }
          fixedTabs={fixedSurfaceTabs.map((tab) => ({
            id: tab.tab.id,
            label: tab.label,
            ariaLabel: tab.ariaLabel,
            leadingVisual: tab.leadingVisual,
            onSelect: tab.onSelect,
          }))}
          tabs={visibleSurfaceTabs.map((tab) => ({
            id: tab.tab.id,
            label: tab.label,
            ariaLabel: tab.label,
            leadingVisual: tab.leadingVisual,
            onSelect: tab.onSelect,
            onClose: tab.isPinned ? null : tab.onClose,
          }))}
          newTabControl={newTabControl}
        />
      );
    }

    return (
      <>
        {fixedSurfaceTabs.map((fixedTab) => {
          const shortcut =
            fixedTab.tab.kind === "git-diff" ? diffShortcut : null;

          return (
            <PinnedIconTab
              key={fixedTab.tab.id}
              ariaLabel={
                shortcut
                  ? `${fixedTab.ariaLabel} (${shortcut.label})`
                  : fixedTab.ariaLabel
              }
              ariaKeyshortcuts={shortcut?.ariaKeyshortcuts}
              isActive={
                activeSurfaceFixedTab?.tab.id === fixedTab.tab.id &&
                !hasActiveSurfaceTab
              }
              label={fixedTab.label}
              leadingVisual={fixedTab.leadingVisual}
              onClick={fixedTab.onSelect}
              command={
                fixedTab.tab.kind === "git-diff" ? "diff.toggle" : undefined
              }
              onPointerDown={
                onBeginTabDrag
                  ? (event) => onBeginTabDrag(fixedTab.tab.id, event)
                  : undefined
              }
              title={fixedTab.title}
              usesDesktopChrome={usesDesktopChrome}
            />
          );
        })}
        {visibleSurfaceTabs.length > 0 ? (
          <SecondaryPanelTabStrip
            activeTabId={activeSurfaceTabId}
            tabs={visibleSurfaceTabs}
            onBeginTabDrag={onBeginTabDrag}
            onReorderTab={onSurfaceTabReorder}
            usesDesktopChrome={usesDesktopChrome}
            tone={isInspector ? "background" : "sidebar"}
            isPanelOpen={isOpen}
          />
        ) : null}
        {newTabControl}
      </>
    );
  };

  const renderPanelSurface = ({
    activeSurfaceFixedTab,
    activeSurfaceTabId,
    surfaceTabs,
    fixedSurfaceTabs,
    isFocused,
    isFullScreen,
    isSurfaceDiffEligibilityPending,
    onBeginTabDrag,
    onFocusPane,
    onMoveActiveTabToSide,
    onRemoveSplit,
    onToggleFullScreen,
    onSurfaceTabReorder,
    paneId,
    reserveLeadingChrome,
    reserveNewTabControl,
    showNewTabControl,
    showOuterControls,
    usesPaneArrangementControl,
    usesWindowChrome,
  }: PanelSurfaceArgs) => {
    const activeSurfaceTab =
      surfaceTabs.find((tab) => tab.tab.id === activeSurfaceTabId) ?? null;

    const activeSurfaceModel = activeSurfaceTab?.tab ?? null;
    const hasActiveSurfaceTab = activeSurfaceTab !== null;
    const paneRenderContext = { isFocused, onFocusPane };
    const isBrowserSurfaceActive = activeSurfaceModel?.kind === "browser";

    const browserSurface =
      renderBrowserDeck === undefined ||
      (paneId !== null && !isBrowserSurfaceActive)
        ? null
        : renderBrowserDeck(
            isBrowserSurfaceActive ? activeSurfaceModel.id : null,
            paneRenderContext,
          );

    const surfaceContent =
      activeSurfaceTab === null || isBrowserSurfaceActive
        ? null
        : activeSurfaceTab.renderContent(paneRenderContext);

    const surfaceContentFillsRegion =
      activeSurfaceTab?.contentFillsRegion === true;

    const filePreviewScrollPosition =
      activeSurfaceModel === null || isBrowserSurfaceActive
        ? null
        : (filePreviewScrollPositions.get(activeSurfaceModel.id) ?? {
            scrollTop: 0,
          });

    if (activeSurfaceModel !== null && filePreviewScrollPosition !== null) {
      filePreviewScrollPositions.set(
        activeSurfaceModel.id,
        filePreviewScrollPosition,
      );
    }

    const fixedSurfaceContent =
      activeSurfaceFixedTab?.renderContent?.(paneRenderContext);

    const fixedSurfaceContentFillsRegion =
      activeSurfaceFixedTab?.contentFillsRegion === true;

    const isSurfaceDiffActive =
      activeSurfaceFixedTab?.tab.kind === "git-diff" &&
      resolvedGitDiffTabStatus === "eligible";

    const showsSurfaceDiffToolbar = isSurfaceDiffActive && !hasActiveSurfaceTab;

    const isSurfaceTerminalActive =
      activeSurfaceModel?.kind === "terminal" && hasActiveSurfaceTab;

    return (
      <ImageTabLightboxProvider
        activeTabId={activeSurfaceTabId}
        tabs={surfaceTabs}
      >
        <div
          className={getSecondaryPanelChromeStackClassName(
            showsSurfaceDiffToolbar,
            isInspector,
          )}
        >
          <div
            data-testid="thread-secondary-panel-top-chrome"
            className={cn(
              isInspector
                ? "flex h-10 shrink-0 items-center border-b border-(--card-edge)"
                : CHROME_ROW_CLASS,
              "min-w-0 justify-between gap-2",
              renderAsDrawer ? "px-2" : "px-(--omnyo-panel-chrome-padding)",
              !isInspector &&
                usesDesktopChrome &&
                usesWindowChrome &&
                outerPaneContext?.isTopRow !== false &&
                MACOS_WINDOW_DRAG_CLASS,
              !isInspector &&
                usesDesktopChrome &&
                usesWindowChrome &&
                outerPaneContext?.isTopRow !== false &&
                MACOS_CHROME_CONTROL_AXIS_CLASS,
            )}
          >
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1",
                renderAsDrawer && "gap-0",
                reserveLeadingChrome &&
                  collapsedPanelTrafficLightReserveClassName,
              )}
              data-sidebar-split-tab-group={paneId ?? undefined}
              role="toolbar"
              aria-label="Right panel views"
            >
              {renderPanelTabGroup({
                activeSurfaceFixedTab,
                activeSurfaceTabId,
                surfaceTabs,
                fixedSurfaceTabs,
                newTabAriaLabel:
                  onRemoveSplit === undefined
                    ? "Open new tab"
                    : "Open new tab in this pane",
                onBeginTabDrag,
                onSurfaceTabReorder,
                reserveNewTabButton: reserveNewTabControl,
                showNewTabButton: showNewTabControl,
              })}
            </div>
            {showOuterControls ||
            onRemoveSplit ||
            usesPaneArrangementControl ? (
              <div
                className={cn(
                  "flex min-w-0 shrink-0 items-center gap-1",
                  renderAsDrawer && "gap-0",
                )}
                onPointerDown={(event) => event.stopPropagation()}
              >
                {usesPaneArrangementControl || showOuterControls
                  ? renderConversationCollapseButton({
                      isFullScreen,
                      onMoveActiveTabToSide,
                      onToggleFullScreen,
                      usesPaneArrangementControl,
                    })
                  : null}
                {renderAsDrawer ? compactHeaderActions : null}
                {renderRemoveSplitButton(onRemoveSplit)}
                {showOuterControls &&
                (renderAsDrawer || inlinePanelToggle === "button")
                  ? renderHidePanelButton()
                  : null}
              </div>
            ) : null}
          </div>
          {showsSurfaceDiffToolbar ? (
            <GitDiffToolbar
              selectionValue={gitDiffSelectValue}
              selectionOptions={gitDiffSelectOptions}
              onSelectionChange={onGitDiffSelectionChange}
              isSelectorDisabled={
                isDiffFilesLoading || gitDiffTarget === undefined
              }
              stats={gitDiffStats}
              isStatsLoading={isDiffFilesLoading || gitDiffTarget === undefined}
              totalFilesCount={diffFiles.length}
              isTruncated={isGitDiffTruncated}
              fileFilter={gitDiffFileFilter}
              onFileFilterChange={setGitDiffFileFilter}
              areAllFilesCollapsed={areAllCollapsed}
              isCollapseAllDisabled={!hasFiles || isDiffFilesLoading}
              onToggleAllCollapsed={toggleAllCollapsed}
              displayMode={gitDiffDisplayMode}
              onDisplayModeChange={handleGitDiffDisplayModeChange}
              lineOverflowMode={gitDiffLineOverflowMode}
              onLineOverflowModeChange={setGitDiffLineOverflowMode}
            />
          ) : null}
        </div>
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-hidden",
            isInspector ? "bg-background" : "bg-sidebar",
          )}
        >
          {browserSurface}
          {isBrowserSurfaceActive ? null : hasActiveSurfaceTab ? (
            <div
              className={
                isSurfaceTerminalActive || surfaceContentFillsRegion
                  ? "min-h-0 flex-1 overflow-hidden"
                  : cn(PANEL_SCROLL_SLOT_CLASS, "pb-3")
              }
              data-file-preview-scroll-container={
                isSurfaceTerminalActive || surfaceContentFillsRegion
                  ? undefined
                  : ""
              }
            >
              <FilePreviewScrollPositionContext.Provider
                value={filePreviewScrollPosition}
              >
                {surfaceContent ?? (
                  <EmptyStateBlock
                    icon="FileQuestion"
                    title="Nothing to preview"
                    description="This tab has no content to show. Close it and open the file again."
                  />
                )}
              </FilePreviewScrollPositionContext.Provider>
            </div>
          ) : activeSurfaceFixedTab !== undefined &&
            fixedSurfaceContent !== undefined ? (
            <div
              className={
                fixedSurfaceContentFillsRegion
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                  : cn(PANEL_SCROLL_SLOT_CLASS, "p-4 pb-3")
              }
            >
              {fixedSurfaceContent}
            </div>
          ) : isSurfaceDiffEligibilityPending ? (
            resolvedGitDiffTabStatus === "error" ? (
              <GitDiffEligibilityError
                environmentId={environmentId}
                onRetry={onRetryGitDiffEligibility}
              />
            ) : (
              <GitDiffLoadingSkeleton />
            )
          ) : isSurfaceDiffActive ? (
            <>
              {isOpen && gitDiffTarget && gitDiffTarget.type !== "commit"
                ? editReview
                : null}
              <GitDiffTabContent
                environmentId={environmentId}
                target={gitDiffTarget}
                isPanelOpen={isOpen}
                gitDiffPresentation={gitDiffPresentation}
                fileFilter={gitDiffFileFilter ?? ""}
                onClearPendingGitDiffIntent={onClearPendingGitDiffIntent}
                onOpenFileInEditor={onOpenFileInEditor}
                onOpenFilePreview={onOpenFilePreview}
                onSelectionAddToChat={onSelectionAddToChat}
                pendingGitDiffScrollPath={pendingGitDiffScrollPath}
                workspaceRootPath={workspaceRootPath}
              />
            </>
          ) : activeSurfaceFixedTab?.tab.kind === "thread-info" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {metadataContent}
            </div>
          ) : isOpen ? (
            <EmptyStateBlock
              icon="PanelRight"
              title="This panel view is unavailable"
              description="Omnyo can’t show this view right now. Pick another tab above."
              className="py-14"
            />
          ) : null}
        </div>
      </ImageTabLightboxProvider>
    );
  };

  const shouldEnableSidebarSplits =
    !renderAsDrawer && splitPanelStateId !== undefined;

  const splitTabs = shouldEnableSidebarSplits
    ? ([
        ...fixedTabs.map((fixedTab) => ({
          id: fixedTab.tab.id,
          label: fixedTab.label,
          restoresPlacementAfterRemoval: true,
        })),
        ...visibleTabs.map((tab) => ({
          id: tab.tab.id,
          label: tab.label,
          restoresPlacementAfterRemoval:
            !tab.transient && tab.tab.kind !== "new-tab",
          transient: tab.transient === true,
        })),
      ] satisfies SidebarSplitTabDescriptor[])
    : [];

  const globalActiveTabId =
    activeRenderableTab?.tab.id ??
    activeFixedTab?.tab.id ??
    fixedTabs[0]?.tab.id ??
    SIDEBAR_FIXED_INFO_TAB_ID;

  const resolveSplitPaneTabs = (pane: SidebarSplitPaneRenderArgs) =>
    pane.group.tabIds
      .map((tabId) => tabs.find((tab) => tab.tab.id === tabId))
      .filter((tab): tab is SecondaryPanelRenderableTab => tab !== undefined)
      .map((tab) => ({
        ...tab,
        onSelect: () => pane.onSelectTab(tab.tab.id),
      }));

  const panelSurface = shouldEnableSidebarSplits ? (
    <SidebarSplitContainer
      key={splitPanelStateId}
      activeTabId={globalActiveTabId}
      canNavigateTabs={canNavigateTabs && isOpen}
      fixedTabIds={fixedTabs.map((tab) => tab.tab.id)}
      hasNewTabButton={showNewTabButton}
      onTabNavigated={(paneId, isNewTabButton) => {
        window.requestAnimationFrame(() => {
          const control = isNewTabButton
            ? "button[data-panel-new-tab]"
            : 'button[aria-pressed="true"]';

          panelRef.current
            ?.querySelector<HTMLElement>(
              `[data-sidebar-split-tab-group="${CSS.escape(paneId)}"] ${control}`,
            )
            ?.focus({ preventScroll: true });
        });
      }}
      isFullScreen={isConversationCollapsed}
      onActivateTab={(tabId) => {
        const fixedTab = fixedTabs.find(
          (candidate) => candidate.tab.id === tabId,
        );

        if (fixedTab !== undefined) fixedTab.onSelect();
        else tabs.find((tab) => tab.tab.id === tabId)?.onSelect();
      }}
      onGlobalTabReorder={onTabReorder}
      onToggleFullScreen={onToggleConversationCollapse}
      panelStateId={splitPanelStateId}
      tabs={splitTabs}
      renderPane={(pane: SidebarSplitPaneRenderArgs) => {
        const activePaneTabId = pane.group.activeTabId;
        const isSplitPane = pane.onRemoveSplit !== undefined;
        const paneTabs = resolveSplitPaneTabs(pane);

        const paneFixedTabs = fixedTabs
          .filter((fixedTab) => pane.group.tabIds.includes(fixedTab.tab.id))
          .map((fixedTab) => ({
            ...fixedTab,
            onSelect: () => pane.onSelectTab(fixedTab.tab.id),
          }));

        const activePaneFixedTab = paneFixedTabs.find(
          (fixedTab) => fixedTab.tab.id === activePaneTabId,
        );

        return renderPanelSurface({
          activeSurfaceFixedTab: activePaneFixedTab,
          activeSurfaceTabId: activePaneTabId,
          surfaceTabs: paneTabs,
          fixedSurfaceTabs: paneFixedTabs,
          isFocused: pane.isFocused,
          isFullScreen: pane.isMaximized,
          isSurfaceDiffEligibilityPending: isGitDiffEligibilityPending(
            activePaneFixedTab?.tab.kind,
          ),
          onBeginTabDrag: pane.onBeginTabDrag,
          onFocusPane: pane.onFocusPane,
          onMoveActiveTabToSide: pane.onMoveActiveTabToSide,
          onRemoveSplit: pane.onRemoveSplit,
          onToggleFullScreen: pane.onToggleMaximize,
          onSurfaceTabReorder: pane.onReorderTab,
          paneId: pane.paneId,
          reserveLeadingChrome: pane.isTopRow && pane.isLeftEdge,
          reserveNewTabControl:
            isSplitPane && !pane.isFocused && showNewTabButton,
          showNewTabControl:
            (!isSplitPane || pane.isFocused) && showNewTabButton,
          showOuterControls: pane.showOuterControls,
          usesPaneArrangementControl: true,
          usesWindowChrome: pane.isTopRow,
        });
      }}
    />
  ) : (
    renderPanelSurface({
      activeSurfaceFixedTab: activeFixedTab,
      activeSurfaceTabId: activeRenderableTab?.tab.id ?? activeTab?.id ?? null,
      surfaceTabs: tabs,
      fixedSurfaceTabs: fixedTabs,
      isFocused: true,
      isSurfaceDiffEligibilityPending: isGitDiffEligibilityPending(
        activeFixedTab?.tab.kind,
      ),
      onFocusPane: onPanelFocus,
      onSurfaceTabReorder: onTabReorder,
      paneId: null,
      reserveLeadingChrome: true,
      reserveNewTabControl: false,
      showNewTabControl: showNewTabButton,
      showOuterControls: true,
      usesPaneArrangementControl: false,
      usesWindowChrome: true,
    })
  );

  const asideMarkup = (
    <SecondaryPanelAside
      ref={panelRef}
      data-right-panel=""
      data-thread-inspector={isInspector ? "" : undefined}
      tabIndex={-1}
      aria-hidden={!isOpen}
      inert={!isOpen}
      onFocusCapture={handlePanelFocusCapture}
      swipeWidthPercent={
        renderAsDrawer || isSecondaryPanelResizing
          ? undefined
          : isConversationCollapsed
            ? "full"
            : persistedWidthPercent
      }
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden outline-none",
        isInspector
          ? "bg-background"
          : "bg-sidebar group-data-[framed]/sidebar-wrapper:bg-background",
        renderAsDrawer && "min-w-0 flex-1",
        !renderAsDrawer && [
          "absolute inset-y-0 right-0",
          !isConversationCollapsed &&
            (isInspector
              ? "border-l border-transparent"
              : "border-l border-border-seam group-data-[framed]/sidebar-wrapper:border-(--card-edge)"),
          isSecondaryPanelResizing && "right-0 left-0",
          !isOpen && "pointer-events-none invisible translate-x-full",
        ],
      )}
    >
      {panelSurface}
      <IframeDragGuardOverlay
        active={isSecondaryPanelResizing}
        cursor="col-resize"
      />
    </SecondaryPanelAside>
  );

  if (renderAsDrawer) {
    return asideMarkup;
  }

  return (
    <>
      <SecondaryPanelResizeHandle
        isOpen={isOpen}
        isConversationCollapsed={isConversationCollapsed}
        id={`${resizablePanelId}-handle`}
        panelId={resizablePanelId}
        isInspector={isInspector}
        hitTargetRef={resizeHitTargetRef}
      />
      <SecondaryPanelSizedPanel
        panelRef={resizablePanelRef}
        minimumSizeRef={minimumSizeRef}
        id={resizablePanelId}
        collapsible
        collapsedSize={0}
        isConversationCollapsed={isConversationCollapsed}
        isOpen={isOpen}
        openSize={persistedWidthPercent}
        onResize={handlePanelResize}
        style={SECONDARY_PANEL_STYLE}
        className="relative min-w-0 overflow-visible"
      >
        {asideMarkup}
      </SecondaryPanelSizedPanel>
    </>
  );
}

interface NewTabButtonProps {
  compact: boolean;
  ariaLabel: string;
  onOpenNewTab: () => void;
  shortcut: AppShortcutPresentation | null;
  usesDesktopChrome: boolean;
}

interface PinnedIconTabProps {
  ariaLabel: string;
  ariaKeyshortcuts?: string;
  isActive: boolean;
  command?: KeyboardCommandId;
  label: string;
  leadingVisual: ReactNode;
  onClick: () => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  title: string;
  usesDesktopChrome: boolean;
}

function PinnedIconTab({
  ariaLabel,
  ariaKeyshortcuts,
  command,
  isActive,
  label,
  leadingVisual,
  onClick,
  onPointerDown,
  title,
  usesDesktopChrome,
}: PinnedIconTabProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          data-testid={label === "Info" ? "thread-info-tab" : undefined}
          {...(command ? appCommandTarget(command) : {})}
          className={cn(
            "shrink-0",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
          onPointerDown={onPointerDown}
        >
          <TabPill
            label={label}
            ariaLabel={ariaLabel}
            ariaKeyshortcuts={ariaKeyshortcuts}
            iconOnly
            leadingVisual={leadingVisual}
            title={title}
            isActive={isActive}
            onSelect={onClick}
            closeAction={null}
          />
        </div>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

function NewTabButton({
  compact,
  ariaLabel,
  onOpenNewTab,
  shortcut,
  usesDesktopChrome,
}: NewTabButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn(
        compact
          ? PANEL_TAB_CONTROL_CLASS
          : SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS,
        "text-subtle-foreground hover:text-foreground focus:ring-1 focus:ring-ring",
        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
      )}
      onClick={onOpenNewTab}
      {...appCommandTarget("panel.newTab")}
      data-panel-new-tab=""
      aria-label={shortcut ? `${ariaLabel} (${shortcut.label})` : ariaLabel}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
    >
      <Icon name="Plus" />
    </Button>
  );
}

interface SecondaryPanelResizeHandleProps {
  id: string;
  panelId: string;
  isInspector: boolean;
  isOpen: boolean;
  isConversationCollapsed: boolean;
  hitTargetRef: RefObject<HTMLSpanElement | null>;
}

function SecondaryPanelResizeHandle({
  id,
  panelId,
  isInspector,
  isOpen,
  isConversationCollapsed,
  hitTargetRef,
}: SecondaryPanelResizeHandleProps) {
  const isResizing = useAtomValue(resizingSecondaryPanelIdAtom) === panelId;
  const separatorRef = useRef<HTMLDivElement>(null);
  const disabled = !isOpen || isConversationCollapsed;

  useLayoutEffect(() => {
    // INVARIANT: Re-enabling a v4 separator restores its default tab stop.
    if (!disabled && separatorRef.current) separatorRef.current.tabIndex = -1;
  }, [disabled]);

  return (
    <Separator
      id={id}
      elementRef={separatorRef}
      disabled={disabled}
      disableDoubleClick
      data-panel-resize-snap-handle=""
      className={cn(
        "group relative shrink-0 overflow-visible bg-transparent",
        "z-[25]",
        isConversationCollapsed ? "cursor-default" : "cursor-col-resize",
        isOpen && !isConversationCollapsed
          ? "w-0 opacity-100"
          : "pointer-events-none w-0 opacity-0",
        isResizing && "bg-accent/20",
      )}
      aria-label="Resize thread and right panel"
    >
      <span
        aria-hidden
        ref={hitTargetRef}
        data-panel-resize-hit-target=""
        className="absolute inset-y-0 left-1/2 z-10 w-4 -translate-x-1/2 touch-none cursor-col-resize pointer-coarse:w-8 bg-transparent"
      />
      <span
        data-panel-resize-seam=""
        className={cn(
          "left-full transition-colors",
          isInspector
            ? inspectorSeamClassName
            : "pointer-events-none absolute inset-y-0 z-10 w-px bg-border-seam",
          isResizing
            ? "bg-accent-foreground/50"
            : "group-hover:bg-accent-foreground/35",
        )}
      />
    </Separator>
  );
}
