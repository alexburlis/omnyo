// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { InterfaceDetailCommand } from "./InterfaceDetailCommand";
import { InterfaceDetailSetting } from "../settings/InterfaceDetailSetting";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_APP_KEYBINDINGS, type AppCommandId } from "@omnyo/domain";
import { AppCommandProvider, useAppCommandHandler } from "./AppCommandProvider";
import {
  ActionHistoryProvider,
  useActionHistory,
} from "@/components/layout/ActionHistoryProvider";
import { ActionHistoryCommandHandlers } from "@/components/layout/ActionHistoryCommandHandlers";

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  action: vi.fn(),
  received: [] as Array<(command: AppCommandId) => void>,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: { showKeyboardHints: false } },
  }),
}));

vi.mock("@/hooks/usePluginCommandBindings", () => ({
  usePluginCommandBindings: () => ({
    defaults: DEFAULT_APP_KEYBINDINGS,
    keybindings: DEFAULT_APP_KEYBINDINGS.flatMap((binding) =>
      binding.shortcut === null
        ? []
        : [{ ...binding, shortcut: binding.shortcut }],
    ),
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  getOmnyoDesktopInfo: () => ({
    setMenuState: mocks.publish,
    onAppCommand: (callback: (command: AppCommandId) => void) => {
      mocks.received.push(callback);

      return () => {};
    },
  }),
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: vi.fn(), error: vi.fn() },
}));

function Harness({ modal }: { modal: boolean }) {
  const history = useActionHistory();
  useAppCommandHandler("thread.archive", () => {
    mocks.action();

    return true;
  });

  return (
    <>
      {modal ? <div aria-modal="true" /> : null}
      <button
        onClick={() =>
          history.record({
            label: "Archive private title",
            menuLabel: "Archive Chat",
            undo: async () => {},
            redo: async () => {},
          })
        }
      >
        Archive
      </button>
      <input aria-label="Composer" />
    </>
  );
}

function Tree({ modal = false }: { modal?: boolean }) {
  return (
    <MemoryRouter>
      <AppCommandProvider>
        <ActionHistoryProvider>
          <ActionHistoryCommandHandlers />
          <Harness modal={modal} />
        </ActionHistoryProvider>
      </AppCommandProvider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.received.length = 0;
});

it("keeps the illustrated choices, View command and other windows in sync", async () => {
  const command = "interfaceDetail.toggle";
  const key = "omnyo.interfaceDetail";

  const mode = (name: string) =>
    screen.getByRole<HTMLInputElement>("radio", { name });

  const expectMenu = (title: string) =>
    waitFor(() => {
      expect(mocks.publish.mock.lastCall?.[0].commands[command]).toEqual({
        title,
        enabled: true,
      });
    });

  try {
    const controls = (
      <Provider>
        <MemoryRouter>
          <AppCommandProvider>
            <InterfaceDetailCommand />
            <InterfaceDetailSetting />
          </AppCommandProvider>
        </MemoryRouter>
      </Provider>
    );

    const view = render(controls);
    expect(mode("Detailed").checked).toBe(true);
    expect(
      view.container.querySelectorAll("fieldset svg[viewBox='0 0 168 94']"),
    ).toHaveLength(2);
    await expectMenu("Switch to Minimalist UI");
    act(() => mocks.received.at(-1)?.(command));
    expect(localStorage.getItem(key)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply Minimalist" }));
    expect(mode("Minimalist").checked).toBe(true);
    expect(document.documentElement.dataset.interfaceDetail).toBe("minimalist");
    expect(localStorage.getItem(key)).toBe("minimalist");
    await expectMenu("Switch to Detailed UI");
    act(() => mocks.received.at(-1)?.(command));
    fireEvent.click(screen.getByRole("button", { name: "Apply Detailed" }));
    expect(mode("Detailed").checked).toBe(true);
    fireEvent.click(mode("Minimalist"));
    fireEvent.click(screen.getByRole("button", { name: "Apply Minimalist" }));

    const option = (name: string) =>
      screen.getByLabelText<HTMLInputElement>(name);

    const apps = "Keep the app strip expanded";
    const timing = "Show individual step timing";
    expect(option(apps).checked).toBe(true);
    fireEvent.click(option(apps));
    expect(option(apps).checked).toBe(false);
    expect(option(timing).checked).toBe(false);
    fireEvent.click(option("Show running chat context"));
    expect(document.documentElement.dataset.chatContext).toBe("true");
    expect(document.documentElement.dataset.chatAge).toBe("false");
    fireEvent.click(mode("Minimalist"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(option(apps).checked).toBe(false);
    view.unmount();
    render(controls);
    expect(mode("Minimalist").checked).toBe(true);
    expect(option(apps).checked).toBe(false);
    fireEvent.click(mode("Minimalist"));
    fireEvent.click(screen.getByRole("button", { name: "Apply Minimalist" }));
    expect(option(apps).checked).toBe(true);
    expect(document.documentElement.dataset.chatContext).toBe("false");
    localStorage.setItem(key, "detailed");
    fireEvent(
      window,
      new StorageEvent("storage", {
        storageArea: localStorage,
        key,
        newValue: "detailed",
      }),
    );
    expect(mode("Detailed").checked).toBe(true);
    await expectMenu("Switch to Minimalist UI");
  } finally {
    localStorage.removeItem(key);
    localStorage.removeItem("omnyo.interfaceOptions");
  }
});

it("ignores saved folding choices when identifying a customized preset", () => {
  localStorage.setItem(
    "omnyo.interfaceOptions",
    JSON.stringify({
      composer: false,
      idleTerminal: false,
      idleDetails: false,
    }),
  );

  try {
    render(
      <Provider>
        <InterfaceDetailSetting />
      </Provider>,
    );
    expect(screen.getByText("Interface preset")).toBeTruthy();
    expect(screen.queryByText(/Customized/)).toBeNull();
    expect(
      screen.getByLabelText<HTMLInputElement>(
        "Show context usage below the warning threshold",
      ).checked,
    ).toBe(true);
  } finally {
    localStorage.removeItem("omnyo.interfaceOptions");
  }
});

it("changes each detail independently and asks before restoring Detailed", () => {
  render(
    <Provider>
      <MemoryRouter>
        <AppCommandProvider>
          <InterfaceDetailCommand />
          <InterfaceDetailSetting />
        </AppCommandProvider>
      </MemoryRouter>
    </Provider>,
  );

  try {
    fireEvent.click(screen.getByText("Customize interface"));
    const choices = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(choices).toHaveLength(21);
    expect(screen.queryByLabelText("Keep the composer expanded")).toBeNull();
    expect(screen.queryByLabelText(/in the collapsed composer/)).toBeNull();

    const machineName = screen.getByLabelText<HTMLInputElement>(
      "Show the default machine name",
    );

    const detailed = choices.map((item) => item !== machineName);
    const checked = () => choices.map((item) => item.checked);
    expect(checked()).toEqual(detailed);

    for (const [index, choice] of choices.entries()) {
      const expected = [...detailed];
      expected[index] = !expected[index];
      fireEvent.click(choice);
      expect(checked()).toEqual(expected);
      fireEvent.click(choice);
      expect(checked()).toEqual(detailed);
    }

    const usage = screen.getByLabelText<HTMLInputElement>("Show account usage");
    fireEvent.click(usage);
    fireEvent.click(machineName);
    fireEvent.click(screen.getByRole("radio", { name: "Detailed" }));
    expect(usage.checked).toBe(false);
    expect(machineName.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Apply Detailed" }));
    expect(checked()).toEqual(detailed);
  } finally {
    localStorage.removeItem("omnyo.interfaceDetail");
    localStorage.removeItem("omnyo.interfaceOptions");
  }
});

it("publishes named app history then yields Undo to native text editing", async () => {
  render(<Tree />);
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  await waitFor(() =>
    expect(mocks.publish.mock.lastCall?.[0].undo).toEqual({
      target: "app",
      title: "Undo Archive Chat",
      enabled: true,
    }),
  );
  const input = screen.getByRole("textbox", { name: "Composer" });
  input.focus();
  fireEvent.input(input, { target: { value: "draft" } });
  await waitFor(() =>
    expect(mocks.publish.mock.lastCall?.[0].undo).toEqual({
      target: "text",
      title: "Undo",
      enabled: true,
    }),
  );
});

it("reads modal state once per desktop menu refresh across chat commands", async () => {
  function ChatCommands({ modal }: { modal: boolean }) {
    useAppCommandHandler("thread.archive", () => true);
    useAppCommandHandler("thread.shelve", () => true);

    return modal ? <div aria-modal="true" /> : null;
  }

  const tree = (modal: boolean) => (
    <AppCommandProvider>
      <ChatCommands modal={modal} />
    </AppCommandProvider>
  );

  const queries = vi.spyOn(document, "querySelector");

  const modalReads = () =>
    queries.mock.calls.filter(([selector]) => selector.includes("aria-modal"));

  const expectCommands = (enabled: boolean) =>
    waitFor(() => {
      const commands = mocks.publish.mock.lastCall?.[0].commands;
      expect(commands?.["thread.archive"].enabled).toBe(enabled);
      expect(commands?.["thread.shelve"].enabled).toBe(enabled);
    });

  try {
    const { rerender } = render(tree(false));
    await expectCommands(true);
    expect(modalReads()).toHaveLength(1);
    rerender(tree(true));
    fireEvent.input(window);
    await expectCommands(false);
    expect(modalReads()).toHaveLength(2);
  } finally {
    queries.mockRestore();
  }
});

it("publishes disabled modal commands and rejects stale native menu dispatch", async () => {
  const { rerender } = render(<Tree />);
  await waitFor(() =>
    expect(
      mocks.publish.mock.lastCall?.[0].commands["thread.archive"].enabled,
    ).toBe(true),
  );
  rerender(<Tree modal />);
  await waitFor(() =>
    expect(
      mocks.publish.mock.lastCall?.[0].commands["thread.archive"].enabled,
    ).toBe(false),
  );
  mocks.received.at(-1)?.("thread.archive");
  expect(mocks.action).not.toHaveBeenCalled();
});
