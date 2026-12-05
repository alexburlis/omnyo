import { describe, expect, it } from "vitest";
import {
  LAST_APPEARANCE_STORAGE_KEY,
  readLastAppearance,
  resolveNativeScheme,
  resolveThemeMode,
  writeLastAppearance,
  type ThemePreferenceStorage,
} from "./theme-preference";

function memoryStorage(
  initial: Record<string, string> = {},
): ThemePreferenceStorage {
  const data = new Map(Object.entries(initial));

  return {
    getString: (key) => data.get(key),
    set: (key, value) => void data.set(key, value),
  };
}

const dark = { preference: "dark", scheme: "dark", canvas: "#222222" } as const;

const system = { ...dark, preference: "system" } as const;

describe("native appearance", () => {
  it("follows the system before the page sends an appearance", () => {
    expect(resolveThemeMode(null, "light")).toBe("light");
    expect(resolveThemeMode(null, "dark")).toBe("dark");
    expect(resolveNativeScheme(null)).toBe("unspecified");
  });

  it("uses the explicit web preference and restores it on launch", () => {
    const storage = memoryStorage();
    writeLastAppearance(storage, dark);
    const restored = readLastAppearance(storage);
    expect(restored).toEqual(dark);
    expect(resolveThemeMode(restored, "light")).toBe("dark");
    expect(resolveNativeScheme(restored)).toBe("dark");
    expect(storage.getString(LAST_APPEARANCE_STORAGE_KEY)).toBe(
      JSON.stringify(dark),
    );
  });

  it("lets the system change without forcing the WebView's color scheme", () => {
    expect(resolveNativeScheme(system)).toBe("unspecified");
    expect(resolveThemeMode(system, "light")).toBe("light");
    expect(resolveThemeMode(system, "dark")).toBe("dark");
  });

  it.each(["purple", '{"scheme":"dark","canvas":"transparent"}'])(
    "ignores an invalid previous payload %s",
    (value) => {
      const storage = memoryStorage({ [LAST_APPEARANCE_STORAGE_KEY]: value });
      expect(readLastAppearance(storage)).toBeNull();
    },
  );
});
