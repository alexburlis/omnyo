import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { reducedTransparencyAtom } from "@/lib/reduced-transparency";
import { subscribeAppThemeChange } from "@/lib/themes";
import { readDesktopWindowPalette } from "@/lib/themes/desktop-palette";
import { useThemePreference } from "./useTheme";

export function useDesktopThemeSync(): void {
  const themePreference = useThemePreference();
  const reducedTransparency = useAtomValue(reducedTransparencyAtom);

  useEffect(() => {
    const root = document.documentElement;

    if (reducedTransparency) {
      root.dataset.reducedTransparency = "true";
    } else {
      delete root.dataset.reducedTransparency;
    }
  }, [reducedTransparency]);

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
