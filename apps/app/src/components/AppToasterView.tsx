import { useEffect, type CSSProperties } from "react";
import { toast, Toaster, type ToasterProps } from "sonner";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { usePreferredTheme } from "@/hooks/useTheme";
import { attachSonnerToast } from "./ui/app-toast-runtime";
import { APP_OVERLAY_LAYER } from "./ui/app-overlay-layers";
import { DesktopToastOverlayBridge } from "./DesktopToastOverlayBridge";

const SAFE_AREA_TOP =
  "var(--omnyo-safe-area-top, env(safe-area-inset-top, 0px))";

const DESKTOP_TOAST_OFFSET: NonNullable<ToasterProps["offset"]> = {
  top: `max(calc(${SAFE_AREA_TOP} + var(--omnyo-app-chrome-row-height) + 16px), var(--omnyo-chat-notice-bottom, 0px))`,
  left: "calc(env(safe-area-inset-left) + 16px)",
  right: "calc(env(safe-area-inset-right) + 16px)",
};

const MOBILE_TOAST_OFFSET: NonNullable<ToasterProps["offset"]> = {
  top: `max(calc(${SAFE_AREA_TOP} + 8px), var(--omnyo-chat-notice-bottom, 0px))`,
  left: "calc(env(safe-area-inset-left) + 12px)",
  right: "calc(env(safe-area-inset-right) + 12px)",
};

const TOAST_SWIPE_DIRECTIONS: NonNullable<ToasterProps["swipeDirections"]> = [
  "top",
  "left",
  "right",
];

const TOASTER_STYLE: CSSProperties & Record<"--width", string> = {
  zIndex: APP_OVERLAY_LAYER.toast,
  "--width": "320px",
};

export function AppToasterView() {
  const theme = usePreferredTheme();
  const isCompactViewport = useIsCompactViewport();
  useEffect(() => {
    attachSonnerToast(toast);
  }, []);

  return (
    <>
      <Toaster
        dir="ltr"
        theme={theme}
        style={TOASTER_STYLE}
        position={isCompactViewport ? "top-center" : "top-right"}
        expand
        visibleToasts={isCompactViewport ? 2 : 3}
        gap={8}
        offset={isCompactViewport ? MOBILE_TOAST_OFFSET : DESKTOP_TOAST_OFFSET}
        mobileOffset={MOBILE_TOAST_OFFSET}
        swipeDirections={TOAST_SWIPE_DIRECTIONS}
      />
      <DesktopToastOverlayBridge />
    </>
  );
}
