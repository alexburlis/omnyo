import { useCallback, useMemo } from "react";
import { useAtomValue } from "jotai";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useOptimisticPathname } from "@/components/ui/app-route-anchor";
import { useRouteState } from "@/hooks/useRouteState";
import type {
  ExperimentalWindowOpenItems,
  PluginSidebarSplitLayout,
  PluginSidebarSplitPane,
  PluginSidebarThreadSplit,
} from "@omnyo/plugin-sdk";
import { usePaneContentSplitIndicator } from "@/components/sidebar/paneContentSplitIndicator";
import { useThreadRowSplitDrag } from "@/components/sidebar/useThreadRowSplitDrag";
import {
  resolveThreadTitleDisplayText,
  useThreadTitleMentionResourcesRef,
} from "@/components/thread/ThreadTitleMentions";
import { getThreadDisplayTitle } from "./thread-title";
import { useSidebarThreadEntry } from "./plugin-sidebar-hooks";
import {
  computePaneRects,
  countPanes,
  getActiveContent,
  listPanes,
  type PaneContent,
  type SplitLayout,
} from "./split-layout";
import { splitLayoutAtom } from "./split-layout/atoms";
import { reconcileLayoutForContent } from "@/views/thread-detail/splitThreadNavigation";

export function toPluginSidebarSplitLayout(
  layout: SplitLayout | null,
): PluginSidebarSplitLayout | null {
  if (layout === null || countPanes(layout.root) < 2) return null;
  const rects = computePaneRects(layout.root);

  return {
    panes: listPanes(layout.root).flatMap((pane) => {
      const rect = rects.get(pane.paneId);

      const activeContent = getActiveContent(pane);

      return rect === undefined
        ? []
        : [
            {
              paneId: pane.paneId,
              rect: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
              threadId:
                activeContent.kind === "thread" ? activeContent.threadId : null,
              isFocused: pane.paneId === layout.focusedPaneId,
            },
          ];
    }),
  };
}

export function useSidebarSplitLayout(): PluginSidebarSplitLayout | null {
  const isCompact = useIsCompactViewport();
  const layout = useAtomValue(splitLayoutAtom);

  return useMemo(
    () => (isCompact ? null : toPluginSidebarSplitLayout(layout)),
    [isCompact, layout],
  );
}

const EMPTY_OPEN_THREADS: ReadonlySet<string> = new Set();

export function useWindowOpenItems(): ExperimentalWindowOpenItems {
  const layout = useAtomValue(splitLayoutAtom);
  const optimisticPathname = useOptimisticPathname();

  const { projectId: routeProjectId, threadId: routeThreadId } =
    useRouteState();

  const optimisticThreadMatch = useMemo(() => {
    if (!optimisticPathname) return null;

    const match = /^(?:\/projects\/([^/]+))?\/threads\/([^/?#]+)\/?$/.exec(
      optimisticPathname,
    );

    if (!match) return null;

    return {
      projectId: match[1] ? decodeURIComponent(match[1]) : undefined,
      threadId: decodeURIComponent(match[2]!),
    };
  }, [optimisticPathname]);

  const effectiveProjectId = optimisticThreadMatch?.projectId ?? routeProjectId;
  const effectiveThreadId = optimisticThreadMatch?.threadId ?? routeThreadId;

  return useMemo<ExperimentalWindowOpenItems>(() => {
    if (layout === null) {
      return {
        focusedThreadId: effectiveThreadId ?? null,
        openThreadIds: effectiveThreadId
          ? new Set([effectiveThreadId])
          : EMPTY_OPEN_THREADS,
      };
    }

    const effectiveLayout =
      effectiveProjectId && effectiveThreadId
        ? reconcileLayoutForContent(layout, {
            kind: "thread",
            projectId: effectiveProjectId,
            threadId: effectiveThreadId,
          })
        : layout;

    const panes = listPanes(effectiveLayout.root);

    const focusedPane = panes.find(
      (pane) => pane.paneId === effectiveLayout.focusedPaneId,
    );

    const active = focusedPane ? getActiveContent(focusedPane) : null;

    const focusedThreadId = active?.kind === "thread" ? active.threadId : null;

    const openThreadIds = new Set<string>();

    for (const pane of panes) {
      if (pane.content.kind === "thread")
        openThreadIds.add(pane.content.threadId);
    }

    return { focusedThreadId, openThreadIds };
  }, [effectiveProjectId, effectiveThreadId, layout]);
}

const NO_SPLIT: PluginSidebarThreadSplit = {
  splitProps: {},
  isAvailable: false,
  layout: null,
};

export function useSidebarThreadSplit(
  threadId: string,
): PluginSidebarThreadSplit {
  const entry = useSidebarThreadEntry(threadId);
  const projectId = entry?.projectId ?? "";

  const titleResources = useThreadTitleMentionResourcesRef();

  const getTitle = useCallback(
    () =>
      entry === null
        ? ""
        : resolveThreadTitleDisplayText(
            getThreadDisplayTitle(entry),
            titleResources.current,
          ),
    [entry, titleResources],
  );

  const { onPointerDown } = useThreadRowSplitDrag({
    projectId,
    threadId,
    getTitle,
  });

  const content = useMemo<PaneContent>(
    () => ({ kind: "thread", projectId, threadId }),
    [projectId, threadId],
  );

  const indicator = usePaneContentSplitIndicator(content, entry !== null);

  return useMemo<PluginSidebarThreadSplit>(() => {
    if (entry === null) return NO_SPLIT;

    const panes: PluginSidebarSplitPane[] | null =
      indicator.miniMap === null
        ? null
        : indicator.miniMap.map((slot) => ({
            paneId: slot.paneId,
            rect: {
              x: slot.rect.x,
              y: slot.rect.y,
              width: slot.rect.w,
              height: slot.rect.h,
            },
            isMe: slot.isMe,
            isFocused: slot.isFocused,
          }));

    return {
      splitProps: onPointerDown ? { onPointerDown } : {},
      isAvailable: onPointerDown !== undefined,
      layout: panes === null ? null : { panes },
    };
  }, [entry, indicator.miniMap, onPointerDown]);
}
