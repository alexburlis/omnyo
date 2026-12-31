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
  Group,
  Panel,
  type GroupImperativeHandle,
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
  SECONDARY_PANEL_ID,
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
  group: GroupImperativeHandle | null,
  secondaryId: string,
  limits: SecondaryPanelWidthLimits,
  persistedWidthPercent: number,
): number | null {
  const currentSecondary = group?.getLayout()[secondaryId];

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

  const [initialWidth] = useState(persistedSecondaryWidthPercent);

  const clampedInitialWidth = clampSecondaryPanelWidthPercent(
    initialWidth,
    minimumSize,
  );

  const isMainCollapsed = open && !renderAsDrawer && collapse?.active === true;

  const horizontalPanelGroupRef = useRef<GroupImperativeHandle>(null);
  const splitPaneId = paneContext?.isSplitPane ? paneContext.paneId : null;
  const suffix = splitPaneId === null ? "" : `-${splitPaneId}`;
  const mainId = mainPanelId + suffix;
  const resizablePanelId = SECONDARY_PANEL_ID + suffix;

  const setSecondaryWidth = useCallback(
    (percent: number) => {
      horizontalPanelGroupRef.current?.setLayout({
        [mainId]: FULL_PANEL_SIZE_PERCENT - percent,
        [resizablePanelId]: percent,
      });
    },
    [mainId, resizablePanelId],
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

      let settleTimer: number | null = null;

      const clearSettleTimer = () => {
        if (settleTimer !== null) {
          window.clearTimeout(settleTimer);
          settleTimer = null;
        }
      };

      const applyWidth = (width: number) => {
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
          resizablePanelId,
          nextLimits,
          persistedSecondaryWidthRef.current,
        );

        if (violatedTarget !== null) {
          clearSettleTimer();
          setSecondaryWidth(violatedTarget);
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
        const width =
          entry?.borderBoxSize?.[0]?.inlineSize ??
          element.getBoundingClientRect().width;

        applyWidth(width);
      });

      observer.observe(element);

      return () => {
        observer.disconnect();
        clearSettleTimer();
      };
    },
    [
      isMainCollapsedRef,
      openRef,
      persistedSecondaryWidthRef,
      renderAsDrawerRef,
      resizablePanelId,
      setSecondaryWidth,
    ],
  );

  useLayoutEffect(() => {
    const group = horizontalPanelGroupRef.current;

    if (renderAsDrawer) {
      return;
    }

    let latestLimits = minimumSizeRef.current;

    if (open && !isMainCollapsed) {
      if (!hasMeasuredWidthRef.current && sizingElementRef.current !== null) {
        hasMeasuredWidthRef.current = true;
        minimumSizeRef.current = computeSecondaryPanelLimits(
          sizingElementRef.current.getBoundingClientRect().width,
        );
      }

      latestLimits = minimumSizeRef.current;

      if (
        !sameSecondaryPanelLimits(committedMinimumSizeRef.current, latestLimits)
      ) {
        committedMinimumSizeRef.current = latestLimits;
        setMinimumSize(latestLimits);
      }
    }

    if (group?.getLayout()[resizablePanelId] === undefined) {
      return;
    }

    if (!open) {
      setSecondaryWidth(0);

      return;
    }

    if (isMainCollapsed) {
      setSecondaryWidth(FULL_PANEL_SIZE_PERCENT);

      return;
    }

    const secondaryWidth = clampSecondaryPanelWidthPercent(
      persistedSecondaryWidthRef.current,
      latestLimits,
    );

    setSecondaryWidth(secondaryWidth);

    const violatedTarget = getViolatedSecondaryWidth(
      group,
      resizablePanelId,
      latestLimits,
      persistedSecondaryWidthRef.current,
    );

    if (violatedTarget !== null) {
      setSecondaryWidth(violatedTarget);
    }
  }, [
    isMainCollapsed,
    minimumSizeRef,
    open,
    persistedSecondaryWidthRef,
    renderAsDrawer,
    resizablePanelId,
    setSecondaryWidth,
    widthAtom,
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

  const canShowNativeBrowserView = renderAsDrawer
    ? open && measuredDrawer === resetKey
    : open && (splitPaneId === null || paneContext?.isFocused === true);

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
        <Group
          key={panelGroupKey ?? resetKey}
          groupRef={horizontalPanelGroupRef}
          data-split-resize-grid-root=""
          orientation="horizontal"
          disableCursor
          resizeTargetMinimumSize={{ coarse: 0, fine: 0 }}
          className="@container isolate min-h-0 min-w-0 flex-1"
          style={{ overflow: "clip" }}
        >
          <Panel
            id={mainId}
            {...(collapse === undefined
              ? {}
              : { collapsible: true, collapsedSize: 0 })}
            defaultSize={
              isMainCollapsed
                ? "0%"
                : open && !renderAsDrawer
                  ? `${FULL_PANEL_SIZE_PERCENT - clampedInitialWidth}%`
                  : "100%"
            }
            minSize={`${minimumSize.min * 100}%`}
            className="isolate min-w-0"
            style={{ overflow: "clip" }}
          >
            {mainContent}
          </Panel>
          <SecondaryPanelMinimumRefContext.Provider value={minimumSizeRef}>
            <SecondaryPanelMinimumContext.Provider value={minimumSize}>
              {inlinePanel}
            </SecondaryPanelMinimumContext.Provider>
          </SecondaryPanelMinimumRefContext.Provider>
        </Group>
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
