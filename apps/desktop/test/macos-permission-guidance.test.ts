import { beforeEach, describe, expect, it, vi } from "vitest";

const electronTestState = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => unknown;

  const instances: Array<{
    id: number;
    showInactive: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    setBounds: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    emit: (event: string, ...args: unknown[]) => void;
    webContents: {
      id: number;
      setWindowOpenHandler: (handler: Handler) => void;
      openHandler: Handler | null;
      on: (event: string, handler: Handler) => void;
      once: (event: string, handler: Handler) => void;
      emit: (event: string, ...args: unknown[]) => void;
    };
  }> = [];

  const ipcHandlers = new Map<string, Set<Handler>>();
  const openExternal = vi.fn();
  const showItemInFolder = vi.fn();

  class MockBrowserWindow {
    id = 77;
    showInactive = vi.fn();
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });
    destroy = vi.fn();
    private destroyed = false;
    isDestroyed = vi.fn(() => this.destroyed);
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setBounds = vi.fn();
    loadURL = vi.fn().mockResolvedValue(undefined);
    private winHandlers = new Map<string, Handler[]>();
    once = vi.fn((event: string, handler: Handler) => {
      this.on(event, (...args: unknown[]) => {
        const list = this.winHandlers.get(event) ?? [];
        const index = list.indexOf(handler);

        if (index !== -1) list.splice(index, 1);

        return handler(...args);
      });
    });
    on = vi.fn((event: string, handler: Handler) => {
      const list = this.winHandlers.get(event) ?? [];
      list.push(handler);
      this.winHandlers.set(event, list);
    });
    emit = (event: string, ...args: unknown[]) => {
      for (const handler of [...(this.winHandlers.get(event) ?? [])]) {
        handler(...args);
      }
    };

    private wcHandlers = new Map<string, Handler[]>();
    webContents: {
      id: number;
      openHandler: Handler | null;
      setWindowOpenHandler: (handler: Handler) => void;
      on: (event: string, handler: Handler) => void;
      once: (event: string, handler: Handler) => void;
      emit: (event: string, ...args: unknown[]) => void;
    };

    constructor() {
      const registerWcHandler = (event: string, handler: Handler) => {
        const list = this.wcHandlers.get(event) ?? [];
        list.push(handler);
        this.wcHandlers.set(event, list);
      };

      this.webContents = {
        id: 901 + instances.length,
        openHandler: null,
        setWindowOpenHandler: vi.fn((handler: Handler) => {
          this.webContents.openHandler = handler;
        }),
        on: vi.fn((event: string, handler: Handler) => {
          registerWcHandler(event, handler);
        }),
        once: vi.fn((event: string, handler: Handler) => {
          registerWcHandler(event, (...args: unknown[]) => {
            const list = this.wcHandlers.get(event) ?? [];
            const index = list.indexOf(handler);

            if (index !== -1) list.splice(index, 1);

            return handler(...args);
          });
        }),
        emit: (event: string, ...args: unknown[]) => {
          for (const handler of [...(this.wcHandlers.get(event) ?? [])]) {
            handler(...args);
          }
        },
      };
      instances.push(this);
    }
  }

  return {
    instances,
    ipcHandlers,
    openExternal,
    showItemInFolder,
    MockBrowserWindow,
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();

  return {
    ...actual,
    existsSync: vi.fn((candidate: string) =>
      String(candidate).endsWith("/Applications/Omnyo.app"),
    ),
  };
});

vi.mock("../src/desktop-system-accent.js", () => ({
  readSystemAccent: () => null,
}));

vi.mock("electron", () => {
  const mockIcon = {
    isEmpty: () => false,
    resize: () => ({
      isEmpty: () => false,
      toDataURL: () => "data:image/png;base64,resized",
    }),
    toDataURL: () => "data:image/png;base64,fallback",
  };

  return {
    BrowserWindow: electronTestState.MockBrowserWindow,
    ipcMain: {
      on: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        const set = electronTestState.ipcHandlers.get(channel) ?? new Set();
        set.add(handler);
        electronTestState.ipcHandlers.set(channel, set);
      }),
      removeListener: vi.fn(
        (channel: string, handler: (...args: unknown[]) => unknown) => {
          electronTestState.ipcHandlers.get(channel)?.delete(handler);
        },
      ),
    },
    nativeImage: {
      createFromPath: vi.fn(() => mockIcon),
      createFromDataURL: vi.fn(() => mockIcon),
    },
    screen: {
      getCursorScreenPoint: vi.fn(() => ({ x: 400, y: 400 })),
      getDisplayNearestPoint: vi.fn(() => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      })),
    },
    shell: {
      openExternal: electronTestState.openExternal,
      showItemInFolder: electronTestState.showItemInFolder,
    },
  };
});

import {
  computeMacosGuidanceBounds,
  createMacosPermissionGuidanceController,
  MACOS_GUIDANCE_PANEL_HEIGHT,
  MACOS_GUIDANCE_PANEL_WIDTH,
  MACOS_PRIVACY_PANE_META,
  MACOS_SPOTLIGHT_SETTINGS_URL,
  renderMacosPermissionGuidanceHtml,
  resolveMacosAppBundleForDrag,
  resolveMacosSpotlightDragPaths,
} from "../src/macos-permission-guidance.js";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
} from "../src/macos-permission-guidance-ipc.js";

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
    expect(html).not.toContain('data-action="check"');
    expect(html).toContain('data-action="dismiss"');
    expect(html).toContain("Drop Omnyo &lt;Dev&gt; into Full Disk Access");
  });
});

describe("createMacosPermissionGuidanceController", () => {
  beforeEach(() => {
    electronTestState.instances.length = 0;
    electronTestState.ipcHandlers.clear();
    electronTestState.openExternal.mockClear();
    electronTestState.showItemInFolder.mockClear();
  });

  it("hardens navigation/popups, shows once across ready-to-show and did-finish-load, starts native drag, and cleans up on dismiss", () => {
    const controller = createMacosPermissionGuidanceController({
      preloadPath: "/tmp/macos-permission-guidance-preload.cjs",
      iconPath: "/tmp/icon.png",
    });

    controller.openSettingsWithGuidance("fullDiskAccess");

    expect(electronTestState.openExternal).toHaveBeenCalledWith(
      MACOS_PRIVACY_PANE_META.fullDiskAccess.url,
    );
    expect(electronTestState.instances).toHaveLength(1);

    const win = electronTestState.instances[0]!;
    expect(win.webContents.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    expect(win.webContents.openHandler?.()).toEqual({ action: "deny" });
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });

    const externalNavEvent = { preventDefault: vi.fn() };
    win.webContents.emit(
      "will-navigate",
      externalNavEvent,
      "file:///Applications/Omnyo.app/",
    );
    expect(externalNavEvent.preventDefault).toHaveBeenCalledTimes(1);

    const htmlNavEvent = { preventDefault: vi.fn() };
    win.webContents.emit(
      "will-navigate",
      htmlNavEvent,
      "data:text/html;charset=utf-8,hi",
    );
    expect(htmlNavEvent.preventDefault).not.toHaveBeenCalled();

    win.webContents.emit("did-finish-load");
    win.emit("ready-to-show");
    expect(win.showInactive).toHaveBeenCalledTimes(1);

    const sender = {
      id: win.webContents.id,
      startDrag: vi.fn(),
    };

    const dragListeners = electronTestState.ipcHandlers.get(
      OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
    );

    expect(dragListeners?.size).toBe(1);

    for (const listener of dragListeners ?? []) {
      listener({ sender });
    }

    expect(sender.startDrag).toHaveBeenCalledWith({
      file: "/Applications/Omnyo.app",
      icon: expect.objectContaining({
        isEmpty: expect.any(Function),
      }),
    });

    controller.dismiss();
    expect(win.close).toHaveBeenCalledTimes(1);
    expect(
      electronTestState.ipcHandlers.get(
        OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
      )?.size ?? 0,
    ).toBe(0);
  });

  it.each(["check", "skip", "preload-error", "drag-error"] as const)(
    "returns %s from the worker panel only, independently of dragging",
    (action) => {
      const onWorkerPanelClosed = vi.fn();

      const controller = createMacosPermissionGuidanceController({
        preloadPath: "/tmp/preload.js",
        iconPath: "/tmp/icon.png",
        onWorkerPanelClosed,
      });

      controller.openSettingsWithGuidance("fullDiskAccess");
      const win = electronTestState.instances[0]!;
      const html = decodeURIComponent(String(win.loadURL.mock.calls[0]?.[0]));
      expect(html).toContain('data-action="check"');
      expect(html).toContain('data-drag-app-tile="true"');
      expect(electronTestState.openExternal).toHaveBeenCalledWith(
        MACOS_PRIVACY_PANE_META.fullDiskAccess.url,
      );
      expect(electronTestState.showItemInFolder).not.toHaveBeenCalled();
      const sender = { id: win.webContents.id, startDrag: vi.fn() };

      const send = (channel: string, id: number, value?: string) => {
        for (const listener of electronTestState.ipcHandlers.get(channel) ?? [])
          listener({ sender: { ...sender, id } }, value);
      };

      send(
        OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
        sender.id + 1,
        "check",
      );

      if (action === "drag-error") {
        sender.startDrag.mockImplementationOnce(() => {
          throw new Error("Cannot drag");
        });
        send(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL, sender.id);
        expect(onWorkerPanelClosed).toHaveBeenCalledExactlyOnceWith(
          "unavailable",
        );

        return;
      }

      send(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL, sender.id);
      expect(sender.startDrag).toHaveBeenCalledWith(
        expect.objectContaining({ file: "/Applications/Omnyo.app" }),
      );
      expect(onWorkerPanelClosed).not.toHaveBeenCalled();

      if (action === "preload-error") win.webContents.emit("preload-error");
      else
        send(
          OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
          sender.id,
          action === "skip" ? undefined : "check",
        );
      expect(onWorkerPanelClosed).toHaveBeenCalledExactlyOnceWith(
        action === "preload-error" ? "unavailable" : action,
      );
      expect(
        electronTestState.ipcHandlers.get(
          OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
        )?.size,
      ).toBe(0);
    },
  );

  it("keeps the selected folders in a separate floating drag panel", () => {
    const controller = createMacosPermissionGuidanceController({
      preloadPath: "/tmp/preload.js",
      iconPath: "/tmp/icon.png",
    });

    controller.openSpotlightSettings(["/tmp", "/Applications"]);
    const panel = electronTestState.instances.at(-1)!;
    const html = decodeURIComponent(String(panel.loadURL.mock.calls[0]?.[0]));
    expect(html).toContain('<div class="title">Search Privacy</div>');
    expect(html).toContain('<div class="tile-name">2 folders</div>');
    expect(html).not.toContain("Show in Finder");
    expect(panel.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
    const startDrag = vi.fn();

    const handlers = electronTestState.ipcHandlers.get(
      OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
    )!;

    for (const handle of handlers) handle({ sender: { id: -1, startDrag } });
    expect(startDrag).not.toHaveBeenCalled();

    for (const handle of handlers)
      handle({ sender: { id: panel.webContents.id, startDrag } });
    expect(startDrag).toHaveBeenCalledWith(
      expect.objectContaining({ files: ["/tmp", "/Applications"] }),
    );
    controller.openSpotlightSettings(["/Applications"]);
    expect(panel.close).toHaveBeenCalledOnce();
    controller.dismiss();
    expect(handlers.size).toBe(0);
  });

  it("filters and deduplicates Spotlight drag folder paths and opens Spotlight settings", () => {
    expect(
      resolveMacosSpotlightDragPaths(
        [
          "/Users/alex/projects/",
          "/Users/alex/projects",
          "relative/path",
          "/Users/alex/bad\npath",
          "/Users/alex/missing",
          "/Users/alex/.omnyo",
        ],
        (candidate) =>
          candidate === "/Users/alex/projects" ||
          candidate === "/Users/alex/.omnyo",
      ),
    ).toEqual(["/Users/alex/projects", "/Users/alex/.omnyo"]);

    const controller = createMacosPermissionGuidanceController({
      preloadPath: "/tmp/preload.js",
      iconPath: "/tmp/icon.png",
    });

    expect(controller.openSpotlightSettings()).toBe(true);
    expect(electronTestState.openExternal).toHaveBeenCalledWith(
      MACOS_SPOTLIGHT_SETTINGS_URL,
    );
  });
});

it("removes the manual check when setup monitors access and retains Skip and Finder", () => {
  const html = renderMacosPermissionGuidanceHtml({
    pane: "fullDiskAccess",
    worker: true,
    watchingAccess: true,
  });

  expect(html).not.toContain('data-action="check"');
  expect(html).toContain("Drag Omnyo into the list, then turn it on.");
  expect(html).toContain('data-action="dismiss"');
  expect(html).toContain('data-action="reveal"');
});

describe("guidance arc animation and live FDA polling", () => {
  beforeEach(() => {
    electronTestState.instances.length = 0;
    electronTestState.ipcHandlers.clear();
    electronTestState.openExternal.mockClear();
    electronTestState.showItemInFolder.mockClear();
  });

  it("animates from originRect when reduceMotion is false and skips arc when reduceMotion is true", () => {
    vi.useFakeTimers();

    try {
      const controller = createMacosPermissionGuidanceController({
        preloadPath: "/tmp/preload.js",
        iconPath: "/tmp/icon.png",
        probeFullDiskAccess: vi.fn().mockResolvedValue("denied"),
      });

      controller.openSettingsWithGuidance("fullDiskAccess", {
        originRect: { x: 100, y: 200, width: 120, height: 80 },
        reduceMotion: false,
      });

      const win = electronTestState.instances[0]!;
      win.emit("ready-to-show");
      vi.advanceTimersByTime(450);
      expect(win.setBounds).toHaveBeenCalled();
      controller.dismiss();

      electronTestState.instances.length = 0;
      controller.openSettingsWithGuidance("fullDiskAccess", {
        originRect: { x: 100, y: 200, width: 120, height: 80 },
        reduceMotion: true,
      });

      const reducedWin = electronTestState.instances[0]!;
      reducedWin.emit("ready-to-show");
      vi.advanceTimersByTime(450);
      expect(reducedWin.setBounds).not.toHaveBeenCalled();
      controller.dismiss();
    } finally {
      vi.useRealTimers();
    }
  });

  it("detects live Full Disk Access grant, calls callback, and auto-closes panel", async () => {
    vi.useFakeTimers();

    try {
      const onFullDiskAccessGranted = vi.fn();

      const probeFullDiskAccess = vi
        .fn()
        .mockResolvedValueOnce("denied")
        .mockResolvedValue("granted");

      const controller = createMacosPermissionGuidanceController({
        preloadPath: "/tmp/preload.js",
        iconPath: "/tmp/icon.png",
        onFullDiskAccessGranted,
        probeFullDiskAccess,
      });

      controller.openSettingsWithGuidance("fullDiskAccess");
      const win = electronTestState.instances[0]!;
      win.emit("ready-to-show");

      await vi.advanceTimersByTimeAsync(750);
      expect(onFullDiskAccessGranted).not.toHaveBeenCalled();
      expect(win.close).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(750);
      expect(onFullDiskAccessGranted).toHaveBeenCalledTimes(1);

      const grantedHtml = decodeURIComponent(
        String(win.loadURL.mock.calls.at(-1)?.[0]),
      );

      expect(grantedHtml).toContain("Full Disk Access granted");

      await vi.advanceTimersByTimeAsync(450);
      expect(win.close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
