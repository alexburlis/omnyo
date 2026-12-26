// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { SETTINGS_NAV_SECTIONS } from "./settings-sections";
import { SettingsSidebarContent } from "./SettingsSidebar";

vi.mock("@/hooks/useVersionSummary", () => ({
  useVersionSummary: () => ({
    health: { kind: "blocked", message: "Publish a fresh runtime." },
    headline: "Updates blocked",
    detail: "Publish a fresh runtime.",
    rows: [{ label: "Server", value: "1.0.286 · f7c21e8" }],
  }),
}));

const configurablePlugin = {
  icon: null,
  id: "linear",
  label: "Linear",
};

function renderSidebar(activePluginId: string | null = null, owner = false) {
  const sidebar = (
    <MemoryRouter>
      <TooltipProvider>
        <SidebarProvider>
          <SettingsSidebarContent
            isResizing={false}
            navigation={{
              activePluginId,
              activeSection: activePluginId === null ? "general" : null,
              pluginEntries: [configurablePlugin],
              sections: SETTINGS_NAV_SECTIONS,
            }}
            onResizeMouseDown={() => {}}
          />
        </SidebarProvider>
      </TooltipProvider>
    </MemoryRouter>
  );

  if (!owner) return render(sidebar);

  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });

  client.setQueryData(teamMeQueryKey(), {
    ...DEFAULT_SOLO_TEAM_ME,
    role: "owner",
  });

  return render(
    <QueryClientProvider client={client}>{sidebar}</QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
});

describe("SettingsSidebarContent phone settings", () => {
  it("opens desktop settings with the account header", () => {
    renderSidebar();
    expect(
      screen.getByTestId("settings-account-header").getAttribute("href"),
    ).toBe("/settings/team");
  });
  it("keeps the current page distinct from hover across Settings links", () => {
    renderSidebar(null, true);
    const general = screen.getByRole("link", { name: "General" });
    const plugin = screen.getByRole("link", { name: "Linear" });
    expect(general.getAttribute("aria-current")).toBe("page");
    expect(general.classList).toContain("aria-[current=page]:bg-state-active");

    for (const row of [general, plugin]) {
      expect(row.hasAttribute("data-section-nav")).toBe(true);
    }

    for (const link of [
      general,
      plugin,
      screen.getByTestId("settings-account-header"),
      screen.getByTestId("settings-version-overview"),
    ]) {
      expect(link.classList).toContain("hover:bg-state-hover");
    }
  });
  it("shows the version and update status above the sections", () => {
    renderSidebar();

    const overview = screen.getByTestId("settings-version-overview");
    const general = screen.getByRole("link", { name: "General" });

    expect(overview.hasAttribute("href")).toBe(false);
    expect(overview.textContent).toContain("Updates blocked");
    expect(overview.textContent).toContain("Publish a fresh runtime.");
    expect(
      overview.compareDocumentPosition(general) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
  it("leads with the phone's servers and settings inside the mobile shell", () => {
    const shell = installNativeShellForTest();
    renderSidebar();

    const label = screen.getByText("This phone");

    const row = screen.getByRole("button", {
      name: "Servers and phone settings",
    });

    const general = screen.getByRole("link", { name: "General" });

    expect(row.hasAttribute("data-section-nav")).toBe(true);
    expect(row.classList).toContain("hover:bg-state-hover");
    expect(row.dataset.testid).toBe("settings-nav-native-device");
    expect(
      label.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      row.compareDocumentPosition(general) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(row);
    expect(shell.messages()).toContainEqual({
      type: "open-native",
      screen: "device-settings",
    });
  });

  it("has no phone group in a plain browser", () => {
    renderSidebar();
    expect(screen.queryByText("This phone")).toBeNull();
    expect(screen.queryByTestId("settings-nav-native-device")).toBeNull();
  });
});

describe("SettingsSidebarContent plugin navigation", () => {
  it("filters grouped sections and keeps the selected plugin link", () => {
    renderSidebar("linear");
    expect(
      screen.getByText("General").closest("section")?.textContent,
    ).toContain("Preferences");
    expect(
      screen.getByText("Archived threads").closest("section")?.textContent,
    ).toContain("Workspace");
    expect(
      screen.getByRole("link", { name: "General" }).getAttribute("href"),
    ).toBe("/settings/general");
    const search = screen.getByRole("searchbox", { name: "Filter settings" });
    fireEvent.change(search, { target: { value: " lineAR " } });
    expect(screen.queryByText("Preferences")).toBeNull();
    const plugin = screen.getByRole("link", { name: "Linear" });
    expect(plugin.getAttribute("aria-current")).toBe("page");
    expect(plugin.getAttribute("href")).toBe("/settings/plugins/linear");
    fireEvent.change(search, { target: { value: "absent" } });
    expect(screen.getByRole("status").textContent).toContain(
      "No matching settings",
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Preferences")).toBeDefined();
  });

  it("offers installed-plugin management and configurable plugin settings", () => {
    renderSidebar();
    expect(
      screen
        .getByRole("link", { name: "Installed plugins" })
        .getAttribute("href"),
    ).toBe("/settings/plugins");
    expect(
      screen.getByRole("link", { name: "Linear" }).getAttribute("href"),
    ).toBe("/settings/plugins/linear");
    expect(
      screen.queryByRole("button", { name: /Other installed plugins/ }),
    ).toBeNull();
  });

  it("marks the active plugin settings page", () => {
    renderSidebar("linear");
    expect(
      screen.getByRole("link", { name: "Linear" }).getAttribute("aria-current"),
    ).toBe("page");
  });
});
