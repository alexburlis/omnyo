export const NAV_RAIL_WIDTH_CLASS = "w-(--omnyo-nav-rail-width)";

export const NAV_RAIL_COLLAPSED_SIDEBAR_WIDTH =
  "calc(var(--omnyo-nav-rail-width) + env(safe-area-inset-left) + 1px)";

/**
 * Framed window: the rail reaches into the footer row so its last button
 * stays one rail item gap (0.5rem) above the footer's Settings cog.
 */
export const FRAMED_RAIL_BOTTOM_SPACING_CLASS =
  "pb-0 -mb-[calc(var(--omnyo-app-footer-height)_/_2_-_var(--omnyo-sidebar-control-size)_/_2_-_0.5rem)]";
