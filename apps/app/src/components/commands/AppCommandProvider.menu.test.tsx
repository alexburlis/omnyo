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
    expect(mode("Minimalist").checked).toBe(true);
    expect(document.documentElement.dataset.interfaceDetail).toBe("minimalist");
    expect(localStorage.getItem(key)).toBe("minimalist");
    await expectMenu("Switch to Detailed UI");
    act(() => mocks.received.at(-1)?.(command));
    expect(mode("Detailed").checked).toBe(true);
    fireEvent.click(mode("Minimalist"));
    view.unmount();
    render(controls);
    expect(mode("Minimalist").checked).toBe(true);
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
