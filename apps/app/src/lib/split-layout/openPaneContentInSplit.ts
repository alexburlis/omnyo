import type { createStore } from "jotai";
import { matchPath } from "react-router-dom";
import { appToast } from "@/components/ui/app-toast";
import { PLUGIN_DETAIL_ROUTE_PATH } from "@/lib/route-paths";
import { splitLayoutAtom, splitWorkspaceWidthAtom } from "./atoms";
import {
  countPanes,
  findPaneByContent,
  findTabByContent,
  MAX_PANES,
  moveFocusToItem,
  openTab,
  splitPane,
  type PaneContent,
  type SplitLayout,
} from "./index";
import { canSplitRootAtWidth } from "./sizing";

export const PANE_LIMIT_TOAST_MESSAGE =
  "Opened as a tab: there is no room for another pane.";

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

  const existing = findTabByContent(layout.root, content);

  if (existing !== null) {
    const next = moveFocusToItem(layout, content);

    if (next !== layout) store.set(splitLayoutAtom, next);
    void navigate(route, {
      replace: true,
      ...(state === undefined ? {} : { state }),
    });

    return;
  }

  const candidateSplit =
    countPanes(layout.root) >= MAX_PANES
      ? null
      : splitPane(layout, layout.focusedPaneId, "right", content);

  const canSplit =
    candidateSplit !== null &&
    candidateSplit !== layout &&
    canSplitRootAtWidth(candidateSplit.root, readWorkspaceWidth(store));

  const next = canSplit
    ? candidateSplit
    : openTab(layout, layout.focusedPaneId, content);

  if (!canSplit) {
    appToast.message(PANE_LIMIT_TOAST_MESSAGE);
  }

  if (next !== layout) store.set(splitLayoutAtom, next);
  void navigate(route, state === undefined ? undefined : { state });
}

export function openPaneContentInTab({
  store,
  navigate,
  content,
  route,
  enabled,
  state,
}: OpenPaneContentInSplitArgs): boolean {
  const layout = store.get(splitLayoutAtom);

  if (!enabled || layout === null) {
    return false;
  }

  const existing = findTabByContent(layout.root, content);

  if (existing !== null) {
    const next = moveFocusToItem(layout, content);

    if (next !== layout) store.set(splitLayoutAtom, next);
    void navigate(route, {
      replace: true,
      ...(state === undefined ? {} : { state }),
    });

    return true;
  }

  const next = openTab(layout, layout.focusedPaneId, content);

  if (next !== layout) store.set(splitLayoutAtom, next);
  void navigate(route, state === undefined ? undefined : { state });

  return true;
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
