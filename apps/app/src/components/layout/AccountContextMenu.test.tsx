// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { shortcutGuideAtom } from "@/lib/shortcut-guide";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_NAV_SECTIONS } from "@/components/settings/settings-sections";
import { AccountAvatar } from "./AccountAvatar";
import { AccountContextMenu } from "./AccountContextMenu";

const connection = vi.hoisted(() => ({
  role: "owner" as "owner" | "member" | "admin",
  failed: 0,
  problem: false,
  avatar: null as string | null,
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandShortcut: () => null,
}));

vi.mock("@/lib/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/team")>()),
  useTeamMe: () => ({
    data: {
      displayName: "Ada Lovelace",
      avatarUrl: connection.avatar,
      role: connection.role,
    },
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
  connection.role = "owner";
  connection.failed = 0;
  connection.problem = false;
  connection.avatar = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountCornerMenu(store = createStore()) {
  return render(
    <Provider store={store}>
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
      </MemoryRouter>
    </Provider>,
  );
}

describe("AccountAvatar and AccountContextMenu", () => {
  it("expands the Shortcut Guide from the account context menu", async () => {
    const store = createStore();
    store.set(shortcutGuideAtom, "collapsed");
    mountCornerMenu(store);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Account corner" }),
      { button: 2 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Shortcut Guide/ }),
    );
    expect(store.get(shortcutGuideAtom)).toBe("expanded");
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it.each([
    {
      role: "member",
      target: "Machines",
      path: "/settings/machines",
      sections: ["appearance", "machines", "team"],
    },
    {
      role: "admin",
      target: "Providers",
      path: "/settings/providers",
      sections: ["providers", "appearance", "machines", "team"],
    },
    {
      role: "owner",
      target: "Projects",
      path: "/settings/projects",
      sections: [
        "general",
        "providers",
        "appearance",
        "keyboard",
        "projects",
        "machines",
        "team",
        "updates",
        "plugins",
      ],
    },
  ] as const)(
    "offers only available $role shortcuts",
    async ({ role, target, path, sections }) => {
      connection.role = role;
      mountCornerMenu();
      fireEvent.contextMenu(
        screen.getByRole("button", { name: "Account corner" }),
        { button: 2 },
      );
      fireEvent.keyDown(
        await screen.findByRole("menuitem", { name: /Settings sections/ }),
        { key: "ArrowRight" },
      );
      const destination = await screen.findByRole("menuitem", { name: target });

      const available = SETTINGS_NAV_SECTIONS.filter(
        ({ label }) => screen.queryByRole("menuitem", { name: label }) !== null,
      );

      expect(available.map(({ id }) => id)).toEqual(sections);
      fireEvent.click(destination);
      expect(screen.getByTestId("location").textContent).toBe(path);
    },
  );

  it.each(["macos", "windows", "linux"])(
    "opens Settings in the current window on %s and ignores a legacy Settings window API",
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
