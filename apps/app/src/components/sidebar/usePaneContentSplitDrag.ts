import { resolveThreadMentionDropTarget } from "@/lib/thread-mention-drop";
import {
  useCallback,
  useMemo,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAtomValue, useStore } from "jotai";
import { useNavigate } from "react-router-dom";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  getPluginPanelRoutePath,
  getRootComposeRoutePath,
  getThreadRoutePath,
  getPluginDetailRoutePath,
} from "@/lib/route-paths";
import { appToast } from "@/components/ui/app-toast";
import {
  splitLayoutAtom,
  splitWorkspaceWidthAtom,
} from "@/lib/split-layout/atoms";
import {
  openPaneContentInSplit,
  openPaneContentInTab,
  PANE_LIMIT_TOAST_MESSAGE,
} from "@/lib/split-layout/openPaneContentInSplit";
import { canSplitRootAtWidth } from "@/lib/split-layout/sizing";
import {
  countPanes,
  findPane,
  findTabByContent,
  listPanes,
  MAX_PANES,
  moveFocusToItem,
  openTab,
  replacePaneContent,
  splitPane,
  type PaneContent,
  type SplitLayout,
} from "@/lib/split-layout";
import {
  beginSplitDrag,
  decideThreadDrop,
  shouldEngageSidebarSplitDrag,
  SPLIT_PANE_DATA_ATTR,
  type SplitDragFallbackTarget,
} from "@/lib/split-drag";

const SIDEBAR_SELECTOR = '[data-sidebar="sidebar"]';

const MAIN_CONTENT_SELECTOR = "main";

const MAIN_FALLBACK_PANE_ID = "__needs-you-main__";

const CONTENT_DRAG_ENGAGE_DISTANCE_PX = 12;

function routeForContent(content: PaneContent): string {
  if (content.kind === "thread") return getThreadRoutePath(content);

  if (content.kind === "new-thread") return getRootComposeRoutePath();

  if (content.kind === "plugin-detail") {
    return getPluginDetailRoutePath({ pluginId: content.pluginId });
  }

  return getPluginPanelRoutePath({
    pluginId: content.pluginId,
    path: content.panelPath,
    subPath: content.subPath,
  });
}

export function usePaneContentSplitDrag(options: PaneContentSplitOptions) {
  const actions = usePaneContentSplitActions();

  const openInSplit = useCallback(
    () => actions.openInSplit(options),
    [actions, options],
  );

  const openInTab = useCallback(
    () => actions.openInTab(options),
    [actions, options],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) =>
      actions.beginDrag(event, options),
    [actions, options],
  );

  return {
    onPointerDown:
      options.enabled && !actions.isCompact ? onPointerDown : undefined,
    openInSplit,
    openInTab,
  };
}

interface PaneContentSplitOptions {
  content: PaneContent;
  enabled: boolean;
  label: string;
  onNavigate?: () => void;
  onEngage?: () => void;
  fromContent?: boolean;
}

export function useOpenBesideLabel(): "Open beside" | "Replace this chat" {
  const layout = useAtomValue(splitLayoutAtom);

  return layout !== null && countPanes(layout.root) >= MAX_PANES
    ? "Replace this chat"
    : "Open beside";
}

export function usePaneContentSplitActions() {
  const store = useStore();
  const navigate = useNavigate();
  const isCompact = useIsCompactViewport();

  const openInSplit = useCallback(
    ({ content, enabled, onNavigate }: PaneContentSplitOptions) => {
      onNavigate?.();
      openPaneContentInSplit({
        store,
        navigate,
        content,
        route: routeForContent(content),
        enabled: enabled && !isCompact,
      });
    },
    [isCompact, navigate, store],
  );

  const openInTab = useCallback(
    ({ content, enabled, onNavigate }: PaneContentSplitOptions) => {
      onNavigate?.();
      openPaneContentInTab({
        store,
        navigate,
        content,
        route: routeForContent(content),
        enabled: enabled && !isCompact,
      });
    },
    [isCompact, navigate, store],
  );

  const onPointerDown = useCallback(
    (
      event: ReactPointerEvent<HTMLElement>,
      {
        content,
        enabled,
        label,
        onNavigate,
        onEngage,
        fromContent,
      }: PaneContentSplitOptions,
    ) => {
      if (!enabled || isCompact || event.button !== 0) return;
      beginSidebarPaneContentSplitDrag({
        event,
        store,
        navigate,
        content,
        label,
        onNavigate,
        onEngage,
        fromContent,
      });
    },
    [isCompact, navigate, store],
  );

  return useMemo(
    () => ({ beginDrag: onPointerDown, isCompact, openInSplit, openInTab }),
    [isCompact, onPointerDown, openInSplit, openInTab],
  );
}

interface BeginSidebarPaneContentSplitDragArgs {
  event: ReactPointerEvent<HTMLElement>;
  store: ReturnType<typeof useStore>;
  navigate: (
    route: string,
    options?: { replace?: boolean },
  ) => void | Promise<void>;
  content: PaneContent;
  label: string;
  onNavigate?: () => void;
  onEngage?: () => void;
  fromContent?: boolean;
}

export function beginSidebarPaneContentSplitDrag({
  event,
  store,
  navigate,
  content,
  label,
  onNavigate,
  onEngage,
  fromContent = false,
}: BeginSidebarPaneContentSplitDragArgs): void {
  const rowEl = event.currentTarget;
  const sidebarEl = rowEl.closest(SIDEBAR_SELECTOR);
  const sidebarRightEdge = (sidebarEl ?? rowEl).getBoundingClientRect().right;
  const startX = event.clientX;
  const startY = event.clientY;
  const startLayout = store.get(splitLayoutAtom);
  const fallback = resolveSplitFallback(startLayout, fromContent);
  beginSplitDrag({
    ghostLabel: label,
    cancelSidebarReorderOnEngage: !fromContent,
    resolveAuxiliaryTarget:
      content.kind === "thread"
        ? (x, y) =>
            resolveThreadMentionDropTarget(x, y, {
              threadId: content.threadId,
              label,
            })
        : undefined,
    sourceEl: rowEl,
    fadeSourceOnEngage: false,
    renderGhost: fromContent,
    ...(onEngage ? { onEngage } : {}),
    ...(fallback ? { fallback } : {}),
    shouldEngage: (x, y) =>
      fromContent
        ? Math.hypot(x - startX, y - startY) > CONTENT_DRAG_ENGAGE_DISTANCE_PX
        : shouldEngageSidebarSplitDrag({
            startX,
            startY,
            x,
            y,
            sidebarRightEdge,
          }),
    decide: (_paneId, zone) => {
      const layout = store.get(splitLayoutAtom);

      if (layout === null) {
        return decideThreadDrop({
          zone,
          threadAlreadyOpen: false,
          atMaxPanes: false,
        });
      }

      return decideThreadDrop({
        zone,
        threadAlreadyOpen: findTabByContent(layout.root, content) !== null,
        atMaxPanes: countPanes(layout.root) >= MAX_PANES,
      });
    },
    onDrop: (target) => {
      const layout = store.get(splitLayoutAtom);

      if (layout === null) {
        onNavigate?.();
        void navigate(routeForContent(content));

        return;
      }

      const existing = findTabByContent(layout.root, content);

      if (existing !== null) {
        const next = moveFocusToItem(layout, content);

        if (next !== layout) store.set(splitLayoutAtom, next);
        onNavigate?.();
        void navigate(routeForContent(content), { replace: true });

        return;
      }

      const fallbackPaneId = resolveFallbackPaneId(layout);

      const targetPaneId =
        target.paneId === MAIN_FALLBACK_PANE_ID ||
        findPane(layout.root, target.paneId) === null
          ? fallbackPaneId
          : target.paneId;

      if (target.zone === "center") {
        const replacePaneId =
          countPanes(layout.root) >= MAX_PANES ? fallbackPaneId : targetPaneId;

        const next = replacePaneContent(layout, replacePaneId, content);

        if (next !== layout) store.set(splitLayoutAtom, next);
        onNavigate?.();
        void navigate(routeForContent(content));

        return;
      }

      const candidateSplit =
        countPanes(layout.root) >= MAX_PANES
          ? null
          : splitPane(layout, targetPaneId, target.zone, content);

      let width: number | null = null;

      try {
        const raw: unknown = store.get(splitWorkspaceWidthAtom);
        width = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
      } catch {
        width = null;
      }

      const canSplit =
        candidateSplit !== null &&
        candidateSplit !== layout &&
        canSplitRootAtWidth(candidateSplit.root, width);

      const next = canSplit
        ? candidateSplit
        : openTab(layout, fallbackPaneId, content);

      if (!canSplit) {
        appToast.message(PANE_LIMIT_TOAST_MESSAGE);
      }

      if (next !== layout) store.set(splitLayoutAtom, next);
      onNavigate?.();
      void navigate(routeForContent(content));
    },
  });
}

function resolveFallbackPaneId(layout: SplitLayout): string {
  return (
    findPane(layout.root, layout.focusedPaneId)?.paneId ??
    listPanes(layout.root)[0]?.paneId ??
    layout.focusedPaneId
  );
}

function resolveSplitFallback(
  layout: SplitLayout | null,
  fromContent: boolean,
): SplitDragFallbackTarget | null {
  const single = singlePaneFallback(layout);

  if (single !== null) {
    return single;
  }

  if (
    !fromContent ||
    document.querySelector(`[${SPLIT_PANE_DATA_ATTR}]`) !== null
  ) {
    return null;
  }

  return {
    paneId:
      layout === null ? MAIN_FALLBACK_PANE_ID : resolveFallbackPaneId(layout),
    container: document.querySelector<HTMLElement>(MAIN_CONTENT_SELECTOR),
  };
}

function singlePaneFallback(
  layout: SplitLayout | null,
): SplitDragFallbackTarget | null {
  if (layout === null) return null;
  const panes = listPanes(layout.root);
  const only = panes[0];

  if (panes.length !== 1 || only === undefined) return null;

  return {
    paneId: only.paneId,
    container: document.querySelector<HTMLElement>(MAIN_CONTENT_SELECTOR),
  };
}
