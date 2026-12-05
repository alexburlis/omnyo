import { describe, expect, it } from "vitest";
import {
  omnyoDesktopWindowStateSchema,
  omnyoDesktopInfoSchema,
} from "../src/info.js";

const baseInfo = {
  lastCheckedAt: null,
  latestVersion: "0.0.32",
  pendingVersion: null,
  platform: "macos",
  updateAvailable: true,
  updateDownloaded: false,
  version: "0.0.31",
} as const;

describe("omnyoDesktopInfoSchema", () => {
  it("accepts both explicit download state and legacy shell payloads", () => {
    expect(
      omnyoDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "downloading",
      }).success,
    ).toBe(true);
    expect(omnyoDesktopInfoSchema.safeParse(baseInfo).success).toBe(true);
    expect(
      omnyoDesktopInfoSchema.safeParse({
        ...baseInfo,
        lastCheckedAt: "2026-05-21T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown download state", () => {
    expect(
      omnyoDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "available",
      }).success,
    ).toBe(false);
  });

  it("accepts linux", () => {
    expect(
      omnyoDesktopInfoSchema.safeParse({
        ...baseInfo,
        platform: "linux",
      }).success,
    ).toBe(true);
  });

  it("rejects win32", () => {
    expect(
      omnyoDesktopInfoSchema.safeParse({
        ...baseInfo,
        platform: "win32",
      }).success,
    ).toBe(false);
  });
});

describe("desktop window state", () => {
  it("accepts focus and normalized accent fields", () => {
    expect(
      omnyoDesktopWindowStateSchema.safeParse({
        isFullScreen: false,
        isFocused: true,
        systemAccent: { accent: "#0a84ff", selection: "#123abc" },
      }).success,
    ).toBe(true);
    expect(
      omnyoDesktopWindowStateSchema.safeParse({
        isFullScreen: false,
        isFocused: false,
        systemAccent: null,
      }).success,
    ).toBe(true);
  });
  it("rejects non-hex native accents", () => {
    expect(
      omnyoDesktopWindowStateSchema.safeParse({
        isFullScreen: false,
        isFocused: true,
        systemAccent: { accent: "blue", selection: "#123abc" },
      }).success,
    ).toBe(false);
  });
});
