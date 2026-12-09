import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { reportNativeAppearance } from "@/hooks/useTheme";
import { NativeShellNavigator } from "./NativeShellNavigator";
import {
  getNativeShell,
  shellReportPath,
  shellReportReady,
} from "./native-shell";

export function NativeShellReporter() {
  const shell = getNativeShell();
  const location = useLocation();
  const path = `${location.pathname}${location.search}`;
  const hasReportedReady = useRef(false);

  useEffect(() => {
    window.dispatchEvent(new Event("omnyo-app-route"));
  }, [location.pathname, location.search, location.hash]);

  useLayoutEffect(() => {
    if (shell === null) return;

    const root = document.documentElement;
    root.dataset.nativePlatform = shell.handshake.platform;

    const applyFontScale = (scale: number) => {
      root.style.setProperty("--omnyo-font-scale", String(scale));
    };

    const supportsFontScale =
      shell.handshake.platform === "ios" && shell.has("font-scale");

    if (supportsFontScale) applyFontScale(shell.fontScale());

    const stop = supportsFontScale
      ? shell.subscribe((event) => {
          if (event.type === "font-scale") applyFontScale(event.scale);
        })
      : undefined;

    return () => {
      stop?.();
      delete root.dataset.nativePlatform;
      root.style.removeProperty("--omnyo-font-scale");
    };
  }, [shell]);

  useEffect(() => {
    if (shell === null || !shell.has("safe-area")) return;
    const style = document.documentElement.style;

    const applyBottomInset = (bottom: number) => {
      style.setProperty("--omnyo-safe-area-bottom", `${bottom}px`);
    };

    applyBottomInset(shell.safeArea().bottom);

    const unsubscribe = shell.subscribe((event) => {
      if (event.type === "safe-area") applyBottomInset(event.safeArea.bottom);
    });

    return () => {
      unsubscribe();
      style.removeProperty("--omnyo-safe-area-bottom");
    };
  }, [shell]);

  useEffect(() => {
    if (shell === null || hasReportedReady.current) return;
    hasReportedReady.current = true;
    shellReportReady(path);
    reportNativeAppearance(true);
  }, [path, shell]);

  useEffect(() => {
    if (shell === null) return;
    shellReportPath(document.title, path);
  }, [path, shell]);

  return <NativeShellNavigator />;
}
