// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { focusWithKeyboard } from "@/test/keyboard-focus";
import { useIsBrowserDimmingModalOpen } from "@/hooks/useBrowserDimmingModal";
import type { SplitSide } from "@/lib/split-layout";
import {
  PaneArrangementButton,
  resolvePaneArrangementLabel,
} from "./PaneMaximizeButton";

const noop = () => {};

function BrowserOverlayProbe() {
  return (
    <span data-testid="browser-overlay-state">
      {useIsBrowserDimmingModalOpen() ? "hidden" : "visible"}
    </span>
  );
}

function renderButton(
  isFullScreen: boolean,
  onToggleFullScreen: () => void = noop,
  onMoveToSide?: (side: SplitSide) => void,
) {
  return render(
    <TooltipProvider delayDuration={0}>
      <PaneArrangementButton
        command="panel.fullScreen.toggle"
        isFullScreen={isFullScreen}
        onToggleFullScreen={onToggleFullScreen}
        onMoveToSide={onMoveToSide}
        shortcut={{ ariaKeyshortcuts: "Meta+Shift+E", label: "⌘⇧E" }}
      />
      <BrowserOverlayProbe />
    </TooltipProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.omnyoDesktop;
});

describe("PaneArrangementButton", () => {
  it("renders a keyboard-focusable native button that maximizes a web pane", () => {
    const onToggle = vi.fn();
    renderButton(false, onToggle);

    const button = screen.getByRole("button", {
      name: "Maximize pane (⌘⇧E)",
    });

    expect(button.getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+E");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("restores a web split on click and uses the clear tooltip copy", async () => {
    const onToggle = vi.fn();
    renderButton(true, onToggle);

    const button = screen.getByRole("button", {
      name: "Restore split (⌘⇧E)",
    });

    expect(button.getAttribute("aria-pressed")).toBe("true");

    focusWithKeyboard(button);
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("tooltip")
          .some((tooltip) => tooltip.textContent?.includes("Restore split")),
      ).toBe(true);
    });

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("shows only Omnyo's supported split arrangement actions on hover", () => {
    vi.useFakeTimers();
    const onMoveToSide = vi.fn();
    renderButton(false, noop, onMoveToSide);

    const button = screen.getByRole("button", {
      name: "Maximize pane (⌘⇧E)",
    });

    fireEvent.pointerEnter(button);
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.preview - 1));
    expect(screen.queryByRole("menu", { name: "Pane arrangement" })).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    const menu = screen.getByRole("menu", { name: "Pane arrangement" });
    expect(menu.textContent).toContain("Maximize pane");
    expect(menu.textContent).toContain("Move");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Maximize pane⌘⇧E", "", "", "", ""]);

    for (const side of ["left", "right", "top", "bottom"]) {
      const action = screen.getByRole("menuitem", {
        name: `Move ${side}`,
      });

      expect(
        action.querySelector(`[data-pane-arrangement-glyph="${side}"]`),
      ).not.toBeNull();
      expect(action.className).toContain("cursor-pointer");
    }

    expect(
      screen.getByRole("menuitem", { name: /Maximize pane/ }).className,
    ).toContain("cursor-default");

    fireEvent.click(screen.getByRole("menuitem", { name: "Move left" }));
    expect(onMoveToSide).toHaveBeenCalledWith("left");
  });

  it("keeps the arrangement menu open for keyboard focus and enters it with Arrow Down", () => {
    vi.useFakeTimers();
    const onMoveToSide = vi.fn();
    renderButton(false, noop, onMoveToSide);

    const button = screen.getByRole("button", {
      name: "Maximize pane (⌘⇧E)",
    });

    fireEvent.focus(button);
    const menu = screen.getByRole("menu", { name: "Pane arrangement" });
    act(() => vi.advanceTimersByTime(150));
    expect(menu.isConnected).toBe(true);

    fireEvent.keyDown(button, { key: "ArrowDown" });
    act(() => vi.advanceTimersByTime(0));
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: /Maximize pane/ }),
    );

    const moveBottom = screen.getByRole("menuitem", { name: "Move bottom" });
    moveBottom.focus();
    moveBottom.click();
    expect(onMoveToSide).toHaveBeenCalledWith("bottom");
  });

  it("keeps the menu closed while the pointer only passes over the button", () => {
    vi.useFakeTimers();
    renderButton(false);

    const button = screen.getByRole("button", {
      name: "Maximize pane (⌘⇧E)",
    });

    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);

    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByRole("menu", { name: "Pane arrangement" })).toBeNull();
  });

  it("preserves full-screen copy in every desktop app context", async () => {
    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "linux",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);
    renderButton(false);

    const button = screen.getByRole("button", {
      name: "Full Screen (⌘⇧E)",
    });

    fireEvent.focus(button);
    const menu = await screen.findByRole("menu", { name: "Pane arrangement" });
    expect(
      screen.getByRole("menuitem", { name: /Full Screen/ }),
    ).not.toBeNull();
    expect(menu.textContent).not.toContain("Maximize pane");
  });

  it("hides the native desktop browser while the arrangement menu can cover it", () => {
    vi.useFakeTimers();

    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);
    renderButton(false);
    expect(screen.getByTestId("browser-overlay-state").textContent).toBe(
      "visible",
    );

    const trigger = screen.getByRole("button", {
      name: "Full Screen (⌘⇧E)",
    });

    fireEvent.pointerEnter(trigger);
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.preview));

    const menu = screen.getByRole("menu", {
      name: "Pane arrangement",
    });

    fireEvent.pointerLeave(trigger);
    fireEvent.pointerEnter(menu);
    expect(screen.getByTestId("browser-overlay-state").textContent).toBe(
      "hidden",
    );

    fireEvent.pointerLeave(menu);
    act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.close - 1));
    expect(screen.getByTestId("browser-overlay-state").textContent).toBe(
      "hidden",
    );
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId("browser-overlay-state").textContent).toBe(
      "visible",
    );
  });
});

describe("resolvePaneArrangementLabel", () => {
  it.each([
    [false, false, "Maximize pane"],
    [false, true, "Restore split"],
    [true, false, "Full Screen"],
    [true, true, "Exit Full Screen"],
  ] as const)(
    "resolves desktop=%s fullScreen=%s as %s",
    (isDesktopApp, isFullScreen, expected) => {
      expect(resolvePaneArrangementLabel({ isDesktopApp, isFullScreen })).toBe(
        expected,
      );
    },
  );
});
