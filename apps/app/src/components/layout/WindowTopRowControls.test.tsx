// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { NAV_RAIL_COLLAPSED_SIDEBAR_WIDTH } from "@/components/sidebar/navRailWidth";
import { AppPageHeader } from "./AppPageHeader";
import {
  WindowLeftColumnTopRow,
  WindowTopRowControls,
} from "./WindowTopRowControls";

function TopRowHarness({
  initialOpen = true,
  ownsWindowTopLeft = true,
}: {
  initialOpen?: boolean;
  ownsWindowTopLeft?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      }),
  );

  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/projects/proj_1/threads/thr_1"]}>
          <TooltipProvider delayDuration={0}>
            <AppCommandProvider>
              <RouteNavigationProvider>
                <SidebarProvider
                  open={open}
                  onOpenChange={setOpen}
                  collapsedRailWidth={NAV_RAIL_COLLAPSED_SIDEBAR_WIDTH}
                  framed
                >
                  <Sidebar>
                    <WindowLeftColumnTopRow />
                  </Sidebar>
                  <SidebarInset>
                    <AppPageHeader
                      ownsWindowTopLeft={ownsWindowTopLeft}
                      center={<span>Pane title</span>}
                    />
                  </SidebarInset>
                </SidebarProvider>
              </RouteNavigationProvider>
            </AppCommandProvider>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </CompactViewportOverrideProvider>
  );
}

afterEach(() => {
  cleanup();
});

describe("WindowTopRowControls (M3)", () => {
  it("renders toggle, Back, and Forward in the top row without NeedsYouPill when sidebar is open", () => {
    render(<TopRowHarness />);

    const topRow = screen.getByTestId("window-left-top-row");
    const controls = within(topRow).getByTestId("window-top-row-controls");

    const toggle = within(controls).getByRole("button", {
      name: "Hide sidebar",
    });

    const back = within(controls).getByRole("button", { name: "Back" });
    const forward = within(controls).getByRole("button", { name: "Forward" });

    expect(
      toggle.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      back.compareDocumentPosition(forward) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(controls.classList.contains("w-full")).toBe(false);
    expect(controls.className).toContain("gap-0.5");
    expect(screen.queryByTestId("needs-you-pill")).toBeNull();

    for (const button of [toggle, back, forward]) {
      for (const className of [
        "size-7",
        "rounded-[8px]",
        "text-subtle-foreground",
      ]) {
        expect(button.className).toContain(className);
      }

      expect(button.className).not.toContain("hover:bg-sidebar-accent");
    }

    expect(toggle.className).toContain("hover:bg-state-hover");
    expect(toggle.className).toContain("hover:text-muted-foreground");

    for (const disabledButton of [back, forward]) {
      expect(disabledButton.getAttribute("aria-disabled")).toBe("true");
      expect(disabledButton.className).toContain("hover:bg-transparent");
      expect(disabledButton.className).toContain(
        "hover:text-subtle-foreground",
      );
      expect(disabledButton.className).toContain(
        "pointer-fine:active:not-data-[state=open]:bg-none",
      );
      expect(disabledButton.className).toContain(
        "pointer-coarse:motion-safe:active:not-data-[state=open]:scale-100",
      );
      expect(disabledButton.className).not.toContain("hover:bg-state-hover");
      expect(disabledButton.className).not.toContain(
        "hover:text-muted-foreground",
      );
      expect(disabledButton.className).not.toContain(
        "bg-[image:linear-gradient(var(--state-active),var(--state-active))]",
      );
      expect(disabledButton.className).not.toContain("scale-[0.97]");
    }

    const headerRow = screen.getByTestId("app-page-header-content-row");
    expect(
      within(headerRow).queryByTestId("window-top-row-controls"),
    ).toBeNull();
  });

  it("moves toggle, Back, and Forward into leftmost pane header when sidebar list is hidden", () => {
    render(<TopRowHarness />);

    const headerRow = screen.getByTestId("app-page-header-content-row");
    expect(
      within(headerRow).queryByTestId("window-top-row-controls"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));

    const topRow = screen.getByTestId("window-left-top-row");
    expect(within(topRow).queryByTestId("window-top-row-controls")).toBeNull();

    const controls = within(headerRow).getByTestId("window-top-row-controls");

    const show = within(controls).getByRole("button", { name: "Show sidebar" });
    const back = within(controls).getByRole("button", { name: "Back" });
    const forward = within(controls).getByRole("button", { name: "Forward" });

    expect(
      show.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      back.compareDocumentPosition(forward) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByTestId("needs-you-pill")).toBeNull();
  });

  it("applies disabled hover and active suppression to static history buttons outside a router", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider open={false}>
          <WindowTopRowControls placement="pane-header" />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const back = screen.getByRole("button", { name: "Back" });
    const forward = screen.getByRole("button", { name: "Forward" });

    for (const disabledButton of [back, forward]) {
      expect(disabledButton.getAttribute("aria-disabled")).toBe("true");
      expect(disabledButton.className).toContain("hover:bg-transparent");
      expect(disabledButton.className).toContain(
        "hover:text-subtle-foreground",
      );
      expect(disabledButton.className).toContain(
        "pointer-fine:active:not-data-[state=open]:bg-none",
      );
      expect(disabledButton.className).toContain(
        "pointer-coarse:motion-safe:active:not-data-[state=open]:scale-100",
      );
      expect(disabledButton.className).not.toContain("hover:bg-state-hover");
      expect(disabledButton.className).not.toContain(
        "bg-[image:linear-gradient(var(--state-active),var(--state-active))]",
      );
      expect(disabledButton.className).not.toContain("scale-[0.97]");
    }
  });
});
