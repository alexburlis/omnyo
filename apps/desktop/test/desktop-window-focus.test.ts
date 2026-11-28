import { beforeEach, describe, expect, it, vi } from "vitest";
import { OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL } from "../src/desktop-window-command-ipc.js";
import { registerDesktopWindowFocusIpc } from "../src/desktop-window-focus.js";

const mock = vi.hoisted(() => {
  interface FakeSender {
    id: number;
    mainFrame: { url: string };
    isDestroyed(): boolean;
  }

  const listeners = new Map<
    string,
    (event: { sender: FakeSender; senderFrame: { url: string } | null }) => void
  >();

  const window = {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  };

  return {
    listeners,
    window,
    fromWebContents: vi.fn((_sender: FakeSender) => window),
    on: vi.fn(
      (
        channel: string,
        listener: (event: {
          sender: FakeSender;
          senderFrame: { url: string } | null;
        }) => void,
      ) => {
        listeners.set(channel, listener);
      },
    ),
  };
});

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: mock.fromWebContents },
  ipcMain: { on: mock.on },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mock.window.isDestroyed.mockReturnValue(false);
  mock.window.isMinimized.mockReturnValue(false);
  mock.fromWebContents.mockReturnValue(mock.window);
  registerDesktopWindowFocusIpc({
    applicationWindowWebContentsIds: new Set([42, 43]),
    getAllowedAppOrigin: () => "https://app.omnyo.test",
  });
});

function request(
  id: number,
  options?: { url?: string; subframe?: boolean },
) {
  const mainFrame = { url: options?.url ?? "https://app.omnyo.test/thread/1" };

  mock.listeners.get(OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL)?.({
    sender: { id, mainFrame, isDestroyed: () => false },
    senderFrame: options?.subframe ? { url: mainFrame.url } : mainFrame,
  });
}

describe("desktop notification window activation", () => {
  it("restores and focuses the sending application window", () => {
    mock.window.isMinimized.mockReturnValue(true);
    request(42);
    expect(mock.fromWebContents).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 }),
    );
    expect(mock.window.restore).toHaveBeenCalledOnce();
    expect(mock.window.show).toHaveBeenCalledOnce();
    expect(mock.window.focus).toHaveBeenCalledOnce();
    expect(mock.window.restore.mock.invocationCallOrder[0]).toBeLessThan(
      mock.window.show.mock.invocationCallOrder[0]!,
    );
    expect(mock.window.show.mock.invocationCallOrder[0]).toBeLessThan(
      mock.window.focus.mock.invocationCallOrder[0]!,
    );
  });

  it("focuses only the second sender when multiple application windows are registered", () => {
    const secondWindow = {
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    };

    mock.fromWebContents.mockImplementation((sender) => {
      expect(sender.id).toBe(43);

      return secondWindow;
    });
    request(43);
    expect(secondWindow.show).toHaveBeenCalledOnce();
    expect(secondWindow.focus).toHaveBeenCalledOnce();
    expect(secondWindow.restore).not.toHaveBeenCalled();
    expect(mock.window.show).not.toHaveBeenCalled();
    expect(mock.window.focus).not.toHaveBeenCalled();
  });

  it("rejects requests from unregistered web contents, subframes, and foreign origins", () => {
    request(99);
    request(42, { subframe: true });
    request(42, { url: "https://evil.example/" });
    expect(mock.fromWebContents).not.toHaveBeenCalled();
    expect(mock.window.focus).not.toHaveBeenCalled();
  });

  it("ignores a window destroyed before activation", () => {
    mock.window.isDestroyed.mockReturnValue(true);
    request(42);
    expect(mock.window.show).not.toHaveBeenCalled();
    expect(mock.window.focus).not.toHaveBeenCalled();
  });
});
