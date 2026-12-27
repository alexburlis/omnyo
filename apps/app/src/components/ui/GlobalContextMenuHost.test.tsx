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
  it("offers scoped Select all only inside readable content and copies a selection before focus changes", async () => {
    delete window.omnyoDesktop;
    renderHost({
      children: (
        <>
          <aside data-testid="chrome">Unrelated</aside>
          <article data-pane-content="">
            <span>First</span>
            <span>Second</span>
          </article>
        </>
      ),
    });
    const chrome = screen.getByTestId("chrome");
    fireEvent.contextMenu(chrome, { button: 2 });

    const chromeMenu = await screen.findByRole("menu", {
      name: "Omnyo actions",
    });

    expect(screen.queryByRole("menuitem", { name: "Select all" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Reload" })).toBeTruthy();
    fireEvent.keyDown(chromeMenu, { key: "Escape" });

    const text = screen.getByText("First");
    const selection = document.getSelection()!;
    selection.selectAllChildren(text);
    expect(fireEvent.contextMenu(text, { button: 2 })).toBe(false);
    await screen.findByRole("menu", { name: "Omnyo actions" });
    selection.removeAllRanges();
    fireEvent.click(
      screen.getByRole("menuitem", { name: /^Copy\s*(?:⌘C|Ctrl\+C)$/ }),
    );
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

  it("renders custom HTML glass menus on macOS desktop instead of calling showContextMenu and leaves text editing native", async () => {
    document.documentElement.dataset.desktopPlatform = "macos";
    const show = vi.fn(async () => null);
    window.omnyoDesktop!.showContextMenu = show;
    renderHost({
      children: (
        <>
          <div>Workspace</div>
          <article>Selected text</article>
          <textarea />
        </>
      ),
    });
    fireEvent.contextMenu(screen.getByText("Workspace"), {
      button: 2,
      clientX: 21,
      clientY: 45,
    });
    const menu = await screen.findByRole("menu", { name: "Omnyo actions" });
    expect(menu.hasAttribute("data-omnyo-context-menu")).toBe(true);
    expect(show).not.toHaveBeenCalled();
    expect(screen.queryByRole("menuitem", { name: "Select all" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /Reload/ })).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });

    const article = screen.getByText("Selected text");
    const selection = document.getSelection()!;
    selection.selectAllChildren(article);
    expect(
      fireEvent.contextMenu(article, {
        button: 2,
        clientX: 30,
        clientY: 60,
      }),
    ).toBe(false);
    await screen.findByRole("menu", { name: "Omnyo actions" });
    expect(
      screen.getByRole("menuitem", { name: /^Copy\s*(?:⌘C|Ctrl\+C)$/ }),
    ).toBeTruthy();
    expect(show).not.toHaveBeenCalled();
    selection.removeAllRanges();

    expect(
      fireEvent.contextMenu(screen.getByRole("textbox"), { button: 2 }),
    ).toBe(true);
    expect(show).not.toHaveBeenCalled();
  });

  it("uses the custom HTML menu for a real link in macOS chrome", async () => {
    document.documentElement.dataset.desktopPlatform = "macos";
    const desktop = window.omnyoDesktop;

    if (!desktop) throw new Error("Missing test desktop bridge");

    const show = vi.fn<NonNullable<typeof desktop.showContextMenu>>(
      async () => null,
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

    const menu = await screen.findByRole("menu", { name: "Web link actions" });
    expect(menu.hasAttribute("data-omnyo-context-menu")).toBe(true);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    );
    expect(mockDesktopOpenExternalUrl).toHaveBeenCalledWith(
      "https://example.com/docs",
    );
    expect(show).not.toHaveBeenCalled();
  });

  it("opens custom image and video menus and elevates image menus above the lightbox", async () => {
    renderHost({
      children: (
        <>
          <img
            src="https://example.com/photo.png"
            alt="Photo"
            data-testid="content-img"
          />
          <div data-media-viewer="">
            <img
              src="https://example.com/full.png"
              alt="Lightbox photo"
              data-testid="lightbox-img"
            />
          </div>
          <img
            src="https://example.com/icon.png"
            alt=""
            aria-hidden="true"
            data-testid="decorative-img"
          />
          <video src="https://example.com/clip.mp4" data-testid="video" />
        </>
      ),
    });

    fireEvent.contextMenu(screen.getByTestId("content-img"), { button: 2 });
    const imgMenu = await screen.findByRole("menu", { name: "Image actions" });
    expect(screen.getByRole("menuitem", { name: "Copy image" })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Copy image link" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Open image in external browser" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Save image…" })).toBeTruthy();
    expect(imgMenu.className).not.toContain("z-[110]");
    fireEvent.keyDown(imgMenu, { key: "Escape" });

    fireEvent.contextMenu(screen.getByTestId("lightbox-img"), { button: 2 });

    const lightboxMenu = await screen.findByRole("menu", {
      name: "Image actions",
    });

    expect(lightboxMenu.className).toContain("z-[110]");
    fireEvent.keyDown(lightboxMenu, { key: "Escape" });

    fireEvent.contextMenu(screen.getByTestId("decorative-img"), { button: 2 });

    const surfaceMenu = await screen.findByRole("menu", {
      name: "Omnyo actions",
    });

    fireEvent.keyDown(surfaceMenu, { key: "Escape" });

    const videoEl = screen.getByTestId("video") as HTMLVideoElement;
    fireEvent.contextMenu(videoEl, { button: 2 });

    const videoMenu = await screen.findByRole("menu", {
      name: "Video actions",
    });

    expect(screen.getByRole("menuitem", { name: "Play" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Mute" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
    expect(videoEl.muted).toBe(true);
    fireEvent.keyDown(videoMenu, { key: "Escape" });
  });

  it("allows right-clicking a second target immediately while another context menu is open", async () => {
    renderHost({
      children: (
        <>
          <a href="https://example.com/one" data-testid="link-one">
            One
          </a>
          <a href="mailto:two@example.com" data-testid="link-two">
            Two
          </a>
        </>
      ),
    });

    fireEvent.contextMenu(screen.getByTestId("link-one"), {
      button: 2,
      clientX: 10,
      clientY: 20,
    });
    await screen.findByRole("menu", { name: "Web link actions" });

    expect(document.body.style.pointerEvents).not.toBe("none");

    fireEvent.contextMenu(screen.getByTestId("link-two"), {
      button: 2,
      clientX: 200,
      clientY: 140,
    });
    await screen.findByRole("menu", { name: "Email link actions" });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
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

  it("uses surface actions for inert links and respects input and handled events", async () => {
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

    fireEvent.contextMenu(screen.getByTestId("img"), { button: 2 });
    const imgMenu = await screen.findByRole("menu", { name: "Image actions" });
    expect(screen.getByRole("menuitem", { name: "Copy image" })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Open image in external browser" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Open in external browser" }),
    ).toBeTruthy();
    fireEvent.keyDown(imgMenu, { key: "Escape" });

    for (const testId of ["input", "handled-link"]) {
      fireEvent.contextMenu(screen.getByTestId(testId), { button: 2 });
      expect(screen.queryByRole("menu")).toBeNull();
    }
  });
});
