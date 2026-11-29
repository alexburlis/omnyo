import { ipcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerDesktopClipboardIpc } from "../src/desktop-clipboard.js";
import { OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL } from "../src/desktop-window-command-ipc.js";
import { asFakeIpcMain, createFakeIpcEvent } from "./helpers/fake-electron.js";

const mock = vi.hoisted(() => ({
  write: vi.fn(async (_items: unknown[]) => {}),
  writeText: vi.fn(async (_text: string) => {}),
}));

vi.mock("electron", async () => {
  const { createFakeIpcMain } = await import("./helpers/fake-electron.js");

  return {
    clipboard: { write: mock.write, writeText: mock.writeText },
    ClipboardItem: class {
      constructor(readonly items: Record<string, string>) {}
    },
    ipcMain: createFakeIpcMain(),
  };
});

const fakeIpc = asFakeIpcMain(ipcMain);

beforeEach(() => {
  vi.clearAllMocks();
  registerDesktopClipboardIpc({
    applicationWindowWebContentsIds: new Set([42]),
    getAllowedAppOrigin: () => "https://app.omnyo.test",
  });
});

function request(
  id: number,
  payload: unknown,
  options?: { url?: string; subframe?: boolean },
): Promise<unknown> {
  return fakeIpc.invoke(
    OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
    createFakeIpcEvent(id, {
      url: options?.url ?? "https://app.omnyo.test/thread/1",
      subframe: options?.subframe,
    }),
    payload,
  );
}

describe("desktop clipboard writes", () => {
  it("writes plain text for an application window", async () => {
    await request(42, { text: "plain" });
    expect(mock.writeText).toHaveBeenCalledWith("plain");
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("writes plain and HTML representations as one clipboard item", async () => {
    await request(42, { text: "plain", html: "<b>rich</b>" });
    expect(mock.write).toHaveBeenCalledWith([
      { items: { "text/plain": "plain", "text/html": "<b>rich</b>" } },
    ]);
  });

  it("rejects writes from other web contents, subframes, and foreign origins", async () => {
    await expect(request(99, { text: "plain" })).rejects.toThrow(
      "Clipboard writes are limited to Omnyo windows",
    );
    await expect(
      request(42, { text: "plain" }, { subframe: true }),
    ).rejects.toThrow("Clipboard writes are limited to Omnyo windows");
    await expect(
      request(42, { text: "plain" }, { url: "https://evil.example/" }),
    ).rejects.toThrow("Clipboard writes are limited to Omnyo windows");
    expect(mock.writeText).not.toHaveBeenCalled();
  });

  it("rejects malformed content", async () => {
    await expect(request(42, { text: 1 })).rejects.toThrow();
    await expect(request(42, { text: "plain", image: "x" })).rejects.toThrow();
    expect(mock.writeText).not.toHaveBeenCalled();
    expect(mock.write).not.toHaveBeenCalled();
  });
});
