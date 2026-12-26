// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { renderWithProviders } from "@/test/renderWithProviders";
import { Sidebar, SidebarProvider } from "@/components/ui/sidebar";
import { AppCommandShortcutOverlay } from "@/components/commands/AppCommandShortcutOverlay";
import { DEFAULT_APP_KEYBINDINGS } from "@omnyo/domain";
import { AccountCard } from "./AccountCard";
import { RailAccountButton } from "./RailAccountButton";

const useAccountAttentionMock = vi.hoisted(() => vi.fn());

vi.mock("./accountAttention", () => ({
  useAccountAttention: useAccountAttentionMock,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { defaultKeybindings: DEFAULT_APP_KEYBINDINGS },
  }),
}));

vi.mock("@/components/plugin/PluginSidebarFooterCards", () => ({
  PluginSidebarFooterCards: () => null,
}));

vi.mock("@/components/sidebar/sidebarFooterPreferences", () => ({
  useSidebarFooterPreferences: () => ({ items: [], hidden: [] }),
}));

vi.mock("@/lib/plugin-slots", () => ({
  usePluginSlots: () => ({ sidebarFooterItems: [], commandPaletteActions: [] }),
}));

vi.mock("@/components/layout/AccountAvatar", () => ({
  useAccountConnection: () => ({
    data: { displayName: "Alex", role: "owner" },
    label: "Connected",
  }),
}));

vi.mock("@/hooks/useTheme", () => ({
  setPreferredTheme: vi.fn(),
  useThemePreference: () => "system",
}));

vi.mock("@/hooks/usePluginAttention", () => ({
  pluginAttentionLabel: () => "",
}));

function LocationReadout() {
  const { pathname } = useLocation();

  return <span data-testid="location-pathname">{pathname}</span>;
}

function makeAccountAttention(updateNowState: "offer" | "updating" | "none") {
  return {
    account: {
      connection: "connected",
      data: { displayName: "Alex", avatarUrl: null, role: "owner" },
      label: "Connected",
    },
    inventory: {
      systemVersion: null,
      desktopApi: null,
    },
    appUpdate: undefined,
    updateNowState,
    failure: null,
    progressLabel: null,
    omnyoUpdateAvailable: true,
    desktopUpdateReady: false,
    desktopVersion: null,
    staleProviders: [],
    attentionPlugins: [],
    hasConnectionLoss: false,
  };
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
  vi.clearAllMocks();
});

describe("AccountCard", () => {
  it("opens the expanded Shortcut Guide and closes the profile and mobile sidebar", async () => {
    useAccountAttentionMock.mockReturnValue(makeAccountAttention("none"));

    renderWithProviders(
      <SidebarProvider defaultOpenMobile>
        <Sidebar>
          <RailAccountButton />
        </Sidebar>
        <AppCommandShortcutOverlay />
        <LocationReadout />
      </SidebarProvider>,
      { compactViewport: true, router: { initialEntries: ["/threads/one"] } },
    );

    const profile = screen.getByTestId("rail-account-button");
    fireEvent.click(profile);
    fireEvent.click(
      await screen.findByRole("button", { name: "Shortcut Guide" }),
    );
    expect(profile.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("sidebar-mobile-backdrop").dataset.state).toBe(
      "closed",
    );
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/threads/one",
    );
    const sheet = screen.getByTestId("app-shortcut-sheet");
    expect(sheet.textContent).toContain("New chat");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
  });

  it.each(
    ["/threads/one", "/settings", "/settings/appearance"].flatMap((from) => {
      const togglePath = from.startsWith("/settings") ? "/" : "/settings";

      return [
        {
          from,
          togglePath,
          action: "Server update available",
          to: "/settings/updates",
        },
        {
          from,
          togglePath,
          action: from.startsWith("/settings") ? "Close Settings" : "Settings",
          to: togglePath,
        },
        { from, togglePath, action: "Mobile app", to: "/settings/mobile" },
      ];
    }),
  )(
    "dismisses the compact drawer when choosing $action from $from",
    async ({ from, togglePath, action, to }) => {
      installNativeShellForTest({ profileMode: "connect" });
      useAccountAttentionMock.mockReturnValue(makeAccountAttention("offer"));

      renderWithProviders(
        <SidebarProvider defaultOpenMobile>
          <Sidebar>
            <RailAccountButton
              isSettingsActive={from.startsWith("/settings")}
              settingsToggleRoutePath={togglePath}
            />
          </Sidebar>
          <LocationReadout />
        </SidebarProvider>,
        { compactViewport: true, router: { initialEntries: [from] } },
      );

      const backdrop = screen.getByTestId("sidebar-mobile-backdrop");
      expect(backdrop.dataset.state).toBe("open");
      fireEvent.click(screen.getByTestId("rail-account-button"));
      fireEvent.click(await screen.findByText(action));
      expect(screen.getByTestId("location-pathname").textContent).toBe(to);
      expect(backdrop.dataset.state).toBe("closed");
      expect(
        screen.getByTestId("rail-account-button").getAttribute("aria-expanded"),
      ).toBe("false");
    },
  );

  it("routes Connect mobile taps on Server update available to /settings/updates instead of opening UpdateOmnyoNowDialog", () => {
    installNativeShellForTest({ profileMode: "connect" });
    useAccountAttentionMock.mockReturnValue(makeAccountAttention("offer"));
    const onClose = vi.fn();
    const onOpenServerUpdate = vi.fn();

    renderWithProviders(
      <>
        <AccountCard
          onClose={onClose}
          onOpenServerUpdate={onOpenServerUpdate}
        />
        <LocationReadout />
      </>,
      { router: { initialEntries: ["/"] } },
    );

    const button = screen.getByRole("button", {
      name: /Server update available/u,
    });

    expect(button.textContent).toContain("View");
    fireEvent.click(button);
    expect(onOpenServerUpdate).not.toHaveBeenCalled();
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/settings/updates",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens UpdateOmnyoNowDialog directly outside Connect mobile when an update offer is ready", () => {
    useAccountAttentionMock.mockReturnValue(makeAccountAttention("offer"));
    const onClose = vi.fn();
    const onOpenServerUpdate = vi.fn();

    renderWithProviders(
      <>
        <AccountCard
          onClose={onClose}
          onOpenServerUpdate={onOpenServerUpdate}
        />
        <LocationReadout />
      </>,
      { router: { initialEntries: ["/"] } },
    );

    const button = screen.getByRole("button", {
      name: /Server update available/u,
    });

    expect(button.textContent).toContain("Update");
    fireEvent.click(button);
    expect(onOpenServerUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("location-pathname").textContent).toBe("/");
  });
});
