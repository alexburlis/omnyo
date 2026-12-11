import { useDesktopMenuTitle } from "@/components/commands/AppCommandProvider";
import { appToast } from "@/components/ui/app-toast";
import { getRestoredHistorySnapshotLocationKey } from "@/lib/app-route-history";
import { PANE_LIMIT_TOAST_MESSAGE } from "@/lib/split-layout/openPaneContentInSplit";
import { canSplitRootAtWidth } from "@/lib/split-layout/sizing";
import { useLocation } from "react-router-dom";
import { useLatestRef } from "@/hooks/useLatestRef";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import { readClientUsageConsent } from "@/lib/usage-consent";
import { focusPaneComposer } from "@/lib/pane-composer-focus";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  PANE_FOCUS_APP_COMMAND_IDS,
} from "@omnyo/domain";
import { hoveredRailSpaceAtom } from "@/components/sidebar/rail-hover-outline";
import { sidebarSpaceForPaneContent } from "@/components/sidebar/sidebarScope";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useRouteState } from "@/hooks/useRouteState";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import {
  getThreadRoutePath,
  type ThreadRoutePathArgs,
} from "@/lib/route-paths";
import { useIsMutating } from "@tanstack/react-query";
import { OmnyoHttpError } from "@/lib/sdk";
import { useThread } from "@/hooks/queries/thread-queries";
import { useSplitWorkspaceActive } from "@/hooks/useSplitWorkspaceActive";
import { visibleChatIdsAtom } from "@/lib/visible-chat-haptics";
import {
  activateTab,
  captureClosedPaneEntry,
  captureClosedTabEntry,
  closeOtherTabs,
  closeTab,
  computePaneRects,
  countPanes,
  createPaneNode,
  cycleTab,
  findPane,
  getActiveContent,
  isSameExactPaneContent,
  isSamePaneContent,
  listPanes,
  MAX_PANES,
  movePane,
  openTab,
  pushClosedEntry,
  removePane,
  reopenClosed,
  resizeSplit,
  setFocus,
  splitPane,
  swapPanes,
} from "@/lib/split-layout";
import {
  closedPaneHistoryAtom,
  dimInactiveSplitsAtom,
  maximizedPaneIdAtom,
  pendingRightPanelRestoreAtom,
  splitLayoutAtom,
  splitWorkspaceWidthAtom,
  windowRightPanelOpenAtom,
} from "@/lib/split-layout/atoms";
import { SplitResizeDivider as SplitDivider } from "@/components/ui/SplitResizeDivider";
import { PageRefreshActivityProvider } from "@/lib/page-refresh-activity";
import type {
  LayoutNode,
  PaneContent,
  PaneNode,
  PaneTab,
  SplitLayout,
  SplitPath,
  SplitSide,
} from "@/lib/split-layout";
import {
  beginSplitDrag,
  decidePaneDrop,
  SPLIT_PANE_DATA_ATTR,
} from "@/lib/split-drag";
import {
  useAppCommandContext,
  useAppCommandHandler,
  useIndexedAppCommandHandlers,
} from "@/components/commands/AppCommandProvider";
import {
  DefaultPaneContextProvider,
  PaneContext,
  useOptionalPaneContext,
  type PaneContextValue,
  type PaneNavigationOptions,
  type PaneRightPanelState,
} from "./PaneContext";
import { LazyThreadDetailView as ThreadDetailView } from "./LazyThreadDetailView";
import { LazyRootComposeView as RootComposeView } from "@/views/LazyRootComposeView";
import { RetainedPluginPanels } from "@/components/plugin/RetainedPluginPanels";
import { LazyPluginPanelRightPanelHost } from "@/components/plugin/PluginPanelRightPanelHostSplit";
import { PluginPanelView } from "@/views/PluginPanelView";
import {
  PluginPageBreadcrumbsContext,
  type PluginPageBreadcrumbs,
  useResolvedPluginPageBreadcrumbs,
} from "@/lib/plugin-page-breadcrumbs";
import {
  AppPageHeader,
  HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
} from "@/components/layout/AppPageHeader";
import { AppBreadcrumbs } from "@/components/layout/AppBreadcrumbs";
import { resourceRouteLabelAtom } from "@/components/layout/resourceRouteLabelAtom";
import { resolveAutomationBreadcrumbs } from "@/components/tools/tools-navigation";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import {
  PluginPanelHeaderActions,
  PluginPanelHeaderCenter,
  PluginPanelPageHeader,
} from "@/components/plugin/PluginPanelHeader";
import { getAdjacentPaneId, getDirectionalPaneId } from "./splitPaneCommands";
import {
  applyThreadPaneActionToLayout,
  createSinglePaneLayout,
  focusedPaneRoute,
  paneContentRoute,
  reconcileLayoutForContent,
  replaceOriginPaneContent,
  threadPaneContent,
} from "./splitThreadNavigation";
import { ThreadDetailWorkerPoolProvider } from "./ThreadDetailWorkerPoolProvider";
import {
  getOmnyoDesktopInfo,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { CONTEXT_INACTIVE_TEXT_CLASS } from "@omnyo/shared-ui/context-selection";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import {
  PaneHeaderContextMenu,
  PaneHeaderControls,
} from "./PaneHeaderContextMenu";
import { PaneTabStrip } from "./PaneTabStrip";
import { wsManager } from "@/lib/ws";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import { PluginDetailOpenerBoundary } from "@/components/plugin/plugin-detail-opener";
import { LazyPluginDetailPaneView } from "@/views/ToolsViewSplits";

function PluginPagePanelHost({
  children,
  ...props
}: {
  children: ReactNode;
  flushPageInsets?: boolean;
  paneId?: string;
  panelPath: string;
  pluginId: string;
  subPath: string;
}) {
  const pane = useOptionalPaneContext();

  return (
    <PluginDetailOpenerBoundary
      key={`${props.pluginId}/${props.panelPath}`}
      isFocused={pane?.isFocused ?? true}
    >
      <LazyPluginPanelRightPanelHost {...props}>
        {children}
      </LazyPluginPanelRightPanelHost>
    </PluginDetailOpenerBoundary>
  );
}

const PANE_DRAG_ENGAGE_DISTANCE_PX = 7;

type BeginPaneDrag = (
  paneId: string,
  event: ReactPointerEvent,
  label: string,
) => void;

const EMPTY_PATH: SplitPath = [];

type NavigateInPane = (
  paneId: string,
  originContent: PaneContent,
  thread: ThreadRoutePathArgs,
  options?: PaneNavigationOptions,
) => void;

interface SplitThreadAreaProps {
  routeContent?: PaneContent;
}

interface PreservedScrollPosition {
  left: number;
  top: number;
}

function usePreservedSplitScrollPositions(maximizedPaneId: string | null) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const positionsRef = useRef(new Map<HTMLElement, PreservedScrollPosition>());
  const previousMaximizedPaneIdRef = useRef(maximizedPaneId);

  const captureVisibleScrollPositions = useCallback(() => {
    const workspace = workspaceRef.current;

    if (workspace === null) {
      return;
    }

    for (const pane of workspace.querySelectorAll<HTMLElement>(
      `[${SPLIT_PANE_DATA_ATTR}]:not([aria-hidden="true"])`,
    )) {
      for (const element of pane.querySelectorAll<HTMLElement>("*")) {
        if (element.scrollLeft === 0 && element.scrollTop === 0) {
          positionsRef.current.delete(element);
          continue;
        }

        positionsRef.current.set(element, {
          left: element.scrollLeft,
          top: element.scrollTop,
        });
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (previousMaximizedPaneIdRef.current === maximizedPaneId) {
      return;
    }

    previousMaximizedPaneIdRef.current = maximizedPaneId;

    const restore = (): boolean => {
      const workspace = workspaceRef.current;
      let corrected = false;

      for (const [element, position] of positionsRef.current) {
        if (workspace === null || !workspace.contains(element)) {
          positionsRef.current.delete(element);
          continue;
        }

        if (
          element.scrollLeft === position.left &&
          element.scrollTop === position.top
        ) {
          continue;
        }

        element.scrollLeft = position.left;
        element.scrollTop = position.top;
        corrected = true;
      }

      return corrected;
    };

    restore();
    let frame: number | null = null;
    let framesRemaining = 5;

    const restoreUntilSettled = () => {
      const corrected = restore();
      framesRemaining -= 1;
      frame =
        corrected && framesRemaining > 0
          ? window.requestAnimationFrame(restoreUntilSettled)
          : null;
    };

    frame = window.requestAnimationFrame(restoreUntilSettled);

    return () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [maximizedPaneId]);

  return { captureVisibleScrollPositions, workspaceRef };
}

export function SplitThreadArea(props: SplitThreadAreaProps = {}) {
  return (
    <ThreadDetailWorkerPoolProvider>
      <SplitThreadAreaContent {...props} />
    </ThreadDetailWorkerPoolProvider>
  );
}

function SplitThreadAreaContent({ routeContent }: SplitThreadAreaProps) {
  const { projectId, threadId } = useRouteState();
  const location = useLocation();
  const splitWorkspaceActive = useSplitWorkspaceActive();
  const navigate = useImmediateRouteNavigate();
  const store = useStore();
  const [storedLayout, setLayout] = useAtom(splitLayoutAtom);
  const dimsInactiveSplits = useAtomValue(dimInactiveSplitsAtom);
  const hoveredRailSpace = useAtomValue(hoveredRailSpaceAtom);

  const [maximizedPaneId, setMaximizedPaneIdAtom] =
    useAtom(maximizedPaneIdAtom);

  const routeThread = useMemo<ThreadRoutePathArgs | null>(
    () => (projectId && threadId ? { projectId, threadId } : null),
    [projectId, threadId],
  );

  const currentContent = useMemo<PaneContent | null>(
    () => routeContent ?? (routeThread ? threadPaneContent(routeThread) : null),
    [routeContent, routeThread],
  );

  const [reconciledContent, setReconciledContent] =
    useState<PaneContent | null>(null);

  const restoredFromSnapshot =
    getRestoredHistorySnapshotLocationKey() === location.key &&
    storedLayout !== null;

  const needsContentReconcile =
    !restoredFromSnapshot &&
    currentContent !== null &&
    (reconciledContent === null ||
      !isSameExactPaneContent(reconciledContent, currentContent));

  useEffect(() => {
    if (currentContent === null) {
      return;
    }

    setReconciledContent((previous) =>
      previous !== null && isSameExactPaneContent(previous, currentContent)
        ? previous
        : currentContent,
    );

    if (
      getRestoredHistorySnapshotLocationKey() === location.key &&
      store.get(splitLayoutAtom) !== null
    ) {
      return;
    }

    setLayout((previous) =>
      reconcileLayoutForContent(previous, currentContent),
    );
  }, [currentContent, location.key, setLayout, store]);

  const layout: SplitLayout | null =
    needsContentReconcile && currentContent !== null
      ? reconcileLayoutForContent(storedLayout, currentContent)
      : (storedLayout ??
        (currentContent?.kind === "thread" && routeThread
          ? createSinglePaneLayout(routeThread)
          : currentContent
            ? reconcileLayoutForContent(null, currentContent)
            : null));

  const panes = useMemo(
    () => (layout === null ? [] : listPanes(layout.root)),
    [layout],
  );

  const isSplitActive = splitWorkspaceActive && panes.length > 1;
  const wasSplitRef = useRef(isSplitActive);

  useEffect(() => {
    if (
      isSplitActive &&
      !wasSplitRef.current &&
      readClientUsageConsent().active
    ) {
      recordTelemetryEvent({
        name: "ui_feature_used",
        properties: { feature: "split_view" },
      });
    }

    wasSplitRef.current = isSplitActive;
  }, [isSplitActive]);

  const maximizedPane =
    layout !== null && maximizedPaneId !== null
      ? findPane(layout.root, maximizedPaneId)
      : null;

  const effectiveMaximizedPaneId =
    layout !== null &&
    countPanes(layout.root) > 1 &&
    maximizedPaneId !== null &&
    maximizedPane !== null
      ? maximizedPaneId
      : null;

  const setVisibleChatIds = useSetAtom(visibleChatIdsAtom);

  useLayoutEffect(() => {
    if (currentContent === null) return;

    const visibleContents = splitWorkspaceActive
      ? panes
          .filter(
            (pane) =>
              effectiveMaximizedPaneId === null ||
              pane.paneId === effectiveMaximizedPaneId,
          )
          .map((pane) => getActiveContent(pane))
      : [currentContent];

    setVisibleChatIds(
      visibleContents.flatMap((content) =>
        content.kind === "thread" ? [content.threadId] : [],
      ),
    );

    return () => setVisibleChatIds([]);
  }, [
    currentContent,
    effectiveMaximizedPaneId,
    panes,
    setVisibleChatIds,
    splitWorkspaceActive,
  ]);

  const {
    captureVisibleScrollPositions,
    workspaceRef: preservedScrollWorkspaceRef,
  } = usePreservedSplitScrollPositions(effectiveMaximizedPaneId);

  const setMaximizedPaneId = useCallback(
    (next: SetStateAction<string | null>) => {
      captureVisibleScrollPositions();
      setMaximizedPaneIdAtom(next);
    },
    [captureVisibleScrollPositions, setMaximizedPaneIdAtom],
  );

  useEffect(
    () =>
      wsManager.onThreadPaneAction((signal) => {
        const current = store.get(splitLayoutAtom);

        if (current === null) {
          return;
        }

        const previousMaximizedPaneId = store.get(maximizedPaneIdAtom);

        const next = applyThreadPaneActionToLayout(
          current,
          previousMaximizedPaneId,
          { projectId: signal.projectId, threadId: signal.threadId },
          signal.action,
        );

        if (next.layout !== current) {
          store.set(splitLayoutAtom, next.layout);
          const route = focusedPaneRoute(next.layout);

          if (route !== null) {
            navigate(route, { replace: true });
          }
        }

        if (next.maximizedPaneId !== previousMaximizedPaneId) {
          setMaximizedPaneId(next.maximizedPaneId);
        }

        if (next.dimInactiveSplits !== null) {
          store.set(dimInactiveSplitsAtom, next.dimInactiveSplits);
        }
      }),
    [navigate, setMaximizedPaneId, store],
  );

  useEffect(() => {
    if (maximizedPaneId === null) return;

    if (
      layout === null ||
      countPanes(layout.root) < 2 ||
      maximizedPane === null
    ) {
      setMaximizedPaneId(null);

      return;
    }

    if (layout.focusedPaneId !== maximizedPaneId) {
      setMaximizedPaneId(layout.focusedPaneId);
    }
  }, [layout, maximizedPane, maximizedPaneId, setMaximizedPaneId]);

  const workspaceLeftRef = useRef(false);
  useLayoutEffect(() => {
    workspaceLeftRef.current = false;

    return () => {
      workspaceLeftRef.current = true;
    };
  }, []);

  const currentContentRef = useLatestRef(currentContent);
  const splitWorkspaceActiveRef = useLatestRef(splitWorkspaceActive);

  const navigateInPane = useCallback<NavigateInPane>(
    (paneId, originContent, thread, options) => {
      const current = store.get(splitLayoutAtom);

      const next =
        current === null
          ? null
          : replaceOriginPaneContent(
              current,
              paneId,
              originContent,
              threadPaneContent(thread),
            );

      if (next !== null) store.set(splitLayoutAtom, next);

      const showsOrigin =
        current === null || !splitWorkspaceActiveRef.current
          ? currentContentRef.current !== null &&
            isSamePaneContent(currentContentRef.current, originContent)
          : next?.focusedPaneId === paneId;

      if (showsOrigin && !workspaceLeftRef.current) {
        navigate(getThreadRoutePath(thread), options);
      }
    },
    [currentContentRef, navigate, splitWorkspaceActiveRef, store],
  );

  const [keyboardFocusRequest, setKeyboardFocusRequest] = useState<{
    paneId: string;
  } | null>(null);

  const [paneRightPanels, setPaneRightPanels] = useState<
    ReadonlyMap<string, PaneRightPanelState>
  >(() => new Map());

  const paneRightPanelsRef = useRef(new Map<string, PaneRightPanelState>());

  const reportPaneRightPanel = useCallback(
    (paneId: string, state: PaneRightPanelState | null) => {
      const refCurrent = paneRightPanelsRef.current.get(paneId);

      if (state === null) {
        if (refCurrent !== undefined) {
          paneRightPanelsRef.current.delete(paneId);
        }
      } else if (
        refCurrent === undefined ||
        refCurrent.isOpen !== state.isOpen ||
        refCurrent.onToggle !== state.onToggle
      ) {
        paneRightPanelsRef.current.set(paneId, state);
      }

      setPaneRightPanels((previous) => {
        const current = previous.get(paneId);

        if (state === null) {
          if (current === undefined) return previous;
          const next = new Map(previous);
          next.delete(paneId);

          return next;
        }

        if (
          current !== undefined &&
          current.isOpen === state.isOpen &&
          current.onToggle === state.onToggle
        ) {
          return previous;
        }

        return new Map(previous).set(paneId, state);
      });
    },
    [],
  );

  const pendingRightPanelRestore = useAtomValue(pendingRightPanelRestoreAtom);

  const focusedRightPanelPaneId =
    effectiveMaximizedPaneId ?? layout?.focusedPaneId ?? null;

  const focusedRightPanel =
    focusedRightPanelPaneId === null
      ? null
      : (paneRightPanels.get(focusedRightPanelPaneId) ?? null);

  useLayoutEffect(() => {
    const liveFocusedRightPanel =
      focusedRightPanelPaneId === null
        ? null
        : (paneRightPanelsRef.current.get(focusedRightPanelPaneId) ??
          focusedRightPanel);

    store.set(windowRightPanelOpenAtom, liveFocusedRightPanel?.isOpen ?? false);

    if (
      pendingRightPanelRestore === null ||
      pendingRightPanelRestore.locationKey !== location.key ||
      liveFocusedRightPanel === null
    ) {
      return;
    }

    if (liveFocusedRightPanel.isOpen !== pendingRightPanelRestore.isOpen) {
      liveFocusedRightPanel.onToggle();
    }

    store.set(pendingRightPanelRestoreAtom, null);
  }, [
    focusedRightPanel,
    focusedRightPanelPaneId,
    location.key,
    pendingRightPanelRestore,
    store,
  ]);

  useLayoutEffect(() => {
    const element =
      panes.length > 1
        ? preservedScrollWorkspaceRef.current
        : typeof document === "undefined"
          ? null
          : (document.querySelector<HTMLElement>(
              "[data-app-content-shell] main",
            ) ?? document.querySelector<HTMLElement>("main"));

    if (element === null) return;

    const updateWidth = (width: number) => {
      if (width > 0) store.set(splitWorkspaceWidthAtom, width);
    };

    updateWidth(element.getBoundingClientRect().width);

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];

      if (entry !== undefined) {
        updateWidth(entry.contentRect.width);
      }
    });

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [panes.length, preservedScrollWorkspaceRef, store]);

  useEffect(() => {
    if (keyboardFocusRequest === null) return;
    const paneId = keyboardFocusRequest.paneId;
    const pane = layout === null ? null : findPane(layout.root, paneId);
    const workspace = preservedScrollWorkspaceRef.current;

    const root = Array.from(
      workspace?.querySelectorAll<HTMLElement>("[data-split-pane-id]") ?? [],
    ).find((element) => element.dataset.splitPaneId === paneId);

    if (!root || !pane || layout?.focusedPaneId !== paneId) return;
    let observer: MutationObserver | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const cancel = () => {
      observer?.disconnect();
      clearTimeout(timeout);
    };

    const finish = () => {
      cancelAnimationFrame(frame);
      cancel();
      setKeyboardFocusRequest((current) =>
        current === keyboardFocusRequest ? null : current,
      );
    };

    const focus = () => {
      if (!root.isConnected || root.getAttribute("aria-hidden") === "true")
        return false;

      const composer = root.querySelector<HTMLElement>(
        "[data-promptbox] [contenteditable='true'], [data-promptbox] textarea:not(:disabled)",
      );

      if (composer) {
        focusPaneComposer(composer);

        return document.activeElement === composer;
      }

      return false;
    };

    const frame = requestAnimationFrame(() => {
      if (focus()) {
        finish();

        return;
      }

      const content =
        root.querySelector<HTMLElement>("[data-pane-content]") ?? root;

      const control =
        getActiveContent(pane).kind === "thread"
          ? null
          : content.querySelector<HTMLElement>(
              "input:not(:disabled), textarea:not(:disabled), [contenteditable='true'], button:not(:disabled), a[href], [tabindex='0']",
            );

      (control ?? root).focus({ preventScroll: true });
      observer = new MutationObserver(() => {
        if (document.activeElement !== root) {
          finish();

          return;
        }

        if (focus()) finish();
      });
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["contenteditable", "disabled"],
      });
      timeout = setTimeout(finish, 1000);
    });

    document.addEventListener("pointerdown", finish, true);
    document.addEventListener("keydown", finish, true);

    return () => {
      cancelAnimationFrame(frame);
      cancel();
      document.removeEventListener("pointerdown", finish, true);
      document.removeEventListener("keydown", finish, true);
    };
  }, [keyboardFocusRequest, layout, preservedScrollWorkspaceRef]);

  const focusPane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null || current.focusedPaneId === paneId) {
        return;
      }

      const pane = findPane(current.root, paneId);
      store.set(splitLayoutAtom, setFocus(current, paneId));

      if (store.get(maximizedPaneIdAtom) !== null) {
        setMaximizedPaneId(paneId);
      }

      if (pane !== null) {
        navigate(paneContentRoute(getActiveContent(pane)), { replace: true });
      }
    },
    [navigate, setMaximizedPaneId, store],
  );

  const closePane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) {
        return;
      }

      const closedEntry = captureClosedPaneEntry(current, paneId);

      if (countPanes(current.root) === 1) {
        const pane = findPane(current.root, paneId);

        if (pane === null) return;
        const active = getActiveContent(pane);

        if (pane.tabs.length === 1 && active.kind === "new-thread") return;
        store.set(closedPaneHistoryAtom, (prev) =>
          pushClosedEntry(prev, closedEntry),
        );

        const resetLayout: SplitLayout = {
          version: 2,
          root: createPaneNode(paneId, { kind: "new-thread" }),
          focusedPaneId: paneId,
        };

        store.set(splitLayoutAtom, {
          ...current,
          root: current.root.type === "pane" ? resetLayout.root : current.root,
          focusedPaneId: paneId,
        });
        setMaximizedPaneId(null);
        navigate(paneContentRoute({ kind: "new-thread" }));

        return;
      }

      const next = removePane(current, paneId);

      if (next === current) {
        return;
      }

      store.set(closedPaneHistoryAtom, (prev) =>
        pushClosedEntry(prev, closedEntry),
      );
      store.set(splitLayoutAtom, next);

      if (store.get(maximizedPaneIdAtom) === paneId) {
        setMaximizedPaneId(null);
      }

      const route = focusedPaneRoute(next);

      if (route !== null) {
        navigate(route);
      }
    },
    [navigate, setMaximizedPaneId, store],
  );

  const activatePaneTab = useCallback(
    (paneId: string, tabId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;
      const next = activateTab(current, paneId, tabId);

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const route = focusedPaneRoute(next);

      if (route !== null) {
        navigate(route, { replace: true });
      }
    },
    [navigate, store],
  );

  const closePaneTab = useCallback(
    (paneId: string, tabId?: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;
      const closedEntry = captureClosedTabEntry(current, paneId, tabId);
      const next = closeTab(current, paneId, tabId);

      if (next === current) return;
      store.set(closedPaneHistoryAtom, (prev) =>
        pushClosedEntry(prev, closedEntry),
      );
      store.set(splitLayoutAtom, next);

      if (
        store.get(maximizedPaneIdAtom) === paneId &&
        findPane(next.root, paneId) === null
      ) {
        setMaximizedPaneId(null);
      }

      const nextRoute = focusedPaneRoute(next);

      if (nextRoute !== null) {
        navigate(nextRoute);
      }
    },
    [navigate, setMaximizedPaneId, store],
  );

  const closeOtherPaneTabs = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;
      const next = closeOtherTabs(current, paneId);

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const nextRoute = focusedPaneRoute(next);

      if (nextRoute !== null) {
        navigate(nextRoute);
      }
    },
    [navigate, store],
  );

  const openNewTabInPane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;
      const next = openTab(current, paneId, { kind: "new-thread" });

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const route = focusedPaneRoute(next);

      if (route !== null) {
        navigate(route);
      }
    },
    [navigate, store],
  );

  const splitRightFromPane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;

      const candidateSplit =
        countPanes(current.root) >= MAX_PANES
          ? null
          : splitPane(current, paneId, "right", { kind: "new-thread" });

      const canSplit =
        candidateSplit !== null &&
        candidateSplit !== current &&
        canSplitRootAtWidth(
          candidateSplit.root,
          store.get(splitWorkspaceWidthAtom),
        );

      const next = canSplit
        ? candidateSplit
        : openTab(current, current.focusedPaneId, { kind: "new-thread" });

      if (!canSplit) {
        appToast.message(PANE_LIMIT_TOAST_MESSAGE);
      }

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const route = focusedPaneRoute(next);

      if (route !== null) {
        navigate(route);
      }
    },
    [navigate, store],
  );

  const reopenClosedInWindow = useCallback((): boolean => {
    const current = store.get(splitLayoutAtom);
    const stack = store.get(closedPaneHistoryAtom);

    if (current === null || stack.length === 0) return false;

    const { layout: nextLayout, stack: nextStack } = reopenClosed(
      current,
      stack,
    );

    store.set(closedPaneHistoryAtom, nextStack);

    if (nextLayout !== current) {
      store.set(splitLayoutAtom, nextLayout);
      const route = focusedPaneRoute(nextLayout);

      if (route !== null) {
        navigate(route);
      }
    }

    return true;
  }, [navigate, store]);

  const cyclePaneTab = useCallback(
    (paneId: string, delta: 1 | -1) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) return;
      const next = cycleTab(current, paneId, delta);

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const route = focusedPaneRoute(next);

      if (route !== null) {
        navigate(route, { replace: true });
      }
    },
    [navigate, store],
  );

  const toggleMaximizePane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);
      const pane = current === null ? null : findPane(current.root, paneId);

      if (current === null || countPanes(current.root) < 2 || pane === null) {
        return;
      }

      if (current.focusedPaneId !== paneId) {
        const next = setFocus(current, paneId);
        store.set(splitLayoutAtom, next);
        const route = focusedPaneRoute(next);

        if (route !== null) navigate(route, { replace: true });
      }

      setMaximizedPaneId((previous) => (previous === paneId ? null : paneId));
    },
    [navigate, setMaximizedPaneId, store],
  );

  const movePaneToSide = useCallback(
    (paneId: string, side: SplitSide) => {
      const current = store.get(splitLayoutAtom);

      if (current === null || countPanes(current.root) < 2) return;

      const rects = computePaneRects(current.root);

      const candidates = listPanes(current.root).filter(
        (pane) => pane.paneId !== paneId,
      );

      const edgePosition = (candidateId: string) => {
        const rect = rects.get(candidateId);

        if (rect === undefined) return 0;

        switch (side) {
          case "left":
            return rect.x;
          case "right":
            return -(rect.x + rect.w);
          case "top":
            return rect.y;
          case "bottom":
            return -(rect.y + rect.h);
        }
      };

      const target = candidates.sort(
        (first, second) =>
          edgePosition(first.paneId) - edgePosition(second.paneId),
      )[0];

      if (target === undefined) return;

      const next = movePane(current, paneId, target.paneId, side);

      if (next === current) return;
      store.set(splitLayoutAtom, next);
      const route = focusedPaneRoute(next);

      if (route !== null) navigate(route, { replace: true });
    },
    [navigate, store],
  );

  const resize = useCallback(
    (splitPath: SplitPath, childIndex: number, fraction: number) => {
      setLayout((previous) =>
        previous === null
          ? previous
          : resizeSplit(previous, splitPath, childIndex, fraction),
      );
    },
    [setLayout],
  );

  const pruneStalePane = useCallback(
    (paneId: string) => {
      const current = store.get(splitLayoutAtom);

      if (current === null) {
        return;
      }

      const next = removePane(current, paneId);

      if (next === current) {
        return;
      }

      store.set(splitLayoutAtom, next);

      if (store.get(maximizedPaneIdAtom) === paneId) {
        setMaximizedPaneId(null);
      }

      if (next.focusedPaneId !== current.focusedPaneId) {
        const route = focusedPaneRoute(next);

        if (route !== null) {
          navigate(route, { replace: true });
        }
      }
    },
    [navigate, setMaximizedPaneId, store],
  );

  const beginPaneDrag = useCallback<BeginPaneDrag>(
    (paneId, event, label) => {
      const startLayout = store.get(splitLayoutAtom);

      if (startLayout === null || countPanes(startLayout.root) < 2) {
        return;
      }

      const restoreMaximizeAfterDrag =
        store.get(maximizedPaneIdAtom) === paneId;

      const sourceEl =
        event.currentTarget instanceof Element
          ? event.currentTarget.closest<HTMLElement>(
              `[${SPLIT_PANE_DATA_ATTR}]`,
            )
          : null;

      const startX = event.clientX;
      const startY = event.clientY;
      beginSplitDrag({
        ghostLabel: label,
        sourceEl,
        shouldEngage: (x, y) =>
          Math.hypot(x - startX, y - startY) > PANE_DRAG_ENGAGE_DISTANCE_PX,
        onEngage: restoreMaximizeAfterDrag
          ? () => setMaximizedPaneId(null)
          : undefined,
        onEnd: restoreMaximizeAfterDrag
          ? () => {
              const current = store.get(splitLayoutAtom);

              if (
                current !== null &&
                findPane(current.root, current.focusedPaneId) !== null
              ) {
                setMaximizedPaneId(current.focusedPaneId);
              }
            }
          : undefined,
        decide: (targetPaneId, zone) =>
          decidePaneDrop({ zone, isSelf: targetPaneId === paneId }),
        onDrop: (target) => {
          const current = store.get(splitLayoutAtom);

          if (current === null) {
            return;
          }

          const next =
            target.zone === "center"
              ? swapPanes(current, paneId, target.paneId)
              : movePane(current, paneId, target.paneId, target.zone);

          if (next === current) {
            return;
          }

          store.set(splitLayoutAtom, next);
          const route = focusedPaneRoute(next);

          if (route !== null) {
            navigate(route, { replace: true });
          }
        },
      });
    },
    [navigate, setMaximizedPaneId, store],
  );

  const activeCompactThread = useMemo<ThreadRoutePathArgs | null>(
    () =>
      !splitWorkspaceActive &&
      currentContent?.kind === "thread" &&
      !isPendingChatId(currentContent.threadId)
        ? {
            projectId: currentContent.projectId,
            threadId: currentContent.threadId,
          }
        : null,
    [currentContent, splitWorkspaceActive],
  );

  const [lastCompactThread, setLastCompactThread] =
    useState<ThreadRoutePathArgs | null>(() => activeCompactThread);

  useLayoutEffect(() => {
    if (splitWorkspaceActive) {
      setLastCompactThread(null);

      return;
    }

    if (activeCompactThread !== null) {
      setLastCompactThread((previous) =>
        previous !== null &&
        previous.projectId === activeCompactThread.projectId &&
        previous.threadId === activeCompactThread.threadId
          ? previous
          : activeCompactThread,
      );
    }
  }, [activeCompactThread, splitWorkspaceActive]);

  const retainedCompactThread = splitWorkspaceActive
    ? null
    : (activeCompactThread ?? lastCompactThread);

  const compactFocusedPaneIdRef = useLatestRef(layout?.focusedPaneId ?? null);

  const retainedCompactThreadContent = useMemo<PaneContent | null>(
    () =>
      retainedCompactThread === null
        ? null
        : threadPaneContent(retainedCompactThread),
    [retainedCompactThread],
  );

  const closePaneRef = useLatestRef(closePane);

  const closeCompactThreadPane = useCallback(() => {
    const focusedPaneId = compactFocusedPaneIdRef.current;

    if (focusedPaneId !== null) {
      closePaneRef.current(focusedPaneId);
    }
  }, [closePaneRef, compactFocusedPaneIdRef]);

  const navigateCompactThreadInPane = useCallback(
    (thread: ThreadRoutePathArgs, options?: PaneNavigationOptions) => {
      const focusedPaneId = compactFocusedPaneIdRef.current;

      if (focusedPaneId !== null && retainedCompactThreadContent !== null) {
        navigateInPane(
          focusedPaneId,
          retainedCompactThreadContent,
          thread,
          options,
        );
      }
    },
    [compactFocusedPaneIdRef, navigateInPane, retainedCompactThreadContent],
  );

  if (layout === null || currentContent === null) return null;

  if (!splitWorkspaceActive) {
    const showingRetainedCompactThread = activeCompactThread !== null;

    const renderContent = (content: PaneContent) => (
      <StandalonePaneContent
        content={content}
        paneId={layout.focusedPaneId}
        onRequestClose={
          content.kind === "new-thread"
            ? null
            : () => closePane(layout.focusedPaneId)
        }
        onNavigateInPane={navigateInPane}
      />
    );

    return (
      <>
        {retainedCompactThread !== null ? (
          <DefaultPaneContextProvider
            isFocused={showingRetainedCompactThread}
            onRequestClose={closeCompactThreadPane}
            navigateInPane={navigateCompactThreadInPane}
          >
            <ThreadDetailView
              surface="pane"
              projectId={retainedCompactThread.projectId}
              threadId={retainedCompactThread.threadId}
              timelineEnabled
              visible={showingRetainedCompactThread}
            />
          </DefaultPaneContextProvider>
        ) : null}
        <RetainedPluginPanels
          key={layout.focusedPaneId}
          content={currentContent}
          renderPanel={renderContent}
        >
          {currentContent.kind === "plugin-panel" ||
          showingRetainedCompactThread
            ? null
            : renderContent(currentContent)}
        </RetainedPluginPanels>
      </>
    );
  }

  const commandHandlers = (
    <SplitPaneCommandHandlers
      closePane={closePane}
      closePaneTab={closePaneTab}
      cyclePaneTab={cyclePaneTab}
      focusPane={(paneId) => {
        focusPane(paneId);
        setKeyboardFocusRequest({ paneId });
      }}
      isSplitActive={isSplitActive}
      layout={layout}
      maximizedPaneId={effectiveMaximizedPaneId}
      openNewTabInPane={openNewTabInPane}
      panes={panes}
      reopenClosedInWindow={reopenClosedInWindow}
      toggleMaximizePane={toggleMaximizePane}
    />
  );

  const firstPane = panes[0];

  if (panes.length === 1 && firstPane !== undefined) {
    const firstContent = getActiveContent(firstPane);

    const firstRailHovered =
      hoveredRailSpace !== null &&
      sidebarSpaceForPaneContent(firstContent) === hoveredRailSpace;

    return (
      <>
        {commandHandlers}
        <div
          data-rail-hover-outline={firstRailHovered ? "" : undefined}
          className={cn(
            "relative -m-4 flex min-h-0 min-w-0 flex-1 flex-col p-4 md:-m-5 md:p-5",
            firstRailHovered && "outline-1 -outline-offset-1 outline-(--ring)",
          )}
        >
          <WorkspacePaneContent
            content={firstContent}
            tabs={firstPane.tabs}
            activeTabId={firstPane.activeTabId}
            paneId={firstPane.paneId}
            paneCount={1}
            isFocused
            isSplitPane={false}
            timelineEnabled
            rightPanel={paneRightPanels.get(firstPane.paneId) ?? null}
            onReportRightPanel={reportPaneRightPanel}
            onClosePane={
              firstContent.kind === "new-thread" && firstPane.tabs.length === 1
                ? null
                : closePane
            }
            onSelectTab={activatePaneTab}
            onCloseTab={closePaneTab}
            onCloseOtherTabs={closeOtherPaneTabs}
            onNewTab={openNewTabInPane}
            onSplitRight={splitRightFromPane}
            canSplitRight
            isBoundedPane={false}
            isTopRow
            ownsWindowTopLeft
            onNavigateInPane={navigateInPane}
          />
        </div>
      </>
    );
  }

  return (
    <>
      {commandHandlers}
      <div
        ref={preservedScrollWorkspaceRef}
        className="relative -m-4 flex min-h-0 min-w-0 flex-1 overflow-hidden md:-m-5"
      >
        <SplitTree
          node={layout.root}
          path={EMPTY_PATH}
          paneCount={panes.length}
          isTopRow
          isLeftEdge
          dimsInactiveSplits={dimsInactiveSplits}
          hoveredRailSpace={hoveredRailSpace}
          focusedPaneId={effectiveMaximizedPaneId ?? layout.focusedPaneId}
          maximizedPaneId={effectiveMaximizedPaneId}
          rightPanels={paneRightPanels}
          onReportRightPanel={reportPaneRightPanel}
          onFocusPane={(paneId) => {
            setKeyboardFocusRequest(null);
            focusPane(paneId);
          }}
          onFocusWithinPane={focusPane}
          onClosePane={closePane}
          onSelectTab={activatePaneTab}
          onCloseTab={closePaneTab}
          onCloseOtherTabs={closeOtherPaneTabs}
          onNewTab={openNewTabInPane}
          onSplitRight={splitRightFromPane}
          onToggleMaximizePane={toggleMaximizePane}
          onMovePaneToSide={movePaneToSide}
          onResize={resize}
          onNavigateInPane={navigateInPane}
          onBeginPaneDrag={beginPaneDrag}
          onPruneStalePane={pruneStalePane}
        />
      </div>
    </>
  );
}

interface SplitPaneCommandHandlersProps {
  closePane: (paneId: string) => void;
  closePaneTab: (paneId: string, tabId?: string) => void;
  cyclePaneTab: (paneId: string, delta: 1 | -1) => void;
  focusPane: (paneId: string) => void;
  isSplitActive: boolean;
  layout: SplitLayout;
  maximizedPaneId: string | null;
  openNewTabInPane: (paneId: string) => void;
  panes: readonly PaneNode[];
  reopenClosedInWindow: () => boolean;
  toggleMaximizePane: (paneId: string) => void;
}

function SplitPaneCommandHandlers({
  closePane,
  closePaneTab,
  cyclePaneTab,
  focusPane,
  isSplitActive,
  layout,
  maximizedPaneId,
  openNewTabInPane,
  panes,
  reopenClosedInWindow,
  toggleMaximizePane,
}: SplitPaneCommandHandlersProps) {
  useAppCommandContext("splitActive", isSplitActive);

  const directionalTargets = useMemo(
    () =>
      (["left", "right", "top", "bottom"] as const).map((direction) =>
        isSplitActive
          ? getDirectionalPaneId(layout.root, layout.focusedPaneId, direction)
          : null,
      ),
    [isSplitActive, layout.root, layout.focusedPaneId],
  );

  useEffect(() => {
    getOmnyoDesktopInfo()?.setSplitNavigationEnabled?.(
      isSplitActive,
      PANE_DIRECTION_APP_COMMAND_IDS.filter(
        (_, index) => directionalTargets[index] !== null,
      ),
    );
  }, [isSplitActive, directionalTargets]);
  useIndexedAppCommandHandlers(PANE_DIRECTION_APP_COMMAND_IDS, (index) => {
    const paneId = directionalTargets[index];

    if (!paneId) return false;
    focusPane(paneId);

    return true;
  });
  useAppCommandHandler("pane.focus.previous", () => {
    if (!isSplitActive) return false;
    const paneId = getAdjacentPaneId(panes, layout.focusedPaneId, -1);

    if (paneId !== null) focusPane(paneId);

    return true;
  });
  useAppCommandHandler("pane.focus.next", () => {
    if (!isSplitActive) return false;
    const paneId = getAdjacentPaneId(panes, layout.focusedPaneId, 1);

    if (paneId !== null) focusPane(paneId);

    return true;
  });
  useIndexedAppCommandHandlers(PANE_FOCUS_APP_COMMAND_IDS, (index) => {
    if (!isSplitActive) return false;
    const paneId = panes[index]?.paneId ?? null;

    if (paneId !== null) focusPane(paneId);

    return true;
  });
  useAppCommandHandler("pane.close", () => {
    if (!isSplitActive) return false;
    closePane(layout.focusedPaneId);

    return true;
  });
  useDesktopMenuTitle(
    "pane.maximize.toggle",
    maximizedPaneId === null ? "Maximize Pane" : "Restore Pane",
    isSplitActive,
  );
  useAppCommandHandler("pane.maximize.toggle", () => {
    if (!isSplitActive) return false;
    toggleMaximizePane(maximizedPaneId ?? layout.focusedPaneId);

    return true;
  });
  useAppCommandHandler("pane.tab.new", () => {
    openNewTabInPane(layout.focusedPaneId);

    return true;
  });
  useAppCommandHandler("pane.tab.close", () => {
    closePaneTab(layout.focusedPaneId);

    return true;
  });
  useAppCommandHandler("pane.tab.reopen", () => reopenClosedInWindow());
  useAppCommandHandler("pane.tab.next", () => {
    const focused = findPane(layout.root, layout.focusedPaneId);

    if (focused === null || focused.tabs.length <= 1) return false;
    cyclePaneTab(layout.focusedPaneId, 1);

    return true;
  });
  useAppCommandHandler("pane.tab.previous", () => {
    const focused = findPane(layout.root, layout.focusedPaneId);

    if (focused === null || focused.tabs.length <= 1) return false;
    cyclePaneTab(layout.focusedPaneId, -1);

    return true;
  });

  return null;
}

type ReportPaneRightPanel = (
  paneId: string,
  state: PaneRightPanelState | null,
) => void;

interface SplitTreeProps {
  node: LayoutNode;
  path: SplitPath;
  paneCount: number;
  dimsInactiveSplits: boolean;
  hoveredRailSpace: ReturnType<typeof sidebarSpaceForPaneContent>;
  isTopRow: boolean;
  isLeftEdge: boolean;
  focusedPaneId: string;
  maximizedPaneId: string | null;
  rightPanels: ReadonlyMap<string, PaneRightPanelState>;
  onReportRightPanel: ReportPaneRightPanel;
  onFocusPane: (paneId: string) => void;
  onFocusWithinPane: (paneId: string) => void;
  onClosePane: (paneId: string) => void;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onCloseOtherTabs: (paneId: string) => void;
  onNewTab: (paneId: string) => void;
  onSplitRight: (paneId: string) => void;
  onToggleMaximizePane: (paneId: string) => void;
  onMovePaneToSide: (paneId: string, side: SplitSide) => void;
  onResize: (
    splitPath: SplitPath,
    childIndex: number,
    fraction: number,
  ) => void;
  onNavigateInPane: NavigateInPane;
  onBeginPaneDrag: BeginPaneDrag;
  onPruneStalePane: (paneId: string) => void;
}

function SplitTree(props: SplitTreeProps) {
  const { node, path, isTopRow, isLeftEdge, focusedPaneId } = props;

  if (node.type === "pane") {
    const isFocused = node.paneId === focusedPaneId;
    const isMaximized = node.paneId === props.maximizedPaneId;
    const isHiddenByMaximize = props.maximizedPaneId !== null && !isMaximized;
    const activeContent = getActiveContent(node);

    const railHovered =
      props.hoveredRailSpace !== null &&
      !isHiddenByMaximize &&
      sidebarSpaceForPaneContent(activeContent) === props.hoveredRailSpace;

    return (
      <div
        onPointerDown={() => props.onFocusPane(node.paneId)}
        onFocusCapture={
          isHiddenByMaximize
            ? undefined
            : () => props.onFocusWithinPane(node.paneId)
        }
        aria-hidden={isHiddenByMaximize || undefined}
        style={isHiddenByMaximize ? { contentVisibility: "hidden" } : undefined}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 overflow-hidden",
          isHiddenByMaximize && "invisible pointer-events-none",
          isMaximized && "absolute inset-0 z-30",
          railHovered && "outline-1 -outline-offset-1 outline-(--ring)",
        )}
        tabIndex={-1}
        data-split-pane-id={node.paneId}
        data-focused={isFocused ? "true" : "false"}
        data-maximized={isMaximized ? "true" : undefined}
        data-rail-hover-outline={railHovered ? "" : undefined}
      >
        {activeContent.kind === "thread" ? (
          <PaneStaleWatcher
            key={activeContent.threadId}
            threadId={activeContent.threadId}
            onStale={() => props.onPruneStalePane(node.paneId)}
          />
        ) : null}
        <WorkspacePaneContent
          content={activeContent}
          tabs={node.tabs}
          activeTabId={node.activeTabId}
          paneId={node.paneId}
          paneCount={props.paneCount}
          isFocused={isFocused}
          isMaximized={isMaximized}
          isSplitPane
          timelineEnabled={!isHiddenByMaximize}
          rightPanel={props.rightPanels.get(node.paneId) ?? null}
          onReportRightPanel={props.onReportRightPanel}
          onClosePane={props.onClosePane}
          onSelectTab={props.onSelectTab}
          onCloseTab={props.onCloseTab}
          onCloseOtherTabs={props.onCloseOtherTabs}
          onNewTab={props.onNewTab}
          onSplitRight={props.onSplitRight}
          onToggleMaximize={props.onToggleMaximizePane}
          onMoveToSide={props.onMovePaneToSide}
          canSplitRight={props.paneCount < MAX_PANES}
          isBoundedPane
          isTopRow={isMaximized || isTopRow}
          ownsWindowTopLeft={
            props.maximizedPaneId !== null
              ? isMaximized
              : isTopRow && isLeftEdge
          }
          onNavigateInPane={props.onNavigateInPane}
          onBeginPaneDrag={props.onBeginPaneDrag}
        />
        <div
          aria-hidden
          data-pane-focus-scrim=""
          className="pointer-events-none absolute inset-0 z-20 bg-transparent"
        />
      </div>
    );
  }

  return (
    <div
      data-split-resize-grid-root=""
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        node.dir === "col" ? "flex-col" : "flex-row",
      )}
    >
      {node.children.map((child, index) => (
        <Fragment key={paneKey(child)}>
          {index > 0 ? (
            <SplitDivider
              ariaLabel={
                node.dir === "row"
                  ? "Resize split panes"
                  : "Resize stacked panes"
              }
              boundaryIndex={index}
              childCount={node.children.length}
              dir={node.dir}
              hidden={props.maximizedPaneId !== null}
              hitTargetDataAttr
              onBeforeDrag={freezeOffscreenTimelineRows}
              onResize={(fraction) => props.onResize(path, index - 1, fraction)}
            />
          ) : null}
          <div
            className="flex min-h-0 min-w-0"
            style={{ flex: `${node.sizes[index] ?? 1} 1 0` }}
          >
            <SplitTree
              {...props}
              node={child}
              path={[...path, index]}
              isTopRow={isTopRow && (node.dir === "row" || index === 0)}
              isLeftEdge={isLeftEdge && (node.dir === "col" || index === 0)}
            />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

interface WorkspacePaneContentProps {
  content: PaneContent;
  tabs: readonly PaneTab[];
  activeTabId: string;
  paneId: string;
  paneCount: number;
  isFocused: boolean;
  isMaximized?: boolean;
  isSplitPane: boolean;
  timelineEnabled: boolean;
  /** The right panel this pane last reported hosting, or null when it has none. */
  rightPanel: PaneRightPanelState | null;
  onReportRightPanel: ReportPaneRightPanel;
  onClosePane: ((paneId: string) => void) | null;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onCloseOtherTabs: (paneId: string) => void;
  onNewTab: (paneId: string) => void;
  onSplitRight: (paneId: string) => void;
  onToggleMaximize?: (paneId: string) => void;
  onMoveToSide?: (paneId: string, side: SplitSide) => void;
  canSplitRight: boolean;
  isBoundedPane: boolean;
  isTopRow: boolean;
  ownsWindowTopLeft: boolean;
  onNavigateInPane: NavigateInPane;
  onBeginPaneDrag?: BeginPaneDrag;
}

const WorkspacePaneContent = memo(function WorkspacePaneContent({
  content,
  tabs,
  activeTabId,
  paneId,
  paneCount,
  isFocused,
  isMaximized = false,
  isSplitPane,
  timelineEnabled,
  rightPanel,
  onReportRightPanel,
  onClosePane,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onNewTab,
  onSplitRight,
  onToggleMaximize,
  onMoveToSide,
  canSplitRight,
  isBoundedPane,
  isTopRow,
  ownsWindowTopLeft,
  onNavigateInPane,
  onBeginPaneDrag,
}: WorkspacePaneContentProps) {
  const onRequestClose = useMemo(
    () => (onClosePane === null ? null : () => onClosePane(paneId)),
    [onClosePane, paneId],
  );

  const handleSelectTab = useCallback(
    (tabId: string) => onSelectTab(paneId, tabId),
    [onSelectTab, paneId],
  );

  const handleCloseTab = useCallback(
    (tabId: string) => onCloseTab(paneId, tabId),
    [onCloseTab, paneId],
  );

  const handleCloseOtherTabs = useCallback(
    () => onCloseOtherTabs(paneId),
    [onCloseOtherTabs, paneId],
  );

  const handleNewTab = useCallback(() => onNewTab(paneId), [onNewTab, paneId]);

  const handleSplitRight = useCallback(
    () => onSplitRight(paneId),
    [onSplitRight, paneId],
  );

  const navigateInPane = useCallback(
    (thread: ThreadRoutePathArgs, options?: PaneNavigationOptions) =>
      onNavigateInPane(paneId, content, thread, options),
    [content, onNavigateInPane, paneId],
  );

  const beginPaneDrag = useMemo(
    () =>
      onBeginPaneDrag
        ? (event: ReactPointerEvent, label: string) =>
            onBeginPaneDrag(paneId, event, label)
        : undefined,
    [onBeginPaneDrag, paneId],
  );

  const reportRightPanel = useCallback(
    (state: PaneRightPanelState | null) => onReportRightPanel(paneId, state),
    [onReportRightPanel, paneId],
  );

  const isRightPanelOpen = rightPanel?.isOpen ?? false;
  const onToggleRightPanel = rightPanel?.onToggle ?? null;

  const handleToggleMaximize = useMemo(
    () =>
      onToggleMaximize !== undefined
        ? () => onToggleMaximize(paneId)
        : undefined,
    [onToggleMaximize, paneId],
  );

  const handleMoveToSide = useMemo(
    () =>
      onMoveToSide !== undefined
        ? (side: SplitSide) => onMoveToSide(paneId, side)
        : undefined,
    [onMoveToSide, paneId],
  );

  const value = useMemo<PaneContextValue>(
    () => ({
      paneId,
      tabs,
      activeTabId,
      paneCount,
      isFocused,
      isMaximized,
      isSplitPane,
      isRightPanelOpen,
      onToggleRightPanel,
      reportRightPanel,
      onRequestClose,
      onToggleMaximize: handleToggleMaximize,
      onMoveToSide: handleMoveToSide,
      onSelectTab: handleSelectTab,
      onCloseTab: handleCloseTab,
      onCloseOtherTabs: handleCloseOtherTabs,
      onNewTab: handleNewTab,
      onSplitRight: handleSplitRight,
      canSplitRight,
      isBoundedPane,
      isTopRow,
      ownsWindowTopLeft,
      navigateInPane,
      beginPaneDrag,
    }),
    [
      activeTabId,
      beginPaneDrag,
      canSplitRight,
      handleCloseOtherTabs,
      handleCloseTab,
      handleMoveToSide,
      handleNewTab,
      handleSelectTab,
      handleSplitRight,
      handleToggleMaximize,
      isBoundedPane,
      isFocused,
      isMaximized,
      isRightPanelOpen,
      isSplitPane,
      isTopRow,
      navigateInPane,
      onRequestClose,
      onToggleRightPanel,
      ownsWindowTopLeft,
      paneCount,
      paneId,
      reportRightPanel,
      tabs,
    ],
  );

  const renderNonThread = (item: Exclude<PaneContent, { kind: "thread" }>) => (
    <NonThreadPaneContent
      content={item}
      beginPaneDrag={beginPaneDrag}
      isBoundedPane={isBoundedPane}
      isTopRow={isTopRow}
      ownsWindowTopLeft={ownsWindowTopLeft}
    />
  );

  return (
    <PaneContext.Provider value={value}>
      <RetainedPluginPanels
        key={paneId}
        content={content}
        renderPanel={renderNonThread}
      >
        {content.kind === "thread" ? (
          <ThreadDetailView
            surface="pane"
            projectId={content.projectId}
            threadId={content.threadId}
            timelineEnabled={timelineEnabled}
          />
        ) : content.kind === "plugin-panel" ? null : (
          renderNonThread(content)
        )}
      </RetainedPluginPanels>
    </PaneContext.Provider>
  );
});

/**
 * The plugin page's own path (project › machine › run) when it names one,
 * else Workflows' section crumbs, else null for the panel title.
 */
function usePluginPanelBreadcrumbs(
  content: PaneContent,
  isFocused: boolean,
  pageBreadcrumbs: PluginPageBreadcrumbs | null,
) {
  const resourceRouteLabel = useAtomValue(resourceRouteLabelAtom);

  const resolvedPageBreadcrumbs =
    useResolvedPluginPageBreadcrumbs(pageBreadcrumbs);

  if (content.kind !== "plugin-panel") return null;

  return (
    resolvedPageBreadcrumbs ??
    resolveAutomationBreadcrumbs(
      paneContentRoute(content),
      isFocused ? resourceRouteLabel : null,
    )
  );
}

function StandalonePaneContent({
  content,
  paneId,
  onRequestClose,
  onNavigateInPane,
}: {
  content: PaneContent;
  paneId: string;
  onRequestClose: (() => void) | null;
  onNavigateInPane: NavigateInPane;
}) {
  const navPanelChrome = usePluginNavPanelChrome();

  const [pageBreadcrumbs, setPageBreadcrumbs] =
    useState<PluginPageBreadcrumbs | null>(null);

  const headerBreadcrumbs = usePluginPanelBreadcrumbs(
    content,
    true,
    pageBreadcrumbs,
  );

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const onRequestCloseRef = useLatestRef(onRequestClose);
  const canRequestClose = onRequestClose !== null;

  const requestClose = useMemo(
    () => (canRequestClose ? () => onRequestCloseRef.current?.() : null),
    [canRequestClose, onRequestCloseRef],
  );

  const navigateInPane = useCallback(
    (thread: ThreadRoutePathArgs, options?: PaneNavigationOptions) =>
      onNavigateInPane(paneId, content, thread, options),
    [content, onNavigateInPane, paneId],
  );

  if (content.kind === "thread" || content.kind === "new-thread") {
    return (
      <DefaultPaneContextProvider
        onRequestClose={requestClose}
        navigateInPane={navigateInPane}
      >
        {content.kind === "thread" ? (
          <ThreadDetailView surface="page" />
        ) : (
          <RootComposeView />
        )}
      </DefaultPaneContextProvider>
    );
  }

  if (content.kind === "plugin-detail") {
    return <LazyPluginDetailPaneView pluginId={content.pluginId} />;
  }

  const panelEntry = navPanelChrome.find(
    (candidate) =>
      candidate.chrome.pluginId === content.pluginId &&
      candidate.chrome.path === content.panelPath,
  );

  const panel = panelEntry?.panel ?? undefined;
  const panelChrome = panelEntry?.chrome;

  const body = (
    <PluginPageBreadcrumbsContext.Provider value={setPageBreadcrumbs}>
      <PluginPanelView
        pluginId={content.pluginId}
        panelPath={content.panelPath}
        subPath={content.subPath}
      />
    </PluginPageBreadcrumbsContext.Provider>
  );

  const paneActions = onRequestClose ? (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
        CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
      )}
      aria-label="Close pane"
      onClick={onRequestClose}
    >
      <Icon name="ClosePluginPane" />
    </Button>
  ) : null;

  return (
    <PageRefreshActivityProvider>
      <PluginPagePanelHost
        flushPageInsets
        pluginId={content.pluginId}
        panelPath={content.panelPath}
        paneId={paneId}
        subPath={content.subPath}
      >
        <div className="flex h-full min-h-0 flex-col">
          <PluginPanelPageHeader
            center={
              headerBreadcrumbs ? (
                <AppBreadcrumbs
                  breadcrumbs={headerBreadcrumbs}
                  usesDesktopChrome={shouldUseMacosDesktopChrome(desktopInfo)}
                />
              ) : panelChrome ? (
                <PluginPanelHeaderCenter chrome={panelChrome} />
              ) : null
            }
            panel={panel}
            paneId={paneId}
            subPath={content.subPath}
            paneActions={paneActions}
          />
          <div className="flex min-h-0 flex-1 flex-col p-4 md:p-5">{body}</div>
        </div>
      </PluginPagePanelHost>
    </PageRefreshActivityProvider>
  );
}

function NonThreadPaneContent({
  content,
  beginPaneDrag,
  isBoundedPane,
  isTopRow,
  ownsWindowTopLeft,
}: {
  content: Exclude<PaneContent, { kind: "thread" }>;
  beginPaneDrag?: (event: ReactPointerEvent, label: string) => void;
  isBoundedPane: boolean;
  isTopRow: boolean;
  ownsWindowTopLeft: boolean;
}) {
  const navPanelChrome = usePluginNavPanelChrome();
  const isCompactViewport = useIsCompactViewport();

  const paneContext = useOptionalPaneContext();
  const isFocused = paneContext?.isFocused ?? true;
  const isSplitPane = paneContext?.isSplitPane ?? false;
  const tabs = paneContext?.tabs ?? [];
  const hasMultipleTabs = !isCompactViewport && tabs.length >= 2;
  const isInactiveSplitBody = isSplitPane && !isFocused;

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  const panelEntry =
    content.kind === "plugin-panel"
      ? navPanelChrome.find(
          (candidate) =>
            candidate.chrome.pluginId === content.pluginId &&
            candidate.chrome.path === content.panelPath,
        )
      : undefined;

  const panel = panelEntry?.panel ?? undefined;
  const panelChrome = panelEntry?.chrome;

  const [pageBreadcrumbs, setPageBreadcrumbs] =
    useState<PluginPageBreadcrumbs | null>(null);

  const headerBreadcrumbs = usePluginPanelBreadcrumbs(
    content,
    isFocused,
    pageBreadcrumbs,
  );

  const label =
    panelChrome?.title ??
    (content.kind === "plugin-detail" ? "Extension" : "New chat");

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest("a, button") !== null
    ) {
      return;
    }

    if (event.button === 0) beginPaneDrag?.(event, label);
  };

  const closeIconName =
    content.kind === "new-thread" ? "CloseThreadPane" : "ClosePluginPane";

  const paneControls = (
    <div
      className="flex shrink-0 items-center gap-0.5"
      data-thread-header-pane-actions=""
    >
      <PaneHeaderControls
        closeIconName={closeIconName}
        isSecondaryPanelOpen={paneContext?.isRightPanelOpen ?? false}
        onToggleSecondaryPanel={paneContext?.onToggleRightPanel ?? undefined}
      />
    </div>
  );

  const actions =
    hasMultipleTabs || !panel ? (
      paneControls
    ) : (
      <PluginPanelHeaderActions
        panel={panel}
        subPath={content.kind === "plugin-panel" ? content.subPath : ""}
        paneActions={paneControls}
      />
    );

  const contentMarkup = (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        !isBoundedPane && content.kind === "new-thread" && "-m-4 md:-m-5",
        content.kind === "plugin-detail" && "@container/pane-host",
      )}
    >
      {!isBoundedPane && content.kind === "plugin-panel" ? (
        <PluginPanelPageHeader
          center={
            headerBreadcrumbs ? (
              <AppBreadcrumbs
                breadcrumbs={headerBreadcrumbs}
                usesDesktopChrome={usesDesktopChrome}
              />
            ) : panelChrome ? (
              <PluginPanelHeaderCenter chrome={panelChrome} />
            ) : null
          }
          panel={panel}
          subPath={content.kind === "plugin-panel" ? content.subPath : ""}
        />
      ) : (
          content.kind === "new-thread"
            ? isBoundedPane || hasMultipleTabs
            : isBoundedPane || !isCompactViewport
        ) ? (
        <AppPageHeader
          isWindowDragRegion={isTopRow}
          ownsWindowTopLeft={ownsWindowTopLeft}
          className={isBoundedPane ? "z-[21]" : undefined}
          center={
            hasMultipleTabs ? (
              <PaneTabStrip />
            ) : (
              <PaneHeaderContextMenu
                label={`${label} options`}
                shouldOpen={(event) =>
                  isContainerContextMenuTarget(
                    event.target,
                    'button, a, [role="button"], [role="link"], [data-pane-scope-chip]',
                  )
                }
              >
                <div
                  data-pane-header-focus-tab={
                    isBoundedPane && isFocused ? "" : undefined
                  }
                  className={cn(
                    "relative flex min-w-0 flex-1 items-center",
                    isBoundedPane &&
                      "-my-1 -ml-2 rounded-md px-2 py-1 transition-colors",
                    isSplitPane && !isFocused && CONTEXT_INACTIVE_TEXT_CLASS,
                    beginPaneDrag &&
                      cn(
                        "touch-none select-none",
                        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
                      ),
                  )}
                  onPointerDown={beginPaneDrag ? handlePointerDown : undefined}
                >
                  {headerBreadcrumbs ? (
                    <AppBreadcrumbs
                      breadcrumbs={headerBreadcrumbs}
                      usesDesktopChrome={usesDesktopChrome}
                    />
                  ) : panelChrome ? (
                    <PluginPanelHeaderCenter chrome={panelChrome} />
                  ) : (
                    <p
                      data-testid="pane-header-fallback-title"
                      className={cn(
                        "relative min-w-0 truncate transition-colors",
                        isCompactViewport
                          ? "text-sm font-normal"
                          : "text-[13.5px] font-semibold",
                        isSplitPane &&
                          !isFocused &&
                          CONTEXT_INACTIVE_TEXT_CLASS,
                      )}
                    >
                      {content.kind === "plugin-detail"
                        ? "Extension"
                        : "New chat"}
                    </p>
                  )}
                </div>
              </PaneHeaderContextMenu>
            )
          }
          actions={actions}
        />
      ) : null}
      <div
        data-pane-content=""
        data-pane-inactive-content={isInactiveSplitBody ? "" : undefined}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          content.kind === "plugin-detail"
            ? "px-4 py-4 @max-[25rem]/pane-host:px-0 md:py-5 @min-[25rem]/pane-host:md:px-5"
            : "p-4 md:p-5",
          isBoundedPane && content.kind === "plugin-panel" && "isolate",
          isInactiveSplitBody && "opacity-[0.82]",
        )}
      >
        {content.kind === "new-thread" ? (
          <RootComposeView />
        ) : content.kind === "plugin-detail" ? (
          <LazyPluginDetailPaneView pluginId={content.pluginId} />
        ) : (
          <PluginPageBreadcrumbsContext.Provider value={setPageBreadcrumbs}>
            <PluginPanelView
              pluginId={content.pluginId}
              panelPath={content.panelPath}
              subPath={content.subPath}
            />
          </PluginPageBreadcrumbsContext.Provider>
        )}
      </div>
    </div>
  );

  return content.kind === "plugin-panel" ? (
    <PageRefreshActivityProvider>
      <PluginPagePanelHost
        flushPageInsets={!isBoundedPane}
        pluginId={content.pluginId}
        panelPath={content.panelPath}
        subPath={content.subPath}
      >
        {contentMarkup}
      </PluginPagePanelHost>
    </PageRefreshActivityProvider>
  ) : (
    contentMarkup
  );
}

interface FrozenTimelineRow {
  containIntrinsicBlockSize: string;
  contentVisibility: string;
  element: HTMLElement;
  height: string;
}

function findVerticalScrollViewport(element: HTMLElement): HTMLElement | null {
  let candidate = element.parentElement;

  while (candidate !== null) {
    const overflowY = window.getComputedStyle(candidate).overflowY;

    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      candidate.scrollHeight > candidate.clientHeight
    ) {
      return candidate;
    }

    candidate = candidate.parentElement;
  }

  return null;
}

function freezeOffscreenTimelineRows(
  previous: HTMLElement,
  next: HTMLElement,
): () => void {
  const rows = [
    ...previous.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
    ...next.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
  ];

  const frozenRows: FrozenTimelineRow[] = [];
  const viewportRects = new Map<HTMLElement, DOMRect>();

  for (const row of rows) {
    const viewport = findVerticalScrollViewport(row);

    if (viewport === null) continue;
    const rowRect = row.getBoundingClientRect();
    let viewportRect = viewportRects.get(viewport);

    if (viewportRect === undefined) {
      viewportRect = viewport.getBoundingClientRect();
      viewportRects.set(viewport, viewportRect);
    }

    const overscan = viewportRect.height;

    const isOffscreen =
      rowRect.bottom < viewportRect.top - overscan ||
      rowRect.top > viewportRect.bottom + overscan;

    if (!isOffscreen || rowRect.height <= 0) continue;
    frozenRows.push({
      containIntrinsicBlockSize: row.style.containIntrinsicBlockSize,
      contentVisibility: row.style.contentVisibility,
      element: row,
      height: `${rowRect.height}px`,
    });
  }

  for (const { element, height } of frozenRows) {
    element.style.containIntrinsicBlockSize = height;
    element.style.contentVisibility = "hidden";
  }

  return () => {
    for (const {
      containIntrinsicBlockSize,
      contentVisibility,
      element,
    } of frozenRows) {
      element.style.containIntrinsicBlockSize = containIntrinsicBlockSize;
      element.style.contentVisibility = contentVisibility;
    }
  };
}

interface PaneStaleWatcherProps {
  threadId: string;
  onStale: () => void;
}

function PaneStaleWatcher({ threadId, onStale }: PaneStaleWatcherProps) {
  const { data: thread, isSuccess, isError, error } = useThread(threadId);
  const hasObservedUnarchived = useRef(false);

  const unarchivesInFlight = useIsMutating({
    mutationKey: ["unarchive-thread"],
  });

  const archivesInFlight = useIsMutating({
    predicate: (mutation) =>
      mutation.options.meta?.lifecycleOperation === "archive_thread",
  });

  const isGone =
    isError && error instanceof OmnyoHttpError && error.status === 404;

  const isDeleted =
    isSuccess && thread !== undefined && thread.deletedAt !== null;

  const isConfirmedArchived =
    isSuccess &&
    thread !== undefined &&
    thread.archivedAt !== null &&
    archivesInFlight === 0;

  const isUnarchived =
    isSuccess && thread !== undefined && thread.archivedAt === null;

  const onStaleRef = useRef(onStale);
  useEffect(() => {
    onStaleRef.current = onStale;
  }, [onStale]);
  useEffect(() => {
    if (isUnarchived && unarchivesInFlight === 0) {
      hasObservedUnarchived.current = true;
    }

    if (
      isGone ||
      isDeleted ||
      (isConfirmedArchived && hasObservedUnarchived.current)
    ) {
      onStaleRef.current();
    }
  }, [
    isConfirmedArchived,
    isDeleted,
    isGone,
    isUnarchived,
    unarchivesInFlight,
  ]);

  return null;
}

function paneKey(node: LayoutNode): string {
  return node.type === "pane"
    ? node.paneId
    : listPanes(node)
        .map((pane) => pane.paneId)
        .join("-");
}
