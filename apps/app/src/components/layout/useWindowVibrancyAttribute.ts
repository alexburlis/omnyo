import { useAtomValue } from "jotai";
import { useLayoutEffect, useRef } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { reducedTransparencyAtom } from "@/lib/reduced-transparency";

function readOpaqueWindowBackdrop(root: HTMLElement): string | undefined {
  const raw = getComputedStyle(root)
    .getPropertyValue("--window-backdrop")
    .trim();

  if (/^#[0-9a-f]{6}$/iu.test(raw)) return raw;

  if (typeof document === "undefined" || !document.body) return undefined;

  const probe = document.createElement("span");
  probe.hidden = true;
  probe.style.setProperty("color", "var(--window-backdrop)", "important");
  document.body.appendChild(probe);

  try {
    const computed = getComputedStyle(probe).color;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });

    if (!context) return undefined;

    context.fillStyle = computed;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;

    if (a === 0) return undefined;

    return (
      "#" +
      [r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")
    );
  } catch {
    return undefined;
  } finally {
    probe.remove();
  }
}

export function useWindowVibrancyAttribute(isFramed: boolean) {
  const reducedTransparency = useAtomValue(reducedTransparencyAtom);

  const lastVibrancyRef = useRef<{
    enabled: boolean;
    backgroundColor: string | undefined;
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
          ? undefined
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
          desktopApi.setWindowVibrancy(
            backgroundColor
              ? { enabled: shouldUseVibrancy, backgroundColor }
              : { enabled: shouldUseVibrancy },
          );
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
