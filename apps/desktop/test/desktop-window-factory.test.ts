import { DESKTOP_STARTUP_BACKGROUND } from "../src/desktop-document-theme.js";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindowConstructorOptions } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDesktopWindowFactory,
  type DesktopBrowserWindow,
  type DesktopBrowserWindowCreator,
  type DesktopWindowOpenHandler,
  type DesktopWindowOpenDevToolsOptions,
  type DesktopWindowWebContents,
} from "../src/desktop-window-factory.js";
import type { DesktopContextMenuWebContents } from "../src/desktop-context-menu.js";
import {
  readPersistedWindowStateEntries,
  writePersistedWindowStateEntries,
} from "../src/window-state.js";
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  type WindowBounds,
  type WindowStateKey,
} from "../src/types.js";

interface TempDir {
  path: string;
}

interface FakeDesktopWindowArgs {
  options: BrowserWindowConstructorOptions;
}

const tempDirs: TempDir[] = [];

async function createTempDir(): Promise<TempDir> {
  const path = await mkdtemp(join(tmpdir(), "omnyo-desktop-window-factory-"));
  const tempDir = { path };
  tempDirs.push(tempDir);

  return tempDir;
}

afterEach(async () => {
  vi.useRealTimers();

  while (tempDirs.length > 0) {
    const tempDir = tempDirs.pop();

    if (tempDir !== undefined) {
      await rm(tempDir.path, { force: true, recursive: true });
    }
  }
});

class FakeDesktopWindowWebContents
  extends EventEmitter
  implements DesktopWindowWebContents
{
  public devToolsOpenCount = 0;
  public id: number;
  public readonly addedDictionaryWords: string[] = [];
  public readonly downloadedUrls: string[] = [];
  public readonly copiedImagePositions: Array<{ x: number; y: number }> = [];
  public destroyed = false;
  public currentUrl = "about:blank";
  public getURL(): string {
    return this.currentUrl;
  }
  public readonly spellCheckerEnabledValues: boolean[] = [];
  public readonly session: DesktopContextMenuWebContents["session"] = {
    addWordToSpellCheckerDictionary: (word) => {
      this.addedDictionaryWords.push(word);

      return true;
    },
    setSpellCheckerEnabled: (enabled) => {
      this.spellCheckerEnabledValues.push(enabled);
    },
  };
  public readonly replacedMisspellings: string[] = [];
  public windowOpenHandler: DesktopWindowOpenHandler | null = null;
  public readonly visualZoomLimits: Array<[number, number]> = [];
  public readonly zoomFactors: number[] = [];
  constructor(id: number) {
    super();
    this.id = id;
  }

  openDevTools(options: DesktopWindowOpenDevToolsOptions): void {
    if (options.mode === "detach") {
      this.devToolsOpenCount += 1;
    }
  }

  replaceMisspelling(text: string): void {
    this.replacedMisspellings.push(text);
  }

  downloadURL(url: string): void {
    this.downloadedUrls.push(url);
  }

  copyImageAt(x: number, y: number): void {
    this.copiedImagePositions.push({ x, y });
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  setWindowOpenHandler(handler: DesktopWindowOpenHandler): void {
    this.windowOpenHandler = handler;
  }

  setVisualZoomLevelLimits(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void> {
    this.visualZoomLimits.push([minimumLevel, maximumLevel]);

    return Promise.resolve();
  }

  setZoomFactor(factor: number): void {
    this.zoomFactors.push(factor);
  }
}

type NavigationOutcome =
  | { kind: "http"; status: number; finalUrl?: string }
  | { kind: "network"; code: number };

class FakeDesktopWindow implements DesktopBrowserWindow {
  public readonly id: number;
  public readonly loadedUrls: string[] = [];
  public readonly outcomes: NavigationOutcome[] = [];
  public draft = "";
  public readonly options: BrowserWindowConstructorOptions;
  private readonly contents: FakeDesktopWindowWebContents;
  public backgroundColor: string;
  public readonly setBackgroundColorCalls: string[] = [];
  public readonly setVibrancyCalls: Array<
    BrowserWindowConstructorOptions["vibrancy"] | null
  > = [];
  public fullScreen = false;
  public maximized = false;
  public minimized = false;
  public shown = false;
  private destroyed = false;
  private emittingNavigation = false;
  private readonly bounds: WindowBounds;
  private readonly closedListeners: Array<() => void> = [];
  private readyToShowListener: (() => void) | null = null;

  constructor(args: FakeDesktopWindowArgs) {
    this.options = args.options;
    this.backgroundColor = args.options.backgroundColor ?? "#ffffff";
    this.id = FakeDesktopWindow.nextWindowId;
    FakeDesktopWindow.nextWindowId += 1;
    this.contents = new FakeDesktopWindowWebContents(
      FakeDesktopWindow.nextWebContentsId,
    );
    FakeDesktopWindow.nextWebContentsId += 1;
    this.bounds = {
      height: args.options.height ?? 0,
      width: args.options.width ?? 0,
      x: args.options.x ?? 0,
      y: args.options.y ?? 0,
    };
  }

  private static nextWindowId = 1;
  private static nextWebContentsId = 1;

  get webContents(): FakeDesktopWindowWebContents {
    if (this.destroyed) throw new TypeError("Object has been destroyed");

    return this.contents;
  }

  emitClosed(): void {
    this.destroyed = true;
    this.contents.destroyed = true;

    for (const listener of this.closedListeners) {
      listener();
    }
  }

  emitReadyToShow(): void {
    this.readyToShowListener?.();
  }

  focus(): void {}

  getBounds(): WindowBounds {
    return this.bounds;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFullScreen(): boolean {
    return this.fullScreen;
  }

  isMaximized(): boolean {
    return this.maximized;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
    this.webContents.emit(
      "did-start-navigation",
      new Event("navigation"),
      url,
      false,
      true,
    );
    const remote = /^https?:/u.test(url);
    const outcome = remote ? this.outcomes.shift() : undefined;

    if (remote) this.draft = "";

    if (outcome?.kind === "network") {
      this.webContents.emit(
        "did-fail-load",
        new Event("navigation"),
        outcome.code,
        "network failure",
        url,
        true,
      );
      throw Object.assign(new Error("network failure"), {
        errno: outcome.code,
      });
    }

    const finish = (): void => {
      this.emittingNavigation = true;
      this.webContents.emit(
        "did-navigate",
        new Event("navigation"),
        outcome?.finalUrl ?? url,
        outcome?.status ?? (remote ? 200 : -1),
        "",
      );
      this.emittingNavigation = false;
      this.webContents.emit("did-finish-load");
    };

    if (!remote && this.emittingNavigation) {
      queueMicrotask(() => {
        queueMicrotask(finish);
      });
    } else {
      finish();
    }
  }

  maximize(): void {
    this.maximized = true;
  }

  on(
    eventName: "close" | "closed" | "enter-full-screen" | "leave-full-screen",
    listener: () => void,
  ): void {
    if (eventName === "closed") {
      this.closedListeners.push(listener);
    }
  }

  once(eventName: "ready-to-show", listener: () => void): void {
    if (eventName === "ready-to-show") {
      this.readyToShowListener = listener;
    }
  }

  restore(): void {
    this.minimized = false;
  }

  sheetOffset: number | null = null;

  setSheetOffset(offsetY: number): void {
    this.sheetOffset = offsetY;
  }

  setBackgroundColor(color: string): void {
    this.backgroundColor = color;
    this.setBackgroundColorCalls.push(color);
  }

  setVibrancy(type: BrowserWindowConstructorOptions["vibrancy"] | null): void {
    this.setVibrancyCalls.push(type);
  }

  setFullScreen(isFullScreen: boolean): void {
    this.fullScreen = isFullScreen;
  }

  show(): void {
    this.shown = true;
  }
}

interface FactoryHarness {
  createdWindows: FakeDesktopWindow[];
  factory: ReturnType<typeof createDesktopWindowFactory>;
  userDataPath: string;
}

async function createFactoryHarness(
  overrides: Partial<Parameters<typeof createDesktopWindowFactory>[0]> = {},
): Promise<FactoryHarness> {
  const tempDir = await createTempDir();
  const createdWindows: FakeDesktopWindow[] = [];

  const browserWindowCreator: DesktopBrowserWindowCreator = {
    create(options) {
      const browserWindow = new FakeDesktopWindow({ options });
      createdWindows.push(browserWindow);

      return browserWindow;
    },
  };

  const factory = createDesktopWindowFactory({
    browserWindowCreator,
    getServerTargetGeneration: () => 0,
    logWarning() {},
    createWindowStateKey() {
      return "window-fallback";
    },
    displayWorkAreas: [{ height: 900, width: 1440, x: 0, y: 0 }],
    icon: undefined,
    isMac: true,
    isLinuxTransparent: false,
    isLinuxFrameless: false,
    shouldUseDarkColors() {
      return true;
    },
    isQuitting() {
      return false;
    },
    openExternalUrl() {},
    preloadPath: "/tmp/preload.cjs",
    userDataPath: tempDir.path,
    ...overrides,
  });

  return { createdWindows, factory, userDataPath: tempDir.path };
}

describe("desktop window factory", () => {
  it.each([false, true])(
    "releases navigation ownership after a window is destroyed (quitting: %s)",
    async (quitting) => {
      const { createdWindows, factory, userDataPath } =
        await createFactoryHarness({
          isQuitting: () => quitting,
        });

      await factory.createWindow({ initialUrl: null, stateKey: null });
      const window = createdWindows[0];

      if (!window) throw new Error("Expected window");
      const contents = window.webContents;

      expect(() => window.emitClosed()).not.toThrow();
      expect(factory.hasOpenWindows()).toBe(false);
      expect(contents.listenerCount("did-start-navigation")).toBe(0);
      expect(contents.listenerCount("did-navigate")).toBe(0);
      expect(contents.listenerCount("did-fail-load")).toBe(0);
      expect(contents.listenerCount("will-frame-navigate")).toBe(0);
      expect(contents.listenerCount("will-redirect")).toBe(0);

      if (!quitting) {
        await vi.waitFor(async () => {
          expect(
            await readFile(join(userDataPath, "window-state.json"), "utf8"),
          ).toBeTruthy();
        });
      }
    },
  );

  it("uses the same pre-paint backgrounds as the renderer", async () => {
    const html = await readFile(
      join(__dirname, "../../app/index.html"),
      "utf8",
    );

    const startup =
      /content\s*=\s*darkTheme\s*\?\s*"(#[\da-f]+)"\s*:\s*"(#[\da-f]+)"/i.exec(
        html,
      );

    expect(startup?.slice(1).map((color) => color.toLowerCase())).toEqual([
      DESKTOP_STARTUP_BACKGROUND.dark,
      DESKTOP_STARTUP_BACKGROUND.light,
    ]);
  });

  it.each([true, false])(
    "matches each window's page color without resetting on missing metadata (dark: %s)",
    async (dark) => {
      const { createdWindows, factory } = await createFactoryHarness({
        shouldUseDarkColors: () => dark,
        isMac: false,
      });

      await factory.createWindow({ initialUrl: null, stateKey: null });
      await factory.createWindow({ initialUrl: null, stateKey: null });
      const [first, second] = createdWindows;

      if (!first || !second) throw new Error("Expected two windows");
      expect(first.backgroundColor).toBe(
        dark
          ? DESKTOP_STARTUP_BACKGROUND.dark
          : DESKTOP_STARTUP_BACKGROUND.light,
      );

      for (const color of ["#0f1116", "#ffffff", "#29344a", null]) {
        first.webContents.emit(
          "did-change-theme-color",
          new Event("theme"),
          color,
        );

        expect(first.backgroundColor).toBe(color ?? "#29344a");
        expect(second.backgroundColor).toBe(
          dark
            ? DESKTOP_STARTUP_BACKGROUND.dark
            : DESKTOP_STARTUP_BACKGROUND.light,
        );
      }
    },
  );

  it("preserves transparent Linux backgrounds when the page supplies an opaque theme color", async () => {
    const { createdWindows, factory } = await createFactoryHarness({
      isMac: false,
      isLinuxTransparent: true,
    });

    await factory.createWindow({ initialUrl: null, stateKey: null });
    const window = createdWindows[0];

    if (!window) throw new Error("Expected a window");

    window.webContents.emit(
      "did-change-theme-color",
      new Event("theme"),
      "#29344a",
    );

    expect(window.backgroundColor).toBe("#00000000");
  });

  it("reapplies zoom limits after navigation disposes the previous frame", async () => {
    const logWarning = vi.fn();

    const { createdWindows, factory } = await createFactoryHarness({
      logWarning,
    });

    await factory.createWindow({ initialUrl: null, stateKey: null });
    const contents = createdWindows[0]!.webContents;
    const limits = vi.spyOn(contents, "setVisualZoomLevelLimits");
    limits.mockRejectedValueOnce(new Error("Render frame was disposed"));
    contents.emit("did-finish-load");
    await vi.waitFor(() =>
      expect(logWarning).toHaveBeenCalledWith(
        expect.stringContaining("Render frame was disposed"),
      ),
    );
    contents.emit("did-finish-load");
    expect(limits).toHaveBeenCalledTimes(2);
    expect(limits).toHaveBeenLastCalledWith(1, 1);
  });

  it("creates distinct windows that load the same URL", async () => {
    const generatedStateKeys: WindowStateKey[] = ["window-second"];

    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        createWindowStateKey() {
          return generatedStateKeys.shift() ?? "window-fallback";
        },
      });

    const firstWindow = await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: null,
    });

    const secondWindow = await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: null,
    });

    expect(firstWindow).not.toBe(secondWindow);
    expect(createdWindows).toHaveLength(2);
    expect(createdWindows[0]?.options).not.toHaveProperty("frame");
    expect(createdWindows[0]?.options).not.toHaveProperty("backgroundColor");
    expect(createdWindows[0]?.options.vibrancy).toBe("sidebar");
    expect(createdWindows[0]?.options.visualEffectState).toBe("followWindow");
    expect(
      createdWindows[0]?.options.webPreferences?.additionalArguments,
    ).toEqual(["--omnyo-window-vibrancy=sidebar"]);
    expect(createdWindows[0]?.sheetOffset).toBe(64);
    expect(
      createdWindows[0]?.webContents.listenerCount("did-change-theme-color"),
    ).toBe(0);

    const chromeCss = await readFile(
      join(process.cwd(), "../app/src/app.css"),
      "utf8",
    );

    const trafficLightAxis = Number(
      chromeCss.match(/--omnyo-macos-traffic-light-axis:\s*(\d+)px/)?.[1],
    );

    expect(createdWindows[0]?.sheetOffset).toBe(2 * trafficLightAxis);
    expect(createdWindows[0]?.options.minHeight).toBe(MIN_WINDOW_HEIGHT);
    expect(createdWindows[0]?.options.minWidth).toBe(MIN_WINDOW_WIDTH);
    expect(createdWindows[0]?.options.titleBarStyle).toBe("hiddenInset");
    expect(createdWindows[0]?.options).not.toHaveProperty("autoHideMenuBar");
    expect(createdWindows[0]?.options.webPreferences?.spellcheck).toBe(true);
    expect(createdWindows[0]?.webContents.spellCheckerEnabledValues).toEqual([
      true,
    ]);
    expect(createdWindows[0]?.options.trafficLightPosition).toEqual({
      x: 18,
      y: 24,
    });
    expect(createdWindows[0]?.loadedUrls).toEqual(["http://127.0.0.1:38886"]);
    expect(createdWindows[1]?.loadedUrls).toEqual(["http://127.0.0.1:38886"]);
    expect(createdWindows[0]?.webContents.zoomFactors).toEqual([1]);
    expect(createdWindows[1]?.webContents.zoomFactors).toEqual([1]);
    expect(createdWindows[0]?.webContents.visualZoomLimits).toEqual([
      [1, 1],
      [1, 1],
    ]);
    expect(createdWindows[1]?.webContents.visualZoomLimits).toEqual([
      [1, 1],
      [1, 1],
    ]);

    createdWindows[0]?.webContents.emit("did-finish-load");
    expect(createdWindows[0]?.webContents.visualZoomLimits).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
    ]);

    await factory.persistOpenWindows();
    await expect(
      readPersistedWindowStateEntries({ userDataPath }),
    ).resolves.toEqual([
      {
        bounds: {
          height: 900,
          width: 1280,
          x: 80,
          y: 80,
        },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "main",
      },
      {
        bounds: {
          height: 900,
          width: 1280,
          x: 80,
          y: 80,
        },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "window-second",
      },
    ]);
  });

  it("allocates distinct state keys for concurrent implicit windows", async () => {
    const generatedStateKeys: WindowStateKey[] = ["window-concurrent"];

    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        createWindowStateKey() {
          return generatedStateKeys.shift() ?? "window-fallback";
        },
      });

    const [firstWindow, secondWindow] = await Promise.all([
      factory.createWindow({
        initialUrl: "http://127.0.0.1:38886",
        stateKey: null,
      }),
      factory.createWindow({
        initialUrl: "http://127.0.0.1:38886",
        stateKey: null,
      }),
    ]);

    expect(firstWindow).not.toBe(secondWindow);
    expect(createdWindows).toHaveLength(2);

    await factory.persistOpenWindows();

    const persistedEntries = await readPersistedWindowStateEntries({
      userDataPath,
    });

    const stateKeys = persistedEntries.map((entry) => entry.stateKey);

    expect(new Set(stateKeys)).toEqual(new Set(["main", "window-concurrent"]));
    expect(new Set(stateKeys).size).toBe(2);
  });

  it("opens only policy-approved blank-target links externally and denies every popup", async () => {
    const openedExternalUrls: string[] = [];

    const { createdWindows, factory } = await createFactoryHarness({
      openExternalUrl({ url }) {
        openedExternalUrls.push(url);
      },
    });

    await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: null,
    });
    const browserWindow = createdWindows[0];

    if (!browserWindow) {
      throw new Error("Expected desktop window");
    }

    const handler = browserWindow.webContents.windowOpenHandler;

    if (!handler) {
      throw new Error("Expected window open handler");
    }

    const results = [
      "https://example.com/from-markdown",
      "devin://file/Users/me/.omnyo/artifacts/thr_1/review.diff",
      "javascript:alert(1)",
      "file:///System/Applications/Chess.app",
      "http://127.0.0.1:38886/threads/thr_1",
    ].map((url) => handler({ url }));

    expect(createdWindows).toHaveLength(1);
    expect(openedExternalUrls).toEqual([
      "https://example.com/from-markdown",
      "http://127.0.0.1:38886/threads/thr_1",
    ]);
    expect(new Set(results.map((result) => result.action))).toEqual(
      new Set(["deny"]),
    );
  });

  it("restricts main-frame navigations and redirects to the active Omnyo origin and opens external http(s) URLs outside", async () => {
    const openedExternalUrls: string[] = [];

    const { createdWindows, factory } = await createFactoryHarness({
      openExternalUrl({ url }) {
        openedExternalUrls.push(url);
      },
    });

    await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: null,
    });
    const browserWindow = createdWindows[0];

    if (!browserWindow) {
      throw new Error("Expected desktop window");
    }

    const emitFrameNavigate = (url: string, isMainFrame: boolean) => {
      let prevented = false;
      browserWindow.webContents.emit("will-frame-navigate", {
        url,
        isMainFrame,
        preventDefault() {
          prevented = true;
        },
      });

      return prevented;
    };

    const emitRedirect = (url: string, isMainFrame: boolean) => {
      let prevented = false;
      browserWindow.webContents.emit(
        "will-redirect",
        {
          preventDefault() {
            prevented = true;
          },
        },
        url,
        false,
        isMainFrame,
      );

      return prevented;
    };

    expect(
      emitFrameNavigate("http://127.0.0.1:38886/threads/thr_1", true),
    ).toBe(false);
    expect(emitRedirect("http://127.0.0.1:38886/settings", true)).toBe(false);
    expect(emitFrameNavigate("https://subframe.example/embed", false)).toBe(
      false,
    );
    expect(emitRedirect("https://subframe.example/embed", false)).toBe(false);

    expect(emitFrameNavigate("https://external.example/docs", true)).toBe(true);
    expect(emitRedirect("https://redirect.example/target", true)).toBe(true);
    expect(emitFrameNavigate("file:///etc/passwd", true)).toBe(true);
    expect(emitFrameNavigate("javascript:alert(1)", true)).toBe(true);
    expect(
      emitFrameNavigate(
        "data:text/html;charset=utf-8,%3Cscript%3E%3C%2Fscript%3E",
        true,
      ),
    ).toBe(true);

    expect(openedExternalUrls).toEqual([
      "https://external.example/docs",
      "https://redirect.example/target",
    ]);
  });

  it("allows main-process local views while blocking arbitrary renderer data URLs", async () => {
    const localLoadingUrl =
      "data:text/html;charset=utf-8,%3Cmain%3Eloading%3C%2Fmain%3E";

    const { createdWindows, factory } = await createFactoryHarness();

    await factory.createWindow({
      initialUrl: localLoadingUrl,
      stateKey: null,
    });
    const browserWindow = createdWindows[0];

    if (!browserWindow) {
      throw new Error("Expected desktop window");
    }

    let allowedPrevented = false;
    browserWindow.webContents.emit("will-frame-navigate", {
      url: localLoadingUrl,
      isMainFrame: true,
      preventDefault() {
        allowedPrevented = true;
      },
    });
    expect(allowedPrevented).toBe(false);
    expect(
      factory.isAllowedLocalViewUrl(
        browserWindow.webContents.id,
        localLoadingUrl,
      ),
    ).toBe(true);

    let untrustedPrevented = false;
    browserWindow.webContents.emit("will-frame-navigate", {
      url: "data:text/html;charset=utf-8,%3Cmain%3Eforged%3C%2Fmain%3E",
      isMainFrame: true,
      preventDefault() {
        untrustedPrevented = true;
      },
    });
    expect(untrustedPrevented).toBe(true);
    expect(
      factory.isAllowedLocalViewUrl(
        browserWindow.webContents.id,
        "data:text/html;charset=utf-8,%3Cmain%3Eforged%3C%2Fmain%3E",
      ),
    ).toBe(false);
  });

  it.each([
    {
      name: "keeps the native frame",
      isLinuxFrameless: false,
      isLinuxTransparent: false,
      present: { autoHideMenuBar: true },
      absent: ["frame", "titleBarStyle", "trafficLightPosition"],
    },
    {
      name: "enables transparency when requested",
      isLinuxFrameless: false,
      isLinuxTransparent: true,
      present: {
        autoHideMenuBar: true,
        transparent: true,
        backgroundColor: "#00000000",
      },
      absent: ["frame"],
    },
    {
      name: "removes the native frame when requested",
      isLinuxFrameless: true,
      isLinuxTransparent: false,
      present: { autoHideMenuBar: true, frame: false },
      absent: ["titleBarStyle", "trafficLightPosition"],
    },
  ])(
    "$name for Linux windows",
    async ({ isLinuxFrameless, isLinuxTransparent, present, absent }) => {
      const { createdWindows, factory } = await createFactoryHarness({
        isMac: false,
        isLinuxTransparent,
        isLinuxFrameless,
      });

      await factory.createWindow({ initialUrl: null, stateKey: null });

      const options = createdWindows[0]?.options;
      expect(options).toMatchObject(present);

      for (const key of absent) {
        expect(options).not.toHaveProperty(key);
      }
    },
  );

  it("boots macOS windows natively opaque from persisted vibrancy state and keeps capability flag", async () => {
    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        createWindowStateKey: () => "window-2",
        isMac: true,
        shouldUseDarkColors: () => true,
      });

    await writePersistedWindowStateEntries({
      entries: [
        {
          backgroundColor: "#141418",
          bounds: { height: 800, width: 1200, x: 40, y: 40 },
          isFullScreen: false,
          isMaximized: false,
          stateKey: "main",
          vibrancyEnabled: false,
        },
      ],
      userDataPath,
    });

    await factory.restoreSavedWindows({ initialUrl: null });
    const restoredWindow = createdWindows[0];

    expect(restoredWindow?.options).not.toHaveProperty("vibrancy");
    expect(restoredWindow?.options).not.toHaveProperty("visualEffectState");
    expect(restoredWindow?.options.backgroundColor).toBe("#141418");
    expect(restoredWindow?.options.titleBarStyle).toBe("hiddenInset");
    expect(restoredWindow?.options.trafficLightPosition).toEqual({
      x: 18,
      y: 24,
    });
    expect(restoredWindow?.options.webPreferences?.additionalArguments).toEqual(
      ["--omnyo-window-vibrancy=supported"],
    );

    await factory.createWindow({ initialUrl: null, stateKey: null });
    const secondWindow = createdWindows[1];

    expect(secondWindow?.options).not.toHaveProperty("vibrancy");
    expect(secondWindow?.options).not.toHaveProperty("visualEffectState");
    expect(secondWindow?.options.backgroundColor).toBe("#141418");
    expect(secondWindow?.options.webPreferences?.additionalArguments).toEqual([
      "--omnyo-window-vibrancy=supported",
    ]);

    await factory.persistOpenWindows();
    await expect(
      readPersistedWindowStateEntries({ userDataPath }),
    ).resolves.toEqual([
      {
        backgroundColor: "#141418",
        bounds: { height: 800, width: 1200, x: 40, y: 40 },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "main",
        vibrancyEnabled: false,
      },
      {
        backgroundColor: "#141418",
        bounds: { height: 900, width: 1280, x: 80, y: 80 },
        isFullScreen: false,
        isMaximized: false,
        stateKey: "window-2",
        vibrancyEnabled: false,
      },
    ]);
  });

  it("falls back to startup background for opaque macOS boot without persisted color", async () => {
    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        isMac: true,
        shouldUseDarkColors: () => true,
      });

    await writePersistedWindowStateEntries({
      entries: [
        {
          bounds: { height: 800, width: 1200, x: 40, y: 40 },
          isFullScreen: false,
          isMaximized: false,
          stateKey: "main",
          vibrancyEnabled: false,
        },
      ],
      userDataPath,
    });

    await factory.restoreSavedWindows({ initialUrl: null });
    expect(createdWindows[0]?.options.backgroundColor).toBe(
      DESKTOP_STARTUP_BACKGROUND.dark,
    );
    expect(
      createdWindows[0]?.options.webPreferences?.additionalArguments,
    ).toEqual(["--omnyo-window-vibrancy=supported"]);
  });

  it("no-ops setWindowVibrancy when unchanged and updates lastKnownVibrancy for new windows", async () => {
    vi.useFakeTimers();

    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        createWindowStateKey: () => "window-2",
        isMac: true,
      });

    await factory.createWindow({ initialUrl: null, stateKey: null });
    const firstWindow = createdWindows[0];

    if (!firstWindow) throw new Error("Expected window");

    factory.setWindowVibrancy(firstWindow, { enabled: true });
    expect(firstWindow.setVibrancyCalls).toEqual([]);
    expect(firstWindow.setBackgroundColorCalls).toEqual([]);

    factory.setWindowVibrancy(firstWindow, {
      backgroundColor: "#0c0c0e",
      enabled: false,
    });
    expect(firstWindow.setVibrancyCalls).toEqual([null]);
    expect(firstWindow.setBackgroundColorCalls).toEqual(["#0c0c0e"]);

    factory.setWindowVibrancy(firstWindow, {
      backgroundColor: "#0c0c0e",
      enabled: false,
    });
    expect(firstWindow.setVibrancyCalls).toEqual([null]);
    expect(firstWindow.setBackgroundColorCalls).toEqual(["#0c0c0e"]);

    await vi.advanceTimersByTimeAsync(150);
    vi.useRealTimers();
    await vi.waitFor(async () => {
      await expect(
        readPersistedWindowStateEntries({ userDataPath }),
      ).resolves.toMatchObject([
        {
          backgroundColor: "#0c0c0e",
          stateKey: "main",
          vibrancyEnabled: false,
        },
      ]);
    });

    factory.setWindowVibrancy(firstWindow, { enabled: true });
    expect(firstWindow.setVibrancyCalls).toEqual([null, "sidebar"]);
    expect(firstWindow.setBackgroundColorCalls).toEqual([
      "#0c0c0e",
      "#00000000",
    ]);

    await factory.createWindow({ initialUrl: null, stateKey: null });
    const secondWindow = createdWindows[1];

    expect(secondWindow?.options.vibrancy).toBe("sidebar");
    expect(secondWindow?.options.webPreferences?.additionalArguments).toEqual([
      "--omnyo-window-vibrancy=sidebar",
    ]);
  });

  it("prefers primary window vibrancy for lastKnownVibrancy when restoring mixed windows", async () => {
    const { createdWindows, factory, userDataPath } =
      await createFactoryHarness({
        createWindowStateKey: () => "window-3",
        isMac: true,
      });

    await writePersistedWindowStateEntries({
      entries: [
        {
          backgroundColor: "#141418",
          bounds: { height: 800, width: 1200, x: 40, y: 40 },
          isFullScreen: false,
          isMaximized: false,
          stateKey: "window-2",
          vibrancyEnabled: false,
        },
        {
          bounds: { height: 800, width: 1200, x: 80, y: 80 },
          isFullScreen: false,
          isMaximized: false,
          stateKey: "main",
          vibrancyEnabled: true,
        },
      ],
      userDataPath,
    });

    await factory.restoreSavedWindows({ initialUrl: null });
    expect(createdWindows[0]?.options.backgroundColor).toBe("#141418");
    expect(createdWindows[1]?.options.vibrancy).toBe("sidebar");

    await factory.createWindow({ initialUrl: null, stateKey: null });
    expect(createdWindows[2]?.options.vibrancy).toBe("sidebar");
    expect(
      createdWindows[2]?.options.webPreferences?.additionalArguments,
    ).toEqual(["--omnyo-window-vibrancy=sidebar"]);
  });
});

describe("desktop window navigation recovery", () => {
  it.each<NavigationOutcome>([
    { kind: "http", status: 502 },
    { kind: "network", code: -102 },
  ])(
    "recovers a failed main document without reporting readiness early (%j)",
    async (failure) => {
      vi.useFakeTimers();
      const { factory, createdWindows } = await createFactoryHarness();
      await factory.createWindow({ initialUrl: null, stateKey: null });
      const window = createdWindows[0];

      if (!window) throw new Error("Expected window");
      window.outcomes.push(failure, { kind: "http", status: 200 });
      let complete = false;

      const loading = factory
        .loadUrl({ url: "https://omnyo.example.test" })
        .then(() => {
          complete = true;
        });

      await vi.advanceTimersByTimeAsync(0);
      expect(complete).toBe(false);
      expect(decodeURIComponent(window.loadedUrls.at(-1) ?? "")).toContain(
        "Reconnecting to Omnyo",
      );
      await vi.advanceTimersByTimeAsync(2_000);
      await loading;
      expect(
        window.loadedUrls.filter((url) => url.startsWith("https:")),
      ).toEqual(["https://omnyo.example.test", "https://omnyo.example.test"]);
      expect(complete).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("keeps a successful window and its draft while another initial load retries", async () => {
    vi.useFakeTimers();
    const { factory, createdWindows } = await createFactoryHarness();
    await factory.createWindow({ initialUrl: null, stateKey: null });
    await factory.createWindow({ initialUrl: null, stateKey: null });
    const [healthy, failed] = createdWindows;

    if (!healthy || !failed) throw new Error("Expected two windows");
    failed.outcomes.push(
      { kind: "http", status: 502 },
      { kind: "http", status: 200 },
    );
    const loading = factory.loadUrl({ url: "https://omnyo.example.test" });
    await vi.advanceTimersByTimeAsync(0);
    healthy.draft = "unfinished message";
    await vi.advanceTimersByTimeAsync(2_000);
    await loading;
    expect(healthy.loadedUrls).toEqual(["https://omnyo.example.test"]);
    expect(healthy.draft).toBe("unfinished message");
    expect(
      failed.loadedUrls.filter((url) => url.startsWith("https:")),
    ).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers manual Reload in one window without replacing a healthy draft", async () => {
    vi.useFakeTimers();
    const { factory, createdWindows } = await createFactoryHarness();
    await factory.createWindow({ initialUrl: null, stateKey: null });
    await factory.createWindow({ initialUrl: null, stateKey: null });
    await factory.loadUrl({ url: "https://omnyo.example.test" });
    const [healthy, failed] = createdWindows;

    if (!healthy || !failed) throw new Error("Expected two windows");
    healthy.draft = "unfinished message";
    failed.outcomes.push(
      { kind: "http", status: 503 },
      { kind: "http", status: 200 },
    );
    await failed.loadURL("https://omnyo.example.test");
    await vi.advanceTimersByTimeAsync(0);
    expect(decodeURIComponent(failed.loadedUrls.at(-1) ?? "")).toContain(
      "Reconnecting to Omnyo",
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(failed.loadedUrls.at(-1)).toBe("https://omnyo.example.test");
    expect(healthy.loadedUrls).toEqual(["https://omnyo.example.test"]);
    expect(healthy.draft).toBe("unfinished message");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows an actionable terminal manual-load error only for the current server", async () => {
    vi.useFakeTimers();

    for (const superseded of [false, true]) {
      let generation = 0;

      const { factory, createdWindows } = await createFactoryHarness({
        getServerTargetGeneration: () => generation,
      });

      await factory.createWindow({
        initialUrl: "https://omnyo.example.test",
        stateKey: null,
      });
      const window = createdWindows[0];

      if (!window) throw new Error("Expected window");
      window.outcomes.push(
        { kind: "http", status: 503 },
        { kind: "network", code: -107 },
      );

      if (superseded) {
        window.webContents.on("did-fail-load", () => {
          generation += 1;
        });
      }

      await window.loadURL("https://omnyo.example.test");
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2_000);
      const document = decodeURIComponent(window.loadedUrls.at(-1) ?? "");
      expect(document.includes("Could not open this Omnyo server")).toBe(
        !superseded,
      );

      if (!superseded)
        expect(document).toContain(
          "Choose a server from the Server menu to reconnect.",
        );
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it.each(["target", "navigation", "close", "quit"] as const)(
    "cancels failed navigation on %s",
    async (cancellation) => {
      vi.useFakeTimers();
      let generation = 0;
      let quitting = false;

      const { factory, createdWindows, userDataPath } =
        await createFactoryHarness({
          getServerTargetGeneration: () => generation,
          isQuitting: () => quitting,
        });

      await factory.createWindow({ initialUrl: null, stateKey: null });
      const window = createdWindows[0];

      if (!window) throw new Error("Expected window");
      window.outcomes.push({ kind: "http", status: 504 });
      const loading = factory.loadUrl({ url: "https://old.example.test" });
      await vi.advanceTimersByTimeAsync(0);

      if (cancellation === "target") generation += 1;

      if (cancellation === "navigation")
        await factory.loadUrl({ url: "https://new.example.test" });

      if (cancellation === "close") window.emitClosed();

      if (cancellation === "quit") quitting = true;
      await vi.advanceTimersByTimeAsync(4_000);
      await loading;

      if (cancellation === "close") {
        await vi.waitFor(async () => {
          expect(
            await readFile(join(userDataPath, "window-state.json"), "utf8"),
          ).toBeTruthy();
        });
      }

      expect(
        window.loadedUrls.filter((url) => url === "https://old.example.test"),
      ).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("checks the final redirect response and retries the intended URL", async () => {
    vi.useFakeTimers();
    const { factory, createdWindows } = await createFactoryHarness();
    await factory.createWindow({ initialUrl: null, stateKey: null });
    const window = createdWindows[0];

    if (!window) throw new Error("Expected window");
    window.outcomes.push(
      { kind: "http", status: 502, finalUrl: "https://omnyo.example.test/app" },
      { kind: "http", status: 200, finalUrl: "https://omnyo.example.test/app" },
    );
    const loading = factory.loadUrl({ url: "https://omnyo.example.test" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await loading;
    expect(window.loadedUrls.filter((url) => url.startsWith("https:"))).toEqual(
      ["https://omnyo.example.test", "https://omnyo.example.test"],
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each<NavigationOutcome>([
    { kind: "http", status: 403 },
    { kind: "network", code: -202 },
  ])("leaves permanent failures terminal (%j)", async (failure) => {
    vi.useFakeTimers();
    const { factory, createdWindows } = await createFactoryHarness();
    await factory.createWindow({ initialUrl: null, stateKey: null });
    const window = createdWindows[0];

    if (!window) throw new Error("Expected window");
    window.outcomes.push(failure);
    await expect(
      factory.loadUrl({ url: "https://omnyo.example.test" }),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(window.loadedUrls).toEqual(["https://omnyo.example.test"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not retry an aborted navigation or a failed subframe", async () => {
    vi.useFakeTimers();
    const { factory, createdWindows } = await createFactoryHarness();
    await factory.createWindow({ initialUrl: null, stateKey: null });
    const window = createdWindows[0];

    if (!window) throw new Error("Expected window");
    window.outcomes.push({ kind: "network", code: -3 });
    await factory.loadUrl({ url: "https://omnyo.example.test" });
    window.webContents.emit(
      "did-fail-load",
      new Event("navigation"),
      -102,
      "connection refused",
      "https://omnyo.example.test/frame",
      false,
    );
    await vi.advanceTimersByTimeAsync(4_000);
    expect(window.loadedUrls).toEqual(["https://omnyo.example.test"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("targets navigation at one window and reloads every window on server changes", async () => {
    const { createdWindows, factory } = await createFactoryHarness();
    await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: "window-a",
    });
    await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: "window-b",
    });

    const first = createdWindows[0];
    const second = createdWindows[1];

    if (!first || !second) {
      throw new Error("Expected two app windows");
    }

    await factory.loadUrl({
      url:
        "http://127.0.0.1:38886/plugins/skill-discovery/browse/import/seo-skills/" +
        "b".repeat(64),
      webContentsId: second.webContents.id,
    });

    expect(first.loadedUrls).toEqual(["http://127.0.0.1:38886"]);
    expect(second.loadedUrls).toEqual([
      "http://127.0.0.1:38886",
      "http://127.0.0.1:38886/plugins/skill-discovery/browse/import/seo-skills/" +
        "b".repeat(64),
    ]);

    await factory.loadUrl({ url: "https://new.example.test/" });

    expect(first.loadedUrls.at(-1)).toBe("https://new.example.test/");
    expect(second.loadedUrls.at(-1)).toBe("https://new.example.test/");
  });

  it("routes omnyo:// import links through openImportLink without opening an external browser", async () => {
    const openedExternalUrls: string[] = [];
    const openedImportLinks: Array<{ url: string; webContentsId: number }> = [];

    const { createdWindows, factory } = await createFactoryHarness({
      openExternalUrl({ url }) {
        openedExternalUrls.push(url);
      },
      openImportLink(payload) {
        openedImportLinks.push(payload);

        return true;
      },
    });

    await factory.createWindow({
      initialUrl: "http://127.0.0.1:38886",
      stateKey: null,
    });

    const browserWindow = createdWindows[0];

    if (!browserWindow) {
      throw new Error("Expected desktop window");
    }

    const importUrl = `omnyo://skills/import/seo-skills/${"c".repeat(64)}`;
    let prevented = false;
    browserWindow.webContents.emit("will-frame-navigate", {
      url: importUrl,
      isMainFrame: true,
      preventDefault() {
        prevented = true;
      },
    });

    expect(prevented).toBe(true);
    expect(
      browserWindow.webContents.windowOpenHandler?.({ url: importUrl }),
    ).toEqual({ action: "deny" });
    expect(openedImportLinks).toEqual([
      { url: importUrl, webContentsId: browserWindow.webContents.id },
      { url: importUrl, webContentsId: browserWindow.webContents.id },
    ]);
    expect(openedExternalUrls).toEqual([]);
  });
});
