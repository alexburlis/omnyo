// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  type AppDefaultKeybindings,
  type AppKeybindingOverrides,
} from "@omnyo/domain";
import { appCommandTarget } from "@/lib/app-command-targets";
import { AppCommandProvider, useAppCommandHandler } from "./AppCommandProvider";
import { AppCommandShortcutOverlay } from "./AppCommandShortcutOverlay";

const testState = vi.hoisted(() => {
  const shortcut = (key: string, shift = false) => ({
    key,
    mod: true,
    meta: false,
    control: false,
    alt: false,
    shift,
  });

  const when = { all: ["mainSurface"], none: ["modalOpen"] };

  const defaultKeybindings = [
    {
      command: "thread.new",
      desktopOnly: false,
      shortcut: shortcut("o", true),
      when,
    },
    {
      command: "thread.search",
      desktopOnly: false,
      shortcut: shortcut("k"),
      when,
    },
    {
      command: "sidebar.toggle",
      desktopOnly: false,
      shortcut: shortcut("b"),
      when,
    },
  ] as AppDefaultKeybindings;

  return {
    defaultKeybindings,
    keybindingOverrides: [] as AppKeybindingOverrides,
    desktop: null as {
      onShortcutHintInterrupted(listener: () => void): () => void;
    } | null,
    mutate:
      vi.fn<
        (
          overrides: AppKeybindingOverrides,
          options: { onError(): void },
        ) => void
      >(),
    toastSuccess: vi.fn(),
  };
});

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      defaultKeybindings: testState.defaultKeybindings,
      generalSettings: defaultAppSettings,
      keybindingOverrides: testState.keybindingOverrides,
      keybindings: testState.defaultKeybindings,
    },
  }),
}));

vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateKeyboardSettings: () => ({
    isPending: false,
    mutate: testState.mutate,
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  getOmnyoDesktopInfo: () => testState.desktop,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: testState.toastSuccess },
}));

const onNewThread = vi.fn();

const onSearch = vi.fn<() => boolean>(() => true);

function SearchHandler() {
  useAppCommandHandler("thread.search", onSearch);

  return null;
}

function Harness() {
  return (
    <Provider>
      <AppCommandProvider>
        <SearchHandler />
        <button {...appCommandTarget("thread.new")} onClick={onNewThread}>
          New chat
        </button>
        <AppCommandShortcutOverlay />
      </AppCommandProvider>
    </Provider>
  );
}

const commandKey = { key: "Meta", code: "MetaLeft", metaKey: true };

function advanceTime(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function toggleGuide() {
  fireEvent.keyDown(window, { key: "/", metaKey: true });
  fireEvent.keyUp(window, { key: "/" });
}

function holdCommand() {
  fireEvent.keyDown(window, commandKey);
  advanceTime(4001);
}

function releaseCommand() {
  fireEvent.keyUp(window, { ...commandKey, metaKey: false });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 80, 24),
  );
  document.elementFromPoint = (x: number, y: number) =>
    [...document.querySelectorAll("[data-app-command]")].find((element) => {
      const rect = element.getBoundingClientRect();

      return (
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      );
    }) ?? document.body;
  testState.mutate.mockImplementation((overrides) => {
    testState.keybindingOverrides = overrides;
  });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.shortcutOverlay.sheetCollapsed");
  vi.useRealTimers();
  vi.restoreAllMocks();
  testState.mutate.mockReset();
  testState.toastSuccess.mockReset();
  testState.keybindingOverrides = [];
  testState.desktop = null;
  onNewThread.mockReset();
  onSearch.mockClear();
});

describe("AppCommandShortcutOverlay", () => {
  it("shows only badges during a long Command hold", () => {
    render(<Harness />);
    fireEvent.keyDown(window, commandKey);
    advanceTime(4000);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
    advanceTime(10000);

    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
    expect(screen.queryByText(/Show all .* shortcuts/)).toBeNull();
    expect(
      document.querySelector('[data-app-shortcut-badge="thread.new"]')
        ?.textContent,
    ).toBe("⇧⌘O");

    releaseCommand();
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
  });

  it("ignores punctuation, other modifiers, repeats and composition", () => {
    render(<Harness />);

    for (const event of [
      { key: "?" },
      { key: "?", shiftKey: true },
      { key: "/" },
      { key: "/", ctrlKey: true },
      { key: "/", metaKey: true, ctrlKey: true },
      { key: "/", metaKey: true, altKey: true },
      { key: "/", metaKey: true, shiftKey: true },
      { key: "/", metaKey: true, repeat: true },
      { key: "/", metaKey: true, isComposing: true },
    ]) {
      expect(fireEvent.keyDown(window, event)).toBe(true);
      expect(document.querySelector("[data-app-shortcut-overlay]")).toBeNull();
    }
  });

  it("leaves shortcuts in text editors and dialogs alone", () => {
    const { container } = render(
      <>
        <Harness />
        <textarea />
        <div contentEditable="plaintext-only" />
        <div role="textbox" />
      </>,
    );

    for (const target of container.querySelectorAll(
      'textarea, [contenteditable], [role="textbox"]',
    )) {
      expect(fireEvent.keyDown(target, { key: "/", metaKey: true })).toBe(true);
    }

    render(<div role="dialog" aria-modal="true" />);
    toggleGuide();
    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
  });

  it.each(["Win32", "Linux"])("uses Control slash on %s", (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    render(<Harness />);
    toggleGuide();
    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
    fireEvent.keyDown(window, { key: "/", ctrlKey: true });
    expect(screen.getByTestId("app-shortcut-sheet")).toBeDefined();
  });

  it("toggles the full guide with Command slash", () => {
    render(<Harness />);
    toggleGuide();

    const sheet = screen.getByTestId("app-shortcut-sheet");
    expect(sheet.hasAttribute("data-omnyo-portaled-overlay")).toBe(true);
    expect(sheet.textContent).toContain("New chat");
    expect(sheet.textContent).toContain("Search threads");
    expect(sheet.textContent).toContain("Toggle sidebar");
    toggleGuide();
    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
  });

  it("marks the collapsed shortcut control without occluding its full-width wrapper", () => {
    render(<Harness />);
    toggleGuide();
    fireEvent.click(screen.getByRole("button", { name: "Hide shortcut list" }));

    const button = screen.getByRole("button", {
      name: /Show all .* shortcuts/,
    });

    expect(button.hasAttribute("data-omnyo-portaled-overlay")).toBe(true);
    expect(
      button.parentElement?.closest("[data-omnyo-portaled-overlay]"),
    ).toBeNull();
    fireEvent.click(button);
    toggleGuide();
  });

  it("dismisses a toggled sheet on outside press without blocking the target", () => {
    render(<Harness />);
    toggleGuide();
    expect(screen.getByTestId("app-shortcut-sheet")).toBeDefined();

    const button = screen.getByRole("button", { name: "New chat" });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);

    expect(onNewThread).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-app-shortcut-overlay]")).toBeNull();
  });

  it("handles Escape before a focused control can consume it", () => {
    render(<Harness />);
    const button = screen.getByRole("button", { name: "New chat" });
    const onKey = vi.fn((event: Event) => event.stopPropagation());
    button.addEventListener("keydown", onKey);
    fireEvent.keyDown(window, { key: "/", metaKey: true });

    expect(screen.getByTestId("app-shortcut-sheet")).toBeDefined();
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByTestId("app-shortcut-sheet")).toBeNull();
    expect(onKey).not.toHaveBeenCalled();
  });

  it("closes held hints even without a keyup and allows another hold", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "New chat" });
    opener.focus();
    toggleGuide();
    holdCommand();

    const close = screen.getByRole("button", {
      name: "Close keyboard shortcuts",
    });

    close.focus();
    fireEvent.click(close);
    expect(document.querySelector("[data-app-shortcut-overlay]")).toBeNull();
    expect(document.activeElement).toBe(opener);

    holdCommand();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
    releaseCommand();
  });

  it("closes the collapsed control without changing the saved layout", () => {
    render(<Harness />);
    toggleGuide();
    fireEvent.click(screen.getByRole("button", { name: "Hide shortcut list" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Close keyboard shortcuts" }),
    );
    expect(document.querySelector("[data-app-shortcut-overlay]")).toBeNull();

    toggleGuide();
    fireEvent.click(
      screen.getByRole("button", { name: /Show all .* shortcuts/ }),
    );
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
  });

  it("dismisses the shortcut editor before the toggled list", () => {
    render(<Harness />);
    toggleGuide();
    fireEvent.click(screen.getByRole("button", { name: /Toggle sidebar/ }));

    expect(screen.getByTestId("app-shortcut-editor")).toBeDefined();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("app-shortcut-editor")).toBeNull();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
  });

  it("does not show hints after a Cmd tap or Cmd+R", () => {
    render(<Harness />);

    fireEvent.keyDown(window, commandKey);
    releaseCommand();
    advanceTime(4001);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();

    const reloadKey = { key: "r", code: "KeyR", metaKey: true };
    fireEvent.keyDown(window, commandKey);
    fireEvent.keyDown(window, reloadKey);
    fireEvent.keyUp(window, reloadKey);
    fireEvent.keyDown(window, { ...commandKey, repeat: true });
    advanceTime(4001);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
    releaseCommand();

    holdCommand();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
  });

  it("rejects Cmd pressed while a letter is already held", () => {
    render(<Harness />);

    const letterKey = { key: "r", code: "KeyR" };
    fireEvent.keyDown(window, letterKey);
    fireEvent.keyDown(window, commandKey);
    fireEvent.keyUp(window, { ...letterKey, metaKey: true });
    advanceTime(4001);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
    releaseCommand();

    holdCommand();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
  });

  it("cancels a Cmd hold when Electron handles reload before the page sees R", () => {
    const subscription = vi.fn<(listener: () => void) => () => void>();
    const unsubscribe = vi.fn();
    subscription.mockReturnValue(unsubscribe);
    testState.desktop = { onShortcutHintInterrupted: subscription };
    const { unmount } = render(<Harness />);

    fireEvent.keyDown(window, commandKey);
    advanceTime(3999);

    for (const [interrupt] of subscription.mock.calls) act(interrupt);
    advanceTime(4001);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
    releaseCommand();

    holdCommand();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("cancels the hold when the other Cmd key is pressed", () => {
    render(<Harness />);

    fireEvent.keyDown(window, commandKey);
    advanceTime(3999);
    const rightCommandKey = { ...commandKey, code: "MetaRight" };
    fireEvent.keyDown(window, rightCommandKey);
    fireEvent.keyUp(window, rightCommandKey);
    advanceTime(4001);
    expect(screen.queryByTestId("app-shortcut-badges")).toBeNull();
    releaseCommand();

    holdCommand();
    expect(screen.getByTestId("app-shortcut-badges")).toBeDefined();
  });

  it("⌘-clicking a marked control rebinds it in place instead of running it", () => {
    render(<Harness />);
    holdCommand();

    const button = screen.getByRole("button", { name: "New chat" });
    fireEvent.pointerDown(button, { button: 0, metaKey: true });
    fireEvent.mouseDown(button, { button: 0, metaKey: true });
    fireEvent.click(button, { button: 0, metaKey: true });

    expect(onNewThread).not.toHaveBeenCalled();
    const panel = screen.getByTestId("app-shortcut-editor");
    expect(panel.textContent).toContain("New chat");
    expect(panel.hasAttribute("data-omnyo-portaled-overlay")).toBe(true);
    expect(panel.getAttribute("data-omnyo-native-occlusion")).toBe("window");
    expect(document.activeElement).toBe(panel);

    releaseCommand();
    fireEvent.keyDown(window, { key: "j", metaKey: true, shiftKey: true });

    expect(testState.mutate).toHaveBeenCalledTimes(1);
    expect(testState.keybindingOverrides).toEqual([
      {
        command: "thread.new",
        platform: "mac",
        shortcut: {
          key: "j",
          mod: true,
          meta: false,
          control: false,
          alt: false,
          shift: true,
        },
      },
    ]);
    expect(testState.toastSuccess).toHaveBeenCalledWith(
      "New chat is now ⇧ ⌘ J",
    );
    expect(screen.queryByTestId("app-shortcut-editor")).toBeNull();

    fireEvent.click(button);
    expect(onNewThread).toHaveBeenCalledTimes(1);
  });

  it("does not run app commands while recording and asks before replacing a conflict", () => {
    render(<Harness />);
    holdCommand();
    fireEvent.pointerDown(screen.getByRole("button", { name: "New chat" }), {
      button: 0,
      metaKey: true,
    });

    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(onSearch).not.toHaveBeenCalled();
    expect(testState.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("app-shortcut-editor").textContent).toContain(
      "Already used by Search threads",
    );

    fireEvent.click(screen.getByRole("button", { name: "Replace" }));

    expect(testState.keybindingOverrides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          command: "thread.new",
          shortcut: expect.objectContaining({ key: "k", mod: true }),
        }),
        expect.objectContaining({ command: "thread.search", shortcut: null }),
      ]),
    );
  });

  it("edits a command from its sheet row and cancels with Escape", () => {
    render(<Harness />);
    toggleGuide();

    const row = document.querySelector<HTMLElement>(
      '[data-app-shortcut-row="sidebar.toggle"]',
    );

    expect(row).not.toBeNull();
    fireEvent.click(row as HTMLElement);
    expect(screen.getByTestId("app-shortcut-editor").textContent).toContain(
      "Toggle sidebar",
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByTestId("app-shortcut-editor")).toBeNull();
    expect(testState.mutate).not.toHaveBeenCalled();
  });

  it("leaves quick ⌘-clicks alone before the hint delay", () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    const button = screen.getByRole("button", { name: "New chat" });
    fireEvent.pointerDown(button, { button: 0, metaKey: true });
    fireEvent.click(button, { metaKey: true });

    expect(onNewThread).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("app-shortcut-editor")).toBeNull();
  });
});
