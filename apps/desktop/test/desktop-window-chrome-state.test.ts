import { describe, expect, it, vi } from "vitest";
import { desktopWindowIsFocused } from "../src/desktop-window-chrome-state.js";
import { readSystemAccent } from "../src/desktop-system-accent.js";

const preferences = vi.hoisted(() => ({
  getUserDefault: vi.fn(() => ""),
  getAccentColor: vi.fn(() => "0A84FFFF"),
  getColor: vi.fn(() => "#123ABC"),
}));

vi.mock("electron", () => ({ systemPreferences: preferences }));

describe("macOS window chrome state", () => {
  it("follows the window or its focused sheet", () => {
    expect(
      desktopWindowIsFocused(
        { isFocused: () => true, getChildWindows: () => [] },
        true,
      ),
    ).toBe(true);
    expect(
      desktopWindowIsFocused(
        { isFocused: () => false, getChildWindows: () => [] },
        true,
      ),
    ).toBe(false);
    expect(
      desktopWindowIsFocused(
        {
          isFocused: () => false,
          getChildWindows: () => [{ isFocused: () => true }],
        },
        true,
      ),
    ).toBe(true);
  });
  it("keeps non-Mac windows active regardless of native focus", () => {
    expect(
      desktopWindowIsFocused(
        { isFocused: () => false, getChildWindows: () => [] },
        false,
      ),
    ).toBe(true);
  });
  it("uses Omnyo ink under Multicolor and normalizes a chosen accent", () => {
    preferences.getUserDefault.mockReturnValue("");
    expect(readSystemAccent()).toBeNull();
    preferences.getUserDefault.mockReturnValue("4");
    expect(readSystemAccent()).toEqual({
      accent: "#0a84ff",
      selection: "#123abc",
    });
  });
});
