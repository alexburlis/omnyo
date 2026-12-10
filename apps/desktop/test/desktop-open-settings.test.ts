import { describe, expect, it, vi } from "vitest";
import { createSettingsOpener } from "../src/desktop-open-settings.js";

function fakeWindow(minimized = false) {
  const calls: string[] = [];

  return {
    calls,
    isMinimized: () => minimized,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
}

function harness(overrides: {
  window?: ReturnType<typeof fakeWindow> | null;
  url?: string | null;
  appLoaded?: boolean;
  createWindow?: (initialUrl: string) => Promise<unknown>;
}) {
  const sent: unknown[] = [];
  const warnings: string[] = [];

  const createWindow = vi.fn(
    overrides.createWindow ?? (async (_initialUrl: string) => undefined),
  );

  const open = createSettingsOpener({
    getApplicationWindow: () => overrides.window ?? null,
    getCurrentWindowUrl: () =>
      overrides.url === undefined ? "http://127.0.0.1:38886/" : overrides.url,
    isAppLoaded: () => overrides.appLoaded ?? true,
    sendOpenSettings: (window) => sent.push(window),
    createWindow,
    logWarning: (message) => warnings.push(message),
  });

  return { open, sent, warnings, createWindow };
}

describe("createSettingsOpener", () => {
  it("restores and focuses a minimized app window before opening Settings in it", () => {
    const window = fakeWindow(true);
    const { open, sent, createWindow } = harness({ window });

    open();

    expect(window.calls).toEqual(["restore", "show", "focus"]);
    expect(sent).toEqual([window]);
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("opens a new app window at /settings when no app window is open", () => {
    const { open, createWindow } = harness({
      url: "https://omnyo.example/projects/p1/threads/t1?x=1",
    });

    open();

    expect(createWindow).toHaveBeenCalledWith("https://omnyo.example/settings");
  });

  it("shows the current startup or error view instead of throwing on a data: URL", () => {
    const url = "data:text/html;charset=utf-8,%3Cp%3ELoading%3C%2Fp%3E";
    const { open, createWindow } = harness({ url, appLoaded: false });

    expect(() => open()).not.toThrow();
    expect(createWindow).toHaveBeenCalledWith(url);
  });

  it("opens one window while a previous open is still loading", async () => {
    let finish = () => {};

    const { open, createWindow } = harness({
      createWindow: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });

    open();
    open();
    expect(createWindow).toHaveBeenCalledTimes(1);

    finish();
    await vi.waitFor(() => {
      open();
      expect(createWindow).toHaveBeenCalledTimes(2);
    });
  });

  it("logs a failed window open and allows a retry", async () => {
    const { open, warnings, createWindow } = harness({
      createWindow: async () => {
        throw new Error("load failed");
      },
    });

    open();
    await vi.waitFor(() => expect(warnings).toEqual(["Error: load failed"]));
    open();
    expect(createWindow).toHaveBeenCalledTimes(2);
  });

  it("does nothing before the app has a window URL", () => {
    const { open, createWindow } = harness({ url: null });

    open();

    expect(createWindow).not.toHaveBeenCalled();
  });
});
