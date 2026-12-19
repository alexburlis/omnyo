import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
} from "../src/macos-permission-guidance-ipc.js";
import { MACOS_SPOTLIGHT_SETTINGS_URL } from "../src/macos-permission-guidance.js";

const electronState = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => unknown;

  type MockWebContents = {
    id: number;
    setWindowOpenHandler: (handler: Handler) => void;
    on: (event: string, handler: Handler) => void;
    once: (event: string, handler: Handler) => void;
    emit: (event: string, ...args: unknown[]) => void;
  };

  const instances: Array<{
    options: Record<string, unknown>;
    show: ReturnType<typeof vi.fn>;
    showInactive: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    setAlwaysOnTop: ReturnType<typeof vi.fn>;
    setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
    setBounds: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    emit: (event: string, ...args: unknown[]) => void;
    webContents: MockWebContents;
  }> = [];

  const ipcHandlers = new Map<string, Set<Handler>>();
  const openExternal = vi.fn().mockResolvedValue(undefined);

  class MockBrowserWindow {
    show = vi.fn();
    showInactive = vi.fn();
    private destroyed = false;
    close = vi.fn(() => {
      this.destroyed = true;
      this.emit("closed");
    });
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
    webContents: MockWebContents;
    options: Record<string, unknown>;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const webHandlers = new Map<string, Handler[]>();
      const id = instances.length + 200;

      this.webContents = {
        id,
        setWindowOpenHandler: vi.fn(),
        on: vi.fn((event: string, handler: Handler) => {
          const list = webHandlers.get(event) ?? [];
          list.push(handler);
          webHandlers.set(event, list);
        }),
        once: vi.fn((event: string, handler: Handler) => {
          const wrapped = (...args: unknown[]) => {
            const list = webHandlers.get(event) ?? [];
            const index = list.indexOf(wrapped);

            if (index !== -1) list.splice(index, 1);

            return handler(...args);
          };

          const list = webHandlers.get(event) ?? [];
          list.push(wrapped);
          webHandlers.set(event, list);
        }),
        emit: (event: string, ...args: unknown[]) => {
          for (const handler of [...(webHandlers.get(event) ?? [])]) {
            handler(...args);
          }
        },
      };

      instances.push(this);
    }
  }

  return {
    MockBrowserWindow,
    instances,
    ipcHandlers,
    openExternal,
  };
});

vi.mock("electron", () => ({
  BrowserWindow: electronState.MockBrowserWindow,
  ipcMain: {
    on: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      let set = electronState.ipcHandlers.get(channel);

      if (!set) {
        set = new Set();
        electronState.ipcHandlers.set(channel, set);
      }

      set.add(handler);
    }),
    removeListener: vi.fn(
      (channel: string, handler: (...args: unknown[]) => unknown) => {
        electronState.ipcHandlers.get(channel)?.delete(handler);
      },
    ),
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
    createFromDataURL: vi.fn(() => ({ isEmpty: () => false })),
  },
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 500, y: 400 })),
    getDisplayNearestPoint: vi.fn(() => ({
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    })),
  },
  shell: {
    openExternal: electronState.openExternal,
    showItemInFolder: vi.fn(),
  },
  systemPreferences: {
    getAccentColor: vi.fn(() => "0a84ff"),
    getColor: vi.fn(() => "#0a84ff"),
    getUserDefault: vi.fn(() => "4"),
  },
}));

import {
  openMacosSpotlightPanel,
  readValidatedSpotlightPanelInput,
  renderSpotlightChooseHtml,
  renderSpotlightDragHtml,
} from "../src/macos-spotlight-panel.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
}

function sendIpc(channel: string, sender: unknown, ...args: unknown[]) {
  for (const handler of [...(electronState.ipcHandlers.get(channel) ?? [])]) {
    handler({ sender }, ...args);
  }
}

beforeEach(() => {
  electronState.instances.length = 0;
  electronState.ipcHandlers.clear();
  electronState.openExternal.mockClear();
  vi.spyOn(process, "platform", "get" as never);
});

afterEach(() => {
  vi.restoreAllMocks();

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("readValidatedSpotlightPanelInput", () => {
  it("accepts only allowlisted directories inside home from profile-local input", () => {
    const profileDir = makeTempDir("spotlight-profile-");
    const home = homedir();
    const validOmnyo = join(home, ".omnyo");
    const validNpm = join(home, ".npm");
    const disallowed = join(home, "Documents");
    const inputPath = join(profileDir, "input.json");

    writeFileSync(
      inputPath,
      JSON.stringify({
        exclusionsReadable: false,
        folders: [
          {
            path: validOmnyo,
            label: "~/.omnyo",
            recommended: true,
            group: "omnyo",
          },
          {
            path: validOmnyo,
            label: "~/.omnyo",
            recommended: true,
            group: "omnyo",
          },
          {
            path: validNpm,
            label: "~/.npm",
            recommended: false,
            group: "caches",
          },
          {
            path: disallowed,
            label: "~/Documents",
            recommended: false,
            group: "caches",
          },
        ],
      }),
    );

    const validated = readValidatedSpotlightPanelInput({
      profileDir,
      inputPath,
      homeDir: home,
      isDirectory: (candidate) =>
        candidate === validOmnyo ||
        candidate === validNpm ||
        candidate === disallowed,
    });

    expect(validated).toEqual({
      exclusionsReadable: false,
      folders: [
        {
          path: validOmnyo,
          label: "~/.omnyo",
          recommended: true,
          group: "omnyo",
        },
        {
          path: validNpm,
          label: "~/.npm",
          recommended: false,
          group: "caches",
        },
      ],
    });

    const symlinkInput = join(profileDir, "link.json");
    symlinkSync(inputPath, symlinkInput);
    expect(() =>
      readValidatedSpotlightPanelInput({ profileDir, inputPath: symlinkInput }),
    ).toThrow("Invalid Spotlight panel input file");

    expect(() =>
      readValidatedSpotlightPanelInput({
        profileDir,
        inputPath: join(tmpdir(), "outside.json"),
      }),
    ).toThrow("inside profile directory");
  });
});

describe("Spotlight panel HTML", () => {
  it("groups folders with Omnyo preselected and renders clean drag pill markup", () => {
    const folders = [
      {
        path: "/Users/alex/.omnyo",
        label: "~/.omnyo",
        recommended: true,
        group: "omnyo" as const,
      },
      {
        path: "/Users/alex/.claude",
        label: "~/.claude",
        recommended: false,
        group: "agents" as const,
      },
      {
        path: "/Users/alex/.npm",
        label: "~/.npm",
        recommended: false,
        group: "caches" as const,
      },
    ];

    const chooseHtml = renderSpotlightChooseHtml({ folders });
    expect(chooseHtml).toContain("Keep Spotlight fast");
    expect(chooseHtml).toContain("Exclude busy folders from Spotlight search.");
    expect(chooseHtml).toContain("Exclude 1 folder");
    expect(chooseHtml).toContain(
      'data-group-checkbox="omnyo" aria-label="Omnyo" checked',
    );
    expect(chooseHtml).toContain(
      'data-group-checkbox="agents" aria-label="Coding agents" ',
    );
    expect(chooseHtml).not.toContain(
      'data-group-checkbox="agents" aria-label="Coding agents" checked',
    );
    expect(chooseHtml).not.toContain("<script");

    const dragReadable = renderSpotlightDragHtml({
      paths: ["/Users/alex/.omnyo", "/Users/alex/.npm"],
      exclusionsReadable: true,
    });

    expect(dragReadable).toContain("Search Privacy");
    expect(dragReadable).toContain("2 folders");
    expect(dragReadable).toContain("Closes automatically.");
    expect(dragReadable).not.toContain("Check list");

    const dragUnreadable = renderSpotlightDragHtml({
      paths: ["/Users/alex/.omnyo"],
      exclusionsReadable: false,
    });

    expect(dragUnreadable).toContain("1 folder");
    expect(dragUnreadable).toContain("Check list");
  });
});

describe("openMacosSpotlightPanel", () => {
  it("opens Settings only after choosing folders, writes selected.json, and filters drag paths", async () => {
    const profileDir = makeTempDir("spotlight-run-");
    const fakeHome = makeTempDir("spotlight-home-");
    const omnyoDir = join(fakeHome, ".omnyo");
    const npmDir = join(fakeHome, ".npm");
    mkdirSync(omnyoDir);
    mkdirSync(npmDir);

    const inputPath = join(profileDir, "input.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        exclusionsReadable: false,
        folders: [
          {
            path: omnyoDir,
            label: "~/.omnyo",
            recommended: true,
            group: "omnyo",
          },
          {
            path: npmDir,
            label: "~/.npm",
            recommended: false,
            group: "caches",
          },
        ],
      }),
    );

    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );

    Object.defineProperty(process, "platform", { value: "darwin" });

    try {
      const outcomes: string[] = [];
      openMacosSpotlightPanel({
        profileDir,
        inputPath,
        preloadPath: "/tmp/macos-spotlight-panel-preload.cjs",
        iconPath: "/tmp/icon.png",
        homeDir: fakeHome,
        onClosed: (result) => outcomes.push(result),
      });

      const win = electronState.instances[0]!;
      expect(win.loadURL).toHaveBeenCalledTimes(1);
      expect(electronState.openExternal).not.toHaveBeenCalled();

      win.emit("ready-to-show");
      expect(win.show).toHaveBeenCalledOnce();

      sendIpc(
        OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
        { id: win.webContents.id },
        [omnyoDir, join(fakeHome, "Documents"), omnyoDir],
      );

      await Promise.resolve();
      expect(electronState.openExternal).toHaveBeenCalledExactlyOnceWith(
        MACOS_SPOTLIGHT_SETTINGS_URL,
      );
      expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
      expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      expect(win.setBounds).toHaveBeenCalledWith(
        expect.objectContaining({ x: 12, width: 480, height: 112 }),
      );
      expect(
        JSON.parse(readFileSync(join(profileDir, "selected.json"), "utf8")),
      ).toEqual([omnyoDir]);

      const rogueDrag = vi.fn();
      sendIpc(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL, {
        id: -1,
        startDrag: rogueDrag,
      });
      expect(rogueDrag).not.toHaveBeenCalled();

      const validDrag = vi.fn();
      sendIpc(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL, {
        id: win.webContents.id,
        startDrag: validDrag,
      });
      expect(validDrag).toHaveBeenCalledWith(
        expect.objectContaining({ files: [omnyoDir] }),
      );

      sendIpc(
        OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
        { id: win.webContents.id },
        "verify",
      );
      expect(outcomes).toEqual(["verify"]);
      expect(
        electronState.ipcHandlers.get(
          OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
        )?.size ?? 0,
      ).toBe(0);
    } finally {
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    }
  });

  it("exits with skip cleanly without opening Settings", () => {
    const profileDir = makeTempDir("spotlight-skip-");
    const fakeHome = makeTempDir("spotlight-home-skip-");
    const omnyoDir = join(fakeHome, ".omnyo");
    mkdirSync(omnyoDir);

    const inputPath = join(profileDir, "input.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        exclusionsReadable: true,
        folders: [
          {
            path: omnyoDir,
            label: "~/.omnyo",
            recommended: true,
            group: "omnyo",
          },
        ],
      }),
    );

    const outcomes: string[] = [];
    openMacosSpotlightPanel({
      profileDir,
      inputPath,
      preloadPath: "/tmp/macos-spotlight-panel-preload.cjs",
      iconPath: "/tmp/icon.png",
      homeDir: fakeHome,
      onClosed: (result) => outcomes.push(result),
    });

    const win = electronState.instances[0]!;
    sendIpc(
      OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
      { id: win.webContents.id },
      "skip",
    );
    expect(outcomes).toEqual(["skip"]);
    expect(electronState.openExternal).not.toHaveBeenCalled();
  });
});
