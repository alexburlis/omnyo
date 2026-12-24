import { SPACE } from "./design-tokens.js";

export { SPACE, FLOATING_PLACEMENT, type Space } from "./design-tokens.js";

export const FLOATING_PANEL_CLASS = [
  "z-50 rounded-xl omnyo-glass-popover text-popover-foreground outline-none",
  SPACE.section.inset,
  "max-w-(--radix-popper-available-width) max-h-(--radix-popper-available-height) overflow-auto",
].join(" ");

export const COMPACT_PANEL_CLASS = "overflow-y-auto px-4 pt-2 pb-4";

export const MODAL_OVERLAY_CLASS = "fixed inset-0 z-50 bg-(--material-overlay)";

export const PANEL_CLASS = [
  "fixed z-50 bg-surface-elevated shadow-(--material-shadow-float)",
  SPACE.section.gap,
  SPACE.panel.inset,
].join(" ");

export const CENTERED_PANEL_CLASS = [
  PANEL_CLASS,
  "left-1/2 top-1/2 grid grid-cols-[minmax(0,1fr)] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl forced-colors:border forced-colors:border-border",
].join(" ");

export const PANEL_CLOSE_CLASS =
  "absolute right-3 top-3 inline-flex size-7 pointer-coarse:size-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none";

export const PANEL_HEADER_CLASS =
  "flex flex-col space-y-2 text-center sm:text-left";

export const PANEL_FOOTER_CLASS =
  "flex flex-col-reverse sm:flex-row sm:justify-end";
