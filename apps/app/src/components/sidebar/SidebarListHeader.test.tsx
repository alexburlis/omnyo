// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SidebarListHeader } from "./SidebarListHeader";

vi.mock("./project-rail-catalog", () => ({
  useProjectRailCatalog: () => ({
    inbox: { needs: 0, failed: 0 },
    entries: [],
  }),
}));

vi.mock("./ScopedProject", () => ({
  useScopedProjectMenuProps: () => null,
}));

vi.mock("./ProjectFace", () => ({
  ProjectIcon: () => <span data-testid="project-icon" />,
}));

vi.mock("./sidebarScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sidebarScope")>()),
  useSidebarScope: () => ({ kind: "inbox" }),
  useSetSidebarScope: () => () => {},
  useSidebarScopedProject: () => null,
  useSidebarSpaceRoutes: () => ({}),
  useSidebarProjectRoutes: () => () => null,
}));

vi.mock("@/components/ui/sidebar", () => ({
  useIsSidebarCompactViewport: () => false,
  useCloseMobileSidebar: () => () => {},
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({ dispatch: () => {} }),
  useAppCommandShortcut: () => null,
}));

vi.mock("@/components/project/ProjectActionsMenu", () => ({
  ProjectActionsMenuItems: () => null,
}));

vi.mock("@/components/plugin/PluginSidebarFooterCards", () => ({
  PluginFooterSidebarCards: () => (
    <button type="button" className="ct-task-toggle" aria-label="Stats" />
  ),
}));

vi.mock("@/components/ui/app-route-anchor", () => ({
  useOptionalRouteNavigation: () => null,
  useOptimisticPathname: () => null,
}));

vi.mock("@/lib/root-compose-selection", () => ({
  useSetRootComposeProjectId: () => () => {},
}));

function renderHeader() {
  render(
    <MemoryRouter initialEntries={["/"]}>
      <TooltipProvider delayDuration={0}>
        <SidebarListHeader app="agents" />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe("SidebarListHeader", () => {
  it("hugs the scope title and puts the chevron right after it", () => {
    renderHeader();

    const header = screen.getByTestId("sidebar-list-header");
    const switcher = screen.getByTestId("sidebar-project-switcher");
    const title = screen.getByTestId("sidebar-project-title");

    expect(header.className).toContain("pl-2.5");
    expect(switcher.className).not.toContain("flex-1");
    expect(switcher.className).toContain("mr-auto");
    expect(switcher.className).toContain("text-sm");
    expect(switcher.className).toContain("font-[650]");
    expect(title.textContent).toBe("All projects");
    expect(title.className).not.toContain("flex-1");
    expect(title.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
  });

  it("keeps Search quiet and makes New chat the primary action", () => {
    renderHeader();

    const search = screen.getByRole("button", { name: "Search" });
    expect(search.className).toContain("size-[30px]");
    expect(search.className).toContain("text-subtle-foreground");
    expect(search.className).toContain("hover:text-muted-foreground");
    expect(search.className).not.toContain("hover:text-foreground");

    const newChat = screen.getByRole("button", { name: "New chat" });
    expect(newChat.className).toContain("size-[30px]");
    expect(newChat.className).not.toContain("text-subtle-foreground");

    expect(
      screen
        .getByRole("button", { name: "Search" })
        .getAttribute("data-app-command"),
    ).toBe("thread.search");
    expect(
      screen
        .getByRole("button", { name: "New chat" })
        .getAttribute("data-app-command"),
    ).toBe("thread.new");
    const statsButton = screen.getByRole("button", { name: "Stats" });
    expect(statsButton).not.toBeNull();
    const footerRegion = statsButton.closest('[data-footer-region="sidebar"]');
    expect(footerRegion?.className).toBe("contents");
  });
});
