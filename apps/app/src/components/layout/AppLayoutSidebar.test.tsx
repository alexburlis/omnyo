// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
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
      isSettingsActive,
    }: {
      isBodyHidden: boolean;
      renderRail: (customize: {
        isOpen: boolean;
        onOpenChange: (isOpen: boolean) => void;
      }) => ReactNode;
      alternateBody: ReactNode;
      isSettingsActive: boolean;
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
          <button
            data-testid="settings-footer"
            data-settings-active={isSettingsActive}
          />
        </Sidebar>
      );
    },
  };
});

vi.mock("@/components/sidebar/AppNavRail", () => ({
  AppNavRail: ({ isAppMode }: { isAppMode: boolean }) => (
    <div data-testid="app-nav-rail" data-app-mode={isAppMode} />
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

function getMobilePanel(): HTMLElement {
  const panel = document.querySelector('[data-sidebar="panel"]');

  if (!(panel instanceof HTMLElement)) {
    throw new Error("Expected the mobile sidebar panel");
  }

  return panel;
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
        settingsToggleRoutePath={mode === "settings" ? "/" : "/settings"}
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
  it("keeps the compact app list in Settings and still switches to Plugins", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <SidebarModeHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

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
    expect(panel.dataset.state).toBe("closed");
    expect(getRail()).toBe(rail);
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(getMobilePanel().dataset.state).toBe("open");

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to plugins" }),
    );
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(screen.getByTestId("plugins-sidebar-body")).toBeTruthy();
    expect(screen.queryByTestId("skills-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate back to app" }),
    );

    expect(panel.dataset.state).toBe("closed");
    expect(getMobilePanel()).toBe(panel);
    expect(getRail()).toBe(rail);
    expect(screen.queryByTestId("plugins-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(mountCounts.appSidebar).toBe(1);
  });

  it("keeps the app list when the compact drawer is open on a Settings route", () => {
    vi.useFakeTimers();
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <SidebarModeHarness />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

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
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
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
    expect(getAppSidebarBody().hidden).toBe(false);
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();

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

        const [filter, setFilter] = useState("");

        return (
          <input
            aria-label={`Filter ${id}`}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        );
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
      const [active, setActive] = useState<
        keyof typeof panels | AppLayoutSidebarMode
      >("p1");

      const pluginSidebar =
        active === "settings" || active === "plugins" || active === "app"
          ? null
          : panels[active];

      return (
        <MemoryRouter>
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <SidebarProvider>
              {(
                [
                  "p1",
                  "p2",
                  "p3",
                  "p4",
                  "p5",
                  "app",
                  "settings",
                  "plugins",
                ] as const
              ).map((target) => (
                <button
                  key={target}
                  type="button"
                  onClick={() => setActive(target)}
                >
                  Activate {target}
                </button>
              ))}
              <AppLayoutSidebar
                mode={
                  active === "settings" || active === "plugins" ? active : "app"
                }
                pluginSidebar={pluginSidebar}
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

    const filter = () =>
      screen.getByRole<HTMLInputElement>("textbox", { name: "Filter p1" });

    const initialFilter = filter();

    fireEvent.change(initialFilter, { target: { value: "release" } });

    for (const destination of ["p2", "settings", "plugins", "app"]) {
      fireEvent.click(screen.getByText(`Activate ${destination}`));
      expect(screen.queryByRole("textbox", { name: "Filter p1" })).toBeNull();
      fireEvent.click(screen.getByText("Activate p1"));
      expect(filter()).toBe(initialFilter);
      expect(filter().value, `returning from ${destination}`).toBe("release");
    }

    p1Scrollable.scrollTop = 185;
    fireEvent.scroll(p1Scrollable);

    fireEvent.click(screen.getByRole("button", { name: "Activate p2" }));
    fireEvent.click(screen.getByRole("button", { name: "Activate p3" }));
    fireEvent.click(screen.getByRole("button", { name: "Activate p4" }));

    expect(document.querySelectorAll("[data-cached-list-key]")).toHaveLength(4);
    const beforeEviction = mounts.get("p1")!;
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
    expect(mounts.get("p1")).toBe(beforeEviction + 1);
    expect(filter()).not.toBe(initialFilter);
    expect(filter().value).toBe("");

    const remountedScrollable = document
      .querySelector<HTMLElement>('[data-cached-list-key="inbox:p1/p1"]')
      ?.querySelector<HTMLElement>('[data-sidebar="content"]');

    expect(remountedScrollable?.scrollTop).toBe(185);
  });

  it("mounts the chat-topics inbox sidebar under the inbox space key and header app", () => {
    const inboxPanel: PluginNavPanelSlot = {
      pluginId: "chat-topics",
      id: "inbox",
      title: "Inbox",
      icon: "Mail",
      path: "inbox",
      component: () => null,
      generation: 1,
      experimental_sidebar: () => (
        <div data-testid="inbox-sidebar-content">Inbox queue</div>
      ),
    };

    function InboxSidebarHarness() {
      const [active, setActive] = useState<"inbox" | "app">("inbox");

      return (
        <MemoryRouter>
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <SidebarProvider>
              <button type="button" onClick={() => setActive("app")}>
                Show chats
              </button>
              <AppLayoutSidebar
                mode="app"
                pluginSidebar={
                  active === "inbox" ? { panel: inboxPanel, subPath: "" } : null
                }
                onResizeMouseDown={() => {}}
                isResizing={false}
                settingsToggleRoutePath="/settings"
              />
            </SidebarProvider>
          </CompactViewportOverrideProvider>
        </MemoryRouter>
      );
    }

    render(<InboxSidebarHarness />);

    expect(getAppSidebarBody().hidden).toBe(true);

    const cached = document.querySelector<HTMLElement>(
      '[data-cached-list-key="inbox:inbox"]',
    );

    expect(cached).not.toBeNull();
    expect(
      cached?.querySelector<HTMLElement>('[data-testid="sidebar-list-header"]')
        ?.dataset.app,
    ).toBe("inbox");
    expect(screen.getByTestId("inbox-sidebar-content")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show chats" }));
    expect(getAppSidebarBody().hidden).toBe(false);
  });

  it("keeps the active plugin sidebar visible when switching to Settings mode", () => {
    const inboxPanel: PluginNavPanelSlot = {
      pluginId: "chat-topics",
      id: "inbox",
      title: "Inbox",
      icon: "Mail",
      path: "inbox",
      component: () => null,
      generation: 1,
      experimental_sidebar: () => (
        <div data-testid="inbox-sidebar-content">Inbox queue</div>
      ),
    };

    function PluginSettingsHarness() {
      const [mode, setMode] = useState<AppLayoutSidebarMode>("app");

      return (
        <MemoryRouter>
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <SidebarProvider>
              <button type="button" onClick={() => setMode("settings")}>
                Open settings
              </button>
              <AppLayoutSidebar
                mode={mode}
                pluginSidebar={{ panel: inboxPanel, subPath: "" }}
                onResizeMouseDown={() => {}}
                isResizing={false}
                settingsToggleRoutePath={
                  mode === "settings"
                    ? "/plugins/chat-topics/inbox"
                    : "/settings"
                }
              />
            </SidebarProvider>
          </CompactViewportOverrideProvider>
        </MemoryRouter>
      );
    }

    render(<PluginSettingsHarness />);
    expect(screen.getByTestId("inbox-sidebar-content")).toBeTruthy();
    expect(getAppSidebarBody().hidden).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByTestId("inbox-sidebar-content")).toBeTruthy();
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    expect(getAppSidebarBody().hidden).toBe(true);
    expect(getRail().dataset.appMode).toBe("false");
    expect(screen.getByTestId("settings-footer").dataset.settingsActive).toBe(
      "true",
    );
  });
});
