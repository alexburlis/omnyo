// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { SettingsRootList } from "./SettingsRootList";
import { SETTINGS_NAV_SECTIONS } from "./settings-sections";

vi.mock("@/hooks/useTheme", () => ({ useThemePreference: () => "system" }));

vi.mock("@/lib/team", () => ({
  useTeamMe: () => ({ data: { role: "owner" } }),
  isMemberAllowedSettingsSection: () => true,
}));

vi.mock("@/hooks/useVersionSummary", () => ({
  useVersionSummary: () => ({
    health: { kind: "interface-differs" },
    headline: "Interface differs from server build",
    detail: null,
    rows: [
      { label: "Server", value: "1.0.286 · f7c21e8" },
      { label: "Interface", value: "5b5e06d" },
      { label: "iPhone app", value: "1.4.0 (212)" },
    ],
  }),
}));

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
});

describe("compact Settings root", () => {
  it("leads with the server, interface and app versions and links to Updates", () => {
    render(
      <MemoryRouter>
        <SettingsRootList />
      </MemoryRouter>,
    );

    const overview = screen.getByTestId("settings-version-overview");

    expect(
      overview.closest("[data-settings-root-list]")?.firstElementChild,
    ).toBe(overview);
    expect(overview.getAttribute("href")).toBe("/settings/updates");
    expect(overview.textContent).toContain(
      "Interface differs from server build",
    );
    expect(overview.textContent).toContain("1.0.286 · f7c21e8");
    expect(overview.textContent).toContain("1.4.0 (212)");
  });

  it("links every section to its explicit route, including General", () => {
    render(
      <MemoryRouter>
        <SettingsRootList />
      </MemoryRouter>,
    );

    for (const section of SETTINGS_NAV_SECTIONS)
      expect(
        screen
          .getByRole("link", {
            name:
              section.id === "appearance"
                ? `${section.label}, System`
                : section.label,
          })
          .getAttribute("href"),
      ).toBe(`/settings/${section.id}`);
    expect(screen.queryByRole("button", { name: "This iPhone" })).toBeNull();
    expect(screen.getByText("System")).toBeDefined();
  });
  it("opens native device settings only from the iOS shell row", () => {
    const shell = installNativeShellForTest();
    render(
      <MemoryRouter>
        <SettingsRootList />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "This iPhone" }));
    expect(shell.messages()).toContainEqual({
      type: "open-native",
      screen: "device-settings",
    });
  });
  it("omits the iPhone row from an Android shell", () => {
    installNativeShellForTest({ platform: "android" });
    render(
      <MemoryRouter>
        <SettingsRootList />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "This iPhone" })).toBeNull();
  });
});

it("keeps the native row hidden when an older iOS shell cannot open device settings", () => {
  installNativeShellForTest({ capabilities: [] });
  render(
    <MemoryRouter>
      <SettingsRootList />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("button", { name: "This iPhone" })).toBeNull();
});
