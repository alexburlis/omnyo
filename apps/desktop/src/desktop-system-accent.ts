import { systemPreferences } from "electron";
import type { OmnyoDesktopWindowState } from "@omnyo/desktop-contract";

export function readSystemAccent(): OmnyoDesktopWindowState["systemAccent"] {
  if (
    process.platform !== "darwin" ||
    systemPreferences.getUserDefault("AppleAccentColor", "string") === ""
  )
    return null;

  return {
    accent: `#${systemPreferences.getAccentColor().slice(0, 6).toLowerCase()}`,
    selection: systemPreferences
      .getColor("selected-content-background")
      .toLowerCase(),
  };
}
