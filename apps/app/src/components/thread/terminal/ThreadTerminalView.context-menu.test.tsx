// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { WebLinkContextMenuItems } from "@/components/ui/web-link-context-menu-items";
import { captureTerminalContextMenuState } from "./ThreadTerminalView";

const { mockShellOpenExternal, mockToastSuccess } = vi.hoisted(() => ({
  mockShellOpenExternal: vi.fn(),
  mockToastSuccess: vi.fn(),
}));

vi.mock("@/lib/native-shell", () => ({
  shellOpenExternal: mockShellOpenExternal,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    success: mockToastSuccess,
    error: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("terminal context menu", () => {
  it("captures the logical selection before xterm replaces it on macOS", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (text: string) => ({ width: text.length * 9 }),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function offsetWidth(this: HTMLElement) {
        return this.classList.contains("xterm-char-measure-element")
          ? 288
          : 108;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function offsetHeight(this: HTMLElement) {
        return this.classList.contains("xterm-char-measure-element") ? 18 : 90;
      },
    );
    const { Terminal } = await import("@xterm/xterm");

    const terminal = new Terminal({
      cols: 12,
      rightClickSelectsWord: true,
      rows: 5,
    });

    let capturedSelection = "";

    render(
      <div
        onContextMenuCapture={() => {
          capturedSelection = captureTerminalContextMenuState({
            link: null,
            terminal,
          }).selectionText;
        }}
      >
        <div data-testid="terminal-host" />
      </div>,
    );
    terminal.open(screen.getByTestId("terminal-host"));
    await new Promise<void>((resolve) => {
      terminal.write("alpha bravo charlie", resolve);
    });
    terminal.select(0, 0, 5);

    const terminalScreen = screen
      .getByTestId("terminal-host")
      .querySelector<HTMLElement>(".xterm-screen");

    if (terminalScreen === null) {
      throw new Error("Expected xterm screen");
    }

    terminalScreen.style.padding = "0";
    vi.spyOn(terminalScreen, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 108, 90),
    );
    fireEvent.contextMenu(terminalScreen, {
      button: 2,
      clientX: 18,
      clientY: 27,
    });

    expect(capturedSelection).toBe("alpha");
    expect(terminal.getSelection()).toBe("charlie");
    terminal.dispose();
  });

  it("supports external browser, in-app browser, copy, paste, and select all menu items", async () => {
    window.omnyoDesktop = {
      platform: "macos",
      windowId: 1,
      browser: {} as never,
    } as unknown as typeof window.omnyoDesktop;

    const onOpenExternal = vi.fn();
    const onOpenInAppBrowser = vi.fn();
    const onCopyUrl = vi.fn();
    const onPaste = vi.fn();
    const onSelectAll = vi.fn();

    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div data-testid="terminal-surface">Surface</div>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label="Terminal actions">
          <WebLinkContextMenuItems
            url="https://example.com/terminal"
            onOpenExternal={onOpenExternal}
            onOpenInAppBrowser={onOpenInAppBrowser}
            onCopyUrl={onCopyUrl}
          />
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onPaste}>Paste</ContextMenuItem>
          <ContextMenuItem onSelect={onSelectAll}>Select all</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    fireEvent.contextMenu(screen.getByTestId("terminal-surface"), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Terminal actions" });

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    );
    expect(onOpenExternal).toHaveBeenCalledOnce();

    fireEvent.contextMenu(screen.getByTestId("terminal-surface"), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Terminal actions" });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in in-app browser" }),
    );
    expect(onOpenInAppBrowser).toHaveBeenCalledOnce();

    fireEvent.contextMenu(screen.getByTestId("terminal-surface"), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Terminal actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
    expect(onCopyUrl).toHaveBeenCalledOnce();

    fireEvent.contextMenu(screen.getByTestId("terminal-surface"), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Terminal actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    fireEvent.contextMenu(screen.getByTestId("terminal-surface"), {
      button: 2,
    });
    await screen.findByRole("menu", { name: "Terminal actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Select all" }));

    expect(onPaste).toHaveBeenCalledOnce();
    expect(onSelectAll).toHaveBeenCalledOnce();
  });
});
