import { omnyoDesktopToastOverlayStateSchema } from "@omnyo/desktop-contract";

export const OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL =
  "omnyo-desktop:toast-overlay:sync";

export const OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL =
  "omnyo-desktop:toast-overlay:event";

export const OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL =
  "omnyo-desktop:toast-overlay-view:render";

export const OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL =
  "omnyo-desktop:toast-overlay-view:event";

export const toastOverlaySyncRequestSchema =
  omnyoDesktopToastOverlayStateSchema.nullable();
