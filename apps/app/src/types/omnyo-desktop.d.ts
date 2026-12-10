import type { OmnyoDesktopApi } from "@omnyo/desktop-contract";

declare global {
  interface Window {
    omnyoDesktop?: OmnyoDesktopApi;
    __omnyoPrioritizeSavedRead?: (work?: "preload") => Promise<void>;
  }
}

export {};
