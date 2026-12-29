import {
  createContext,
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
  type RefObject,
} from "react";
import { useAtomValue } from "jotai";
import {
  Panel,
  PanelGroup,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";

import { cn } from "@omnyo/shared-ui/lib/utils";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  getSecondaryPanelWidthAtom,
  SecondaryPanelWidthContext,
} from "./threadSecondaryPanelAtoms";
import {
  isCompactSidebarDrawerShowing,
  subscribeCompactSidebarDrawerShowing,
} from "@/components/ui/sidebar-mobile-drawer-visibility";
import { PluginDetailPanelContext } from "@/components/plugin/plugin-detail-navigation";
import {
  CHAT_WITH_PANEL_MIN_WIDTH_PX,
  clampSecondaryPanelWidthPercent,
  DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
  SecondaryPanelMinimumContext,
  type SecondaryPanelWidthLimits,
} from "./secondaryPanelSizing";
import { secondaryPanelWidthLimits } from "@/lib/split-layout/sizing";

const FULL_PANEL_SIZE_PERCENT = 100;

const SECONDARY_PANEL_LIMITS_SETTLE_MS = 120;

export const SecondaryPanelMinimumRefContext =
  createContext<RefObject<SecondaryPanelWidthLimits> | null>(null);

function computeSecondaryPanelLimits(width: number): SecondaryPanelWidthLimits {
  return width > 0
    ? secondaryPanelWidthLimits(width, CHAT_WITH_PANEL_MIN_WIDTH_PX)
    : DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS;
}

function sameSecondaryPanelLimits(
  a: SecondaryPanelWidthLimits,
  b: SecondaryPanelWidthLimits,
): boolean {
  return a.min === b.min && a.max === b.max;
}

function getViolatedSecondaryWidth(
  group: ImperativePanelGroupHandle | null,
  limits: SecondaryPanelWidthLimits,
  persistedWidthPercent: number,
): number | null {
  if (group === null) {
    return null;
  }

  const layout = group.getLayout();

  if (layout.length !== 2) {
    return null;
  }

  const currentSecondary = layout[1];

  if (currentSecondary === undefined) {
    return null;
  }

  const targetSecondary =
    currentSecondary > 0
      ? clampSecondaryPanelWidthPercent(currentSecondary, limits)
      : clampSecondaryPanelWidthPercent(persistedWidthPercent, limits);

  return Math.abs(currentSecondary - targetSecondary) > 0.01
    ? targetSecondary
    : null;
}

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
  onPreloadPanel?: () => void;
  panelGroupKey?: Key;
  widthThreadId?: string;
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
  onPreloadPanel,
  panelGroupKey,
  widthThreadId,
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
  const [minimumSize, setMinimumSize] = useState<SecondaryPanelWidthLimits>(
    DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
  );

  const minimumSizeRef = useRef<SecondaryPanelWidthLimits>(
    DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
  );

  const committedMinimumSizeRef = useRef<SecondaryPanelWidthLimits>(
    DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
  );

  const sizingElementRef = useRef<HTMLDivElement | null>(null);
  const hasMeasuredWidthRef = useRef(false);

  committedMinimumSizeRef.current = minimumSize;

  const paneContext = useOptionalPaneContext();
  const pluginDetails = useContext(PluginDetailPanelContext);

  const widthAtom = getSecondaryPanelWidthAtom(widthThreadId);

  const renderPanel = useCallback(
    (args: SecondaryPanelRenderArgs) => (
      <PluginDetailPanelContext.Provider value={pluginDetails}>
        <SecondaryPanelWidthContext.Provider value={widthAtom}>
          {renderWorkspacePanel(args)}
        </SecondaryPanelWidthContext.Provider>
      </PluginDetailPanelContext.Provider>
    ),
    [pluginDetails, renderWorkspacePanel, widthAtom],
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

  const persistedSecondaryWidthPercent = useAtomValue(widthAtom);

  const clampedPersistedSecondaryWidthPercent = clampSecondaryPanelWidthPercent(
    persistedSecondaryWidthPercent,
    minimumSize,
  );

  const isMainCollapsed = open && !renderAsDrawer && collapse?.active === true;

  const horizontalPanelGroupRef = useRef<ImperativePanelGroupHandle | null>(
    null,
  );

  const persistedSecondaryWidthRef = useLatestRef(
    persistedSecondaryWidthPercent,
  );

  const openRef = useLatestRef(open);
  const renderAsDrawerRef = useLatestRef(renderAsDrawer);
  const isMainCollapsedRef = useLatestRef(isMainCollapsed);

  const sizingRef = useCallback(
    (element: HTMLDivElement | null) => {
      sizingElementRef.current = element;

      if (element === null) {
        hasMeasuredWidthRef.current = false;

        return;
      }

      const commitLimits = (nextLimits: SecondaryPanelWidthLimits) => {
        if (
          sameSecondaryPanelLimits(committedMinimumSizeRef.current, nextLimits)
        ) {
          return;
        }

        committedMinimumSizeRef.current = nextLimits;
        setMinimumSize(nextLimits);
      };

      if (openRef.current) {
        const initialLimits = computeSecondaryPanelLimits(
          element.getBoundingClientRect().width,
        );

        hasMeasuredWidthRef.current = true;
        minimumSizeRef.current = initialLimits;
        commitLimits(initialLimits);
      }

      if (typeof ResizeObserver === "undefined") {
        return;
      }

      let frame: number | null = null;
      let settleTimer: number | null = null;
      let pendingWidth: number | null = null;

      const clearSettleTimer = () => {
        if (settleTimer !== null) {
          window.clearTimeout(settleTimer);
          settleTimer = null;
        }
      };

      const applyWidth = () => {
        frame = null;
        const width = pendingWidth;
        pendingWidth = null;

        if (width === null) {
          return;
        }

        const nextLimits = computeSecondaryPanelLimits(width);
        hasMeasuredWidthRef.current = true;
        minimumSizeRef.current = nextLimits;

        if (
          !openRef.current ||
          renderAsDrawerRef.current ||
          isMainCollapsedRef.current
        ) {
          clearSettleTimer();

          return;
        }

        const violatedTarget = getViolatedSecondaryWidth(
          horizontalPanelGroupRef.current,
          nextLimits,
          persistedSecondaryWidthRef.current,
        );

        if (violatedTarget !== null) {
          clearSettleTimer();
          horizontalPanelGroupRef.current?.setLayout([
            FULL_PANEL_SIZE_PERCENT - violatedTarget,
            violatedTarget,
          ]);
          commitLimits(nextLimits);

          return;
        }

        if (
          sameSecondaryPanelLimits(committedMinimumSizeRef.current, nextLimits)
        ) {
          clearSettleTimer();

          return;
        }

        clearSettleTimer();
        settleTimer = window.setTimeout(() => {
          settleTimer = null;

          if (
            openRef.current &&
            !renderAsDrawerRef.current &&
            !isMainCollapsedRef.current
          ) {
            commitLimits(minimumSizeRef.current);
          }
        }, SECONDARY_PANEL_LIMITS_SETTLE_MS);
      };

      const observer = new ResizeObserver(([entry]) => {
        pendingWidth =
          entry?.borderBoxSize?.[0]?.inlineSize ??
          element.getBoundingClientRect().width;

        if (frame === null) {
          frame = window.requestAnimationFrame(applyWidth);
        }
      });

      observer.observe(element);

      return () => {
        observer.disconnect();

        if (frame !== null) {
          window.cancelAnimationFrame(frame);
        }

        clearSettleTimer();
      };
    },
    [
      isMainCollapsedRef,
      openRef,
      persistedSecondaryWidthRef,
      renderAsDrawerRef,
    ],
  );

  useLayoutEffect(() => {
    if (renderAsDrawer || !open || isMainCollapsed) {
      return;
    }

    if (!hasMeasuredWidthRef.current && sizingElementRef.current !== null) {
      hasMeasuredWidthRef.current = true;
      minimumSizeRef.current = computeSecondaryPanelLimits(
        sizingElementRef.current.getBoundingClientRect().width,
      );
    }

    const latestLimits = minimumSizeRef.current;

    if (
      !sameSecondaryPanelLimits(committedMinimumSizeRef.current, latestLimits)
    ) {
      committedMinimumSizeRef.current = latestLimits;
      setMinimumSize(latestLimits);
    }
  }, [isMainCollapsed, open, renderAsDrawer]);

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
  }, [
    isMainCollapsed,
    minimumSizeRef,
    open,
    persistedSecondaryWidthRef,
    renderAsDrawer,
    widthAtom,
  ]);

  useLayoutEffect(() => {
    const group = horizontalPanelGroupRef.current;

    if (group === null || renderAsDrawer || !open || isMainCollapsed) {
      return;
    }

    const violatedTarget = getViolatedSecondaryWidth(
      group,
      minimumSize,
      persistedSecondaryWidthRef.current,
    );

    if (violatedTarget !== null) {
      group.setLayout([
        FULL_PANEL_SIZE_PERCENT - violatedTarget,
        violatedTarget,
      ]);
    }
  }, [
    isMainCollapsed,
    minimumSize,
    open,
    persistedSecondaryWidthRef,
    renderAsDrawer,
  ]);

  const [drawerMounted, setDrawerMounted] = useState(false);

  if (renderAsDrawer && open && !drawerMounted) setDrawerMounted(true);

  const [measuredDrawer, setMeasuredDrawer] = useState<Key | null>(null);
  useLayoutEffect(() => {
    if (!renderAsDrawer || !open) return;

    const frame = window.requestAnimationFrame(() => {
      dispatchBrowserViewBoundsSync();
      setMeasuredDrawer(resetKey);
    });

    return () => {
      window.cancelAnimationFrame(frame);
      setMeasuredDrawer(null);
    };
  }, [open, renderAsDrawer, resetKey]);

  const splitPaneId = paneContext?.isSplitPane ? paneContext.paneId : null;

  const canShowNativeBrowserView = renderAsDrawer
    ? open && measuredDrawer === resetKey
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
        "relative flex h-full min-h-0 min-w-0 flex-1 flex-col",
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
          className="@container isolate min-h-0 min-w-0 flex-1"
          style={{ overflow: "clip" }}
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
          <SecondaryPanelMinimumRefContext.Provider value={minimumSizeRef}>
            <SecondaryPanelMinimumContext.Provider value={minimumSize}>
              {inlinePanel}
            </SecondaryPanelMinimumContext.Provider>
          </SecondaryPanelMinimumRefContext.Provider>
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
          canSwipeOpen={!open && (paneContext?.isFocused ?? true)}
          open={open}
          onClose={onClose}
          onDragOpenStart={onPreloadPanel}
          onOpen={() => {
            if (!open) onToggleRef.current();
          }}
          srLabel={drawerLabel}
        >
          {drawerMounted ? drawerPanel : drawerFallback}
        </CompactSecondaryPanelShelf>
      ) : null}
    </>
  );
}
