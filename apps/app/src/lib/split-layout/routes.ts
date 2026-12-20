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
    return getThreadRoutePath(content);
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

  return getPluginPanelRoutePath({
    pluginId: content.pluginId,
    path: content.panelPath,
    subPath: content.subPath,
  });
}

export function paneContentForPathname(pathname: string): PaneContent | null {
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
      subPath: panel.params["*"] ?? "",
    };
  }

  return null;
}

export function paneContentForUrl(rawUrl: string): PaneContent | null {
  const trimmed = rawUrl.trim();

  if (trimmed.length === 0) return null;

  try {
    const pathname = new URL(trimmed, "https://omnyo.invalid").pathname;

    return paneContentForPathname(pathname);
  } catch {
    return null;
  }
}
