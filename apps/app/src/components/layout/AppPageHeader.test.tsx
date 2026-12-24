import { ToolbarScrollEdgeContext } from "./useToolbarScrollEdge";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  BROWSER_COLLAPSED_HEADER_RESERVE_CLASS,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
} from "@/lib/omnyo-desktop";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import {
  PaneContext,
  type PaneContextValue,
} from "@/views/thread-detail/PaneContext";
import { AppPageHeader } from "./AppPageHeader";

const macosDesktopInfo: OmnyoDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

const RESERVE_CLASSES = [
  BROWSER_COLLAPSED_HEADER_RESERVE_CLASS,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
];

function renderHeaderReserve({
  isCompactViewport = false,
  open = false,
}: {
  isCompactViewport?: boolean;
  open?: boolean;
}): string[] {
  render(
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <SidebarProvider open={open}>
        <AppPageHeader />
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );

  const classNames = screen
    .getByTestId("app-page-header-content-row")
    .className.split(" ");

  return RESERVE_CLASSES.filter((reserve) =>
    reserve.split(" ").every((token) => classNames.includes(token)),
  );
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
  delete document.documentElement.dataset.nativePlatform;
  delete window.omnyoDesktop;
});

describe("AppPageHeader window top-left reserve", () => {
  it("renders inline top-row controls instead of empty reserve on non-macOS desktop", () => {
    expect(renderHeaderReserve({})).toEqual([]);
    expect(screen.getByTestId("window-top-row-controls")).toBeDefined();
    expect(screen.getByRole("button", { name: "Show sidebar" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Back" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Forward" })).toBeDefined();
  });

  it("clears the macOS window controls while the sidebar is hidden", () => {
    window.omnyoDesktop = createOmnyoDesktopApi(macosDesktopInfo);

    expect(renderHeaderReserve({})).toEqual([
      MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
    ]);
  });

  it("still reserves the trigger slot on compact viewports", () => {
    expect(
      renderHeaderReserve({
        isCompactViewport: true,
        open: true,
      }),
    ).toEqual([BROWSER_COLLAPSED_HEADER_RESERVE_CLASS]);
  });

  it("reserves nothing while the sidebar is showing", () => {
    expect(renderHeaderReserve({ open: true })).toEqual([]);
  });
});

it("keeps the existing fade on non-chat desktop pages", () => {
  renderHeaderReserve({ open: true });
  const header = document.querySelector("header");
  expect(header?.classList.contains("bg-background")).toBe(true);
  expect(header?.classList.contains("bg-surface-scrim")).toBe(false);
  expect(header?.classList.contains("border-b")).toBe(false);
  expect(
    header?.querySelector("[data-page-header-fade]")?.classList.contains("h-4"),
  ).toBe(true);
});

it("keeps the chat title and actions above a single backdrop without a page fade", () => {
  render(
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <SidebarProvider open>
        <AppPageHeader
          surface="chat"
          center={<span>Thread</span>}
          actions={<button>Archive</button>}
        />
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
  const header = screen.getByRole("banner");
  expect(header.classList.contains("chat-page-header")).toBe(true);
  expect(header.classList.contains("bg-background")).toBe(false);
  expect(header.querySelector("[data-page-header-fade]")).toBeNull();
  expect(
    header.querySelector("[data-app-page-header-center]")?.textContent,
  ).toBe("Thread");
  expect(screen.getByRole("button", { name: "Archive" })).toBeDefined();
});

describe("row height and control axis", () => {
  function renderRow({ dense, framed }: { dense: boolean; framed: boolean }): {
    header: string;
    row: string;
  } {
    window.omnyoDesktop = createOmnyoDesktopApi(macosDesktopInfo);
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <SidebarProvider open framed={framed}>
          <AppPageHeader dense={dense} />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    return {
      header: document.querySelector("header")?.className ?? "",
      row: screen.getByTestId("app-page-header-content-row").className,
    };
  }

  it("uses the 40px row only for a dense header inside the framed card", () => {
    expect(renderRow({ dense: true, framed: true }).header).toContain(
      "[--omnyo-app-chrome-row-height:var(--omnyo-dense-row-height)]",
    );
    cleanup();
    expect(renderRow({ dense: false, framed: true }).header).not.toContain(
      "--omnyo-app-chrome-row-height:",
    );
    cleanup();
    expect(renderRow({ dense: true, framed: false }).header).not.toContain(
      "--omnyo-app-chrome-row-height:",
    );
  });

  it("follows the traffic-light axis only while the header is the window's title row", () => {
    expect(renderRow({ dense: false, framed: false }).row).toContain(
      MACOS_CHROME_CONTROL_AXIS_CLASS,
    );
    cleanup();
    expect(renderRow({ dense: false, framed: true }).row).not.toContain(
      MACOS_CHROME_CONTROL_AXIS_CLASS,
    );
  });
});

it("draws no focus ring on a focused split pane and keeps room for its title", () => {
  const pane: PaneContextValue = {
    paneId: "left",
    isFocused: true,
    isSplitPane: true,
    onRequestClose: null,
    isBoundedPane: true,
    isTopRow: true,
    ownsWindowTopLeft: false,
    navigateInPane: () => {},
  };

  render(
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <SidebarProvider open>
        <PaneContext.Provider value={pane}>
          <AppPageHeader center={<span>Title</span>} actions={<button />} />
        </PaneContext.Provider>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );

  const header = document.querySelector("header")!;
  expect(header.hasAttribute("data-pane-focus-ring")).toBe(false);
  expect(header.className).not.toContain("var(--ring)");

  const center = header.querySelector("[data-app-page-header-center]")!;
  expect(center.classList.contains("min-w-16")).toBe(true);
  expect(center.classList.contains("@[20rem]/page-header:min-w-28")).toBe(true);
  expect(center.classList.contains("@[480px]/page-header:min-w-44")).toBe(true);
  expect(center.classList.contains("min-w-28")).toBe(false);
});

it("uses the wider non-workspace center min-width breakpoints without the 20rem split step", () => {
  render(
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <SidebarProvider open>
        <AppPageHeader center={<span>Title</span>} actions={<button />} />
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );

  const center = document.querySelector("[data-app-page-header-center]")!;
  expect(center.classList.contains("min-w-16")).toBe(true);
  expect(center.classList.contains("@[480px]/page-header:min-w-44")).toBe(true);
  expect(center.classList.contains("@[20rem]/page-header:min-w-28")).toBe(
    false,
  );
});

it("keeps compact header surfaces and omits the desktop fade", () => {
  renderHeaderReserve({ open: true, isCompactViewport: true });
  const header = document.querySelector("header");
  expect(header?.classList.contains("bg-surface-scrim")).toBe(true);
  expect(header?.querySelector("[data-page-header-fade]")).toBeNull();
});

describe("iOS scroll-under", () => {
  it("uses the chat masked blur header without a border seam on compact iOS", () => {
    installNativeShellForTest();
    document.documentElement.dataset.nativePlatform = "ios";

    const view = render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <ToolbarScrollEdgeContext.Provider value={true}>
            <AppPageHeader surface="chat" />
          </ToolbarScrollEdgeContext.Provider>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    const header = view.container.querySelector("header")!;
    expect(header.hasAttribute("data-scroll-under")).toBe(true);
    expect(header.classList.contains("chat-page-header")).toBe(true);
    expect(header.className).not.toContain("border-b");
    expect(header.className).not.toContain("backdrop-blur-[20px]");
    expect(header.className).not.toContain("bg-surface-scrim");
    expect(header.getAttribute("data-type-scale")).toBe("chrome");
  });

  it.each([false, true])(
    "paints the seam only when scrolled=%s on non-chat pages",
    (scrolled) => {
      installNativeShellForTest();
      document.documentElement.dataset.nativePlatform = "ios";

      const view = render(
        <CompactViewportOverrideProvider isCompactViewport>
          <SidebarProvider>
            <ToolbarScrollEdgeContext.Provider value={scrolled}>
              <AppPageHeader surface="page" />
            </ToolbarScrollEdgeContext.Provider>
          </SidebarProvider>
        </CompactViewportOverrideProvider>,
      );

      const header = view.container.querySelector("header")!;
      expect(header.hasAttribute("data-scroll-under")).toBe(true);
      expect(header.classList.contains("chat-page-header")).toBe(false);
      expect(header.className.includes("border-b-[0.5px]")).toBe(scrolled);
      expect(header.className.includes("backdrop-blur-[20px]")).toBe(scrolled);
      expect(header.className).not.toContain("bg-surface-scrim");
      expect(header.getAttribute("data-type-scale")).toBe("chrome");
    },
  );
  it("preserves the browser compact header surface", () => {
    const view = render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <AppPageHeader />
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(view.container.querySelector("header")?.className).toContain(
      "bg-surface-scrim",
    );
    expect(
      view.container.querySelector("header")?.hasAttribute("data-scroll-under"),
    ).toBe(false);
  });
});
