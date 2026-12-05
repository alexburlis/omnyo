import { useMemo, type ContextType, type ReactNode } from "react";
import { omnyoDesktopContextMenuRequestSchema } from "@omnyo/desktop-contract";
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { useOptionalRouteNavigation } from "./app-route-anchor";

export function NativeDesktopContextMenuProvider({
  children,
}: {
  children: ReactNode;
}) {
  const desktop = getOmnyoDesktopInfo();
  const show = desktop?.showContextMenu;
  const routeNavigation = useOptionalRouteNavigation();

  const bridge = useMemo<ContextType<typeof NativeMenuBridgeContext>>(() => {
    if (
      !show ||
      typeof document === "undefined" ||
      document.documentElement.dataset.desktopPlatform !== "macos"
    )
      return null;

    return {
      async show(request) {
        return show(omnyoDesktopContextMenuRequestSchema.parse(request));
      },
      navigate(href: string) {
        const url = new URL(href, window.location.href);

        if (url.origin === window.location.origin) {
          routeNavigation?.activate(url.pathname + url.search + url.hash);
        } else if (["https:", "http:", "mailto:"].includes(url.protocol)) {
          openUrlInExternalBrowser(url.href);
        }
      },
      reportError(error: unknown) {
        if (import.meta.env.DEV) throw error;

        console.error("Native context menu failed", error);
      },
    };
  }, [routeNavigation, show]);

  return (
    <NativeMenuBridgeContext.Provider value={bridge}>
      {children}
    </NativeMenuBridgeContext.Provider>
  );
}
