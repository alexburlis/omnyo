import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Key,
  type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import {
  Panel,
  PanelGroup,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useResponsiveDrawerRealization } from "@omnyo/shared-ui/responsive-overlay";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  PANEL_COLLAPSE_TRANSITION_CLASS,
  usePanelCollapseTransitionsReady,
} from "./panelTransitionTokens";
import { secondaryPanelWidthPercentAtom } from "./threadSecondaryPanelAtoms";
import {
  isCompactSidebarDrawerShowing,
  subscribeCompactSidebarDrawerShowing,
} from "@/components/ui/sidebar-mobile-drawer-visibility";
import { PluginDetailPanelContext } from "@/components/plugin/plugin-detail-navigation";
import {
  CHAT_WITH_PANEL_MIN_WIDTH_PX,
  clampSecondaryPanelWidthPercent,
  SecondaryPanelMinimumContext,
  useSecondaryPanelSizing,
} from "./secondaryPanelSizing";

const FULL_PANEL_SIZE_PERCENT = 100;

export { CHAT_WITH_PANEL_MIN_WIDTH_PX };

function noopToggleMainCollapse(): void {}

export interface SecondaryPanelRenderArgs {
  presentation: "inline" | "drawer";
  canShowNativeBrowserView: boolean;
  isMainCollapsed: boolean;
  onToggleMainCollapse: () => void;
  resizablePanelId?: string;
}

interface SecondaryPanelLayoutProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  panelGroupKey?: Key;
  resetKey: Key;
  drawerLabel: string;
  drawerFallback: ReactNode;
  mainPanelId: string;
  mainHeader?: ReactNode;
  main: ReactNode;
  mainTakeover?: ReactNode;
  reportToPane?: boolean;
  collapse?: {
    active: boolean;
    onToggle: () => void;
  };
  renderPanel: (args: SecondaryPanelRenderArgs) => ReactNode;
}

export function SecondaryPanelLayout({
  open,
  onToggle,
  onClose,
  panelGroupKey,
  resetKey,
  drawerLabel,
  drawerFallback,
  mainPanelId,
  mainHeader,
  main,
  mainTakeover,
  reportToPane = true,
  collapse,
  renderPanel: renderWorkspacePanel,
}: SecondaryPanelLayoutProps) {
  const { ref: sizingRef, minimum: minimumSize } = useSecondaryPanelSizing(
    0,
    CHAT_WITH_PANEL_MIN_WIDTH_PX,
  );

  const minimumSizeRef = useLatestRef(minimumSize);

  const paneContext = useOptionalPaneContext();
  const pluginDetails = useContext(PluginDetailPanelContext);

  const renderPanel = useCallback(
    (args: SecondaryPanelRenderArgs) => (
      <PluginDetailPanelContext.Provider value={pluginDetails}>
        {renderWorkspacePanel(args)}
      </PluginDetailPanelContext.Provider>
    ),
    [pluginDetails, renderWorkspacePanel],
  );

  const renderAsDrawer = useIsCompactViewport();
  const reportRightPanel = paneContext?.reportRightPanel;
  const onToggleRef = useLatestRef(onToggle);

  const togglePanelFromPane = useCallback(
    () => onToggleRef.current(),
    [onToggleRef],
  );

  useLayoutEffect(() => {
    if (reportRightPanel === undefined) return;
    reportRightPanel(
      reportToPane ? { isOpen: open, onToggle: togglePanelFromPane } : null,
    );
  }, [open, reportRightPanel, reportToPane, togglePanelFromPane]);

  useLayoutEffect(() => {
    if (reportRightPanel === undefined) return;

    return () => reportRightPanel(null);
  }, [reportRightPanel]);

  const sidebarDrawerShowing = useSyncExternalStore(
    subscribeCompactSidebarDrawerShowing,
    isCompactSidebarDrawerShowing,
    () => false,
  );

  const previousSidebarDrawerShowing = useRef(sidebarDrawerShowing);
  useEffect(() => {
    const sidebarOpened =
      sidebarDrawerShowing && !previousSidebarDrawerShowing.current;

    previousSidebarDrawerShowing.current = sidebarDrawerShowing;

    if (!renderAsDrawer || !open || !sidebarOpened) return;
    onClose();
  }, [onClose, open, renderAsDrawer, sidebarDrawerShowing]);

  const transitionsReady = usePanelCollapseTransitionsReady(
    resetKey,
    !renderAsDrawer,
  );

  const persistedSecondaryWidthPercent = useAtomValue(
    secondaryPanelWidthPercentAtom,
  );

  const clampedPersistedSecondaryWidthPercent = clampSecondaryPanelWidthPercent(
    persistedSecondaryWidthPercent,
    minimumSize,
  );

  const isMainCollapsed = open && !renderAsDrawer && collapse?.active === true;

  const horizontalPanelGroupRef = useRef<ImperativePanelGroupHandle | null>(
    null,
  );

  const persistedSecondaryWidthRef = useRef(persistedSecondaryWidthPercent);
  useEffect(() => {
    persistedSecondaryWidthRef.current = persistedSecondaryWidthPercent;
  }, [persistedSecondaryWidthPercent]);

  useLayoutEffect(() => {
    const group = horizontalPanelGroupRef.current;

    if (group === null || renderAsDrawer) {
      return;
    }

    if (group.getLayout().length !== 2) {
      return;
    }

    if (!open) {
      group.setLayout([FULL_PANEL_SIZE_PERCENT, 0]);

      return;
    }

    if (isMainCollapsed) {
      group.setLayout([0, FULL_PANEL_SIZE_PERCENT]);

      return;
    }

    const secondaryWidth = clampSecondaryPanelWidthPercent(
      persistedSecondaryWidthRef.current,
      minimumSizeRef.current,
    );

    group.setLayout([FULL_PANEL_SIZE_PERCENT - secondaryWidth, secondaryWidth]);
  }, [isMainCollapsed, minimumSizeRef, open, renderAsDrawer]);

  useLayoutEffect(() => {
    const group = horizontalPanelGroupRef.current;

    if (group === null || renderAsDrawer || !open || isMainCollapsed) {
      return;
    }

    const layout = group.getLayout();

    if (layout.length !== 2) {
      return;
    }

    const currentSecondary = layout[1];

    if (currentSecondary === undefined) {
      return;
    }

    const targetSecondary =
      currentSecondary > 0
        ? clampSecondaryPanelWidthPercent(currentSecondary, minimumSize)
        : clampSecondaryPanelWidthPercent(
            persistedSecondaryWidthRef.current,
            minimumSize,
          );

    if (Math.abs(currentSecondary - targetSecondary) > 0.01) {
      group.setLayout([
        FULL_PANEL_SIZE_PERCENT - targetSecondary,
        targetSecondary,
      ]);
    }
  }, [isMainCollapsed, minimumSize, open, renderAsDrawer]);

  const [isCompactDrawerContentSettled, setIsCompactDrawerContentSettled] =
    useState(false);

  const { isContentRealized: isPanelRealized, realizeContent: realizePanel } =
    useResponsiveDrawerRealization({
      open,
      enabled: renderAsDrawer,
    });

  const compactDrawerContentSettleFrameRef = useRef<number | null>(null);
  const compactDrawerContentSettleGenerationRef = useRef(0);

  const compactDrawerContentSettleStateRef = useRef({
    open,
    renderAsDrawer,
    resetKey,
  });

  useLayoutEffect(() => {
    compactDrawerContentSettleStateRef.current = {
      open,
      renderAsDrawer,
      resetKey,
    };
  }, [open, renderAsDrawer, resetKey]);

  const cancelCompactDrawerContentSettleFrame = useCallback(() => {
    compactDrawerContentSettleGenerationRef.current += 1;

    if (compactDrawerContentSettleFrameRef.current === null) {
      return;
    }

    window.cancelAnimationFrame(compactDrawerContentSettleFrameRef.current);
    compactDrawerContentSettleFrameRef.current = null;
  }, []);

  useLayoutEffect(() => {
    cancelCompactDrawerContentSettleFrame();
    // oxlint-disable-next-line react/set-state-in-effect
    setIsCompactDrawerContentSettled(false);
  }, [cancelCompactDrawerContentSettleFrame, open, renderAsDrawer, resetKey]);

  useLayoutEffect(
    () => () => {
      cancelCompactDrawerContentSettleFrame();
    },
    [cancelCompactDrawerContentSettleFrame],
  );

  const handleDrawerContentAnimationEnd = useCallback(
    (animationEndedOpen: boolean) => {
      if (!animationEndedOpen) {
        return;
      }

      const currentState = compactDrawerContentSettleStateRef.current;

      if (!currentState.open || !currentState.renderAsDrawer) {
        return;
      }

      cancelCompactDrawerContentSettleFrame();
      const requestGeneration = compactDrawerContentSettleGenerationRef.current;
      const requestResetKey = currentState.resetKey;
      compactDrawerContentSettleFrameRef.current = window.requestAnimationFrame(
        () => {
          compactDrawerContentSettleFrameRef.current = null;
          const latestState = compactDrawerContentSettleStateRef.current;

          if (
            compactDrawerContentSettleGenerationRef.current !==
              requestGeneration ||
            latestState.resetKey !== requestResetKey ||
            !latestState.open ||
            !latestState.renderAsDrawer
          ) {
            return;
          }

          dispatchBrowserViewBoundsSync();

          const stateAfterSync = compactDrawerContentSettleStateRef.current;

          if (
            compactDrawerContentSettleGenerationRef.current ===
              requestGeneration &&
            stateAfterSync.resetKey === requestResetKey &&
            stateAfterSync.open &&
            stateAfterSync.renderAsDrawer
          ) {
            setIsCompactDrawerContentSettled(true);
            realizePanel();
          }
        },
      );
    },
    [cancelCompactDrawerContentSettleFrame, realizePanel],
  );

  const splitPaneId = paneContext?.isSplitPane ? paneContext.paneId : null;

  const canShowNativeBrowserView = renderAsDrawer
    ? open && isCompactDrawerContentSettled
    : open && (splitPaneId === null || paneContext?.isFocused === true);

  const resizablePanelId =
    splitPaneId === null
      ? undefined
      : `thread-detail-secondary-panel-${splitPaneId}`;

  const inlinePanel = useMemo(
    () =>
      renderAsDrawer
        ? null
        : renderPanel({
            presentation: "inline",
            canShowNativeBrowserView,
            isMainCollapsed,
            onToggleMainCollapse: collapse?.onToggle ?? noopToggleMainCollapse,
            resizablePanelId,
          }),
    [
      canShowNativeBrowserView,
      collapse?.onToggle,
      isMainCollapsed,
      renderAsDrawer,
      renderPanel,
      resizablePanelId,
    ],
  );

  const drawerPanel = useMemo(
    () =>
      renderAsDrawer
        ? renderPanel({
            presentation: "drawer",
            canShowNativeBrowserView,
            isMainCollapsed: false,
            onToggleMainCollapse: collapse?.onToggle ?? noopToggleMainCollapse,
          })
        : null,
    [canShowNativeBrowserView, collapse?.onToggle, renderAsDrawer, renderPanel],
  );

  const mainContent = (
    <div
      inert={isMainCollapsed}
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-1 flex-col transition-opacity",
        PANEL_COLLAPSE_TRANSITION_CLASS,
        isMainCollapsed && "opacity-0",
      )}
    >
      {main}
    </div>
  );

  return (
    <>
      <div
        ref={sizingRef}
        data-split-pane-id={
          paneContext?.isSplitPane ? undefined : paneContext?.paneId
        }
        className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col"
      >
        {mainHeader}
        <PanelGroup
          key={panelGroupKey ?? resetKey}
          ref={horizontalPanelGroupRef}
          data-split-resize-grid-root=""
          direction="horizontal"
          className="@container min-h-0 min-w-0 flex-1"
          style={{ overflow: "clip" }}
          data-panel-collapse-instant={transitionsReady ? undefined : ""}
        >
          <Panel
            id={
              splitPaneId === null
                ? mainPanelId
                : `${mainPanelId}-${splitPaneId}`
            }
            {...(collapse === undefined
              ? {}
              : { collapsible: true, collapsedSize: 0 })}
            defaultSize={
              isMainCollapsed
                ? 0
                : open && !renderAsDrawer
                  ? FULL_PANEL_SIZE_PERCENT -
                    clampedPersistedSecondaryWidthPercent
                  : FULL_PANEL_SIZE_PERCENT
            }
            minSize={minimumSize.min * 100}
            order={1}
            className="isolate min-w-0 overflow-clip"
          >
            {mainContent}
          </Panel>
          <SecondaryPanelMinimumContext.Provider value={minimumSize}>
            {inlinePanel}
          </SecondaryPanelMinimumContext.Provider>
        </PanelGroup>
        {mainTakeover ? (
          <div
            data-pane-takeover=""
            className="pointer-events-auto absolute inset-0 z-40 min-h-0 min-w-0 empty:hidden"
          >
            {mainTakeover}
          </div>
        ) : null}
      </div>
      {renderAsDrawer ? (
        <CompactSecondaryPanelShelf
          open={open}
          onClose={onClose}
          srLabel={drawerLabel}
          onContentAnimationEnd={handleDrawerContentAnimationEnd}
        >
          {isPanelRealized ? drawerPanel : drawerFallback}
        </CompactSecondaryPanelShelf>
      ) : null}
    </>
  );
}
