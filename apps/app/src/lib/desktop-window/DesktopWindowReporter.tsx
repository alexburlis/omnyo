import { useEffect } from "react";
import { useDesktopWindowState } from "@/hooks/useDesktopWindowState";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

export function DesktopWindowReporter() {
  const state = useDesktopWindowState();
  useEffect(() => {
    if (
      getOmnyoDesktopInfo()?.platform !== "macos" ||
      typeof state.isFocused !== "boolean"
    )
      return;
    const root = document.documentElement;
    root.dataset.windowFocused = String(state.isFocused);

    if (state.systemAccent) {
      root.dataset.systemAccent = "";
      root.style.setProperty("--system-accent-user", state.systemAccent.accent);
      root.style.setProperty(
        "--system-selection-user",
        state.systemAccent.selection,
      );
    } else {
      delete root.dataset.systemAccent;
      root.style.removeProperty("--system-accent-user");
      root.style.removeProperty("--system-selection-user");
    }

    return () => {
      delete root.dataset.windowFocused;
      delete root.dataset.systemAccent;
      root.style.removeProperty("--system-accent-user");
      root.style.removeProperty("--system-selection-user");
    };
  }, [state]);

  return null;
}
