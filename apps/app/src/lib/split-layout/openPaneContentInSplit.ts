import type { createStore } from "jotai";
import { matchPath } from "react-router-dom";
import { appToast } from "@/components/ui/app-toast";
import { PLUGIN_DETAIL_ROUTE_PATH } from "@/lib/route-paths";
import { splitLayoutAtom, splitWorkspaceWidthAtom } from "./atoms";
import {
  findPaneByContent,
  replacePaneContent,
  type SplitSide,
  splitPane,
  type PaneContent,
  type SplitLayout,
} from "./index";
import { canSplitRootAtWidth } from "./sizing";

export const PANE_LIMIT_TOAST_MESSAGE =
  "No room for another pane. Opened here instead.";

type SplitLayoutStore = Pick<ReturnType<typeof createStore>, "get" | "set">;

export interface OpenPaneContentInSplitArgs {
  store: SplitLayoutStore;
  navigate: (
    route: string,
    options?: { replace?: boolean; state?: Record<string, unknown> },
  ) => void | Promise<void>;
  content: PaneContent;
  route: string;
  enabled: boolean;
  state?: Record<string, unknown>;
}

function readWorkspaceWidth(store: SplitLayoutStore): number | null {
  const width = store.get(splitWorkspaceWidthAtom);

  return typeof width === "number" && Number.isFinite(width) ? width : null;
}

export function openPaneContentInSplit({
  store,
  navigate,
  content,
  route,
  enabled,
  state,
}: OpenPaneContentInSplitArgs): void {
  const layout = store.get(splitLayoutAtom);

  if (!enabled || layout === null) {
    void navigate(route, state === undefined ? undefined : { state });

    return;
  }

  const existing = findPaneByContent(layout.root, content);

  if (existing !== null) {
    const next = replacePaneContent(layout, existing.paneId, content);

    if (next !== layout) store.set(splitLayoutAtom, next);
    void navigate(route, {
      replace: true,
      ...(state === undefined ? {} : { state }),
    });

    return;
  }

  const next = splitOrReplace(
    layout,
    layout.focusedPaneId,
    "right",
    content,
    readWorkspaceWidth(store),
  );

  if (next !== layout) store.set(splitLayoutAtom, next);
  void navigate(route, state === undefined ? undefined : { state });
}

export function splitOrReplace(
  layout: SplitLayout,
  paneId: string,
  side: SplitSide,
  content: PaneContent,
  width: number | null,
): SplitLayout {
  const split = splitPane(layout, paneId, side, content);

  if (split !== layout && canSplitRootAtWidth(split.root, width)) return split;

  appToast.message(PANE_LIMIT_TOAST_MESSAGE);

  return replacePaneContent(layout, paneId, content);
}

export function holdsPluginDetailPane(
  layout: SplitLayout | null,
  pluginId: string,
): boolean {
  if (layout === null) return false;

  return (
    findPaneByContent(layout.root, { kind: "plugin-detail", pluginId }) !== null
  );
}

export function holdsPluginDetailRoute(
  layout: SplitLayout | null,
  pathname: string,
): boolean {
  const pluginId = matchPath(PLUGIN_DETAIL_ROUTE_PATH, pathname)?.params
    .pluginId;

  return pluginId !== undefined && holdsPluginDetailPane(layout, pluginId);
}
