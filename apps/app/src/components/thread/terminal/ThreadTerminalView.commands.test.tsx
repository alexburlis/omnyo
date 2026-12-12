// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextType } from "react";
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import {
  AppCommandProvider,
  useIndexedAppCommandHandlers,
} from "@/components/commands/AppCommandProvider";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { ThreadTerminalView } from "./ThreadTerminalView";

const state = vi.hoisted(() => ({
  input: vi.fn(),
  acknowledged: vi.fn(),
  onMessage: null as ((message: unknown) => void) | null,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: { terminalCopyOnSelect: true } },
  }),
}));

vi.mock("@/hooks/usePluginCommandBindings", () => {
  const main = { all: ["mainSurface"], none: ["modalOpen"] };

  const exact = (
    command: string,
    key: string,
    modifiers: { control?: boolean; alt?: boolean; shift?: boolean },
  ) => ({
    command,
    desktopOnly: false,
    shortcut: {
      key,
      mod: false,
      meta: false,
      control: modifiers.control ?? false,
      alt: modifiers.alt ?? false,
      shift: modifiers.shift ?? false,
    },
    when: main,
  });

  const defaults = [
    exact("sidebar.toggle", "F5", {}),
    exact("notifications.open", "n", { alt: true, shift: true }),
    exact("thread.rename", "1", { control: true, alt: true }),
    exact("thread.archive", "3", { control: true }),
    exact("panel.fullScreen.toggle", "j", { control: true }),
    exact("thread.new", "c", { control: true }),
    exact("thread.shelve", "[", { control: true }),
    exact("app.back", "Escape", {}),
  ];

  return {
    usePluginCommandBindings: () => ({ keybindings: defaults, defaults }),
  };
});

vi.mock("@xterm/addon-webgl", () => {
  throw new Error("WebGL unavailable");
});

vi.mock("@omnyo/client-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/client-core")>()),
  TerminalWebSocketTransport: class {
    constructor(options: { onMessage: (message: unknown) => void }) {
      state.onMessage = options.onMessage;
    }
    sendInput = state.input;
    sendResize() {}
    setVisible() {}
    start() {}
    dispose() {}
    acknowledgeOutput = state.acknowledged;
  },
}));

const appCommands = vi.hoisted(() => ({
  ran: [] as string[],
}));

const BOUND_COMMANDS = [
  "sidebar.toggle",
  "notifications.open",
  "thread.rename",
  "thread.archive",
  "panel.fullScreen.toggle",
  "thread.new",
  "thread.shelve",
  "app.back",
] as const;

function AppCommandSpies() {
  useIndexedAppCommandHandlers(BOUND_COMMANDS, (index) => {
    appCommands.ran.push(BOUND_COMMANDS[index]!);

    return true;
  });

  return null;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 9 }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  appCommands.ran.length = 0;
  state.input.mockClear();
  state.acknowledged.mockClear();
  state.onMessage = null;
});

async function writeOutput(seq: number, text: string) {
  await act(async () => {
    state.onMessage?.({
      type: "output",
      chunk: { seq, dataBase64: btoa(text) },
    });
  });
  await waitFor(() =>
    expect(state.acknowledged).toHaveBeenLastCalledWith(seq + 1),
  );
}

async function mount(
  bridge: ContextType<typeof NativeMenuBridgeContext> = null,
) {
  const view = render(
    <NativeMenuBridgeContext.Provider value={bridge}>
      <AppCommandProvider>
        <AppCommandSpies />
        <ThreadTerminalView
          autoFocus
          isPanelOpen
          session={makeTerminalSession({ status: "running" })}
        />
      </AppCommandProvider>
    </NativeMenuBridgeContext.Provider>,
  );

  const textarea = await waitFor(() => {
    const element = view.container.querySelector<HTMLTextAreaElement>(
      ".xterm-helper-textarea",
    );

    expect(element).not.toBeNull();

    return element!;
  });

  await waitFor(() => expect(state.onMessage).not.toBeNull());
  await writeOutput(0, "ready\r\n");
  textarea.focus();

  return { textarea };
}

const APP_COMMAND_KEYS = [
  {
    init: { key: "F5", code: "F5", keyCode: 116 },
    command: "sidebar.toggle",
  },
  {
    init: { key: "N", code: "KeyN", altKey: true, shiftKey: true, keyCode: 78 },
    command: "notifications.open",
  },
  {
    init: {
      key: "1",
      code: "Digit1",
      ctrlKey: true,
      altKey: true,
      keyCode: 49,
    },
    command: "thread.rename",
  },
  {
    init: { key: "3", code: "Digit3", ctrlKey: true, keyCode: 51 },
    command: "thread.archive",
  },
] as const;

const SHELL_KEYS = [
  { init: { key: "j", code: "KeyJ", ctrlKey: true, keyCode: 74 }, data: "\n" },
  {
    init: { key: "c", code: "KeyC", ctrlKey: true, keyCode: 67 },
    data: "\x03",
  },
  {
    init: { key: "[", code: "BracketLeft", ctrlKey: true, keyCode: 219 },
    data: "\x1b",
  },
  { init: { key: "Escape", code: "Escape", keyCode: 27 }, data: "\x1b" },
] as const;

it.each(["MacIntel", "Linux x86_64"])(
  "on %s, runs bound commands from a focused terminal but leaves shell keys to the shell",
  async (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const { textarea } = await mount();

    for (const { init, command } of APP_COMMAND_KEYS) {
      appCommands.ran.length = 0;
      fireEvent.keyDown(textarea, init);
      expect({ key: init.key, ran: appCommands.ran }).toEqual({
        key: init.key,
        ran: [command],
      });
    }

    expect(state.input).not.toHaveBeenCalled();
    appCommands.ran.length = 0;

    for (const { init } of SHELL_KEYS) {
      fireEvent.keyDown(textarea, init);
    }

    expect(appCommands.ran).toEqual([]);
    expect(state.input.mock.calls.map(([data]) => atob(data))).toEqual(
      SHELL_KEYS.map(({ data }) => data),
    );
  },
);

it("keeps a held command key's repeats out of the shell", async () => {
  const { textarea } = await mount();
  const f5 = { key: "F5", code: "F5", keyCode: 116 };
  fireEvent.keyDown(textarea, f5);

  const repeatsReachedPage = [
    fireEvent.keyDown(textarea, { ...f5, repeat: true }),
    fireEvent.keyDown(textarea, { ...f5, repeat: true }),
  ];

  fireEvent.keyUp(textarea, f5);
  expect(appCommands.ran).toEqual(["sidebar.toggle"]);
  expect(repeatsReachedPage).toEqual([false, false]);
  expect(state.input).not.toHaveBeenCalled();

  const escape = { key: "Escape", code: "Escape", keyCode: 27 };
  fireEvent.keyDown(textarea, escape);
  fireEvent.keyDown(textarea, { ...escape, repeat: true });
  expect(appCommands.ran).toEqual(["sidebar.toggle"]);
  expect(state.input.mock.calls.map(([data]) => atob(data))).toEqual([
    "\x1b",
    "\x1b",
  ]);
});

it("collects the real terminal Copy action from an xterm selection", async () => {
  const { Terminal } = await import("@xterm/xterm");
  const opened = vi.spyOn(Terminal.prototype, "open");

  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const show = vi.fn<Bridge["show"]>().mockResolvedValue(null);
  const reportError = vi.fn<Bridge["reportError"]>();
  const { textarea } = await mount({ show, reportError, navigate: vi.fn() });
  const terminal = opened.mock.instances[0];

  if (!(terminal instanceof Terminal))
    throw new Error("The terminal view did not open xterm");

  act(() => terminal.select(0, 0, 5));
  const screen = textarea.closest(".xterm")?.querySelector(".xterm-screen");

  if (!screen) throw new Error("The terminal screen is missing");

  const trigger = screen.closest("[data-state]");

  if (!trigger) throw new Error("The terminal menu trigger is missing");

  expect(terminal.getSelection()).toBe("ready");
  await waitFor(() =>
    expect(trigger.hasAttribute("data-disabled")).toBe(false),
  );
  fireEvent.contextMenu(screen, { button: 2, clientX: 12, clientY: 16 });
  await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  expect(show.mock.calls[0]?.[0].items).toMatchObject([
    { label: "Copy", enabled: true },
    { label: "Paste", enabled: true },
    { label: "Select all", enabled: true },
  ]);
  expect(reportError).not.toHaveBeenCalled();
});
