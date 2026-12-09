import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ComponentPropsWithoutRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate, type NavigateOptions } from "react-router-dom";
import { hasThreadOpenDisplay } from "@/hooks/cache-owners/thread-open-cache-owner";
import { getThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import { prefetchThreadOpen } from "@/hooks/queries/thread-queries";
import { useStore } from "jotai";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { isRoutePath, resolveRouteHref } from "@/lib/route-paths";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { openPaneContentInSplit } from "@/lib/split-layout/openPaneContentInSplit";
import { setCurrentAppRouteHistoryTabId } from "@/lib/app-route-history";
import {
  pendingWindowTabActivationAtom,
  windowTabsAtom,
} from "@/lib/window-tabs/atoms";
import { findActiveTab } from "@/lib/window-tabs/ops";
import { openWindowTabInStore } from "@/lib/window-tabs/sync";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { usePublishPluginDetailOpener } from "@/components/plugin/plugin-detail-opener";
import { useChatOpenHaptic } from "@/lib/visible-chat-haptics";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { isThreadViewKept } from "@/lib/kept-thread-views";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";

interface RouteNavigationProviderProps {
  children: ReactNode;
}

interface RouteAnchorProps extends Omit<ComponentPropsWithoutRef<"a">, "href"> {
  href: string | undefined;
}

interface RouteAnchorClickActionArgs {
  event: ReactMouseEvent<HTMLAnchorElement>;
}

interface RouteClickModifiers {
  button: number;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

interface RouteNavigateOptions {
  replace?: boolean;
  state?: NavigateOptions["state"];
}

type RouteNavigate = (path: string, options?: RouteNavigateOptions) => void;

interface RouteNavigation {
  navigate: RouteNavigate;
  activate: RouteNavigate;
  navigateImmediately: RouteNavigate;
  openInSplit: (path: string) => boolean;
  openInTab: (path: string) => boolean;
}

const RouteNavigationContext = createContext<RouteNavigation | null>(null);

export function useOptionalRouteNavigation(): RouteNavigation | null {
  return useContext(RouteNavigationContext);
}

const PluginDetailRouteNavigationContext = createContext<
  ((pluginId: string) => boolean) | null
>(null);

const RouteNavigationPendingContext = createContext(false);

const OptimisticPathnameContext = createContext<string | null>(null);

export function useIsRouteNavigationPending(): boolean {
  return useContext(RouteNavigationPendingContext);
}

export function useOptimisticPathname(): string | null {
  return useContext(OptimisticPathnameContext);
}

export function useRouteNavigate(): RouteNavigate {
  return (
    useContext(RouteNavigationContext)?.navigate ?? navigateWithoutProvider
  );
}

export function useActivatedRouteNavigate(): RouteNavigate {
  return (
    useContext(RouteNavigationContext)?.activate ?? navigateWithoutProvider
  );
}

export function useImmediateRouteNavigate(): RouteNavigate {
  return (
    useContext(RouteNavigationContext)?.navigateImmediately ??
    navigateWithoutProvider
  );
}

function navigateWithoutProvider(path: string): void {
  throw new Error(
    `route navigation: no <RouteNavigationProvider> above the caller (navigating to "${path}")`,
  );
}

function currentOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin;
}

type RouteAnchorClickAction = "navigate" | "split" | "tab" | null;

function modifierClickAction(
  modifiers: RouteClickModifiers,
): RouteAnchorClickAction {
  if (modifiers.button !== 0 || modifiers.shiftKey) return null;

  const opensSplit = modifiers.metaKey || modifiers.ctrlKey;

  if (modifiers.altKey) return opensSplit ? null : "tab";

  return opensSplit ? "split" : "navigate";
}

function routeAnchorClickAction({
  event,
}: RouteAnchorClickActionArgs): RouteAnchorClickAction {
  if (event.defaultPrevented) {
    return null;
  }

  const target = event.currentTarget.getAttribute("target");

  if (target !== null && target !== "" && target !== "_self") {
    return null;
  }

  return modifierClickAction(event);
}

export function RouteNavigationProvider({
  children,
}: RouteNavigationProviderProps) {
  const navigate = useNavigate();
  const playChatOpenHaptic = useChatOpenHaptic();
  const store = useStore();
  const queryClient = useContext(QueryClientContext);
  const isCompact = useIsCompactViewport();
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);
  const [isNavigationPending, startNavigationTransition] = useTransition();

  const [optimisticPathname, setOptimisticPathname] = useState<string | null>(
    null,
  );

  const optimisticPathnameRef = useRef<string | null>(null);
  const foregroundNavigationReleaseRef = useRef<(() => void) | null>(null);

  const updateOptimisticPathname = useCallback((next: string | null) => {
    if (optimisticPathnameRef.current === next) return;
    optimisticPathnameRef.current = next;
    setOptimisticPathname(next);
  }, []);

  useEffect(() => {
    if (!isNavigationPending) {
      foregroundNavigationReleaseRef.current?.();
      foregroundNavigationReleaseRef.current = null;
      updateOptimisticPathname(null);
    }
  }, [isNavigationPending, updateOptimisticPathname]);

  useEffect(
    () => () => {
      foregroundNavigationReleaseRef.current?.();
      foregroundNavigationReleaseRef.current = null;
    },
    [],
  );

  const navigateImmediately = useCallback<RouteNavigate>((path, options) => {
    if (options === undefined) {
      navigateRef.current(path);

      return;
    }

    navigateRef.current(path, options);
  }, []);

  const navigateRoute = useCallback<RouteNavigate>(
    (path, options) => {
      const nextPathname = stripRoutePathSuffix(path);
      const target = paneContentForPathname(nextPathname);
      foregroundNavigationReleaseRef.current?.();

      const ready =
        target?.kind === "thread" &&
        (isThreadViewKept(target.threadId) ||
          (queryClient !== undefined &&
            getThreadOpenReadAuthority(target.threadId)?.projectIds.has(
              target.projectId,
            ) === true &&
            hasThreadOpenDisplay(
              queryClient,
              target.projectId,
              target.threadId,
            )));

      if (!ready && target?.kind === "thread" && queryClient !== undefined) {
        void prefetchThreadOpen(queryClient, target.threadId);
      }

      if (ready || (target?.kind === "thread" && isCompact)) {
        const release = beginForegroundThreadOpen(nextPathname);
        foregroundNavigationReleaseRef.current = release;
        updateOptimisticPathname(null);
        navigateImmediately(path, options);

        const releaseAfterPaint = () => {
          if (foregroundNavigationReleaseRef.current === release) {
            foregroundNavigationReleaseRef.current = null;
          }

          release();
        };

        if (
          typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ) {
          window.requestAnimationFrame(releaseAfterPaint);
        } else {
          setTimeout(releaseAfterPaint, 0);
        }

        return;
      }

      foregroundNavigationReleaseRef.current =
        beginForegroundThreadOpen(nextPathname);
      updateOptimisticPathname(nextPathname);
      startNavigationTransition(() => {
        navigateImmediately(path, options);
        updateOptimisticPathname(null);
      });
    },
    [
      isCompact,
      navigateImmediately,
      queryClient,
      startNavigationTransition,
      updateOptimisticPathname,
    ],
  );

  const activateRoute = useCallback<RouteNavigate>(
    (path, options) => {
      const target = paneContentForPathname(stripRoutePathSuffix(path));

      if (target?.kind === "thread") playChatOpenHaptic(target.threadId);

      navigateRoute(path, options);
    },
    [navigateRoute, playChatOpenHaptic],
  );

  const openInSplit = useCallback<RouteNavigation["openInSplit"]>(
    (path) => {
      const content = paneContentForPathname(stripRoutePathSuffix(path));

      if (content === null) return false;

      if (content.kind === "thread") playChatOpenHaptic(content.threadId);

      openPaneContentInSplit({
        store,
        navigate: navigateRoute,
        content,
        route: path,
        enabled: !isCompact,
      });

      return true;
    },
    [isCompact, navigateRoute, playChatOpenHaptic, store],
  );

  const openInTab = useCallback<RouteNavigation["openInTab"]>(
    (path) => {
      if (isCompact) return false;

      const previousState = store.get(windowTabsAtom);

      const previousActiveUrl =
        previousState === null
          ? null
          : (findActiveTab(previousState)?.url ?? null);

      const createdTabId = openWindowTabInStore(store, path, "");

      if (createdTabId === null) return false;

      if (
        path === previousActiveUrl &&
        store.get(pendingWindowTabActivationAtom) === null
      ) {
        store.set(pendingWindowTabActivationAtom, null);
        setCurrentAppRouteHistoryTabId(createdTabId);

        return true;
      }

      const target = paneContentForPathname(stripRoutePathSuffix(path));

      if (target?.kind === "thread") playChatOpenHaptic(target.threadId);

      store.set(pendingWindowTabActivationAtom, createdTabId);
      navigateImmediately(path);

      return true;
    },
    [isCompact, navigateImmediately, playChatOpenHaptic, store],
  );

  useEffect(() => {
    const browserApi = getDesktopBrowserApi();

    if (browserApi === null) {
      return;
    }

    return browserApi.onOpenTab(({ url }) => {
      if (!isRoutePath({ path: url })) {
        return;
      }

      navigateRoute(url);
    });
  }, [navigateRoute]);

  const value = useMemo<RouteNavigation>(
    () => ({
      navigate: navigateRoute,
      activate: activateRoute,
      navigateImmediately,
      openInSplit,
      openInTab,
    }),
    [activateRoute, navigateImmediately, navigateRoute, openInSplit, openInTab],
  );

  return (
    <RouteNavigationContext.Provider value={value}>
      <OptimisticPathnameContext.Provider value={optimisticPathname}>
        <RouteNavigationPendingContext.Provider value={isNavigationPending}>
          {children}
        </RouteNavigationPendingContext.Provider>
      </OptimisticPathnameContext.Provider>
    </RouteNavigationContext.Provider>
  );
}

export function PluginDetailRouteNavigationProvider({
  children,
  onOpenPluginDetail,
}: {
  children: ReactNode;
  onOpenPluginDetail: (pluginId: string) => boolean;
}) {
  const pane = useOptionalPaneContext();
  usePublishPluginDetailOpener(
    ({ pluginId }) => onOpenPluginDetail(pluginId),
    pane?.isFocused ?? true,
  );

  return (
    <PluginDetailRouteNavigationContext.Provider value={onOpenPluginDetail}>
      {children}
    </PluginDetailRouteNavigationContext.Provider>
  );
}

function anchorInScope(root: HTMLElement, anchor: HTMLAnchorElement): boolean {
  if (root.contains(anchor)) return true;
  const pluginId = root.getAttribute("data-omnyo-plugin");
  const overlay = anchor.closest("[data-omnyo-portaled-overlay]");

  return (
    pluginId !== null && overlay?.getAttribute("data-omnyo-plugin") === pluginId
  );
}

export function useRouteAnchorDelegate(): (
  event: ReactMouseEvent<HTMLElement>,
) => void {
  const navigation = useContext(RouteNavigationContext);
  const openPluginDetail = useContext(PluginDetailRouteNavigationContext);

  return useCallback(
    (event) => {
      if (navigation === null || event.defaultPrevented) return;

      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;

      if (anchor === null || !anchorInScope(event.currentTarget, anchor)) {
        return;
      }

      const target = anchor.getAttribute("target");

      if (target !== null && target !== "" && target !== "_self") return;

      const action = modifierClickAction(event);

      if (action === null) return;
      const origin = currentOrigin();

      if (origin === null) return;

      const route = resolveRouteHref({
        currentOrigin: origin,
        href: anchor.getAttribute("href") ?? "",
      });

      if (route === null) return;

      if (action === "tab") {
        if (navigation.openInTab(route.path)) event.preventDefault();

        return;
      }

      const content = paneContentForPathname(stripRoutePathSuffix(route.path));

      if (
        content?.kind === "plugin-detail" &&
        openPluginDetail?.(content.pluginId)
      ) {
        event.preventDefault();

        return;
      }

      const opensBeside =
        action === "split" || content?.kind === "plugin-detail";

      if (opensBeside) {
        if (navigation.openInSplit(route.path)) event.preventDefault();

        return;
      }

      event.preventDefault();
      navigation.activate(route.path);
    },
    [navigation, openPluginDetail],
  );
}

export function RouteAnchor({
  href,
  onClick,
  rel,
  target,
  ...anchorProps
}: RouteAnchorProps) {
  const navigation = useContext(RouteNavigationContext);

  const route = useMemo(() => {
    const origin = currentOrigin();

    return origin === null || href === undefined
      ? null
      : resolveRouteHref({ currentOrigin: origin, href });
  }, [href]);

  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>): void => {
      onClick?.(event);

      if (route === null || navigation === null) {
        return;
      }

      const action = routeAnchorClickAction({ event });

      if (action === "split") {
        if (navigation.openInSplit(route.path)) event.preventDefault();

        return;
      }

      if (action === "tab") {
        if (navigation.openInTab(route.path)) event.preventDefault();

        return;
      }

      if (action === "navigate") {
        event.preventDefault();
        navigation.activate(route.path);
      }
    },
    [navigation, onClick, route],
  );

  return (
    <a
      {...anchorProps}
      href={href}
      rel={route === null ? rel : undefined}
      target={route === null ? target : undefined}
      onClick={handleClick}
    />
  );
}
