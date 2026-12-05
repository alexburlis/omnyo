// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SettingsView } from "./SettingsView";

vi.mock("@/components/settings/GeneralSettingsPage", () => ({
  GeneralSettingsPage: () => <h1>General settings page</h1>,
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
  ({ compact, path, expected }) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <SettingsView section="general" />
        </CompactViewportOverrideProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: expected })).toBeDefined();
  },
);
