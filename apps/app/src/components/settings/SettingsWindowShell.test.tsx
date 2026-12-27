// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  CompactViewportOverrideProvider,
  useIsCompactViewport,
} from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SettingsWindowShell } from "./SettingsWindowShell";

const mocks = vi.hoisted(() => ({ openApplicationRoute: vi.fn() }));

vi.mock("@/lib/omnyo-desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/omnyo-desktop")>()),
  getOmnyoDesktopInfo: () => ({
    windowRole: "settings",
    openApplicationRoute: mocks.openApplicationRoute,
  }),
}));

vi.mock("@/hooks/useVersionSummary", () => ({
  useVersionSummary: () => ({
    health: { kind: "current" },
    headline: "Up to date",
    detail: null,
    rows: [],
  }),
}));

vi.mock("./settings-nav", () => ({
  useSettingsNavState: () => ({
    sections: [{ id: "general", label: "General", icon: "Settings" }],
    activeSection: "general",
    activePluginId: null,
    pluginEntries: [],
  }),
}));

vi.mock("@/views/settings-view-split", () => ({
  getSettingsRouteIntent: () => ({}),
  SettingsRoute: ({ showSidebar = true }: { showSidebar?: boolean } = {}) => {
    const navigate = useNavigate();

    if (useIsCompactViewport()) return <div>Compact index</div>;

    return (
      <div
        data-testid="mock-settings-route"
        data-show-sidebar={String(showSidebar)}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button onClick={() => void navigate("/threads/example")}>
              Open chat
            </button>
          </TooltipTrigger>
          <TooltipContent>Open in the app window</TooltipContent>
        </Tooltip>
      </div>
    );
  },
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

it("renders Settings and its tooltip outside AppLayout under the app root provider", () => {
  render(
    <MemoryRouter initialEntries={["/settings?window=settings"]}>
      <TooltipProvider>
        <CompactViewportOverrideProvider isCompactViewport>
          <SettingsWindowShell />
        </CompactViewportOverrideProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  expect(screen.getByTestId("settings-window-shell")).toBeTruthy();
  expect(screen.getAllByTestId("settings-sidebar-body")).toHaveLength(1);
  expect(screen.getByTestId("mock-settings-route").dataset.showSidebar).toBe(
    "false",
  );
  expect(screen.queryByText("Compact index")).toBeNull();
  expect(
    screen.getByRole("link", { name: "General" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(screen.getByRole("button", { name: "Open chat" })).toBeTruthy();
  expect(document.title).toBe("General — Settings");
});

it("sends non-settings navigation back to the app window and stays on Settings", async () => {
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <TooltipProvider>
        <SettingsWindowShell />
      </TooltipProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
  await waitFor(() =>
    expect(mocks.openApplicationRoute).toHaveBeenCalledWith("/threads/example"),
  );
  expect(screen.getByRole("button", { name: "Open chat" })).toBeTruthy();
});

it("restores and remembers the last settings pane", async () => {
  localStorage.setItem("omnyo.settings.lastPane", "/settings/team");
  render(
    <MemoryRouter initialEntries={["/settings?window=settings"]}>
      <TooltipProvider>
        <SettingsWindowShell />
      </TooltipProvider>
    </MemoryRouter>,
  );
  await waitFor(() =>
    expect(localStorage.getItem("omnyo.settings.lastPane")).toBe(
      "/settings/team",
    ),
  );
});
