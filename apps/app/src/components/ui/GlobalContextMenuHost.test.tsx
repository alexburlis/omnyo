// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { createPortal } from "react-dom";
import { Provider, createStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { OmnyoDesktopBrowserApi } from "@omnyo/desktop-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { UrlOpenRoutingProvider } from "@/lib/url-open-routing";
import { GlobalContextMenuHost } from "./GlobalContextMenuHost";
import { NativeDesktopContextMenuProvider } from "./NativeDesktopContextMenuProvider";

const {
  mockShellOpenExternal,
  mockDesktopOpenExternalUrl,
  mockCopyToClipboard,
  mockToastSuccess,
} = vi.hoisted(() => ({
  mockShellOpenExternal: vi.fn(),
  mockDesktopOpenExternalUrl: vi.fn(),
  mockCopyToClipboard: vi.fn().mockResolvedValue(true),
  mockToastSuccess: vi.fn(),
}));

vi.mock("@/lib/native-shell", () => ({
  shellOpenExternal: mockShellOpenExternal,
}));

vi.mock("@/lib/clipboard", () => ({
  copyToClipboardWithToast: mockCopyToClipboard,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    success: mockToastSuccess,
    error: vi.fn(),
  },
}));

function makeDesktopBrowser(): OmnyoDesktopBrowserApi {
  const noop = () => undefined;

  return {
    attach: noop,
    detach: noop,
    navigate: noop,
    goBack: noop,
    goForward: noop,
    reload: noop,
    stop: noop,
    setBounds: noop,
    setVisible: noop,
    onState: () => noop,
    onOpenTab: () => noop,
  };
}

beforeEach(() => {
  window.omnyoDesktop = {
    platform: "macos",
    windowId: 1,
    openExternalUrl: mockDesktopOpenExternalUrl,
    browser: makeDesktopBrowser(),
  } as unknown as typeof window.omnyoDesktop;
});

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
  delete document.documentElement.dataset.desktopPlatform;
  window.localStorage.clear();
  vi.clearAllMocks();
});

function renderHost({
  children,
  openInAppBrowser = null,
}: {
  children: React.ReactNode;
  openInAppBrowser?: ((url: string) => void) | null;
}) {
  const store = createStore();

  return render(
    <Provider store={store}>
      <MemoryRouter>
        <RouteNavigationProvider>
          <NativeDesktopContextMenuProvider>
            <GlobalContextMenuHost />
            <UrlOpenRoutingProvider openInAppBrowser={openInAppBrowser}>
              {children}
            </UrlOpenRoutingProvider>
          </NativeDesktopContextMenuProvider>
        </RouteNavigationProvider>
      </MemoryRouter>
    </Provider>,
  );
}

describe("GlobalContextMenuHost", () => {
  it("offers pane-scoped actions for unclaimed surfaces and copies a selection before focus changes", async () => {
    delete window.omnyoDesktop;
    renderHost({
      children: (
        <>
          <aside>Unrelated</aside>
          <section data-pane-content="">
            <span>First</span>
            <span>Second</span>
          </section>
        </>
      ),
    });
    const text = screen.getByText("First");
    const selection = document.getSelection()!;
    selection.selectAllChildren(text);
    expect(fireEvent.contextMenu(text, { button: 2 })).toBe(false);
    await screen.findByRole("menu", { name: "Omnyo actions" });
    selection.removeAllRanges();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    expect(mockCopyToClipboard.mock.calls[0]?.[0]).toBe("First");
    fireEvent.contextMenu(text, { button: 2 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Select all" }),
    );
    expect(selection.toString()).toBe("FirstSecond");
    selection.removeAllRanges();
  });

  it("handles the Menu key in portaled dialogs without copying URL parameters", async () => {
    delete window.omnyoDesktop;
    const previousUrl = window.location.href;
    const path = "/threads/thr_abc123";

    try {
      window.history.replaceState(null, "", path + "?preview=one#message");
      renderHost({
        children: createPortal(
          <section role="dialog" aria-label="Details">
            <button type="button">Details</button>
          </section>,
          document.body,
        ),
      });
      const button = screen.getByRole("button");
      button.focus();
      expect(fireEvent.keyDown(button, { key: "ContextMenu" })).toBe(false);
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Copy page link" }),
      );
      expect(mockCopyToClipboard.mock.calls[0]?.[0]).toBe(
        window.location.origin + path,
      );
    } finally {
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("opens exactly the innermost menu, including from the keyboard", async () => {
    renderHost({
      children: (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <button type="button">Child</button>
                </ContextMenuTrigger>
                <ContextMenuContent aria-label="Child actions">
                  <ContextMenuItem>Inspect</ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              <input aria-label="Edit" />
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent aria-label="Parent actions">
            <ContextMenuItem>Parent</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ),
    });
    expect(
      fireEvent.contextMenu(screen.getByRole("textbox"), { button: 2 }),
    ).toBe(true);
    const child = screen.getByRole("button");
    child.focus();
    expect(fireEvent.keyDown(child, { key: "F10", shiftKey: true })).toBe(
      false,
    );
    const menu = await screen.findByRole("menu", { name: "Child actions" });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(
      fireEvent.contextMenu(screen.getByText("Inspect"), { button: 2 }),
    ).toBe(false);
    expect(screen.getAllByRole("menu")).toEqual([menu]);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(child));
  });

  it("opens a native surface menu at the pointer and leaves desktop text editing alone", async () => {
    document.documentElement.dataset.desktopPlatform = "macos";
    const show = vi.fn(async () => null);
    window.omnyoDesktop!.showContextMenu = show;
    renderHost({
      children: (
        <>
          <div>Workspace</div>
          <textarea />
        </>
      ),
    });
    fireEvent.contextMenu(screen.getByText("Workspace"), {
      button: 2,
      clientX: 21,
      clientY: 45,
    });
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        x: 21,
        y: 45,
        items: expect.arrayContaining([
          expect.objectContaining({ label: "Select all" }),
        ]),
      }),
    );
    expect(
      fireEvent.contextMenu(screen.getByRole("textbox"), { button: 2 }),
    ).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("uses the desktop bridge for a real link in macOS chrome", async () => {
    document.documentElement.dataset.desktopPlatform = "macos";
    const desktop = window.omnyoDesktop;

    if (!desktop) throw new Error("Missing test desktop bridge");

    const show = vi.fn<NonNullable<typeof desktop.showContextMenu>>(
      async (request) => {
        return (
          request.items.find(
            (item) =>
              item.type === "item" && item.label === "Open in external browser",
          )?.id ?? null
        );
      },
    );

    desktop.showContextMenu = show;

    renderHost({
      children: <a href="https://example.com/docs">External Docs</a>,
    });

    fireEvent.contextMenu(screen.getByRole("link", { name: "External Docs" }), {
      button: 2,
      clientX: 120,
      clientY: 80,
    });

    await waitFor(() =>
      expect(mockDesktopOpenExternalUrl).toHaveBeenCalledWith(
        "https://example.com/docs",
      ),
    );
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]?.[0]).toMatchObject({ x: 120, y: 80 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens web link menu everywhere with external browser, in-app browser, copy, and preference toggle", async () => {
    const openInAppBrowser = vi.fn();

    renderHost({
      openInAppBrowser,
      children: (
        <a href="https://example.com/docs" data-testid="web-link">
          External Docs
        </a>
      ),
    });

    fireEvent.contextMenu(screen.getByTestId("web-link"), {
      button: 2,
      clientX: 120,
      clientY: 80,
    });

    const menu = await screen.findByRole("menu", { name: "Web link actions" });
    expect(menu).toBeTruthy();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    );
    expect(mockDesktopOpenExternalUrl).toHaveBeenCalledWith(
      "https://example.com/docs",
    );

    fireEvent.contextMenu(screen.getByTestId("web-link"), {
      button: 2,
      clientX: 120,
      clientY: 80,
    });
    await screen.findByRole("menu", { name: "Web link actions" });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in in-app browser" }),
    );
    expect(openInAppBrowser).toHaveBeenCalledWith("https://example.com/docs");

    fireEvent.contextMenu(screen.getByTestId("web-link"), {
      button: 2,
      clientX: 120,
      clientY: 80,
    });
    await screen.findByRole("menu", { name: "Web link actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
    expect(mockCopyToClipboard).toHaveBeenCalledWith(
      "https://example.com/docs",
      {
        successMessage: "Link copied",
        errorMessage: "Failed to copy link",
      },
    );

    fireEvent.contextMenu(screen.getByTestId("web-link"), {
      button: 2,
      clientX: 120,
      clientY: 80,
    });
    await screen.findByRole("menu", { name: "Web link actions" });

    const submenuTrigger = screen.getByRole("menuitem", {
      name: "Always open links in",
    });

    fireEvent.click(submenuTrigger);

    const externalDefault = await screen.findByRole("menuitemradio", {
      name: "External browser",
    });

    fireEvent.click(externalDefault);

    await waitFor(() => {
      expect(window.localStorage.getItem("omnyo.openLinksInAppBrowser")).toBe(
        "false",
      );
    });
    expect(mockToastSuccess).toHaveBeenCalledWith(
      "Web links will open in your external browser",
    );
  });

  it("handles mailto, preview links, and internal route links cleanly", async () => {
    renderHost({
      children: (
        <>
          <a href="mailto:hello@example.com?subject=Hi" data-testid="mail-link">
            Email
          </a>
          <a href="/preview/prv_123" data-testid="preview-link">
            Preview
          </a>
          <a href="/threads/thr_abc123" data-testid="route-link">
            Thread
          </a>
        </>
      ),
    });

    fireEvent.contextMenu(screen.getByTestId("mail-link"), { button: 2 });
    await screen.findByRole("menu", { name: "Email link actions" });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy email address" }),
    );
    expect(mockCopyToClipboard).toHaveBeenCalledWith("hello@example.com", {
      successMessage: "Email address copied",
      errorMessage: "Failed to copy email address",
    });

    fireEvent.contextMenu(screen.getByTestId("preview-link"), { button: 2 });
    await screen.findByRole("menu", { name: "Web link actions" });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    );
    expect(mockDesktopOpenExternalUrl).toHaveBeenCalledWith(
      `${window.location.origin}/preview/prv_123`,
    );
    expect(mockShellOpenExternal).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByTestId("route-link"), { button: 2 });
    await screen.findByRole("menu", { name: "Link actions" });
    expect(screen.getByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Open beside" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Copy link" })).toBeTruthy();
  });

  it("uses surface actions for inert links and respects media, editing and handled events", async () => {
    renderHost({
      children: (
        <>
          <a href="#section" data-testid="hash-link">
            Hash
          </a>
          <a
            href="https://example.com"
            aria-disabled="true"
            data-testid="disabled-link"
          >
            Disabled
          </a>
          <a href="https://example.com">
            <img
              src="https://example.com/a.png"
              alt="thumb"
              data-testid="img"
            />
          </a>
          <a href="https://example.com">
            <input defaultValue="edit" data-testid="input" />
          </a>
          <a
            href="https://example.com"
            data-testid="handled-link"
            onContextMenu={(event) => event.preventDefault()}
          >
            Handled
          </a>
        </>
      ),
    });

    for (const id of ["hash-link", "disabled-link"]) {
      fireEvent.contextMenu(screen.getByTestId(id), { button: 2 });
      const menu = await screen.findByRole("menu", { name: "Omnyo actions" });
      fireEvent.keyDown(menu, { key: "Escape" });
    }

    for (const testId of ["img", "input", "handled-link"]) {
      fireEvent.contextMenu(screen.getByTestId(testId), { button: 2 });
      expect(screen.queryByRole("menu")).toBeNull();
    }
  });
});
