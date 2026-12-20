import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { generatePath, matchPath } from "react-router-dom";
import {
  APP_ROOT_ROUTE_PATH,
  CHAT_PICKER_ROUTE_PATH,
  getPluginDetailRoutePath,
  getPluginPanelRoutePath,
  getRootComposeRoutePath,
  getThreadRoutePath,
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
} from "@/lib/route-paths";
import type { PaneContent } from "./types";

const SPLITTABLE_THREAD_ROUTE_PATH = "/projects/:projectId/threads/:threadId";

const SPLITTABLE_PERSONAL_THREAD_ROUTE_PATH = "/threads/:threadId";

export function paneContentRoute(content: PaneContent): string {
  if (content.kind === "thread") {
    return getThreadRoutePath(content) + (content.routeSuffix ?? "");
  }

  if (content.kind === "new-thread") {
    return getRootComposeRoutePath();
  }

  if (content.kind === "chat-picker") {
    return generatePath(CHAT_PICKER_ROUTE_PATH, { pickerId: content.pickerId });
  }

  if (content.kind === "plugin-detail") {
    return getPluginDetailRoutePath({ pluginId: content.pluginId });
  }

  const root = getPluginPanelRoutePath({
    pluginId: content.pluginId,
    path: content.panelPath,
  });

  const path = content.subPath ? `${root}/${content.subPath}` : root;

  return path + (content.routeSuffix ?? "");
}

/** Keep search and hash on the destination, separate from the plugin's path. */
export function paneContentForPathname(path: string): PaneContent | null {
  const pathname = stripRoutePathSuffix(path);
  const suffix = path.slice(pathname.length);
  const target = suffix ? { routeSuffix: suffix } : {};

  if (pathname === APP_ROOT_ROUTE_PATH) {
    return { kind: "new-thread" };
  }

  const picker = matchPath(CHAT_PICKER_ROUTE_PATH, pathname);

  if (picker?.params.pickerId) {
    return { kind: "chat-picker", pickerId: picker.params.pickerId };
  }

  const thread = matchPath(
    { path: SPLITTABLE_THREAD_ROUTE_PATH, end: false },
    pathname,
  );

  if (thread?.params.projectId && thread.params.threadId) {
    return {
      kind: "thread",
      projectId: thread.params.projectId,
      threadId: thread.params.threadId,
      ...target,
    };
  }

  const personalThread = matchPath(
    { path: SPLITTABLE_PERSONAL_THREAD_ROUTE_PATH, end: false },
    pathname,
  );

  if (personalThread?.params.threadId) {
    return {
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId: personalThread.params.threadId,
      ...target,
    };
  }

  const detail = matchPath(PLUGIN_DETAIL_ROUTE_PATH, pathname);

  if (detail?.params.pluginId) {
    return { kind: "plugin-detail", pluginId: detail.params.pluginId };
  }

  const panel = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);

  if (panel?.params.pluginId && panel.params.panelPath) {
    return {
      kind: "plugin-panel",
      pluginId: panel.params.pluginId,
      panelPath: panel.params.panelPath,
      subPath: pathname.slice(panel.pathnameBase.length + 1),
      ...target,
    };
  }

  return null;
}

export function paneContentForUrl(rawUrl: string): PaneContent | null {
  const trimmed = rawUrl.trim();

  if (trimmed.length === 0) return null;

  try {
    const { pathname, search, hash } = new URL(
      trimmed,
      "https://omnyo.invalid",
    );

    return paneContentForPathname(pathname + search + hash);
  } catch {
    return null;
  }
}
