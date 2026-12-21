import { z } from "zod";
import { createPaneNode, listPanes, MAX_PANES } from "./ops";
import { paneContentForUrl } from "./routes";
import type { LayoutNode, PaneContent, SplitLayout } from "./types";

export const SPLIT_LAYOUT_SCHEMA_VERSION = 3;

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

const legacyContent = z.union([
  paneContentSchema,
  z
    .object({ kind: z.literal("chat-picker"), pickerId: z.string().min(1) })
    .strict()
    .transform((): PaneContent => ({ kind: "new-thread" })),
]);

const legacyTabbedPane = z
  .object({
    type: z.literal("pane"),
    paneId: z.string().min(1),
    tabs: z
      .array(
        z.object({ tabId: z.string().min(1), content: legacyContent }).strict(),
      )
      .min(1),
    activeTabId: z.string().min(1),
  })
  .strict()
  .refine(
    ({ tabs }) => new Set(tabs.map((tab) => tab.tabId)).size === tabs.length,
  )
  .transform(({ paneId, tabs, activeTabId }) =>
    createPaneNode(
      paneId,
      (tabs.find((tab) => tab.tabId === activeTabId) ?? tabs[0]!).content,
    ),
  );

function layoutSchema(pane: z.ZodType<LayoutNode>) {
  const node: z.ZodType<LayoutNode> = z.lazy(() =>
    z.union([
      pane,
      z
        .object({
          type: z.literal("split"),
          dir: z.enum(["row", "col"]),
          sizes: z.array(z.number().finite().positive()).min(2),
          children: z.array(node).min(2),
        })
        .strict()
        .refine(
          ({ children, sizes }) =>
            children.length === sizes.length &&
            Math.abs(sizes.reduce((a, b) => a + b, 0) - 1) <= 1e-6,
        ),
    ]),
  );

  return z.object({ root: node, focusedPaneId: z.string().min(1) });
}

const singlePaneSchema = z
  .object({
    type: z.literal("pane"),
    paneId: z.string().min(1),
    content: paneContentSchema,
  })
  .strict();

const persistedLayout = z.discriminatedUnion("version", [
  z
    .object({
      version: z.literal(1),
      layout: layoutSchema(
        singlePaneSchema.extend({ content: legacyContent }),
      ).strict(),
    })
    .strict(),
  z
    .object({
      version: z.literal(2),
      layout: layoutSchema(legacyTabbedPane)
        .extend({ version: z.literal(2).optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      version: z.literal(SPLIT_LAYOUT_SCHEMA_VERSION),
      layout: layoutSchema(singlePaneSchema)
        .extend({ version: z.literal(SPLIT_LAYOUT_SCHEMA_VERSION) })
        .strict(),
    })
    .strict(),
]);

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

export function serializeSplitLayout(layout: SplitLayout): string {
  return JSON.stringify({ version: SPLIT_LAYOUT_SCHEMA_VERSION, layout });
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

  const parsed = persistedLayout.safeParse(parsedJson);

  if (!parsed.success) return null;
  const { root, focusedPaneId } = parsed.data.layout;
  const panes = listPanes(root);
  const ids = new Set(panes.map((pane) => pane.paneId));

  if (
    panes.length > MAX_PANES ||
    ids.size !== panes.length ||
    !ids.has(focusedPaneId)
  )
    return null;

  return { version: SPLIT_LAYOUT_SCHEMA_VERSION, root, focusedPaneId };
}

export function migrateLegacyWindowTabs(
  baseLayout: SplitLayout | null,
  serializedWindowTabs: string | null | undefined,
): { layout: SplitLayout | null; changed: boolean } {
  if (baseLayout !== null || !serializedWindowTabs) {
    return { layout: baseLayout, changed: false };
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(serializedWindowTabs);
  } catch {
    return { layout: null, changed: false };
  }

  const parsed = legacyWindowTabsSchema.safeParse(parsedJson);

  if (!parsed.success) {
    return { layout: null, changed: false };
  }

  const { tabs, activeTabId } = parsed.data.state;
  const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]!;
  const content = paneContentForUrl(active.url);

  if (content === null) return { layout: null, changed: false };

  return {
    layout: {
      version: SPLIT_LAYOUT_SCHEMA_VERSION,
      root: createPaneNode("pane-1", content),
      focusedPaneId: "pane-1",
    },
    changed: true,
  };
}
