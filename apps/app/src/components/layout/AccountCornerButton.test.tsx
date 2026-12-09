// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountContextMenu } from "./AccountContextMenu";
import { AccountCornerButton } from "./AccountCornerButton";

const connection = vi.hoisted(
  (): { failed: number; problem: boolean; avatar: string | null } => ({
    failed: 0,
    problem: false,
    avatar: null,
  }),
);

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandShortcut: () => null,
}));

vi.mock("@/lib/team", () => ({
  DEFAULT_SOLO_TEAM_ME: { displayName: "Ada Lovelace", avatarUrl: null },
  useTeamMe: () => ({
    data: { displayName: "Ada Lovelace", avatarUrl: connection.avatar },
  }),
}));

vi.mock("@/hooks/useConnectionProblem", () => ({
  useConnectionProblem: () => ({
    status: { host: "Mac", failedAttempts: connection.failed },
    problem: connection.problem ? { label: "Reconnecting…" } : null,
  }),
}));

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

afterEach(() => {
  cleanup();
  connection.failed = 0;
  connection.problem = false;
  connection.avatar = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <AccountCornerButton
          isSettingsActive={false}
          settingsToggleRoutePath="/settings/general"
        />
        <Location />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe("account Settings corner", () => {
  it("opens or focuses the native macOS Settings singleton without changing the app route", () => {
    const openSettingsWindow = vi.fn();
    vi.stubGlobal("omnyoDesktop", { platform: "macos", openSettingsWindow });
    mount();
    const button = screen.getByRole("button", { name: "Settings" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(openSettingsWindow).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });
  it.each(["windows", "linux"])(
    "keeps the route toggle on %s even when the desktop API exists",
    (platform) => {
      const openSettingsWindow = vi.fn();
      vi.stubGlobal("omnyoDesktop", { platform, openSettingsWindow });
      mount();
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      expect(openSettingsWindow).not.toHaveBeenCalled();
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/general",
      );
    },
  );
  it("keeps the Settings name and navigation while showing initials", () => {
    mount();
    const button = screen.getByRole("button", { name: "Settings" });
    expect(screen.getByText("AL")).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.querySelector('[data-connection="connected"]')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/general",
    );
  });
  it("uses the team avatar image once the shared primitive loads it", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true,
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      24,
    );
    connection.avatar = "https://example.test/avatar.png";
    const { container } = mount();
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      connection.avatar,
    );
  });
  it.each([0, 1])(
    "distinguishes connecting from failed attempts (%s)",
    (failed) => {
      connection.problem = true;
      connection.failed = failed;
      const { container } = mount();
      expect(
        container.querySelector(
          `[data-connection="${failed ? "problem" : "connecting"}"]`,
        ),
      ).toBeTruthy();
    },
  );

  it("opens the account context menu on right-click and navigates to Settings or Team", async () => {
    mount();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Settings" }), {
      button: 2,
    });

    const menu = await screen.findByRole("menu", {
      name: "Ada Lovelace account menu",
    });

    expect(menu.textContent).toContain("Settings sections");
    expect(menu.textContent).toContain("Theme");
    expect(menu.textContent).toContain("Copy display name");

    fireEvent.click(screen.getByRole("menuitem", { name: "Open Settings" }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/general",
    );

    cleanup();
    render(
      <MemoryRouter>
        <AccountContextMenu mode="settings-header">
          <button type="button">Account header</button>
        </AccountContextMenu>
        <Location />
      </MemoryRouter>,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "Account header" }), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Ada Lovelace account menu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Team settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings/team");
  });
});
