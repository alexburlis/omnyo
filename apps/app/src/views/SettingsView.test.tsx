// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { preloadSettingsRoute, SettingsRoute } from "./settings-view-split";

vi.mock("@/components/settings/GeneralSettingsPage", () => ({
  GeneralSettingsPage: () => <h1>General settings page</h1>,
}));

vi.mock("@/components/settings/AppearanceSettingsPage", () => ({
  AppearanceSettingsPage: () => <h1>Appearance settings page</h1>,
}));

vi.mock("@/components/settings/SettingsRootList", () => ({
  SettingsRootList: () => <h1>Settings root list</h1>,
}));

afterEach(cleanup);

it.each([
  { compact: true, path: "/settings", expected: "Settings root list" },
  {
    compact: true,
    path: "/settings/general",
    expected: "General settings page",
  },
  { compact: false, path: "/settings", expected: "General settings page" },
])(
  "renders $expected at $path compact=$compact",
  async ({ compact, path, expected }) => {
    await preloadSettingsRoute({ pathname: path });
    render(
      <MemoryRouter initialEntries={[path]}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <SettingsRoute />
        </CompactViewportOverrideProvider>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: expected }),
    ).toBeDefined();
    expect(screen.queryByTestId("settings-sidebar-body") !== null).toBe(
      !compact,
    );
  },
);

it("keeps the embedded Settings sidebar mounted and preserves the filter across sections", async () => {
  await preloadSettingsRoute({ pathname: "/settings" });
  render(
    <MemoryRouter initialEntries={["/settings/general"]}>
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SettingsRoute />
      </CompactViewportOverrideProvider>
    </MemoryRouter>,
  );

  const sidebar = screen.getByTestId("settings-sidebar-body");

  const filter = screen.getByRole<HTMLInputElement>("searchbox", {
    name: "Filter settings",
  });

  fireEvent.change(filter, { target: { value: "ear" } });
  fireEvent.click(screen.getByRole("link", { name: "Appearance" }));

  expect(
    await screen.findByRole("heading", { name: "Appearance settings page" }),
  ).toBeDefined();
  expect(screen.getByTestId("settings-sidebar-body")).toBe(sidebar);
  expect(filter.value).toBe("ear");
});
