// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecondaryPanelTabStrip } from "./SecondaryPanelTabStrip";
import type { SecondaryPanelRenderableTab } from "./secondaryPanelTab";

const { mockShellOpenExternal, mockCopyToClipboard } = vi.hoisted(() => ({
  mockShellOpenExternal: vi.fn(),
  mockCopyToClipboard: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/native-shell", () => ({
  shellOpenExternal: mockShellOpenExternal,
}));

vi.mock("@/lib/clipboard", () => ({
  copyToClipboardWithToast: mockCopyToClipboard,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeBrowserTab(
  url = "https://example.com/docs",
): SecondaryPanelRenderableTab {
  return {
    label: "Docs",
    leadingVisual: <span />,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    renderContent: () => null,
    statusLabel: null,
    tab: {
      id: "tab-browser",
      kind: "browser",
      environmentId: null,
      title: "Docs",
      url,
    },
  };
}

function makeFileTab(
  path = "/workspace/README.md",
): SecondaryPanelRenderableTab {
  return {
    label: "README.md",
    leadingVisual: <span />,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    renderContent: () => null,
    statusLabel: null,
    tab: {
      id: "tab-file",
      kind: "host-file-preview",
      environmentId: null,
      hostId: null,
      lineRange: null,
      path,
      threadId: null,
    },
  };
}

describe("SecondaryPanelTabStrip context menu", () => {
  it("shows Open in external browser and Copy URL on browser tabs", async () => {
    const browserTab = makeBrowserTab();
    const fileTab = makeFileTab();

    render(
      <SecondaryPanelTabStrip
        activeTabId={browserTab.tab.id}
        tabs={[browserTab, fileTab]}
        onReorderTab={vi.fn()}
        usesDesktopChrome={false}
        isPanelOpen={true}
      />,
    );

    fireEvent.contextMenu(screen.getByText("Docs"), { button: 2 });

    await screen.findByRole("menu", { name: "Docs tab actions" });

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    );
    expect(mockShellOpenExternal).toHaveBeenCalledWith(
      "https://example.com/docs",
    );

    fireEvent.contextMenu(screen.getByText("Docs"), { button: 2 });
    await screen.findByRole("menu", { name: "Docs tab actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy URL" }));
    expect(mockCopyToClipboard).toHaveBeenCalledWith(
      "https://example.com/docs",
      {
        successMessage: "URL copied",
        errorMessage: "Failed to copy URL",
      },
    );
  });

  it("shows Copy file path and Close tab actions on file preview tabs", async () => {
    const browserTab = makeBrowserTab();
    const fileTab = makeFileTab("/repo/src/app.tsx");

    render(
      <SecondaryPanelTabStrip
        activeTabId={fileTab.tab.id}
        tabs={[browserTab, fileTab]}
        onReorderTab={vi.fn()}
        usesDesktopChrome={false}
        isPanelOpen={true}
      />,
    );

    fireEvent.contextMenu(screen.getByText("README.md"), { button: 2 });

    await screen.findByRole("menu", { name: "README.md tab actions" });
    expect(
      screen.queryByRole("menuitem", { name: "Open in external browser" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "Copy file path" }));
    expect(mockCopyToClipboard).toHaveBeenCalledWith("/repo/src/app.tsx", {
      successMessage: "File path copied",
      errorMessage: "Failed to copy file path",
    });

    fireEvent.contextMenu(screen.getByText("README.md"), { button: 2 });
    await screen.findByRole("menu", { name: "README.md tab actions" });
    expect(screen.getByRole("menuitem", { name: "Close tab" })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Close other tabs" }),
    ).toBeTruthy();
  });
});
