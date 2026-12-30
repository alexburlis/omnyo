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

    let frame: number | null = null;
    let lastSerialized: string | null = null;

    const flush = () => {
      frame = null;
      const palette = readDesktopWindowPalette();
      const serialized = JSON.stringify(palette);

      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      send(palette);
    };

    const scheduleSync = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(flush);
    };

    const unsubscribe = subscribeAppThemeChange(scheduleSync);
    const observer = new MutationObserver(scheduleSync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-system-accent"],
    });
    flush();

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      unsubscribe();
      observer.disconnect();
    };
  }, []);
}
