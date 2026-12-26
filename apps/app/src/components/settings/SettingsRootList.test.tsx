// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginListQueryKey } from "@/hooks/queries/query-keys";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SettingsRootList } from "./SettingsRootList";
import { SETTINGS_NAV_SECTIONS } from "./settings-sections";

vi.mock("@/hooks/useTheme", () => ({ useThemePreference: () => "system" }));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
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

function renderIndex(role: "owner" | "member" = "owner") {
  const { queryClient, wrapper } = createQueryClientTestHarness({
    queries: { staleTime: Infinity },
  });

  queryClient.setQueryData(teamMeQueryKey(), { ...DEFAULT_SOLO_TEAM_ME, role });
  queryClient.setQueryData(pluginListQueryKey(true), [
    makeInstalledPlugin({
      id: "linear",
      name: "Linear",
      enabled: true,
      hasSettings: true,
    }),
  ]);

  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <SettingsRootList />
    </MemoryRouter>,
    { wrapper },
  );
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
});

describe("compact Settings root", () => {
  it("leads with the server, interface and app versions and links to Updates", () => {
    renderIndex();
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

  it("links available sections explicitly and hides Files without an opener or local access", () => {
    renderIndex();

    for (const section of SETTINGS_NAV_SECTIONS) {
      if (section.id === "files") continue;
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
    }

    expect(screen.queryByRole("link", { name: "Files" })).toBeNull();
    expect(screen.queryByTestId("settings-nav-native-device")).toBeNull();
    expect(screen.getByText("System")).toBeDefined();
    expect(
      screen.getByText("Archived threads").closest("section")?.textContent,
    ).toContain("Workspace");
  });

  it("filters configurable plugins, omits empty groups and clears the search", () => {
    renderIndex();
    const search = screen.getByRole("searchbox", { name: "Filter settings" });
    fireEvent.change(search, { target: { value: "  LinEAR " } });
    expect(
      screen.getByRole("link", { name: "Linear" }).getAttribute("href"),
    ).toBe("/settings/plugins/linear");
    expect(screen.queryByText("Preferences")).toBeNull();
    fireEvent.change(search, { target: { value: "absent" } });
    expect(screen.getByRole("status").textContent).toContain(
      "No matching settings",
    );
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.getByText("Preferences")).toBeDefined();
  });

  it("keeps owner-only sections and cached plugin settings out of member searches", () => {
    renderIndex("member");
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual([
      "/settings/appearance",
      "/settings/machines",
      "/settings/mobile",
      "/settings/team",
    ]);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Linear" },
    });
    expect(screen.getByRole("status").textContent).toContain(
      "No matching settings",
    );
  });

  it.each(["ios", "android"] as const)(
    "opens device settings from a filtered %s row",
    (platform) => {
      const shell = installNativeShellForTest({ platform });
      renderIndex();
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "servers" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Servers and phone settings" }),
      );
      expect(shell.messages()).toContainEqual({
        type: "open-native",
        screen: "device-settings",
      });
    },
  );

  it("omits device settings when an older shell lacks the capability", () => {
    installNativeShellForTest({ capabilities: [] });
    renderIndex();
    expect(screen.queryByTestId("settings-nav-native-device")).toBeNull();
  });
});
