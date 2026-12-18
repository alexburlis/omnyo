import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
  useContext,
} from "react";
import { getThreadRoutePath, resolveRouteHref } from "@/lib/route-paths";
import type {
  experimental_AppNavigate,
  PluginThreadPanelProps,
} from "@omnyo/plugin-sdk";

export type PluginThreadPanelOpenHandler = (
  options: Parameters<experimental_AppNavigate["openThreadPanel"]>[0] & {
    pluginId: string;
  },
) => boolean;

const PluginThreadPanelNavigationContext =
  createContext<PluginThreadPanelOpenHandler | null>(null);

interface PanelLink {
  threadId: string;
  pluginId: string;
  actionId: string;
  navigation: NonNullable<PluginThreadPanelProps["experimental_navigation"]>;
}

const PanelLinkContext = createContext<PanelLink | null>(null);

const ResolvePanelLinkContext = createContext<
  ((threadId: string, href: string) => (() => boolean) | null) | null
>(null);

export function PluginThreadPanelNavigationProvider({
  children,
  openThreadPanel,
  threadId,
  projectId,
}: {
  children: ReactNode;
  openThreadPanel: PluginThreadPanelOpenHandler;
  threadId?: string;
  projectId?: string;
}) {
  const [pending, setPending] = useState<PanelLink | null>(null);

  const resolve = useMemo(() => {
    if (!threadId || !projectId) return null;
    const path = getThreadRoutePath({ threadId, projectId });

    return (sourceThreadId: string, href: string) => {
      if (sourceThreadId !== threadId || !href.includes("#canvas-node-"))
        return null;

      const target = href.startsWith("#")
        ? path + href
        : resolveRouteHref({ currentOrigin: window.location.origin, href })
            ?.path;

      if (!target?.startsWith(path + "#")) return null;
      const fragment = target.slice(path.length);

      if (!/^#canvas-node-[a-z0-9][a-z0-9-]{0,39}$/u.test(fragment))
        return null;

      return () => {
        const panel = { pluginId: "canvas", actionId: "canvas" };

        if (!openThreadPanel(panel)) return false;

        const request: PanelLink = {
          ...panel,
          threadId,
          navigation: {
            fragment,
            complete: () =>
              setPending((current) => (current === request ? null : current)),
          },
        };

        setPending(request);

        return true;
      };
    };
  }, [openThreadPanel, projectId, threadId]);

  return (
    <PluginThreadPanelNavigationContext.Provider value={openThreadPanel}>
      <ResolvePanelLinkContext.Provider value={resolve}>
        <PanelLinkContext.Provider value={pending}>
          {children}
        </PanelLinkContext.Provider>
      </ResolvePanelLinkContext.Provider>
    </PluginThreadPanelNavigationContext.Provider>
  );
}

export function useThreadPanelLink(
  threadId: string | undefined,
  href: string | undefined,
) {
  const resolve = useContext(ResolvePanelLinkContext);

  return threadId && href ? resolve?.(threadId, href) : null;
}

export function useThreadPanelNavigation(
  threadId: string,
  pluginId: string,
  actionId: string,
) {
  const pending = useContext(PanelLinkContext);

  return pending?.threadId === threadId &&
    pending.pluginId === pluginId &&
    pending.actionId === actionId
    ? pending.navigation
    : undefined;
}

export function usePluginThreadPanelOpenHandler(): PluginThreadPanelOpenHandler | null {
  return useContext(PluginThreadPanelNavigationContext);
}

const focusedOpeners = new Map<symbol, PluginThreadPanelOpenHandler>();

export function usePublishThreadPanelOpener(
  openThreadPanel: PluginThreadPanelOpenHandler,
  isActive: boolean,
): void {
  const handlerRef = useRef(openThreadPanel);
  useLayoutEffect(() => {
    handlerRef.current = openThreadPanel;
  }, [openThreadPanel]);
  const tokenRef = useRef<symbol | null>(null);
  tokenRef.current ??= Symbol("thread-panel-opener");
  useEffect(() => {
    const token = tokenRef.current;

    if (token === null || !isActive) return;
    focusedOpeners.set(token, (options) => handlerRef.current(options));

    return () => {
      focusedOpeners.delete(token);
    };
  }, [isActive]);
}

export function getActiveThreadPanelOpener(): PluginThreadPanelOpenHandler | null {
  let active: PluginThreadPanelOpenHandler | null = null;

  for (const opener of focusedOpeners.values()) active = opener;

  return active;
}

export function resetActiveThreadPanelOpenerForTest(): void {
  focusedOpeners.clear();
}
