import { matchPath } from "react-router-dom";
import { PLUGIN_DETAIL_ROUTE_PATH } from "@/lib/route-paths";
import { splitLayoutAtom } from "./atoms";
import {
  countPanes,
  findPaneByContent,
  MAX_PANES,
  moveFocusToItem,
  replacePaneContent,
  splitPane,
  type PaneContent,
  type SplitLayout,
} from "./index";

interface SplitLayoutStore {
  get(atom: typeof splitLayoutAtom): SplitLayout | null;
  set(atom: typeof splitLayoutAtom, value: SplitLayout): void;
}

export interface OpenPaneContentInSplitArgs {
  store: SplitLayoutStore;
  navigate: (
    route: string,
    options?: { replace?: boolean },
  ) => void | Promise<void>;
  content: PaneContent;
  route: string;
  enabled: boolean;
}

export function openPaneContentInSplit({
  store,
  navigate,
  content,
  route,
  enabled,
}: OpenPaneContentInSplitArgs): void {
  const layout = store.get(splitLayoutAtom);

  if (!enabled || layout === null) {
    void navigate(route);

    return;
  }

  const existing = findPaneByContent(layout.root, content);

  const next =
    existing !== null
      ? moveFocusToItem(layout, content)
      : countPanes(layout.root) >= MAX_PANES
        ? replacePaneContent(layout, layout.focusedPaneId, content)
        : splitPane(layout, layout.focusedPaneId, "right", content);

  if (next !== layout) store.set(splitLayoutAtom, next);
  void navigate(route, existing !== null ? { replace: true } : undefined);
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
