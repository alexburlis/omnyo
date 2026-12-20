import { z } from "zod";
import {
  countPanes,
  createPaneNode,
  findPane,
  findTabByContent,
  listPanes,
  MAX_PANES,
  nextTabId,
} from "./ops";
import { paneContentForUrl } from "./routes";
import type { LayoutNode, PaneContent, PaneTab, SplitLayout } from "./types";

export const SPLIT_LAYOUT_SCHEMA_VERSION = 2;

export const SPLIT_LAYOUT_STORAGE_KEY = "omnyo.splitLayout";

export const LEGACY_WINDOW_TABS_STORAGE_KEY = "omnyo.windowTabs";

const routeSuffix = z.string().regex(/^[?#]/u).optional();

const paneContentSchema: z.ZodType<PaneContent> = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("thread"),
      projectId: z.string().min(1),
      threadId: z.string().min(1),
      routeSuffix,
    })
    .strict(),
  z.object({ kind: z.literal("new-thread") }).strict(),
  z
    .object({ kind: z.literal("chat-picker"), pickerId: z.string().min(1) })
    .strict(),
  z
    .object({
      kind: z.literal("plugin-panel"),
      pluginId: z.string().min(1),
      panelPath: z.string().min(1),
      subPath: z.string().default(""),
      routeSuffix,
    })
    .strict(),
  z
    .object({
      kind: z.literal("plugin-detail"),
      pluginId: z.string().min(1),
    })
    .strict(),
]);

const paneTabSchema: z.ZodType<PaneTab> = z
  .object({
    tabId: z.string().min(1),
    content: paneContentSchema,
  })
  .strict();

interface LegacyPaneNodeV1 {
  type: "pane";
  paneId: string;
  content: PaneContent;
}

type LegacyLayoutNodeV1 =
  | LegacyPaneNodeV1
  | {
      type: "split";
      dir: "row" | "col";
      sizes: number[];
      children: LegacyLayoutNodeV1[];
    };

const layoutNodeV1Schema: z.ZodType<LegacyLayoutNodeV1> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z
      .object({
        type: z.literal("pane"),
        paneId: z.string().min(1),
        content: paneContentSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("split"),
        dir: z.enum(["row", "col"]),
        sizes: z.array(z.number().finite().positive()).min(2),
        children: z.array(layoutNodeV1Schema).min(2),
      })
      .strict(),
  ]),
);

const layoutNodeV2Schema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z
      .object({
        type: z.literal("pane"),
        paneId: z.string().min(1),
        tabs: z.array(paneTabSchema).min(1),
        activeTabId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("split"),
        dir: z.enum(["row", "col"]),
        sizes: z.array(z.number().finite().positive()).min(2),
        children: z.array(layoutNodeV2Schema).min(2),
      })
      .strict(),
  ]),
);

const persistedSplitLayoutV1Schema = z
  .object({
    version: z.literal(1),
    layout: z
      .object({
        root: layoutNodeV1Schema,
        focusedPaneId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

const persistedSplitLayoutV2Schema = z
  .object({
    version: z.literal(SPLIT_LAYOUT_SCHEMA_VERSION),
    layout: z
      .object({
        version: z.literal(SPLIT_LAYOUT_SCHEMA_VERSION).optional(),
        root: layoutNodeV2Schema,
        focusedPaneId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

const legacyWindowTabsSchema = z
  .object({
    version: z.literal(1),
    state: z
      .object({
        tabs: z
          .array(
            z.object({
              id: z.string().min(1),
              url: z.string().min(1),
              title: z.string(),
            }),
          )
          .min(1),
        activeTabId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

function migrateV1Node(
  node: LegacyLayoutNodeV1,
  usedTabIds: Set<string>,
): LayoutNode {
  if (node.type === "pane") {
    let seq = usedTabIds.size + 1;

    while (usedTabIds.has(`tab-${seq}`)) {
      seq += 1;
    }

    const tabId = `tab-${seq}`;
    usedTabIds.add(tabId);

    return createPaneNode(node.paneId, node.content, tabId);
  }

  return {
    type: "split",
    dir: node.dir,
    sizes: node.sizes,
    children: node.children.map((child) => migrateV1Node(child, usedTabIds)),
  };
}

function validateAndNormalizeV2(
  root: LayoutNode,
  focusedPaneId: string,
): SplitLayout | null {
  const panes = listPanes(root);
  const paneIds = panes.map((pane) => pane.paneId);

  if (
    paneIds.length === 0 ||
    paneIds.length > MAX_PANES ||
    new Set(paneIds).size !== paneIds.length ||
    findPane(root, focusedPaneId) === null
  ) {
    return null;
  }

  function normalizeNode(node: LayoutNode): LayoutNode | null {
    if (node.type === "pane") {
      const seenPaneTabIds = new Set<string>();

      for (const tab of node.tabs) {
        if (seenPaneTabIds.has(tab.tabId)) return null;
        seenPaneTabIds.add(tab.tabId);
      }

      const activeTabId = node.tabs.some(
        (tab) => tab.tabId === node.activeTabId,
      )
        ? node.activeTabId
        : node.tabs[0]!.tabId;

      return { ...node, activeTabId };
    }

    if (
      node.sizes.length !== node.children.length ||
      Math.abs(node.sizes.reduce((sum, size) => sum + size, 0) - 1) > 1e-6
    ) {
      return null;
    }

    const children: LayoutNode[] = [];

    for (const child of node.children) {
      const normalizedChild = normalizeNode(child);

      if (normalizedChild === null) return null;
      children.push(normalizedChild);
    }

    return { ...node, children };
  }

  const normalizedRoot = normalizeNode(root);

  if (normalizedRoot === null || countPanes(normalizedRoot) > MAX_PANES) {
    return null;
  }

  return {
    version: SPLIT_LAYOUT_SCHEMA_VERSION,
    root: normalizedRoot,
    focusedPaneId,
  };
}

export function serializeSplitLayout(layout: SplitLayout): string {
  return JSON.stringify({
    version: SPLIT_LAYOUT_SCHEMA_VERSION,
    layout: {
      version: SPLIT_LAYOUT_SCHEMA_VERSION,
      root: layout.root,
      focusedPaneId: layout.focusedPaneId,
    },
  });
}

export function deserializeSplitLayout(
  serialized: string | null | undefined,
): SplitLayout | null {
  if (!serialized) {
    return null;
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(serialized);
  } catch {
    return null;
  }

  const v2 = persistedSplitLayoutV2Schema.safeParse(parsedJson);

  if (v2.success) {
    return validateAndNormalizeV2(
      v2.data.layout.root,
      v2.data.layout.focusedPaneId,
    );
  }

  const v1 = persistedSplitLayoutV1Schema.safeParse(parsedJson);

  if (v1.success) {
    const usedTabIds = new Set<string>();
    const root = migrateV1Node(v1.data.layout.root, usedTabIds);

    return validateAndNormalizeV2(root, v1.data.layout.focusedPaneId);
  }

  return null;
}

function appendBackgroundTab(
  node: LayoutNode,
  targetPaneId: string,
  tab: PaneTab,
): LayoutNode {
  if (node.type === "pane") {
    return node.paneId === targetPaneId
      ? { ...node, tabs: [...node.tabs, tab] }
      : node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      appendBackgroundTab(child, targetPaneId, tab),
    ),
  };
}

export function migrateLegacyWindowTabs(
  baseLayout: SplitLayout | null,
  serializedWindowTabs: string | null | undefined,
): { layout: SplitLayout | null; changed: boolean } {
  if (!serializedWindowTabs) {
    return { layout: baseLayout, changed: false };
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(serializedWindowTabs);
  } catch {
    return { layout: null, changed: baseLayout !== null };
  }

  const parsed = legacyWindowTabsSchema.safeParse(parsedJson);

  if (!parsed.success) {
    return { layout: null, changed: baseLayout !== null };
  }

  const { tabs, activeTabId } = parsed.data.state;
  let nextLayout = baseLayout;

  if (nextLayout === null) {
    const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
    const activeContent = activeTab ? paneContentForUrl(activeTab.url) : null;

    if (activeContent !== null) {
      nextLayout = {
        version: SPLIT_LAYOUT_SCHEMA_VERSION,
        root: createPaneNode("pane-1", activeContent, "tab-1"),
        focusedPaneId: "pane-1",
      };
    }
  }

  if (nextLayout === null) {
    return { layout: null, changed: false };
  }

  let changed = baseLayout === null;

  for (const legacyTab of tabs) {
    if (legacyTab.id === activeTabId) continue;

    const resolved = paneContentForUrl(legacyTab.url);

    if (resolved === null) continue;

    if (findTabByContent(nextLayout.root, resolved) !== null) continue;

    const tabId = nextTabId(nextLayout.root);
    nextLayout = {
      ...nextLayout,
      root: appendBackgroundTab(nextLayout.root, nextLayout.focusedPaneId, {
        tabId,
        content: resolved,
      }),
    };
    changed = true;
  }

  return { layout: nextLayout, changed };
}
