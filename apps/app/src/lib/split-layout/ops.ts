import type {
  ClosedPaneHistoryEntry,
  LayoutNode,
  PaneContent,
  PaneNode,
  PaneTab,
  SplitLayout,
  SplitNode,
  SplitPath,
  SplitSide,
} from "./types";

export const MAX_PANES = 8;

export const MAX_CLOSED_PANE_ENTRIES = 20;

const MIN_SIZE = 0.15;

const MAX_SIZE = 0.85;

const SIZE_EPSILON = 1e-12;

export interface PaneTabLocation {
  pane: PaneNode;
  tab: PaneTab;
  tabIndex: number;
}

export function clampSplitPairFraction(fraction: number): number {
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, fraction));
}

export function listPanes(root: LayoutNode): PaneNode[] {
  if (root.type === "pane") {
    return [root];
  }

  return root.children.flatMap(listPanes);
}

export function countPanes(root: LayoutNode): number {
  if (root.type === "pane") {
    return 1;
  }

  return root.children.reduce((count, child) => count + countPanes(child), 0);
}

export function getActiveTab(pane: PaneNode): PaneTab {
  return (
    pane.tabs.find((tab) => tab.tabId === pane.activeTabId) ?? pane.tabs[0]!
  );
}

export function getActiveContent(pane: PaneNode): PaneContent {
  return getActiveTab(pane).content;
}

export function nextTabId(
  root: LayoutNode,
  extraIds: ReadonlySet<string> = new Set(),
): string {
  const existingIds = new Set<string>(extraIds);

  for (const pane of listPanes(root)) {
    for (const tab of pane.tabs) {
      existingIds.add(tab.tabId);
    }
  }

  let sequence = 1;

  while (existingIds.has(`tab-${sequence}`)) {
    sequence += 1;
  }

  return `tab-${sequence}`;
}

export function createPaneNode(
  paneId: string,
  content: PaneContent,
  tabId = `${paneId}-tab-1`,
): PaneNode {
  return {
    type: "pane",
    paneId,
    tabs: [{ tabId, content }],
    activeTabId: tabId,
  };
}

export function findPane(root: LayoutNode, paneId: string): PaneNode | null {
  if (root.type === "pane") {
    return root.paneId === paneId ? root : null;
  }

  for (const child of root.children) {
    const pane = findPane(child, paneId);

    if (pane !== null) {
      return pane;
    }
  }

  return null;
}

export function isSamePaneContent(
  candidate: PaneContent,
  content: PaneContent,
): boolean {
  if (content.kind === "new-thread") return candidate.kind === "new-thread";

  if (content.kind === "chat-picker") {
    return (
      candidate.kind === "chat-picker" &&
      candidate.pickerId === content.pickerId
    );
  }

  if (content.kind === "thread") {
    return (
      candidate.kind === "thread" &&
      candidate.projectId === content.projectId &&
      candidate.threadId === content.threadId
    );
  }

  if (content.kind === "plugin-detail") {
    return (
      candidate.kind === "plugin-detail" &&
      candidate.pluginId === content.pluginId
    );
  }

  return (
    candidate.kind === "plugin-panel" &&
    candidate.pluginId === content.pluginId &&
    candidate.panelPath === content.panelPath
  );
}

export function isSameExactPaneContent(
  candidate: PaneContent,
  content: PaneContent,
): boolean {
  if (!isSamePaneContent(candidate, content)) {
    return false;
  }

  if (candidate.kind === "plugin-panel" && content.kind === "plugin-panel") {
    return (
      (candidate.subPath ?? "") === (content.subPath ?? "") &&
      candidate.routeSuffix === content.routeSuffix
    );
  }

  if (candidate.kind === "thread" && content.kind === "thread") {
    return candidate.routeSuffix === content.routeSuffix;
  }

  return true;
}

export function findTabByContent(
  root: LayoutNode,
  content: PaneContent,
): PaneTabLocation | null {
  for (const pane of listPanes(root)) {
    const activeIndex = pane.tabs.findIndex(
      (tab) => tab.tabId === pane.activeTabId,
    );

    if (activeIndex !== -1) {
      const activeTab = pane.tabs[activeIndex];

      if (
        activeTab !== undefined &&
        isSamePaneContent(activeTab.content, content)
      ) {
        return { pane, tab: activeTab, tabIndex: activeIndex };
      }
    }

    for (let index = 0; index < pane.tabs.length; index += 1) {
      const tab = pane.tabs[index];

      if (tab !== undefined && isSamePaneContent(tab.content, content)) {
        return { pane, tab, tabIndex: index };
      }
    }
  }

  return null;
}

export function findPaneByThread(
  root: LayoutNode,
  projectId: string,
  threadId: string,
): PaneNode | null {
  return (
    findTabByContent(root, { kind: "thread", projectId, threadId })?.pane ??
    null
  );
}

export function findPaneByContent(
  root: LayoutNode,
  content: PaneContent,
): PaneNode | null {
  return findTabByContent(root, content)?.pane ?? null;
}

function replacePaneNode(
  node: LayoutNode,
  paneId: string,
  replacement: LayoutNode,
): LayoutNode {
  if (node.type === "pane") {
    return node.paneId === paneId ? replacement : node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      replacePaneNode(child, paneId, replacement),
    ),
  };
}

function nextPaneId(root: LayoutNode): string {
  const existingIds = new Set(listPanes(root).map((pane) => pane.paneId));
  let sequence = 1;

  while (existingIds.has(`pane-${sequence}`)) {
    sequence += 1;
  }

  return `pane-${sequence}`;
}

function splitDirection(side: SplitSide): SplitNode["dir"] {
  return side === "left" || side === "right" ? "row" : "col";
}

function insertPane(
  root: LayoutNode,
  targetPaneId: string,
  side: SplitSide,
  pane: PaneNode,
): LayoutNode {
  if (root.type === "pane") {
    if (root.paneId !== targetPaneId) {
      return root;
    }

    const paneComesFirst = side === "left" || side === "top";

    return {
      type: "split",
      dir: splitDirection(side),
      sizes: [0.5, 0.5],
      children: paneComesFirst ? [pane, root] : [root, pane],
    };
  }

  const directTargetIndex = root.children.findIndex(
    (child) => child.type === "pane" && child.paneId === targetPaneId,
  );

  const direction = splitDirection(side);

  if (root.dir === direction && directTargetIndex !== -1) {
    const insertionIndex =
      side === "left" || side === "top"
        ? directTargetIndex
        : directTargetIndex + 1;

    const children = [...root.children];
    children.splice(insertionIndex, 0, pane);

    return { ...root, children, sizes: equalSizes(children.length) };
  }

  const targetChildIndex = root.children.findIndex(
    (child) => findPane(child, targetPaneId) !== null,
  );

  if (targetChildIndex === -1) {
    return root;
  }

  return {
    ...root,
    children: root.children.map((child, index) =>
      index === targetChildIndex
        ? insertPane(child, targetPaneId, side, pane)
        : child,
    ),
  };
}

export function splitPaneNode(
  layout: SplitLayout,
  targetPaneId: string,
  side: SplitSide,
  pane: PaneNode,
): SplitLayout {
  if (
    countPanes(layout.root) >= MAX_PANES ||
    findPane(layout.root, targetPaneId) === null
  ) {
    return layout;
  }

  const existingIds = new Set(
    listPanes(layout.root).map((item) => item.paneId),
  );

  const resolvedPaneId = existingIds.has(pane.paneId)
    ? nextPaneId(layout.root)
    : pane.paneId;

  const usedTabIds = new Set<string>();
  const resolvedTabs: PaneTab[] = [];
  let resolvedActiveTabId = pane.activeTabId;

  for (const tab of pane.tabs) {
    const taken =
      findTabIdInRoot(layout.root, tab.tabId) || usedTabIds.has(tab.tabId);

    const resolvedTabId = taken
      ? nextTabId(layout.root, usedTabIds)
      : tab.tabId;

    usedTabIds.add(resolvedTabId);

    if (tab.tabId === pane.activeTabId) {
      resolvedActiveTabId = resolvedTabId;
    }

    resolvedTabs.push({ ...tab, tabId: resolvedTabId });
  }

  const normalizedPane: PaneNode = {
    type: "pane",
    paneId: resolvedPaneId,
    tabs: resolvedTabs,
    activeTabId:
      resolvedTabs.find((tab) => tab.tabId === resolvedActiveTabId)?.tabId ??
      resolvedTabs[0]!.tabId,
  };

  return {
    version: 2,
    root: insertPane(layout.root, targetPaneId, side, normalizedPane),
    focusedPaneId: normalizedPane.paneId,
  };
}

function findTabIdInRoot(root: LayoutNode, tabId: string): boolean {
  return listPanes(root).some((pane) =>
    pane.tabs.some((tab) => tab.tabId === tabId),
  );
}

export function splitPane(
  layout: SplitLayout,
  targetPaneId: string,
  side: SplitSide,
  content: PaneContent,
): SplitLayout {
  if (
    countPanes(layout.root) >= MAX_PANES ||
    findPane(layout.root, targetPaneId) === null
  ) {
    return layout;
  }

  const pane = createPaneNode(
    nextPaneId(layout.root),
    content,
    nextTabId(layout.root),
  );

  return {
    version: 2,
    root: insertPane(layout.root, targetPaneId, side, pane),
    focusedPaneId: pane.paneId,
  };
}

export function replacePaneContent(
  layout: SplitLayout,
  paneId: string,
  content: PaneContent,
): SplitLayout {
  const pane = findPane(layout.root, paneId);

  if (pane === null) {
    return layout;
  }

  const activeTab = getActiveTab(pane);

  if (
    layout.focusedPaneId === paneId &&
    isSameExactPaneContent(activeTab.content, content)
  ) {
    return layout;
  }

  const tabs = pane.tabs.map((tab) =>
    tab.tabId === activeTab.tabId ? { ...tab, content } : tab,
  );

  return {
    version: 2,
    root: replacePaneNode(layout.root, paneId, {
      ...pane,
      tabs,
      activeTabId: activeTab.tabId,
    }),
    focusedPaneId: paneId,
  };
}

/** Open or add a tab right after the active tab in `paneId` and activate it. */
export function openTab(
  layout: SplitLayout,
  paneId: string,
  content: PaneContent,
): SplitLayout {
  const existing = findTabByContent(layout.root, content);

  if (existing !== null) {
    return moveFocusToItem(layout, content);
  }

  const pane = findPane(layout.root, paneId);

  if (pane === null) {
    return layout;
  }

  const tabId = nextTabId(layout.root);
  const newTab: PaneTab = { tabId, content };

  const activeIndex = pane.tabs.findIndex(
    (tab) => tab.tabId === pane.activeTabId,
  );

  const insertAt = activeIndex === -1 ? pane.tabs.length : activeIndex + 1;
  const tabs = [...pane.tabs];
  tabs.splice(insertAt, 0, newTab);

  return {
    version: 2,
    root: replacePaneNode(layout.root, paneId, {
      ...pane,
      tabs,
      activeTabId: tabId,
    }),
    focusedPaneId: paneId,
  };
}

/** Focus the pane and activate the tab holding `content` if already open. */
export function moveFocusToItem(
  layout: SplitLayout,
  content: PaneContent,
): SplitLayout {
  const found = findTabByContent(layout.root, content);

  if (found === null) {
    return layout;
  }

  const { pane, tab } = found;
  const needsContentUpdate = !isSameExactPaneContent(tab.content, content);

  if (
    !needsContentUpdate &&
    pane.activeTabId === tab.tabId &&
    layout.focusedPaneId === pane.paneId
  ) {
    return layout;
  }

  const nextTabs = needsContentUpdate
    ? pane.tabs.map((candidate) =>
        candidate.tabId === tab.tabId ? { ...candidate, content } : candidate,
      )
    : pane.tabs;

  return {
    version: 2,
    root:
      needsContentUpdate || pane.activeTabId !== tab.tabId
        ? replacePaneNode(layout.root, pane.paneId, {
            ...pane,
            tabs: nextTabs,
            activeTabId: tab.tabId,
          })
        : layout.root,
    focusedPaneId: pane.paneId,
  };
}

export function activateTab(
  layout: SplitLayout,
  paneId: string,
  tabId: string,
): SplitLayout {
  const pane = findPane(layout.root, paneId);

  if (pane === null || !pane.tabs.some((tab) => tab.tabId === tabId)) {
    return layout;
  }

  if (pane.activeTabId === tabId && layout.focusedPaneId === paneId) {
    return layout;
  }

  return {
    version: 2,
    root:
      pane.activeTabId === tabId
        ? layout.root
        : replacePaneNode(layout.root, paneId, {
            ...pane,
            activeTabId: tabId,
          }),
    focusedPaneId: paneId,
  };
}

export function cycleTab(
  layout: SplitLayout,
  paneId: string,
  delta: 1 | -1,
): SplitLayout {
  const pane = findPane(layout.root, paneId);

  if (pane === null || pane.tabs.length <= 1) {
    return layout;
  }

  const currentIndex = pane.tabs.findIndex(
    (tab) => tab.tabId === pane.activeTabId,
  );

  const safeIndex = currentIndex === -1 ? 0 : currentIndex;

  const targetTab =
    pane.tabs[(safeIndex + delta + pane.tabs.length) % pane.tabs.length];

  return targetTab === undefined
    ? layout
    : activateTab(layout, paneId, targetTab.tabId);
}

/**
 * Close `tabId` (defaulting to the active tab) in `paneId`: activates the tab
 * to the right else to the left; closing the last tab closes the pane; closing
 * the last pane leaves `{ kind: "new-thread" }`.
 */
export function closeTab(
  layout: SplitLayout,
  paneId: string,
  tabId?: string,
): SplitLayout {
  const pane = findPane(layout.root, paneId);

  if (pane === null) {
    return layout;
  }

  const targetId = tabId ?? pane.activeTabId;
  const targetIndex = pane.tabs.findIndex((tab) => tab.tabId === targetId);

  if (targetIndex === -1) {
    return layout;
  }

  if (pane.tabs.length > 1) {
    const nextTabs = pane.tabs.filter((tab) => tab.tabId !== targetId);

    const nextActiveTabId =
      pane.activeTabId === targetId
        ? (nextTabs[Math.min(targetIndex, nextTabs.length - 1)]?.tabId ??
          nextTabs[0]!.tabId)
        : pane.activeTabId;

    return {
      version: 2,
      root: replacePaneNode(layout.root, paneId, {
        ...pane,
        tabs: nextTabs,
        activeTabId: nextActiveTabId,
      }),
      focusedPaneId: layout.focusedPaneId,
    };
  }

  if (countPanes(layout.root) > 1) {
    return removePane(layout, paneId);
  }

  const onlyTab = pane.tabs[0]!;

  if (onlyTab.content.kind === "new-thread") {
    return layout;
  }

  return replacePaneContent(layout, paneId, { kind: "new-thread" });
}

export function closeOtherTabs(
  layout: SplitLayout,
  paneId: string,
  keepTabId?: string,
): SplitLayout {
  const pane = findPane(layout.root, paneId);

  if (pane === null || pane.tabs.length <= 1) {
    return layout;
  }

  const targetId = keepTabId ?? pane.activeTabId;
  const kept = pane.tabs.find((tab) => tab.tabId === targetId);

  if (kept === undefined) {
    return layout;
  }

  return {
    version: 2,
    root: replacePaneNode(layout.root, paneId, {
      ...pane,
      tabs: [kept],
      activeTabId: kept.tabId,
    }),
    focusedPaneId: paneId,
  };
}

export function captureClosedTabEntry(
  layout: SplitLayout,
  paneId: string,
  tabId?: string,
): ClosedPaneHistoryEntry | null {
  const panes = listPanes(layout.root);
  const paneIndex = panes.findIndex((candidate) => candidate.paneId === paneId);
  const pane = paneIndex === -1 ? undefined : panes[paneIndex];

  if (pane === undefined) {
    return null;
  }

  const leftNeighborPaneId =
    paneIndex > 0 ? panes[paneIndex - 1]!.paneId : null;

  const resolvedTabId = tabId ?? pane.activeTabId;
  const tabIndex = pane.tabs.findIndex((tab) => tab.tabId === resolvedTabId);
  const tab = tabIndex === -1 ? undefined : pane.tabs[tabIndex];

  if (tab === undefined) {
    return null;
  }

  if (
    pane.tabs.length === 1 &&
    countPanes(layout.root) === 1 &&
    tab.content.kind === "new-thread"
  ) {
    return null;
  }

  if (pane.tabs.length === 1 && countPanes(layout.root) > 1) {
    return {
      kind: "pane",
      pane,
      leftNeighborPaneId,
    };
  }

  return {
    kind: "tab",
    paneId,
    leftNeighborPaneId,
    index: tabIndex,
    tab,
  };
}

export function captureClosedPaneEntry(
  layout: SplitLayout,
  paneId: string,
): ClosedPaneHistoryEntry | null {
  const panes = listPanes(layout.root);
  const paneIndex = panes.findIndex((candidate) => candidate.paneId === paneId);
  const pane = paneIndex === -1 ? undefined : panes[paneIndex];

  if (pane === undefined) {
    return null;
  }

  const leftNeighborPaneId =
    paneIndex > 0 ? panes[paneIndex - 1]!.paneId : null;

  if (
    panes.length === 1 &&
    pane.tabs.length === 1 &&
    pane.tabs[0]?.content.kind === "new-thread"
  ) {
    return null;
  }

  return {
    kind: "pane",
    pane,
    leftNeighborPaneId,
  };
}

export function pushClosedEntry(
  stack: readonly ClosedPaneHistoryEntry[],
  entry: ClosedPaneHistoryEntry | null,
): ClosedPaneHistoryEntry[] {
  if (entry === null) {
    return [...stack];
  }

  return [...stack, entry].slice(-MAX_CLOSED_PANE_ENTRIES);
}

function insertTabAtIndex(
  layout: SplitLayout,
  paneId: string,
  tab: PaneTab,
  index: number,
): SplitLayout {
  const existing = findTabByContent(layout.root, tab.content);

  if (existing !== null) {
    return moveFocusToItem(layout, tab.content);
  }

  const pane = findPane(layout.root, paneId);

  if (pane === null) {
    return layout;
  }

  const tabId = findTabIdInRoot(layout.root, tab.tabId)
    ? nextTabId(layout.root)
    : tab.tabId;

  const restoredTab: PaneTab = { ...tab, tabId };

  if (
    countPanes(layout.root) === 1 &&
    pane.tabs.length === 1 &&
    pane.tabs[0]?.content.kind === "new-thread" &&
    tab.content.kind !== "new-thread"
  ) {
    return replacePaneContent(layout, paneId, tab.content);
  }

  const tabs = [...pane.tabs];
  const targetIndex = Math.max(0, Math.min(index, tabs.length));
  tabs.splice(targetIndex, 0, restoredTab);

  return {
    version: 2,
    root: replacePaneNode(layout.root, paneId, {
      ...pane,
      tabs,
      activeTabId: restoredTab.tabId,
    }),
    focusedPaneId: paneId,
  };
}

export function reopenClosed(
  layout: SplitLayout,
  stack: readonly ClosedPaneHistoryEntry[],
): { layout: SplitLayout; stack: ClosedPaneHistoryEntry[] } {
  const entry = stack.at(-1);

  if (entry === undefined) {
    return { layout, stack: [...stack] };
  }

  const nextStack = stack.slice(0, -1);

  if (entry.kind === "tab") {
    if (findPane(layout.root, entry.paneId) !== null) {
      return {
        layout: insertTabAtIndex(layout, entry.paneId, entry.tab, entry.index),
        stack: nextStack,
      };
    }

    const restoredPane: PaneNode = {
      type: "pane",
      paneId: entry.paneId,
      tabs: [entry.tab],
      activeTabId: entry.tab.tabId,
    };

    return reopenPaneEntry(
      layout,
      {
        kind: "pane",
        pane: restoredPane,
        leftNeighborPaneId: entry.leftNeighborPaneId,
      },
      nextStack,
    );
  }

  return reopenPaneEntry(layout, entry, nextStack);
}

function reopenPaneEntry(
  layout: SplitLayout,
  entry: Extract<ClosedPaneHistoryEntry, { kind: "pane" }>,
  nextStack: ClosedPaneHistoryEntry[],
): { layout: SplitLayout; stack: ClosedPaneHistoryEntry[] } {
  const panes = listPanes(layout.root);

  if (
    panes.length === 1 &&
    panes[0]?.tabs.length === 1 &&
    panes[0].tabs[0]?.content.kind === "new-thread" &&
    entry.pane.tabs.some((tab) => tab.content.kind !== "new-thread")
  ) {
    const targetPane = panes[0];

    const uniqueTabs = entry.pane.tabs.filter(
      (tab, idx, arr) =>
        arr.findIndex((other) =>
          isSamePaneContent(other.content, tab.content),
        ) === idx,
    );

    const active =
      uniqueTabs.find((tab) => tab.tabId === entry.pane.activeTabId) ??
      uniqueTabs[0];

    if (active !== undefined) {
      return {
        layout: {
          version: 2,
          root: {
            ...targetPane,
            tabs: uniqueTabs,
            activeTabId: active.tabId,
          },
          focusedPaneId: targetPane.paneId,
        },
        stack: nextStack,
      };
    }
  }

  const dedupedTabs = entry.pane.tabs.filter(
    (tab) => findTabByContent(layout.root, tab.content) === null,
  );

  if (dedupedTabs.length === 0) {
    const firstExisting = entry.pane.tabs[0];

    return {
      layout:
        firstExisting !== undefined
          ? moveFocusToItem(layout, firstExisting.content)
          : layout,
      stack: nextStack,
    };
  }

  if (countPanes(layout.root) >= MAX_PANES) {
    let nextLayout = layout;

    for (const tab of dedupedTabs) {
      nextLayout = openTab(nextLayout, nextLayout.focusedPaneId, tab.content);
    }

    return { layout: nextLayout, stack: nextStack };
  }

  const paneToInsert: PaneNode = {
    ...entry.pane,
    tabs: dedupedTabs,
    activeTabId:
      dedupedTabs.find((tab) => tab.tabId === entry.pane.activeTabId)?.tabId ??
      dedupedTabs[0]!.tabId,
  };

  if (
    entry.leftNeighborPaneId !== null &&
    findPane(layout.root, entry.leftNeighborPaneId) !== null
  ) {
    return {
      layout: splitPaneNode(
        layout,
        entry.leftNeighborPaneId,
        "right",
        paneToInsert,
      ),
      stack: nextStack,
    };
  }

  const leftmostPane = panes[0];

  if (entry.leftNeighborPaneId === null && leftmostPane !== undefined) {
    return {
      layout: splitPaneNode(layout, leftmostPane.paneId, "left", paneToInsert),
      stack: nextStack,
    };
  }

  return {
    layout: splitPaneNode(layout, layout.focusedPaneId, "right", paneToInsert),
    stack: nextStack,
  };
}

interface DetachResult {
  node: LayoutNode | null;
  detached: PaneNode | null;
}

function detachPane(node: LayoutNode, paneId: string): DetachResult {
  if (node.type === "pane") {
    return node.paneId === paneId
      ? { node: null, detached: node }
      : { node, detached: null };
  }

  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index];

    if (child === undefined) {
      continue;
    }

    const result = detachPane(child, paneId);

    if (result.detached === null) {
      continue;
    }

    if (result.node === null) {
      const children = node.children.filter(
        (_candidate, childIndex) => childIndex !== index,
      );

      if (children.length === 1) {
        return { node: children[0] ?? null, detached: result.detached };
      }

      return {
        node: {
          ...node,
          children,
          sizes: equalSizes(children.length),
        },
        detached: result.detached,
      };
    }

    return {
      node: {
        ...node,
        children: node.children.map((candidate, childIndex) =>
          childIndex === index ? (result.node ?? candidate) : candidate,
        ),
      },
      detached: result.detached,
    };
  }

  return { node, detached: null };
}

export function removePane(layout: SplitLayout, paneId: string): SplitLayout {
  const panesBefore = listPanes(layout.root);
  const removedIndex = panesBefore.findIndex((pane) => pane.paneId === paneId);

  if (panesBefore.length === 1 || removedIndex === -1) {
    return layout;
  }

  const result = detachPane(layout.root, paneId);

  if (result.node === null || result.detached === null) {
    return layout;
  }

  const panesAfter = listPanes(result.node);

  const fallbackPane =
    panesAfter[Math.min(removedIndex, panesAfter.length - 1)];

  return {
    version: 2,
    root: result.node,
    focusedPaneId:
      layout.focusedPaneId === paneId && fallbackPane !== undefined
        ? fallbackPane.paneId
        : layout.focusedPaneId,
  };
}

export function movePane(
  layout: SplitLayout,
  paneId: string,
  targetPaneId: string,
  side: SplitSide,
): SplitLayout {
  if (
    paneId === targetPaneId ||
    findPane(layout.root, paneId) === null ||
    findPane(layout.root, targetPaneId) === null
  ) {
    return layout;
  }

  const result = detachPane(layout.root, paneId);

  if (result.node === null || result.detached === null) {
    return layout;
  }

  return {
    version: 2,
    root: insertPane(result.node, targetPaneId, side, result.detached),
    focusedPaneId: paneId,
  };
}

export function swapPanes(
  layout: SplitLayout,
  paneId: string,
  targetPaneId: string,
): SplitLayout {
  if (paneId === targetPaneId) {
    return layout;
  }

  const pane = findPane(layout.root, paneId);
  const targetPane = findPane(layout.root, targetPaneId);

  if (pane === null || targetPane === null) {
    return layout;
  }

  const withFirstSwap = replacePaneNode(layout.root, paneId, {
    ...pane,
    tabs: targetPane.tabs,
    activeTabId: targetPane.activeTabId,
  });

  return {
    version: 2,
    root: replacePaneNode(withFirstSwap, targetPaneId, {
      ...targetPane,
      tabs: pane.tabs,
      activeTabId: pane.activeTabId,
    }),
    focusedPaneId: targetPaneId,
  };
}

function equalSizes(count: number): number[] {
  if (count === 0) {
    return [];
  }

  return Array.from({ length: count }, () => 1 / count);
}

function normalizeSizes(
  sizes: readonly number[],
  childCount: number,
): number[] {
  if (
    sizes.length !== childCount ||
    sizes.some((size) => !Number.isFinite(size) || size <= 0)
  ) {
    return equalSizes(childCount);
  }

  const total = sizes.reduce((sum, size) => sum + size, 0);

  if (!Number.isFinite(total) || total <= 0) {
    return equalSizes(childCount);
  }

  const normalized = sizes.map((size) =>
    Math.min(MAX_SIZE, Math.max(MIN_SIZE, size / total)),
  );

  for (let pass = 0; pass < childCount + 1; pass += 1) {
    const currentTotal = normalized.reduce((sum, size) => sum + size, 0);
    const difference = 1 - currentTotal;

    if (Math.abs(difference) <= SIZE_EPSILON) {
      break;
    }

    const adjustable = normalized
      .map((size, index) => ({ index, size }))
      .filter(({ size }) =>
        difference > 0 ? size < MAX_SIZE : size > MIN_SIZE,
      );

    if (adjustable.length === 0) {
      return equalSizes(childCount);
    }

    const adjustment = difference / adjustable.length;

    for (const { index } of adjustable) {
      const size = normalized[index];

      if (size !== undefined) {
        normalized[index] = Math.min(
          MAX_SIZE,
          Math.max(MIN_SIZE, size + adjustment),
        );
      }
    }
  }

  const finalTotal = normalized.reduce((sum, size) => sum + size, 0);

  const correctionIndex = normalized.findIndex((size) => {
    const corrected = size + (1 - finalTotal);

    return corrected >= MIN_SIZE && corrected <= MAX_SIZE;
  });

  if (correctionIndex !== -1) {
    const size = normalized[correctionIndex];

    if (size !== undefined) {
      normalized[correctionIndex] = size + (1 - finalTotal);
    }
  }

  return normalized;
}

function updateSplitAtPath(
  node: LayoutNode,
  splitPath: SplitPath,
  pathIndex: number,
  update: (split: SplitNode) => SplitNode | null,
): LayoutNode | null {
  if (pathIndex === splitPath.length) {
    return node.type === "split" ? update(node) : null;
  }

  if (node.type === "pane") {
    return null;
  }

  const childIndex = splitPath[pathIndex];

  if (childIndex === undefined || node.children[childIndex] === undefined) {
    return null;
  }

  const child = updateSplitAtPath(
    node.children[childIndex],
    splitPath,
    pathIndex + 1,
    update,
  );

  if (child === null) {
    return null;
  }

  return {
    ...node,
    children: node.children.map((candidate, index) =>
      index === childIndex ? child : candidate,
    ),
  };
}

export function resizeSplit(
  layout: SplitLayout,
  splitPath: SplitPath,
  childIndex: number,
  fraction: number,
): SplitLayout {
  if (!Number.isFinite(fraction)) {
    return layout;
  }

  const root = updateSplitAtPath(layout.root, splitPath, 0, (split) => {
    if (
      !Number.isInteger(childIndex) ||
      childIndex < 0 ||
      childIndex + 1 >= split.children.length
    ) {
      return null;
    }

    const sizes = normalizeSizes(split.sizes, split.children.length);
    const first = sizes[childIndex];
    const second = sizes[childIndex + 1];

    if (first === undefined || second === undefined) {
      return null;
    }

    const pairTotal = first + second;
    const pairFraction = clampSplitPairFraction(fraction);
    const nextSizes = [...sizes];
    nextSizes[childIndex] = pairTotal * pairFraction;
    nextSizes[childIndex + 1] = pairTotal * (1 - pairFraction);

    return { ...split, sizes: nextSizes };
  });

  return root === null ? layout : { ...layout, root };
}

export function setFocus(layout: SplitLayout, paneId: string): SplitLayout {
  if (findPane(layout.root, paneId) === null) {
    return layout;
  }

  return { ...layout, focusedPaneId: paneId };
}
