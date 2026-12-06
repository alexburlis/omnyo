// @vitest-environment jsdom

import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  MemoryRouter,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  defaultAppSettings,
  type AppDefaultKeybinding,
  type KeyboardCommandId,
} from "@omnyo/domain";
import {
  AppCommandProvider,
  useAppCommandRunner,
  type AppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { resetAppRouteHistoryForTest } from "@/lib/app-route-history";
import { browserPlatform, presentAppShortcut } from "@/lib/app-keybindings";
import { HistoryCommandHandlers } from "./HistoryCommandHandlers";
import { HistoryMouseButtonHandler } from "./HistoryMouseButtonHandler";

const mocks = vi.hoisted(() => {
  function webBinding(
    command: "history.back" | "history.forward",
    key: string,
  ): AppDefaultKeybinding {
    return {
      command,
      desktopOnly: false,
      shortcut: {
        key,
        mod: true,
        meta: false,
        control: false,
        alt: false,
        shift: false,
      },
      when: { all: ["mainSurface"], none: ["modalOpen", "browserFocus"] },
    };
  }

  return {
    backBinding: webBinding("history.back", "["),
    forwardBinding: webBinding("history.forward", "]"),
    closeMobileSidebar: vi.fn(),
  };
});

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: { ...defaultAppSettings },
      keybindings: [mocks.backBinding, mocks.forwardBinding],
      defaultKeybindings: [mocks.backBinding, mocks.forwardBinding],
    },
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  getOmnyoDesktopInfo: () => null,
}));

vi.mock("@/components/ui/sidebar.js", () => ({
  useCloseMobileSidebar: () => mocks.closeMobileSidebar,
}));

const harness: {
  runner: AppCommandRunner | null;
  navigate: NavigateFunction | null;
} = { runner: null, navigate: null };

function Harness() {
  const runner = useAppCommandRunner();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    harness.runner = runner;
    harness.navigate = navigate;
  }, [navigate, runner]);

  return (
    <>
      <HistoryCommandHandlers />
      <HistoryMouseButtonHandler />
      <SidebarHistoryNavigationControls />
      <span data-testid="location">{location.pathname}</span>
    </>
  );
}

function renderAt(pathname: string) {
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <TooltipProvider>
        <AppCommandProvider>
          <Harness />
        </AppCommandProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function open(pathname: string) {
  act(() => {
    void harness.navigate?.(pathname);
  });
}

function dispatch(command: KeyboardCommandId): boolean {
  let handled = false;
  act(() => {
    handled = harness.runner?.dispatch(command, null) ?? false;
  });

  return handled;
}

function available(command: KeyboardCommandId): boolean {
  return harness.runner?.isCommandAvailable(command, null) ?? false;
}

function pressMouseButton(
  target: Element,
  button: number,
): Record<"mousedown" | "mouseup" | "auxclick", boolean> {
  const prevented = { mousedown: false, mouseup: false, auxclick: false };
  act(() => {
    for (const type of ["mousedown", "mouseup", "auxclick"] as const) {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button,
      });

      target.dispatchEvent(event);
      prevented[type] = event.defaultPrevented;
    }
  });

  return prevented;
}

async function expectPath(pathname: string) {
  await waitFor(() =>
    expect(screen.getByTestId("location").textContent).toBe(pathname),
  );
}

const A = "/projects/proj_1/threads/thr_a";

const B = "/settings";

describe("HistoryCommandHandlers", () => {
  beforeEach(() => {
    mocks.closeMobileSidebar.mockClear();
  });

  afterEach(() => {
    cleanup();
    harness.runner = null;
    harness.navigate = null;
    resetAppRouteHistoryForTest();
  });

  it("moves through the sidebar's route history and closes the mobile sidebar", async () => {
    renderAt(A);

    expect(available("history.back")).toBe(false);
    expect(available("history.forward")).toBe(false);
    expect(dispatch("history.back")).toBe(false);
    expect(dispatch("history.forward")).toBe(false);
    expect(mocks.closeMobileSidebar).not.toHaveBeenCalled();

    open(B);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Go back" })
          .getAttribute("aria-disabled") === "true",
      ).toBe(false),
    );
    expect(available("history.back")).toBe(true);
    expect(available("history.forward")).toBe(false);

    expect(dispatch("history.back")).toBe(true);
    await expectPath(A);
    expect(mocks.closeMobileSidebar).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Go forward" })
          .getAttribute("aria-disabled") === "true",
      ).toBe(false),
    );
    expect(dispatch("history.back")).toBe(false);

    expect(dispatch("history.forward")).toBe(true);
    await expectPath(B);
    expect(mocks.closeMobileSidebar).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Go forward" })
          .getAttribute("aria-disabled") === "true",
      ).toBe(true),
    );
    expect(dispatch("history.forward")).toBe(false);
  });

  it("shows each sidebar arrow's shortcut in its tooltip", async () => {
    renderAt(A);
    open(B);
    const back = screen.getByRole("button", { name: "Go back" });
    const forward = screen.getByRole("button", { name: "Go forward" });
    const backDefinition = mocks.backBinding.shortcut;
    const forwardDefinition = mocks.forwardBinding.shortcut;

    if (backDefinition === null || forwardDefinition === null) {
      throw new Error("Expected default shortcuts for history commands");
    }

    const backShortcut = presentAppShortcut(backDefinition, browserPlatform());

    const forwardShortcut = presentAppShortcut(
      forwardDefinition,
      browserPlatform(),
    );

    expect(back.getAttribute("aria-keyshortcuts")).toBe(
      backShortcut.ariaKeyshortcuts,
    );
    expect(forward.getAttribute("aria-keyshortcuts")).toBe(
      forwardShortcut.ariaKeyshortcuts,
    );

    await waitFor(() =>
      expect(back.getAttribute("aria-disabled") === "true").toBe(false),
    );
    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focus(back);

    await waitFor(() => {
      const [tooltip] = screen.queryAllByRole("tooltip");
      expect(tooltip?.textContent?.trim()).toBe(backShortcut.label);
      expect(tooltip?.querySelector("kbd")?.textContent).toBe(
        backShortcut.label,
      );
    });
  });

  it("runs Back and Forward from the mouse's side buttons", async () => {
    renderAt(A);
    open(B);
    await waitFor(() => expect(available("history.back")).toBe(true));

    expect(pressMouseButton(document.body, 3)).toEqual({
      mousedown: true,
      mouseup: true,
      auxclick: true,
    });
    await expectPath(A);
    expect(mocks.closeMobileSidebar).toHaveBeenCalledTimes(1);

    pressMouseButton(document.body, 4);
    await expectPath(B);
    expect(mocks.closeMobileSidebar).toHaveBeenCalledTimes(2);
  });

  it("leaves the other mouse buttons alone", () => {
    renderAt(A);
    open(B);

    for (const button of [0, 1, 2]) {
      expect(pressMouseButton(document.body, button)).toEqual({
        mousedown: false,
        mouseup: false,
        auxclick: false,
      });
    }

    expect(screen.getByTestId("location").textContent).toBe(B);
  });

  it("blocks the side buttons without navigating while a modal or the embedded browser owns input", async () => {
    renderAt(A);
    open(B);
    await waitFor(() => expect(available("history.back")).toBe(true));

    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(pressMouseButton(modal, 3)).toEqual({
      mousedown: true,
      mouseup: true,
      auxclick: true,
    });
    modal.remove();

    const browser = document.createElement("div");
    browser.setAttribute("data-app-browser", "");
    document.body.append(browser);
    expect(pressMouseButton(browser, 3).mouseup).toBe(true);
    browser.remove();

    expect(screen.getByTestId("location").textContent).toBe(B);
    expect(mocks.closeMobileSidebar).not.toHaveBeenCalled();
  });

  it("shows both shortcuts beside the arrows while the modifier is held", () => {
    const platform = vi
      .spyOn(navigator, "platform", "get")
      .mockReturnValue("MacIntel");

    renderAt(A);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const hints = () =>
      document.querySelectorAll("[data-sidebar-history-shortcut-hints] kbd");

    try {
      expect(hints()).toHaveLength(0);
      fireEvent.keyDown(window, { key: "Meta", metaKey: true });
      act(() => {
        vi.advanceTimersByTime(4_001);
      });
      expect(hints()).toHaveLength(2);
      fireEvent.keyUp(window, { key: "Meta" });
      expect(hints()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      platform.mockRestore();
    }
  });
});
