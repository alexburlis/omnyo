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

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
});

describe("compact Settings root", () => {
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
