import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: vi.fn(),
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  nativeImage: { createFromPath: vi.fn(), createFromDataURL: vi.fn() },
  screen: { getCursorScreenPoint: vi.fn(), getDisplayNearestPoint: vi.fn() },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
}));

import {
  computeMacosGuidanceBounds,
  MACOS_GUIDANCE_PANEL_HEIGHT,
  MACOS_GUIDANCE_PANEL_WIDTH,
  MACOS_PRIVACY_PANE_META,
  renderMacosPermissionGuidanceHtml,
  resolveMacosAppBundleForDrag,
} from "../src/macos-permission-guidance.js";

describe("macos permission guidance", () => {
  it("resolves enclosing Omnyo app bundle from execPath and strips .app suffix", () => {
    const resolved = resolveMacosAppBundleForDrag({
      execPath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      homeDir: "/Users/alex",
      pathExists: (candidate) => candidate === "/Applications/Omnyo.app",
    });

    expect(resolved).toEqual({
      bundlePath: "/Applications/Omnyo.app",
      displayName: "Omnyo",
    });

    const nightly = resolveMacosAppBundleForDrag({
      execPath:
        "/Users/alex/Downloads/Omnyo Nightly.app/Contents/Frameworks/Omnyo Helper.app/Contents/MacOS/Omnyo Helper",
      homeDir: "/Users/alex",
      pathExists: (candidate) =>
        candidate === "/Users/alex/Downloads/Omnyo Nightly.app" ||
        candidate ===
          "/Users/alex/Downloads/Omnyo Nightly.app/Contents/Frameworks/Omnyo Helper.app",
    });

    expect(nightly).toEqual({
      bundlePath: "/Users/alex/Downloads/Omnyo Nightly.app",
      displayName: "Omnyo Nightly",
    });
  });

  it("falls back to /Applications or ~/Applications when running from dev Electron binary", () => {
    const systemApp = resolveMacosAppBundleForDrag({
      execPath:
        "/tmp/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
      homeDir: "/Users/alex",
      pathExists: (candidate) => candidate === "/Applications/Omnyo.app",
    });

    expect(systemApp).toEqual({
      bundlePath: "/Applications/Omnyo.app",
      displayName: "Omnyo",
    });

    const userApp = resolveMacosAppBundleForDrag({
      execPath: "/tmp/Electron.app/Contents/MacOS/Electron",
      homeDir: "/Users/alex",
      pathExists: (candidate) =>
        candidate === "/Users/alex/Applications/Omnyo.app",
    });

    expect(userApp).toEqual({
      bundlePath: "/Users/alex/Applications/Omnyo.app",
      displayName: "Omnyo",
    });

    const missing = resolveMacosAppBundleForDrag({
      execPath: "/tmp/Electron.app/Contents/MacOS/Electron",
      homeDir: "/Users/alex",
      pathExists: () => false,
    });

    expect(missing).toBeNull();
  });

  it("positions the floating panel near bottom-center within the active workArea", () => {
    expect(
      computeMacosGuidanceBounds({
        workArea: { x: 100, y: 25, width: 1400, height: 875 },
      }),
    ).toEqual({
      x: 100 + Math.round((1400 - MACOS_GUIDANCE_PANEL_WIDTH) / 2),
      y: 25 + 875 - MACOS_GUIDANCE_PANEL_HEIGHT - 36,
      width: MACOS_GUIDANCE_PANEL_WIDTH,
      height: MACOS_GUIDANCE_PANEL_HEIGHT,
    });

    expect(
      computeMacosGuidanceBounds({
        workArea: { x: 0, y: 0, width: 400, height: 100 },
      }),
    ).toEqual({
      x: 0,
      y: 0,
      width: MACOS_GUIDANCE_PANEL_WIDTH,
      height: MACOS_GUIDANCE_PANEL_HEIGHT,
    });
  });

  it("exposes System Settings deep links for every macOS privacy pane", () => {
    expect(MACOS_PRIVACY_PANE_META.fullDiskAccess.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    );
    expect(MACOS_PRIVACY_PANE_META.filesAndFolders.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    );
    expect(MACOS_PRIVACY_PANE_META.accessibility.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    );
    expect(MACOS_PRIVACY_PANE_META.screenRecording.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
    expect(MACOS_PRIVACY_PANE_META.microphone.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
    expect(MACOS_PRIVACY_PANE_META.automation.url).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    );
  });

  it("renders strict-CSP floating guidance markup with drag tile and escaped text", () => {
    const html = renderMacosPermissionGuidanceHtml({
      pane: "fullDiskAccess",
      displayName: "Omnyo <Dev>",
      iconDataUrl: "data:image/png;base64,abc",
    });

    expect(html).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"`,
    );
    expect(html).not.toContain("<script");
    expect(html).toContain('data-drag-app-tile="true"');
    expect(html).toContain('draggable="true"');
    expect(html).toContain('data-action="reveal"');
    expect(html).toContain('data-action="dismiss"');
    expect(html).toContain("Drag Omnyo &lt;Dev&gt; into Full Disk Access");
  });
});
