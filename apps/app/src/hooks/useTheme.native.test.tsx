// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { NativeShellReporter } from "@/lib/native-shell/NativeShellReporter";
import { reportNativeAppearance, setPreferredTheme } from "./useTheme";

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
  setPreferredTheme("system");
  vi.restoreAllMocks();
});

function canvasPixel(red: number, green: number, blue: number) {
  const context = {
    fillStyle: "",
    fillRect: vi.fn(),
    getImageData: vi.fn(() => ({
      data: new Uint8ClampedArray([red, green, blue, 255]),
    })),
  };

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );

  return context;
}

it("reports the live canvas and selected preference after ready and on changes", () => {
  const shell = installNativeShellForTest({ capabilities: ["appearance"] });
  const context = canvasPixel(12, 34, 56);
  document.body.style.backgroundColor = "rgb(12, 34, 56)";
  render(createElement(MemoryRouter, null, createElement(NativeShellReporter)));
  const messages = shell.messages();
  expect(
    messages.findIndex((message) => message.type === "appearance"),
  ).toBeGreaterThan(messages.findIndex((message) => message.type === "ready"));
  expect(messages).toContainEqual({
    type: "appearance",
    preference: "system",
    scheme: "light",
    canvas: "#0c2238",
  });
  expect(context.fillStyle).toBe("rgb(12, 34, 56)");
  act(() => setPreferredTheme("dark"));
  expect(shell.messages().at(-1)).toEqual({
    type: "appearance",
    preference: "dark",
    scheme: "dark",
    canvas: "#0c2238",
  });
  const count = shell.messages().length;
  act(() => setPreferredTheme("dark"));
  expect(shell.messages()).toHaveLength(count);
  act(() => setPreferredTheme("light"));
  expect(shell.messages().at(-1)).toEqual({
    type: "appearance",
    preference: "light",
    scheme: "light",
    canvas: "#0c2238",
  });
});

it.each([
  { platform: "android" as const, capabilities: ["appearance" as const] },
  { platform: "ios" as const, capabilities: [] },
])("keeps unsupported shells quiet %j", (overrides) => {
  const shell = installNativeShellForTest(overrides);
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  reportNativeAppearance(true);
  expect(shell.messages()).toEqual([]);
  expect(context).not.toHaveBeenCalled();
});

it("reposts the current resolved system scheme rather than forcing a preference", () => {
  const shell = installNativeShellForTest({ capabilities: ["appearance"] });
  canvasPixel(240, 240, 240);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query === "(prefers-color-scheme: dark)",
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  reportNativeAppearance(true);
  expect(shell.messages().at(-1)).toEqual({
    type: "appearance",
    preference: "system",
    scheme: "dark",
    canvas: "#f0f0f0",
  });
});
