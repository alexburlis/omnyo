import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { createSettingsWindowController } from "../src/desktop-settings-window.js";
import type { DesktopBrowserWindow } from "../src/desktop-window-factory.js";

it("reuses one Settings window, including concurrent opens, and recreates it after closing", async () => {
  const first = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    show: vi.fn(),
    focus: vi.fn(),
  });

  const createWindow = vi.fn(
    async () => first as unknown as DesktopBrowserWindow,
  );

  const register = vi.fn();
  const controller = createSettingsWindowController({ createWindow }, register);

  const [a, b] = await Promise.all([
    controller.open("https://omnyo.example/thread/a"),
    controller.open("https://omnyo.example/"),
  ]);

  expect(a).toBe(b);
  expect(createWindow).toHaveBeenCalledTimes(1);
  expect(createWindow).toHaveBeenCalledWith({
    initialUrl: "https://omnyo.example/settings?window=settings",
    stateKey: null,
    role: "settings",
  });
  expect(register).toHaveBeenCalledOnce();
  await controller.open("https://omnyo.example/");
  expect(first.show).toHaveBeenCalledOnce();
  expect(first.focus).toHaveBeenCalledOnce();
  expect(controller.isSettingsWindow(1)).toBe(true);
  first.emit("closed");
  expect(controller.isSettingsWindow(1)).toBe(false);
  await controller.open("https://omnyo.example/");
  expect(createWindow).toHaveBeenCalledTimes(2);
});

it("releases a failed open so a later request can retry", async () => {
  const createWindow = vi
    .fn<() => Promise<DesktopBrowserWindow>>()
    .mockRejectedValue(new Error("load failed"));

  const controller = createSettingsWindowController({ createWindow }, vi.fn());
  await expect(controller.open("https://omnyo.example")).rejects.toThrow(
    "load failed",
  );
  await expect(controller.open("https://omnyo.example")).rejects.toThrow(
    "load failed",
  );
  expect(createWindow).toHaveBeenCalledTimes(2);
});
