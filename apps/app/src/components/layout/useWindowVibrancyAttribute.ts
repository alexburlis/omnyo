import { useAtomValue } from "jotai";
import { useLayoutEffect, useRef } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { reducedTransparencyAtom } from "@/lib/reduced-transparency";

function readOpaqueWindowBackdrop(root: HTMLElement): string {
  const isDark = root.classList.contains("dark");
  const isOnyx = isDark && !root.hasAttribute("data-app-palette");

  if (isOnyx) return "#080809";

  const value = getComputedStyle(root)
    .getPropertyValue("--window-backdrop")
    .trim();

  if (/^#[0-9a-f]{6}$/iu.test(value)) return value;

  return isDark ? "#0e0e10" : "#ffffff";
}

export function useWindowVibrancyAttribute(isFramed: boolean) {
  const reducedTransparency = useAtomValue(reducedTransparencyAtom);

  const lastVibrancyRef = useRef<{
    enabled: boolean;
    backgroundColor: string;
  } | null>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const desktopApi = getOmnyoDesktopInfo();
    const vibrancySupported = isFramed && desktopApi?.windowVibrancy === true;

    const sync = () => {
      const isOnyxDark =
        root.classList.contains("dark") &&
        !root.hasAttribute("data-app-palette");

      const shouldUseVibrancy =
        vibrancySupported && !reducedTransparency && !isOnyxDark;

      if (shouldUseVibrancy) {
        root.dataset.windowVibrancy = "sidebar";
      } else {
        delete root.dataset.windowVibrancy;
      }

      if (desktopApi?.setWindowVibrancy && desktopApi.windowVibrancy === true) {
        const backgroundColor = shouldUseVibrancy
          ? "#00000000"
          : readOpaqueWindowBackdrop(root);

        const previous = lastVibrancyRef.current;

        if (
          !previous ||
          previous.enabled !== shouldUseVibrancy ||
          previous.backgroundColor !== backgroundColor
        ) {
          lastVibrancyRef.current = {
            enabled: shouldUseVibrancy,
            backgroundColor,
          };
          desktopApi.setWindowVibrancy({
            enabled: shouldUseVibrancy,
            backgroundColor,
          });
        }
      }
    };

    sync();

    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: [
        "class",
        "data-app-palette",
        "data-reduced-transparency",
      ],
    });

    return () => {
      observer.disconnect();
      delete root.dataset.windowVibrancy;
    };
  }, [isFramed, reducedTransparency]);
}
