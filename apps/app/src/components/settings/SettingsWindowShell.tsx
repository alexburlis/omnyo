import { Suspense, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SettingsSidebarContent } from "./SettingsSidebar";
import { SettingsRoute } from "@/views/settings-view-split";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { useSettingsNavState } from "./settings-nav";
import { PageRefreshActivityProvider } from "@/lib/page-refresh-activity";
import { PageUpdatingBar } from "@/components/ui/page-updating-indicator";

const LAST_PANE = "omnyo.settings.lastPane";

/**
 * Legacy separate Settings window. Current builds open Settings in the app
 * window; desktop 1.0.340 and earlier still open this from the native menu bar.
 */
export function SettingsWindowShell() {
  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <SettingsWindowContent />
    </CompactViewportOverrideProvider>
  );
}

function SettingsWindowContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const initial = useRef(true);
  const lastSettingsPath = useRef("/settings");
  const navigation = useSettingsNavState();

  const inSettings =
    location.pathname === "/settings" ||
    location.pathname.startsWith("/settings/");

  useEffect(() => {
    if (!inSettings) {
      getOmnyoDesktopInfo()?.openApplicationRoute?.(
        `${location.pathname}${location.search}${location.hash}`,
      );
      void navigate(lastSettingsPath.current, { replace: true });

      return;
    }

    if (initial.current) {
      initial.current = false;
      const saved = localStorage.getItem(LAST_PANE);

      if (saved && saved.startsWith("/settings/") && !saved.startsWith("//")) {
        lastSettingsPath.current = saved;
        void navigate(saved, { replace: true });

        return;
      }
    }

    const search = new URLSearchParams(location.search);
    search.delete("window");
    const path = `${location.pathname}${search.size ? `?${search}` : ""}${location.hash}`;
    lastSettingsPath.current = path;
    localStorage.setItem(LAST_PANE, path);
  }, [inSettings, location, navigate]);
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== LAST_PANE || typeof event.newValue !== "string") {
        return;
      }

      const nextPath = event.newValue;

      if (
        (nextPath === "/settings" || nextPath.startsWith("/settings/")) &&
        !nextPath.startsWith("//")
      ) {
        void navigate(nextPath, { replace: true });
      }
    };

    window.addEventListener("storage", handleStorage);

    return () => window.removeEventListener("storage", handleStorage);
  }, [navigate]);
  useEffect(() => {
    const pane = navigation.sections.find(
      (section) => section.id === navigation.activeSection,
    )?.label;

    document.title = pane ? `${pane} — Settings` : "Settings";
  }, [navigation.activeSection, navigation.sections]);

  return (
    <SidebarProvider
      className="flex h-dvh min-h-0 bg-background text-foreground"
      data-testid="settings-window-shell"
    >
      <aside
        className="flex w-48 shrink-0 border-r border-border"
        aria-label="Settings panes"
      >
        <SettingsSidebarContent
          navigation={navigation}
          isResizing={false}
          onResizeMouseDown={() => {}}
        />
      </aside>
      <PageRefreshActivityProvider>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <PageUpdatingBar className="top-0 bottom-auto" />
          <main className="min-h-0 min-w-0 flex-1 overflow-auto">
            <Suspense fallback={null}>
              {inSettings ? <SettingsRoute /> : null}
            </Suspense>
          </main>
        </div>
      </PageRefreshActivityProvider>
    </SidebarProvider>
  );
}
