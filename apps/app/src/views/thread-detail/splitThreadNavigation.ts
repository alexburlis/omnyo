import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import type { ThreadOpenSplit, ThreadPaneAction } from "@omnyo/server-contract";
import {
  countPanes,
  createPaneNode,
  findPane,
  findPaneByThread,
  findPaneByContent,
  getActiveContent,
  isSamePaneContent,
  MAX_PANES,
  paneContentForPathname,
  paneContentRoute,
  replacePaneContent,
  splitPane,
} from "@/lib/split-layout";
import { decideThreadDrop, type SplitZone } from "@/lib/split-drag";
import type { PaneContent, SplitLayout } from "@/lib/split-layout";

const FIRST_PANE_ID = "pane-1";

export { paneContentForPathname, paneContentRoute };

export function threadPaneContent(thread: ThreadRoutePathArgs): PaneContent {
  return {
    kind: "thread",
    projectId: thread.projectId,
    threadId: thread.threadId,
  };
}

export function createSinglePaneLayout(
  thread: ThreadRoutePathArgs,
): SplitLayout {
  return {
    version: 3,
    root: createPaneNode(FIRST_PANE_ID, threadPaneContent(thread)),
    focusedPaneId: FIRST_PANE_ID,
  };
}

export function createSinglePaneContentLayout(
  content: PaneContent,
): SplitLayout {
  return {
    version: 3,
    root: createPaneNode(FIRST_PANE_ID, content),
    focusedPaneId: FIRST_PANE_ID,
  };
}

export function reconcileLayoutForContent(
  layout: SplitLayout | null,
  content: PaneContent,
): SplitLayout {
  if (layout === null) {
    return createSinglePaneContentLayout(content);
  }

  const existing = findPaneByContent(layout.root, content);

  if (existing !== null) {
    return replacePaneContent(layout, existing.paneId, content);
  }

  return replacePaneContent(layout, layout.focusedPaneId, content);
}

export function replaceOriginPaneContent(
  layout: SplitLayout,
  paneId: string,
  originContent: PaneContent,
  content: PaneContent,
): SplitLayout | null {
  const pane = findPane(layout.root, paneId);

  if (
    pane === null ||
    !isSamePaneContent(getActiveContent(pane), originContent)
  ) {
    return null;
  }

  return {
    ...replacePaneContent(layout, paneId, content),
    focusedPaneId: layout.focusedPaneId,
  };
}

export function focusedPaneRoute(layout: SplitLayout): string | null {
  const focused = findPane(layout.root, layout.focusedPaneId);

  return focused === null ? null : paneContentRoute(getActiveContent(focused));
}

function threadOpenSplitZone(split: ThreadOpenSplit): SplitZone {
  return split === "replace" ? "center" : split === "down" ? "bottom" : split;
}

export function applyThreadOpenToLayout(
  layout: SplitLayout | null,
  thread: ThreadRoutePathArgs,
  split: ThreadOpenSplit,
): SplitLayout {
  if (layout === null) {
    return createSinglePaneLayout(thread);
  }

  const content = threadPaneContent(thread);
  const existing = findPaneByContent(layout.root, content);

  const decision = decideThreadDrop({
    zone: threadOpenSplitZone(split),
    threadAlreadyOpen: existing !== null,
    atMaxPanes: countPanes(layout.root) >= MAX_PANES,
  });

  if (existing !== null) {
    return replacePaneContent(layout, existing.paneId, content);
  }

  return decision.zone === "center"
    ? replacePaneContent(layout, layout.focusedPaneId, content)
    : splitPane(layout, layout.focusedPaneId, decision.zone, content);
}

interface ThreadPaneActionLayoutResult {
  layout: SplitLayout;
  maximizedPaneId: string | null;
  dimInactiveSplits: boolean | null;
}

export function applyThreadPaneActionToLayout(
  layout: SplitLayout,
  maximizedPaneId: string | null,
  thread: ThreadRoutePathArgs,
  action: ThreadPaneAction,
): ThreadPaneActionLayoutResult {
  const pane = findPaneByThread(layout.root, thread.projectId, thread.threadId);

  if (pane === null || countPanes(layout.root) < 2) {
    return { layout, maximizedPaneId, dimInactiveSplits: null };
  }

  const content = threadPaneContent(thread);

  if (action === "spotlight" || action === "clear-spotlight") {
    return {
      layout: replacePaneContent(layout, pane.paneId, content),
      maximizedPaneId,
      dimInactiveSplits: action === "spotlight",
    };
  }

  if (action === "restore") {
    return {
      layout,
      maximizedPaneId: maximizedPaneId === pane.paneId ? null : maximizedPaneId,
      dimInactiveSplits: null,
    };
  }

  if (action === "toggle" && maximizedPaneId === pane.paneId) {
    return { layout, maximizedPaneId: null, dimInactiveSplits: null };
  }

  return {
    layout: replacePaneContent(layout, pane.paneId, content),
    maximizedPaneId: pane.paneId,
    dimInactiveSplits: null,
  };
}
