import { useEffect, useRef } from "react";
import { useDesktopWindowState } from "@/hooks/useDesktopWindowState";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

export function DesktopWindowReporter() {
  const state = useDesktopWindowState();

  const appliedRef = useRef<{
    isFocused: string | null;
    accent: string | null;
    selection: string | null;
  }>({ isFocused: null, accent: null, selection: null });

  useEffect(() => {
    if (
      getOmnyoDesktopInfo()?.platform !== "macos" ||
      typeof state.isFocused !== "boolean"
    )
      return;
    const root = document.documentElement;
    const nextFocused = String(state.isFocused);

    if (appliedRef.current.isFocused !== nextFocused) {
      root.dataset.windowFocused = nextFocused;
      appliedRef.current.isFocused = nextFocused;
    }

    const nextAccent = state.systemAccent?.accent ?? null;
    const nextSelection = state.systemAccent?.selection ?? null;

    if (
      appliedRef.current.accent !== nextAccent ||
      appliedRef.current.selection !== nextSelection
    ) {
      if (nextAccent !== null && nextSelection !== null) {
        root.dataset.systemAccent = "";
        root.style.setProperty("--system-accent-user", nextAccent);
        root.style.setProperty("--system-selection-user", nextSelection);
      } else {
        delete root.dataset.systemAccent;
        root.style.removeProperty("--system-accent-user");
        root.style.removeProperty("--system-selection-user");
      }

      appliedRef.current.accent = nextAccent;
      appliedRef.current.selection = nextSelection;
    }
  }, [state]);

  useEffect(() => {
    return () => {
      const root = document.documentElement;
      delete root.dataset.windowFocused;
      delete root.dataset.systemAccent;
      root.style.removeProperty("--system-accent-user");
      root.style.removeProperty("--system-selection-user");
      appliedRef.current = { isFocused: null, accent: null, selection: null };
    };
  }, []);

  return null;
}
