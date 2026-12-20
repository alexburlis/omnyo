import { useEffect, useRef } from "react";
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  matchPath,
  NavigationType,
  useLocation,
  useNavigationType,
} from "react-router-dom";
import { z } from "zod";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useRouteState } from "@/hooks/useRouteState";
import {
  createJsonLocalStorage,
  createTabScopedStorage,
} from "@/lib/browser-storage";
import { getRestoredHistorySnapshotLocationKey } from "@/lib/app-route-history";
import {
  isSettingsRedirectPath,
  PLUGIN_PANEL_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
} from "@/lib/route-paths";
import { paneContentRoute, type PaneContent } from "@/lib/split-layout";

const SIDEBAR_SCOPE_STORAGE_KEY = "omnyo.sidebar.scope";

const SIDEBAR_PROJECT_ROUTES_STORAGE_KEY = "omnyo.sidebar.projectRoutes";

const sidebarScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("inbox") }).strict(),
  z
    .object({ kind: z.literal("project"), projectId: z.string().min(1) })
    .strict(),
]);

export type SidebarScope = z.infer<typeof sidebarScopeSchema>;

export const INBOX_SIDEBAR_SCOPE: SidebarScope = { kind: "inbox" };

function parseSidebarScope(
  storedValue: string | null,
  initialValue: SidebarScope,
): SidebarScope {
  if (storedValue === null) return initialValue;

  try {
    return (
      sidebarScopeSchema.safeParse(JSON.parse(storedValue)).data ?? initialValue
    );
  } catch {
    return initialValue;
  }
}

function isSameSidebarScope(left: SidebarScope, right: SidebarScope): boolean {
  if (left.kind === "inbox" || right.kind === "inbox") {
    return left.kind === right.kind;
  }

  return left.projectId === right.projectId;
}

const storedSidebarScopeAtom = atomWithStorage<SidebarScope>(
  SIDEBAR_SCOPE_STORAGE_KEY,
  INBOX_SIDEBAR_SCOPE,
  createTabScopedStorage<SidebarScope>(
    { parse: parseSidebarScope, serialize: JSON.stringify },
    { persistInitialValue: true },
  ),
  { getOnInit: true },
);

export const sidebarScopeAtom = atom(
  (get) => get(storedSidebarScopeAtom),
  (get, set, next: SidebarScope) => {
    if (isSameSidebarScope(get(storedSidebarScopeAtom), next)) return;
    set(storedSidebarScopeAtom, next);
  },
);

function catalogHasProject(
  catalog: SidebarBootstrapResponse,
  projectId: string,
): boolean {
  return (
    catalog.personalProject.id === projectId ||
    catalog.projects.some((project) => project.id === projectId)
  );
}

type CatalogThread =
  SidebarBootstrapResponse["projects"][number]["threads"][number];

function catalogThread(
  catalog: SidebarBootstrapResponse,
  threadId: string,
): CatalogThread | undefined {
  for (const project of [...catalog.projects, catalog.personalProject]) {
    const thread = project.threads.find(
      (candidate) => candidate.id === threadId,
    );

    if (thread !== undefined) return thread;
  }

  return undefined;
}

function useLoadedSidebarCatalog(): SidebarBootstrapResponse | undefined {
  const { data, isPlaceholderData } = useSidebarNavigation();

  return isPlaceholderData ? undefined : data;
}

function resolveSidebarScope(
  stored: SidebarScope,
  catalog: SidebarBootstrapResponse | undefined,
): SidebarScope {
  if (stored.kind === "inbox" || catalog === undefined) return stored;

  return catalogHasProject(catalog, stored.projectId)
    ? stored
    : INBOX_SIDEBAR_SCOPE;
}

export function useSidebarScope(): SidebarScope {
  const stored = useAtomValue(sidebarScopeAtom);
  const catalog = useLoadedSidebarCatalog();

  return resolveSidebarScope(stored, catalog);
}

export function useSetSidebarScope(): (scope: SidebarScope) => void {
  return useSetAtom(sidebarScopeAtom);
}

export interface LocationProject {
  key: string;
  projectId: string;
}

const CHAT_LOCATION_KEY_PREFIX = "thread:";

function isChatLocationKey(key: string | undefined): boolean {
  return key?.startsWith(CHAT_LOCATION_KEY_PREFIX) === true;
}

const PROJECT_ROUTE_PATH = "/projects/:projectId/*";

function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function pluginPageProject(
  pathname: string,
  catalog: SidebarBootstrapResponse,
): LocationProject | null {
  const match = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);

  if (match === null) return null;

  const [firstSegment = ""] = pathname
    .slice(match.pathnameBase.length)
    .split("/")
    .filter((segment) => segment.length > 0);

  const projectId = decodePathSegment(firstSegment);

  if (projectId === null || !catalogHasProject(catalog, projectId)) {
    return null;
  }

  const { pluginId, panelPath } = match.params;

  return { key: `panel:${pluginId}/${panelPath}/${projectId}`, projectId };
}

export function resolveLocationProject({
  pathname,
  route,
  catalog,
}: {
  pathname: string;
  route: { threadId: string | undefined; projectId: string | undefined };
  catalog: SidebarBootstrapResponse | undefined;
}): LocationProject | null {
  if (catalog === undefined) return null;

  if (route.threadId !== undefined) {
    const projectId =
      catalogThread(catalog, route.threadId)?.projectId ?? route.projectId;

    return projectId !== undefined && catalogHasProject(catalog, projectId)
      ? { key: `${CHAT_LOCATION_KEY_PREFIX}${route.threadId}`, projectId }
      : null;
  }

  if (matchPath(PROJECT_ROUTE_PATH, pathname) !== null) {
    if (isSettingsRedirectPath(pathname)) return null;
    const { projectId } = route;

    return projectId !== undefined && catalogHasProject(catalog, projectId)
      ? { key: `project:${projectId}`, projectId }
      : null;
  }

  return pluginPageProject(pathname, catalog);
}

export function useLocationProject(): LocationProject | null {
  const { pathname } = useLocation();
  const { threadId, projectId } = useRouteState();
  const catalog = useLoadedSidebarCatalog();

  return resolveLocationProject({
    pathname,
    route: { threadId, projectId },
    catalog,
  });
}

export const SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE = {
  keepsSidebarScope: true,
} as const;

const sidebarScopeKeepingNavigationStateSchema = z.object({
  keepsSidebarScope: z.literal(true),
});

export function useSidebarScopeFollowsLocation(): void {
  const location = useLocationProject();
  const { state: navigationState, key: routerLocationKey } = useLocation();
  const navigationType = useNavigationType();

  const keepsScope =
    navigationType === NavigationType.Pop
      ? getRestoredHistorySnapshotLocationKey() === routerLocationKey
      : sidebarScopeKeepingNavigationStateSchema.safeParse(navigationState)
          .success;

  const store = useStore();
  const stored = useAtomValue(sidebarScopeAtom);
  const catalog = useLoadedSidebarCatalog();
  const lastKeyRef = useRef<string | undefined>(undefined);
  const locationKey = location?.key;
  const locationProjectId = location?.projectId;

  useEffect(() => {
    if (locationKey === undefined || locationProjectId === undefined) {
      // INVARIANT: a return to a chat from a page with no project syncs again.
      if (isChatLocationKey(lastKeyRef.current)) lastKeyRef.current = undefined;

      return;
    }

    if (locationKey === lastKeyRef.current) return;

    lastKeyRef.current = locationKey;

    if (keepsScope) return;

    const scope = resolveSidebarScope(store.get(sidebarScopeAtom), catalog);

    if (scope.kind === "inbox" || scope.projectId === locationProjectId) {
      return;
    }

    store.set(sidebarScopeAtom, {
      kind: "project",
      projectId: locationProjectId,
    });
  }, [catalog, keepsScope, locationKey, locationProjectId, store, stored]);
}

export type SidebarSpace =
  | "agents"
  | "inbox"
  | "bots"
  | "team"
  | "work"
  | "canvas";

export type SidebarSpaceRoutes = Partial<Record<SidebarSpace, string>>;

const SPACE_BASE_ROUTES = {
  agents: "/",
  inbox: "/plugins/chat-topics/inbox",
  bots: "/plugins/automations/automations",
  team: "/plugins/team-chat/chat",
  work: "/plugins/tasks/tasks",
  canvas: "/plugins/canvas/p",
} as const;

export function sidebarSpaceForPath(path: string): SidebarSpace | null {
  const pathname = path.split(/[?#]/, 1)[0] ?? "";

  for (const space of ["inbox", "bots", "team", "work", "canvas"] as const) {
    const base = SPACE_BASE_ROUTES[space];

    if (pathname === base || pathname.startsWith(`${base}/`)) return space;
  }

  return pathname === "/" ||
    /^\/new-tab(?:\/|$)/u.test(pathname) ||
    routeThreadId(pathname) !== null
    ? "agents"
    : null;
}

export function sidebarSpaceForPaneContent(
  content: PaneContent,
  scope: SidebarScope = INBOX_SIDEBAR_SCOPE,
  composeProjectId?: string,
): SidebarSpace | null {
  if (content.kind === "chat-picker") return "agents";

  if (content.kind === "thread" || content.kind === "new-thread") {
    const projectId =
      content.kind === "thread" ? content.projectId : composeProjectId;

    return scope.kind === "inbox" || projectId === scope.projectId
      ? "agents"
      : null;
  }

  if (content.kind === "plugin-panel") {
    const route = paneContentRoute(content);
    const space = sidebarSpaceForPath(route);

    if (
      space === "canvas" &&
      sidebarSpaceRoute(space, { canvas: route }, scope) !== route
    ) {
      return null;
    }

    return space;
  }

  return null;
}

function parseSpaceRoutes(
  storedValue: string | null,
  initialValue: SidebarSpaceRoutes,
): SidebarSpaceRoutes {
  if (storedValue === null) return initialValue;

  try {
    const parsed: unknown = JSON.parse(storedValue);

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return initialValue;

    const routes: SidebarSpaceRoutes = {};

    for (const [key, path] of Object.entries(parsed)) {
      if (typeof path !== "string") continue;
      const space = sidebarSpaceForPath(path);

      if (space !== null && space === key) routes[space] = path;
    }

    return routes;
  } catch {
    return initialValue;
  }
}

const spaceRoutesAtom = atomWithStorage<SidebarSpaceRoutes>(
  "omnyo.sidebar.spaceRoutes",
  {},
  createTabScopedStorage(
    { parse: parseSpaceRoutes, serialize: (routes) => JSON.stringify(routes) },
    { persistInitialValue: true },
  ),
  { getOnInit: true },
);

const lastSidebarSpaceAtom = atom<SidebarSpace>("agents");

export function sidebarSpaceRoute(
  space: SidebarSpace,
  routes: SidebarSpaceRoutes,
  scope: SidebarScope,
): string {
  const remembered = routes[space] ?? SPACE_BASE_ROUTES[space];

  if (space !== "canvas" || scope.kind !== "project") return remembered;
  const base = `${SPACE_BASE_ROUTES.canvas}/${encodeURIComponent(scope.projectId)}`;
  const pathname = remembered.split(/[?#]/, 1)[0] ?? "";

  return pathname === base || pathname.startsWith(`${base}/`)
    ? remembered
    : base;
}

export function useSidebarSpaceRoutes() {
  const location = useLocation();
  const [routes, setRoutes] = useAtom(spaceRoutesAtom);
  const setLast = useSetAtom(lastSidebarSpaceAtom);
  const space = sidebarSpaceForPath(location.pathname);
  const path = `${location.pathname}${location.search}${location.hash}`;
  useEffect(() => {
    if (space === null) return;
    setLast(space);
    setRoutes((current) =>
      current[space] === path ? current : { ...current, [space]: path },
    );
  }, [path, setLast, setRoutes, space]);

  return routes;
}

export type SidebarProjectRoutes = Readonly<Record<string, string>>;

function routeThreadId(path: string): string | null {
  const pathname = path.split(/[?#]/, 1)[0] ?? "";

  return (
    matchPath(`${THREAD_DETAIL_ROUTE_PATH}/*`, pathname)?.params.threadId ??
    matchPath(`${PROJECTLESS_THREAD_DETAIL_ROUTE_PATH}/*`, pathname)?.params
      .threadId ??
    null
  );
}

function isProjectRoutes(value: unknown): value is SidebarProjectRoutes {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;

  return Object.values(value).every(
    (path) => typeof path === "string" && routeThreadId(path) !== null,
  );
}

const projectRoutesAtom = atomWithStorage<SidebarProjectRoutes>(
  SIDEBAR_PROJECT_ROUTES_STORAGE_KEY,
  {},
  createJsonLocalStorage(isProjectRoutes),
  { getOnInit: true },
);

/**
 * The chat a project opens to: the last chat opened in it, while that chat
 * still belongs to the project and is not archived. `null` means the project
 * opens to its new-chat composer.
 */
export function projectHomeRoute(
  projectId: string,
  routes: SidebarProjectRoutes,
  catalog: SidebarBootstrapResponse | undefined,
): string | null {
  const remembered = routes[projectId];

  if (remembered === undefined || catalog === undefined) return null;

  const threadId = routeThreadId(remembered);

  const thread =
    threadId === null ? undefined : catalogThread(catalog, threadId);

  return thread?.projectId === projectId && thread.archivedAt === null
    ? remembered
    : null;
}

/** Remembers each project's last open chat and resolves where a project opens. */
export function useSidebarProjectRoutes(): (
  projectId: string,
) => string | null {
  const location = useLocation();
  const locationProject = useLocationProject();
  const catalog = useLoadedSidebarCatalog();
  const [routes, setRoutes] = useAtom(projectRoutesAtom);
  const path = `${location.pathname}${location.search}${location.hash}`;

  const chatProjectId = isChatLocationKey(locationProject?.key)
    ? locationProject?.projectId
    : undefined;

  useEffect(() => {
    if (chatProjectId === undefined) return;
    setRoutes((current) =>
      current[chatProjectId] === path
        ? current
        : { ...current, [chatProjectId]: path },
    );
  }, [chatProjectId, path, setRoutes]);

  return (projectId) => projectHomeRoute(projectId, routes, catalog);
}

export function useSidebarContentPathname(): string {
  const { pathname } = useLocation();
  const lastSpace = useAtomValue(lastSidebarSpaceAtom);
  const routes = useAtomValue(spaceRoutesAtom);

  return pathname === "/needs-you"
    ? (routes[lastSpace] ?? SPACE_BASE_ROUTES[lastSpace]).split(/[?#]/, 1)[0]!
    : pathname;
}

export function useSidebarScopedProject() {
  const scope = useSidebarScope();
  const catalog = useLoadedSidebarCatalog();

  return scope.kind === "inbox"
    ? null
    : ([
        ...(catalog?.projects ?? []),
        ...(catalog ? [catalog.personalProject] : []),
      ].find((project) => project.id === scope.projectId) ?? null);
}

export function scopedWindowTitle(
  title: string,
  projectName: string | null,
): string {
  return projectName &&
    title !== projectName &&
    !title.startsWith(`${projectName} · `)
    ? `${projectName} · ${title}`
    : title;
}
