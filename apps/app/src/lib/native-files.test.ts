import { afterEach, describe, expect, it, vi } from "vitest";
import { hasNativeFilePaths } from "./native-files";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hasNativeFilePaths", () => {
  it("returns false when no desktop resolver is installed", () => {
    vi.stubGlobal("window", {});

    expect(
      hasNativeFilePaths([new File(["x"], "shot.png", { type: "image/png" })]),
    ).toBe(false);
  });

  it("uses the synchronous desktop fast-path when available", () => {
    const hasNativePaths = vi.fn(() => false);
    vi.stubGlobal("window", {
      omnyoDesktop: {
        platform: "macos",
        hasNativePaths,
        resolveNativeFiles: vi.fn(),
      },
    });

    const files = [new File(["x"], "shot.png", { type: "image/png" })];

    expect(hasNativeFilePaths(files)).toBe(false);
    expect(hasNativePaths).toHaveBeenCalledWith(files);
  });

  it("falls back to true when the desktop bridge only exposes resolveNativeFiles", () => {
    vi.stubGlobal("window", {
      omnyoDesktop: {
        platform: "macos",
        resolveNativeFiles: vi.fn(),
      },
    });

    expect(
      hasNativeFilePaths([new File(["x"], "shot.png", { type: "image/png" })]),
    ).toBe(true);
  });
});
