// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOTION_SPRING } from "@omnyo/shared-ui/motion";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  SIDEBAR_MOBILE_PANEL_SLIDE_PX,
  SidebarProvider,
  SidebarTrigger,
  useCloseMobileSidebar,
} from "@/components/ui/sidebar";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";
import {
  AppLayoutSidebar,
  type AppLayoutSidebarMode,
  type ActivePluginPageSidebar,
} from "./AppLayoutSidebar";

const mountCounts = vi.hoisted(() => ({ appSidebar: 0 }));

vi.mock("@/components/sidebar/AppSidebar", async () => {
  const { Sidebar } = await vi.importActual<
    typeof import("@/components/ui/sidebar")
  >("@/components/ui/sidebar");

  const { useEffect } = await vi.importActual<typeof import("react")>("react");

  const { useSidebarFooterState } = await vi.importActual<
    typeof import("@/components/sidebar/SidebarFooterState")
  >("@/components/sidebar/SidebarFooterState");

  return {
    AppSidebar: ({
      isBodyHidden,
      renderRail,
      alternateBody,
      railFooter,
    }: {
      isBodyHidden: boolean;
      renderRail: (customize: {
        isOpen: boolean;
        onOpenChange: (isOpen: boolean) => void;
      }) => ReactNode;
      alternateBody: ReactNode;
      railFooter: ReactNode;
    }) => {
      const footer = useSidebarFooterState();

      useEffect(() => {
        mountCounts.appSidebar += 1;
      }, []);

      return (
        <Sidebar data-footer-customizing={footer.isCustomizing}>
          {renderRail({ isOpen: false, onOpenChange: () => {} })}
          <div data-testid="app-sidebar-body" hidden={isBodyHidden}>
            App sidebar
          </div>
          {alternateBody}
          {railFooter}
        </Sidebar>
      );
    },
  };
});

vi.mock("@/components/sidebar/AppNavRail", () => ({
  NavRailSettingsButton: ({
    isSettingsActive,
  }: {
    isSettingsActive: boolean;
  }) => (
    <button
      data-testid="settings-footer"
      data-settings-active={isSettingsActive}
    />
  ),
  AppNavRail: ({ isAppMode }: { isAppMode: boolean }) => (
    <div data-testid="app-nav-rail" data-app-mode={isAppMode} />
  ),
}));

vi.mock("@/components/settings/SettingsSidebar", () => ({
  SettingsSidebar: () => (
    <div data-testid="settings-sidebar-body">Settings sidebar</div>
  ),
}));

vi.mock("@/components/tools/ResourceSidebar", () => ({
  ResourceSidebar: ({ workspace }: { workspace: "plugins" }) => (
    <div data-testid={`${workspace}-sidebar-body`}>Plugins sidebar</div>
  ),
}));

vi.mock("@/components/sidebar/sidebarScope", () => ({
  useSidebarScope: () => ({ kind: "inbox" as const }),
}));

vi.mock("@/components/sidebar/SidebarListHeader", () => ({
  SidebarListHeader: ({ app }: { app: string }) => (
    <div data-testid="sidebar-list-header" data-app={app} />
  ),
}));

vi.mock("@/components/plugin/PluginSlotMount", () => ({
  PluginSlotMount: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock(
  "@/lib/thread-actions/thread-action-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/thread-actions/thread-action-registry")
      >();

    return {
      ...actual,
      ThreadActionSurfaceVisibility: ({
        visible,
        children,
      }: {
        visible: boolean;
        children: ReactNode;
      }) => (
        <div data-testid="surface-visibility" data-visible={String(visible)}>
          <actual.ThreadActionSurfaceVisibility visible={visible}>
            {children}
          </actual.ThreadActionSurfaceVisibility>
        </div>
      ),
    };
  },
);

const MOBILE_TOGGLE_SETTLE_MS = MOTION_SPRING.drawer.durationMs;

function settleMobileToggle() {
  act(() => {
    vi.advanceTimersByTime(MOBILE_TOGGLE_SETTLE_MS);
  });
}

function getMobilePanel(): HTMLElement {
  const panel = document.querySelector('[data-sidebar="panel"]');

  if (!(panel instanceof HTMLElement)) {
    throw new Error("Expected the mobile sidebar panel");
  }

  return panel;
}

function getDrawerPanelTranslate(): string {
  return getMobilePanel().style.translate;
}

function getAppSidebarBody(): HTMLElement {
  return screen.getByTestId("app-sidebar-body");
}

function SidebarModeHarness() {
  const [mode, setMode] = useState<AppLayoutSidebarMode>("app");
  const closeMobileSidebar = useCloseMobileSidebar();

  const navigate = (nextMode: AppLayoutSidebarMode) => {
    closeMobileSidebar();
    setMode(nextMode);
  };

  return (
    <>
      <button type="button" onClick={() => navigate("settings")}>
        Navigate to settings
      </button>
      <button type="button" onClick={() => navigate("plugins")}>
        Navigate to plugins
      </button>
      <button type="button" onClick={() => navigate("app")}>
        Navigate back to app
      </button>
      <button type="button" onClick={() => setMode("settings")}>
        Change route without closing
      </button>
      <AppLayoutSidebar
        mode={mode}
        onResizeMouseDown={() => {}}
        isResizing={false}
        settingsToggleRoutePath="/settings"
      />
      <SidebarTrigger />
    </>
  );
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.useRealTimers();
  mountCounts.appSidebar = 0;
});

function getRail(): HTMLElement {
  return screen.getByTestId("app-nav-rail");
}

describe("AppLayoutSidebar", () => {
  it("holds the body of a closing compact drawer until it has settled, keeping one panel, the rail, and the app sidebar mounted", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <SidebarModeHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const rail = getRail();
    expect(panel.dataset.state).toBe("open");
    expect(panel.contains(rail)).toBe(true);
    expect(rail.dataset.appMode).toBe("true");
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(mountCounts.appSidebar).toBe(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to settings" }),
    );

    expect(getMobilePanel()).toBe(panel);
    expect(rail.dataset.appMode).toBe("false");
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(getDrawerPanelTranslate()).toBe(
      `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`,
    );

    settleMobileToggle();

    expect(getMobilePanel()).toBe(panel);
    expect(panel.dataset.state).toBe("closed");
    expect(getRail()).toBe(rail);
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
    expect(getAppSidebarBody().hidden).toBe(true);
    expect(screen.getByTestId("settings-sidebar-body").textContent).toBe(
      "Settings sidebar",
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    expect(getMobilePanel().dataset.state).toBe("open");

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to plugins" }),
    );
    settleMobileToggle();
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(screen.getByTestId("plugins-sidebar-body")).toBeTruthy();
    expect(screen.queryByTestId("skills-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate back to app" }),
    );

    expect(screen.getByTestId("plugins-sidebar-body")).toBeTruthy();
    expect(getAppSidebarBody().hidden).toBe(true);
    expect(getDrawerPanelTranslate()).toBe(
      `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`,
    );

    settleMobileToggle();

    expect(getMobilePanel()).toBe(panel);
    expect(getRail()).toBe(rail);
    expect(screen.queryByTestId("plugins-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(mountCounts.appSidebar).toBe(1);
  });

  it("swaps the body beside the rail immediately when navigation leaves the compact drawer open", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <SidebarModeHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    settleMobileToggle();

    const panel = getMobilePanel();
    const rail = getRail();
    expect(panel.dataset.state).toBe("open");
    expect(getAppSidebarBody().hidden).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Change route without closing" }),
    );

    expect(getMobilePanel()).toBe(panel);
    expect(panel.dataset.state).toBe("open");
    expect(getRail()).toBe(rail);
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
    expect(getAppSidebarBody().hidden).toBe(true);
    expect(screen.getByTestId("settings-sidebar-body")).toBeTruthy();
  });

  it("keeps the rail and the app sidebar mounted while the body swaps on wide viewports", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider>
          <SidebarModeHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const rail = getRail();
    expect(rail.dataset.appMode).toBe("true");
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "false",
    );
    expect(getAppSidebarBody().hidden).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Change route without closing" }),
    );
    expect(getRail()).toBe(rail);
    expect(rail.dataset.appMode).toBe("false");
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
    expect(getAppSidebarBody().hidden).toBe(true);
    expect(screen.getByTestId("settings-sidebar-body")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to plugins" }),
    );
    expect(getRail()).toBe(rail);
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "false",
    );
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(screen.getByTestId("plugins-sidebar-body")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate back to app" }),
    );
    expect(getRail()).toBe(rail);
    expect(screen.queryByTestId("plugins-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(mountCounts.appSidebar).toBe(1);
    expect(document.querySelectorAll('[data-sidebar="panel"]')).toHaveLength(1);
  });

  it("caches up to 4 plugin sidebars via LRU, hides inactive surfaces, and restores scrollTop after eviction", () => {
    window.sessionStorage.clear();

    const mounts = new Map<string, number>();

    function makePanel(id: string): ActivePluginPageSidebar {
      function SidebarBody() {
        useEffect(() => {
          mounts.set(id, (mounts.get(id) ?? 0) + 1);
        }, []);

        return <div data-testid={`plugin-content-${id}`}>Plugin {id}</div>;
      }

      const panel: PluginNavPanelSlot = {
        pluginId: id,
        id,
        title: id,
        icon: "Bot",
        path: id,
        component: () => null,
        generation: 1,
        experimental_sidebar: SidebarBody,
      };

      return { panel, subPath: "" };
    }

    const panels = {
      p1: makePanel("p1"),
      p2: makePanel("p2"),
      p3: makePanel("p3"),
      p4: makePanel("p4"),
      p5: makePanel("p5"),
    };

    function ListMemoryHarness() {
      const [active, setActive] = useState<keyof typeof panels>("p1");

      return (
        <MemoryRouter>
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <SidebarProvider>
              <button type="button" onClick={() => setActive("p1")}>
                Activate p1
              </button>
              <button type="button" onClick={() => setActive("p2")}>
                Activate p2
              </button>
              <button type="button" onClick={() => setActive("p3")}>
                Activate p3
              </button>
              <button type="button" onClick={() => setActive("p4")}>
                Activate p4
              </button>
              <button type="button" onClick={() => setActive("p5")}>
                Activate p5
              </button>
              <AppLayoutSidebar
                mode="app"
                pluginSidebar={panels[active]}
                onResizeMouseDown={() => {}}
                isResizing={false}
                settingsToggleRoutePath="/settings"
              />
            </SidebarProvider>
          </CompactViewportOverrideProvider>
        </MemoryRouter>
      );
    }

    render(<ListMemoryHarness />);

    const p1Container = document.querySelector<HTMLElement>(
      '[data-cached-list-key="inbox:p1/p1"]',
    );

    expect(p1Container).not.toBeNull();

    const p1Scrollable = p1Container?.querySelector<HTMLElement>(
      '[data-sidebar="content"]',
    );

    expect(p1Scrollable).not.toBeNull();

    if (!p1Scrollable) throw new Error("Expected p1 scroll container");

    p1Scrollable.scrollTop = 185;
    fireEvent.scroll(p1Scrollable);

    fireEvent.click(screen.getByRole("button", { name: "Activate p2" }));
    fireEvent.click(screen.getByRole("button", { name: "Activate p3" }));
    fireEvent.click(screen.getByRole("button", { name: "Activate p4" }));

    expect(document.querySelectorAll("[data-cached-list-key]")).toHaveLength(4);
    expect(mounts.get("p1")).toBe(1);
    expect(mounts.get("p4")).toBe(1);

    const inactive = document.querySelector<HTMLElement>(
      '[data-cached-list-key="inbox:p1/p1"]',
    );

    expect(inactive?.style.display).toBe("none");
    expect(
      inactive?.querySelector<HTMLElement>('[data-testid="surface-visibility"]')
        ?.dataset.visible,
    ).toBe("false");

    const active = document.querySelector<HTMLElement>(
      '[data-cached-list-key="inbox:p4/p4"]',
    );

    expect(active?.style.display).not.toBe("none");
    expect(
      active?.querySelector<HTMLElement>('[data-testid="surface-visibility"]')
        ?.dataset.visible,
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Activate p5" }));

    expect(
      document.querySelector('[data-cached-list-key="inbox:p1/p1"]'),
    ).toBeNull();
    expect(document.querySelectorAll("[data-cached-list-key]")).toHaveLength(4);

    const savedMap = JSON.parse(
      window.sessionStorage.getItem("omnyo.listMemory.v1") ?? "{}",
    ) as { "inbox:p1/p1"?: { scrollTop?: number } };

    expect(savedMap["inbox:p1/p1"]?.scrollTop).toBe(185);

    fireEvent.click(screen.getByRole("button", { name: "Activate p1" }));
    expect(mounts.get("p1")).toBe(2);

    const remountedScrollable = document
      .querySelector<HTMLElement>('[data-cached-list-key="inbox:p1/p1"]')
      ?.querySelector<HTMLElement>('[data-sidebar="content"]');

    expect(remountedScrollable?.scrollTop).toBe(185);
  });
});
