import { useLayoutEffect } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

export function useWindowVibrancyAttribute(isFramed: boolean) {
  useLayoutEffect(() => {
    const root = document.documentElement;

    if (isFramed && getOmnyoDesktopInfo()?.windowVibrancy === true)
      root.dataset.windowVibrancy = "sidebar";
    else delete root.dataset.windowVibrancy;

    return () => {
      delete root.dataset.windowVibrancy;
    };
  }, [isFramed]);
}
