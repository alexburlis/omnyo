// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountAvatar } from "./AccountAvatar";
import { AccountContextMenu } from "./AccountContextMenu";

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

function mountCornerMenu() {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <AccountContextMenu
          isSettingsActive={false}
          settingsToggleRoutePath="/settings/general"
        >
          <button type="button">Account corner</button>
        </AccountContextMenu>
        <Location />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe("AccountAvatar and AccountContextMenu", () => {
  it("opens or focuses the native macOS Settings singleton from Open Settings without changing the route", async () => {
    const openSettingsWindow = vi.fn();
    vi.stubGlobal("omnyoDesktop", { platform: "macos", openSettingsWindow });
    mountCornerMenu();
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Account corner" }),
      {
        button: 2,
      },
    );

    await screen.findByRole("menu", { name: "Ada Lovelace account menu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open Settings" }));
    expect(openSettingsWindow).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it.each(["windows", "linux"])(
    "navigates to Settings on %s even when the desktop API exists",
    async (platform) => {
      const openSettingsWindow = vi.fn();
      vi.stubGlobal("omnyoDesktop", { platform, openSettingsWindow });
      mountCornerMenu();
      fireEvent.contextMenu(
        screen.getByRole("button", { name: "Account corner" }),
        { button: 2 },
      );

      await screen.findByRole("menu", { name: "Ada Lovelace account menu" });
      fireEvent.click(screen.getByRole("menuitem", { name: "Open Settings" }));
      expect(openSettingsWindow).not.toHaveBeenCalled();
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/general",
      );
    },
  );

  it("renders initials and the connected indicator in AccountAvatar", () => {
    const { container } = render(<AccountAvatar />);
    expect(screen.getByText("AL")).toBeTruthy();
    expect(
      container.querySelector('[data-connection="connected"]'),
    ).toBeTruthy();
  });

  it("uses the team avatar image once the shared primitive loads it", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
      true,
    );
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
      24,
    );
    connection.avatar = "https://example.test/avatar.png";
    const { container } = render(<AccountAvatar />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      connection.avatar,
    );
  });

  it.each([0, 1])(
    "distinguishes connecting from failed attempts (%s)",
    (failed) => {
      connection.problem = true;
      connection.failed = failed;
      const { container } = render(<AccountAvatar />);
      expect(
        container.querySelector(
          `[data-connection="${failed ? "problem" : "connecting"}"]`,
        ),
      ).toBeTruthy();
    },
  );

  it("opens the account context menu on right-click and navigates to Settings or Team", async () => {
    mountCornerMenu();
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Account corner" }),
      {
        button: 2,
      },
    );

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

    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Account header" }),
      {
        button: 2,
      },
    );
    await screen.findByRole("menu", { name: "Ada Lovelace account menu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Team settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings/team");
  });
});
