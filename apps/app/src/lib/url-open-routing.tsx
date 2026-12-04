import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  getOmnyoDesktopInfo,
  isDesktopBrowserAvailable,
} from "@/lib/omnyo-desktop";
import { shellOpenExternal } from "@/lib/native-shell";
import {
  openUrlByPreference,
  useOpenLinksInAppBrowserPreference,
} from "@/lib/in-app-browser-link-preference";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";

export type OpenInAppBrowserUrl = (url: string) => void;

interface RegisteredInAppBrowserOpener {
  paneId: string | null;
  isFocused: boolean;
  open: OpenInAppBrowserUrl;
}

const registeredInAppBrowserOpeners = new Map<
  symbol,
  RegisteredInAppBrowserOpener
>();

export function resolveInAppBrowserOpenerForElement(
  element: Element | null,
): OpenInAppBrowserUrl | null {
  const entries = [...registeredInAppBrowserOpeners.values()];

  if (entries.length === 0) {
    return null;
  }

  const paneId =
    element
      ?.closest("[data-split-pane-id]")
      ?.getAttribute("data-split-pane-id") ?? null;

  if (paneId !== null) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];

      if (entry && entry.paneId === paneId) {
        return entry.open;
      }
    }
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];

    if (entry?.isFocused) {
      return entry.open;
    }
  }

  return entries.at(-1)?.open ?? null;
}

export function useInAppBrowserOpener(): OpenInAppBrowserUrl | null {
  return useContext(InAppBrowserUrlOpenContext);
}

interface UrlOpenRoutingProviderProps {
  children: ReactNode;
  openInAppBrowser: OpenInAppBrowserUrl | null;
}

type UrlAnchorClickHandler = (
  event: ReactMouseEvent<HTMLAnchorElement>,
) => void;

const InAppBrowserUrlOpenContext = createContext<OpenInAppBrowserUrl | null>(
  null,
);

export function openUrlInExternalBrowser(url: string): void {
  const desktopInfo = getOmnyoDesktopInfo();

  if (desktopInfo !== null) {
    desktopInfo.openExternalUrl(url);

    return;
  }

  if (shellOpenExternal(url)) return;

  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function UrlOpenRoutingProvider({
  children,
  openInAppBrowser,
}: UrlOpenRoutingProviderProps) {
  const pane = useOptionalPaneContext();
  const paneId = pane?.paneId ?? null;
  const isFocused = pane?.isFocused ?? true;

  useEffect(() => {
    if (openInAppBrowser === null) {
      return;
    }

    const registrationKey = Symbol("in-app-browser-opener");
    registeredInAppBrowserOpeners.set(registrationKey, {
      paneId,
      isFocused,
      open: openInAppBrowser,
    });

    return () => {
      registeredInAppBrowserOpeners.delete(registrationKey);
    };
  }, [isFocused, openInAppBrowser, paneId]);

  return (
    <InAppBrowserUrlOpenContext.Provider value={openInAppBrowser}>
      <AppNavigationUrlHost>{children}</AppNavigationUrlHost>
    </InAppBrowserUrlOpenContext.Provider>
  );
}

export function AppNavigationUrlHost({ children }: { children: ReactNode }) {
  const openUrl = useOpenUrlByPreference();

  const capabilities = useMemo(
    () => ({ openUrl: ({ url }: { url: string }) => openUrl(url) }),
    [openUrl],
  );

  return (
    <AppNavigationHostProvider capabilities={capabilities}>
      {children}
    </AppNavigationHostProvider>
  );
}

function useOpenUrlByPreference(): (url: string) => boolean {
  const openInAppBrowser = useContext(InAppBrowserUrlOpenContext);
  const [openLinksInAppBrowser] = useOpenLinksInAppBrowserPreference();

  const desktopBrowserAvailable =
    openInAppBrowser !== null && isDesktopBrowserAvailable();

  return useCallback(
    (url: string) =>
      openUrlByPreference({
        desktopBrowserAvailable,
        openExternalBrowser: openUrlInExternalBrowser,
        openInAppBrowser: openInAppBrowser ?? openUrlInExternalBrowser,
        openLinksInAppBrowser,
        url,
      }),
    [desktopBrowserAvailable, openInAppBrowser, openLinksInAppBrowser],
  );
}

export function useUrlAnchorClickHandler(
  url: string | undefined,
): UrlAnchorClickHandler {
  const openUrl = useOpenUrlByPreference();

  return useCallback(
    (event) => {
      if (event.defaultPrevented || event.button !== 0 || url === undefined) {
        return;
      }

      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      if (openUrl(url)) {
        event.preventDefault();
      }
    },
    [openUrl, url],
  );
}
