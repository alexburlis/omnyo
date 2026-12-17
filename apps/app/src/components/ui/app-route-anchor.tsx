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
import {
  useLocation,
  useNavigate,
  type NavigateOptions,
} from "react-router-dom";
import { hasThreadOpenDisplay } from "@/hooks/cache-owners/thread-open-cache-owner";
import { prefetchThreadOpen } from "@/hooks/queries/thread-queries";
import { useStore } from "jotai";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { isRoutePath, resolveRouteHref } from "@/lib/route-paths";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import {
  openPaneContentInSplit,
  openPaneContentInTab,
} from "@/lib/split-layout/openPaneContentInSplit";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { usePublishPluginDetailOpener } from "@/components/plugin/plugin-detail-opener";
import { useChatOpenHaptic } from "@/lib/visible-chat-haptics";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { ThreadDetailPromptArea } from "@/views/thread-detail/LazyThreadDetailPromptArea";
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

export type OpenIntent = "here" | "tab" | "beside";

export function classifyOpenIntent(
  modifiers: RouteClickModifiers,
): OpenIntent | null {
  if (modifiers.button !== 0 || modifiers.shiftKey) return null;

  const opensSplit = modifiers.metaKey || modifiers.ctrlKey;

  if (modifiers.altKey) return opensSplit ? null : "tab";

  return opensSplit ? "beside" : "here";
}

function routeAnchorClickAction({
  event,
}: RouteAnchorClickActionArgs): OpenIntent | null {
  if (event.defaultPrevented) {
    return null;
  }

  const target = event.currentTarget.getAttribute("target");

  if (target !== null && target !== "" && target !== "_self") {
    return null;
  }

  return classifyOpenIntent(event);
}

export function RouteNavigationProvider({
  children,
}: RouteNavigationProviderProps) {
  const navigate = useNavigate();
  const fromHome = useLocation().pathname === "/";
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
      foregroundNavigationReleaseRef.current = null;

      /**
       * INVARIANT: only cold chat opens use the transition below, which keeps the
       * old chat on screen while the new one loads. A running chat's stream of
       * urgent updates starves a transition indefinitely, so spaces and panels,
       * which have nothing to wait for, navigate in the tap commit.
       */
      if (target?.kind !== "thread") {
        updateOptimisticPathname(null);
        navigateImmediately(path, options);

        return;
      }

      const kept = isThreadViewKept(target.threadId);

      const ready =
        kept ||
        (queryClient !== undefined &&
          hasThreadOpenDisplay(queryClient, target.projectId, target.threadId));

      if (!ready && queryClient !== undefined) {
        void prefetchThreadOpen(queryClient, target.threadId);
      }

      if (
        !kept &&
        !isPendingChatId(target.threadId) &&
        !ThreadDetailPromptArea.isLoaded()
      )
        void ThreadDetailPromptArea.preload();

      if (ready || isCompact || fromHome) {
        const release = beginForegroundThreadOpen(nextPathname);

        const finish = () => {
          document.removeEventListener("visibilitychange", finish);

          if (foregroundNavigationReleaseRef.current === finish)
            foregroundNavigationReleaseRef.current = null;
          release();
        };

        foregroundNavigationReleaseRef.current = finish;
        updateOptimisticPathname(null);
        navigateImmediately(path, options);

        if (document.visibilityState === "hidden") finish();
        else if (typeof window.requestAnimationFrame === "function") {
          document.addEventListener("visibilitychange", finish, { once: true });
          window.requestAnimationFrame(finish);
        } else setTimeout(finish, 0);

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
      fromHome,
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
      const content = paneContentForPathname(stripRoutePathSuffix(path));

      if (content === null) return false;

      if (content.kind === "thread") playChatOpenHaptic(content.threadId);

      return openPaneContentInTab({
        store,
        navigate: navigateRoute,
        content,
        route: path,
        enabled: true,
      });
    },
    [isCompact, navigateRoute, playChatOpenHaptic, store],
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

      const intent = classifyOpenIntent(event);

      if (intent === null) return;
      const origin = currentOrigin();

      if (origin === null) return;

      const route = resolveRouteHref({
        currentOrigin: origin,
        href: anchor.getAttribute("href") ?? "",
      });

      if (route === null) return;

      if (intent === "tab") {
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
        intent === "beside" || content?.kind === "plugin-detail";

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

      const intent = routeAnchorClickAction({ event });

      if (intent === "beside") {
        if (navigation.openInSplit(route.path)) event.preventDefault();

        return;
      }

      if (intent === "tab") {
        if (navigation.openInTab(route.path)) event.preventDefault();

        return;
      }

      if (intent === "here") {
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
