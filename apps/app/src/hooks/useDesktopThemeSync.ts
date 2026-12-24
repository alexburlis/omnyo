import { useEffect } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { subscribeAppThemeChange } from "@/lib/themes";
import { readDesktopWindowPalette } from "@/lib/themes/desktop-palette";
import { useThemePreference } from "./useTheme";

export function useDesktopThemeSync(): void {
  const themePreference = useThemePreference();
  useEffect(() => {
    const desktopApi = getOmnyoDesktopInfo();
    desktopApi?.setTheme(themePreference);
  }, [themePreference]);

  useEffect(() => {
    const send = getOmnyoDesktopInfo()?.setWindowPalette;

    if (!send) return;

    const sync = () => send(readDesktopWindowPalette());
    const unsubscribe = subscribeAppThemeChange(sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-system-accent", "data-window-focused"],
    });
    sync();

    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, []);
}
