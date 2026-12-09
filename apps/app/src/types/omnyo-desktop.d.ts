import type { OmnyoDesktopApi } from "@omnyo/desktop-contract";

declare global {
  interface Window {
    omnyoDesktop?: OmnyoDesktopApi;
    __omnyoPrioritizeSavedRead?: () => Promise<void>;
  }
}

export {};
