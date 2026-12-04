import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import type { ProductUsageEvent } from "@omnyo/domain/usage-telemetry";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import { readClientUsageConsent } from "./usage-consent";

export type AppView = Extract<
  ProductUsageEvent,
  { event: "view_opened" }
>["properties"]["view"];

export function classifyAppView(pathname: string): AppView | null {
  if (
    pathname === "/" ||
    pathname === "" ||
    /^\/projects\/[^/]+\/?$/.test(pathname)
  ) {
    return "home";
  }

  if (
    pathname.startsWith("/threads/") ||
    /^\/projects\/[^/]+\/threads\/[^/]+/.test(pathname)
  ) {
    return "thread";
  }

  if (pathname === "/settings" || pathname === "/settings/") {
    return "settings_general";
  }

  if (pathname.startsWith("/settings/appearance")) return "settings_appearance";

  if (pathname.startsWith("/settings/keyboard")) return "settings_keyboard";

  if (pathname.startsWith("/settings/providers")) return "settings_providers";

  if (pathname.startsWith("/settings/machines")) return "settings_machines";

  if (pathname.startsWith("/settings/projects")) return "settings_projects";

  if (pathname.startsWith("/settings/browser")) return "settings_browser";

  if (pathname.startsWith("/settings/updates")) return "settings_updates";

  if (pathname.startsWith("/settings/team")) return "settings_team";

  if (pathname.startsWith("/settings/plugins")) return "settings_plugins";

  if (pathname.startsWith("/settings/")) return "settings_general";

  if (pathname.startsWith("/plugins/team-chat")) return "team_chat";

  if (/^\/plugins\/[^/]+\/.+/.test(pathname)) return "plugin_panel";

  if (
    pathname === "/plugins" ||
    pathname.startsWith("/plugins/") ||
    pathname.startsWith("/extensions/plugins")
  ) {
    return "plugins";
  }

  if (pathname.startsWith("/onboarding")) return "onboarding";

  return null;
}

export function ExtendedAnalyticsViewTracker() {
  const { pathname } = useLocation();
  const lastViewRef = useRef<AppView | null>(null);

  useEffect(() => {
    if (!readClientUsageConsent().active) return;

    const view = classifyAppView(pathname);

    if (view === null || lastViewRef.current === view) return;

    lastViewRef.current = view;
    recordTelemetryEvent({ name: "view_opened", properties: { view } });
  }, [pathname]);

  return null;
}
