import type { BrowserWindowConstructorOptions, Event } from "electron";
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  PRIMARY_WINDOW_STATE_KEY,
  type DisplayWorkArea,
  type WindowBounds,
  type WindowStateKey,
} from "./types.js";
import {
  persistBrowserWindowStates,
  readPersistedWindowStateEntries,
  removePersistedWindowState,
  restoreBrowserWindowState,
  type PersistBrowserWindowStateSnapshot,
  type StatefulBrowserWindow,
} from "./window-state.js";
import { resolveDesktopExternalUrl } from "./desktop-external-url.js";
import { parseHttpOrigin } from "./desktop-ipc-sender.js";
import type { DesktopContextMenuWebContents } from "./desktop-context-menu.js";
import {
  createDesktopWindowNavigation,
  type DesktopWindowNavigationEvents,
} from "./desktop-window-navigation.js";

interface DesktopWillFrameNavigateEvent {
  url: string;
  isMainFrame: boolean;
  preventDefault(): void;
}

type DesktopWindowEvents = DesktopWindowNavigationEvents & {
  "context-menu": Parameters<
    Parameters<DesktopContextMenuWebContents["on"]>[1]
  >;
  "did-change-theme-color": [event: Event, color: string | null];
  "did-finish-load": [];
  "will-frame-navigate": [event: DesktopWillFrameNavigateEvent];
  "will-redirect": [
    event: Event,
    url: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ];
};

type DesktopWindowIcon = BrowserWindowConstructorOptions["icon"];

export const MACOS_WINDOW_TOOLBAR_HEIGHT = 52;

const MACOS_TRAFFIC_LIGHT_DIAGONAL_INSET = 18;

const MACOS_TRAFFIC_LIGHT_POSITION = {
  x: MACOS_TRAFFIC_LIGHT_DIAGONAL_INSET,
  y: MACOS_TRAFFIC_LIGHT_DIAGONAL_INSET,
};

interface DesktopWindowOpenDetails {
  url: string;
}

interface DesktopWindowOpenHandlerResult {
  action: "deny";
}

export type DesktopWindowOpenHandler = (
  details: DesktopWindowOpenDetails,
) => DesktopWindowOpenHandlerResult;

export interface DesktopWindowOpenDevToolsOptions {
  mode: "detach";
}

export interface DesktopWindowWebContents extends DesktopContextMenuWebContents {
  id: number;
  getURL(): string;
  on<K extends keyof DesktopWindowEvents>(
    eventName: K,
    listener: (...args: DesktopWindowEvents[K]) => void,
  ): void;
  removeListener<K extends keyof DesktopWindowEvents>(
    eventName: K,
    listener: (...args: DesktopWindowEvents[K]) => void,
  ): void;
  openDevTools(options: DesktopWindowOpenDevToolsOptions): void;
  setWindowOpenHandler(handler: DesktopWindowOpenHandler): void;
  setZoomFactor(factor: number): void;
}

export interface DesktopBrowserWindow extends StatefulBrowserWindow {
  readonly id: number;
  focus(): void;
  isMinimized(): boolean;
  loadURL(url: string): Promise<void>;
  maximize(): void;
  on(
    eventName: "close" | "closed" | "enter-full-screen" | "leave-full-screen",
    listener: () => void,
  ): void;
  once(eventName: "ready-to-show", listener: () => void): void;
  restore(): void;
  setFullScreen(isFullScreen: boolean): void;
  setBackgroundColor(color: string): void;
  setSheetOffset(offsetY: number): void;
  show(): void;
  webContents: DesktopWindowWebContents;
}

export interface DesktopBrowserWindowCreator {
  create(options: BrowserWindowConstructorOptions): DesktopBrowserWindow;
}

interface OpenExternalUrlArgs {
  url: string;
}

interface OpenImportLinkArgs {
  url: string;
  webContentsId: number;
}

interface CreateDesktopWindowFactoryArgs {
  browserWindowCreator: DesktopBrowserWindowCreator;
  createWindowStateKey(): WindowStateKey;
  displayWorkAreas: DisplayWorkArea[] | null;
  icon: DesktopWindowIcon;
  isLinuxTransparent: boolean;
  isMac: boolean;
  isLinuxFrameless: boolean;
  isQuitting(): boolean;
  getServerTargetGeneration(): number;
  logWarning(message: string): void;
  shouldUseDarkColors(): boolean;
  openExternalUrl(args: OpenExternalUrlArgs): void;
  openImportLink?: (args: OpenImportLinkArgs) => boolean;
  preloadPath: string;
  userDataPath: string;
  getAllowedAppOrigin?: () => string | null;
}

interface CreateDesktopWindowArgs {
  role?: "app" | "settings";
  initialUrl: string | null;
  stateKey: WindowStateKey | null;
}

interface RestoreDesktopWindowsArgs {
  initialUrl: string | null;
}

interface LoadDesktopWindowsUrlArgs {
  url: string;
  webContentsId?: number;
}

export interface DesktopWindowFactory {
  createWindow(args: CreateDesktopWindowArgs): Promise<DesktopBrowserWindow>;
  focusFirstWindow(): boolean;
  hasOpenWindows(): boolean;
  isAllowedLocalViewUrl(webContentsId: number, url: string): boolean;
  loadUrl(args: LoadDesktopWindowsUrlArgs): Promise<void>;
  openDevTools(): void;
  persistOpenWindows(): Promise<void>;
  restoreSavedWindows(
    args: RestoreDesktopWindowsArgs,
  ): Promise<DesktopBrowserWindow[]>;
}

interface DesktopWindowEntry {
  role: "app" | "settings";
  browserWindow: DesktopBrowserWindow;
  navigation: ReturnType<typeof createDesktopWindowNavigation>;
}

interface ResolveWindowStateKeyArgs {
  activeWindows: Map<WindowStateKey, DesktopWindowEntry>;
  createWindowStateKey(): WindowStateKey;
  pendingStateKeys: Set<WindowStateKey>;
  requestedStateKey: WindowStateKey | null;
}

interface CreateWindowOptionsArgs {
  backgroundColor: string | null;
  bounds: WindowBounds;
  icon: DesktopWindowIcon;
  isLinuxTransparent: boolean;
  isMac: boolean;
  isLinuxFrameless: boolean;
  preloadPath: string;
}

function resolveWindowStateKey(
  args: ResolveWindowStateKeyArgs,
): WindowStateKey {
  if (args.requestedStateKey !== null) {
    return args.requestedStateKey;
  }

  if (
    !args.activeWindows.has(PRIMARY_WINDOW_STATE_KEY) &&
    !args.pendingStateKeys.has(PRIMARY_WINDOW_STATE_KEY)
  ) {
    return PRIMARY_WINDOW_STATE_KEY;
  }

  let stateKey = args.createWindowStateKey();

  while (
    args.activeWindows.has(stateKey) ||
    args.pendingStateKeys.has(stateKey)
  ) {
    stateKey = args.createWindowStateKey();
  }

  return stateKey;
}

function createWindowOptions(
  args: CreateWindowOptionsArgs,
): BrowserWindowConstructorOptions {
  return {
    ...(args.backgroundColor === null
      ? {}
      : { backgroundColor: args.backgroundColor }),
    ...(args.isLinuxFrameless ? { frame: false } : {}),
    ...(args.isLinuxTransparent
      ? { backgroundColor: "#00000000", transparent: true }
      : {}),
    ...(args.isMac
      ? {
          vibrancy: "sidebar",
          visualEffectState: "followWindow",
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION,
        }
      : { autoHideMenuBar: true }),
    height: args.bounds.height,
    icon: args.icon,
    minHeight: MIN_WINDOW_HEIGHT,
    minWidth: MIN_WINDOW_WIDTH,
    show: false,
    title: "Omnyo",
    webPreferences: {
      ...(args.isMac
        ? { additionalArguments: ["--omnyo-window-vibrancy=sidebar"] }
        : {}),
      contextIsolation: true,
      nodeIntegration: false,
      preload: args.preloadPath,
      sandbox: true,
      spellcheck: true,
    },
    width: args.bounds.width,
    x: args.bounds.x,
    y: args.bounds.y,
  };
}

export function createDesktopWindowFactory(
  args: CreateDesktopWindowFactoryArgs,
): DesktopWindowFactory {
  const activeWindows = new Map<WindowStateKey, DesktopWindowEntry>();
  const pendingStateKeys = new Set<WindowStateKey>();
  let lastLoadedHttpOrigin: string | null = null;

  function resolveAllowedAppOrigin(): string | null {
    return (
      parseHttpOrigin(args.getAllowedAppOrigin?.() ?? null) ??
      lastLoadedHttpOrigin
    );
  }

  function isAllowedTopLevelNavigation(
    navigation: ReturnType<typeof createDesktopWindowNavigation>,
    url: string,
  ): boolean {
    if (navigation.isExpectedUrl(url)) {
      return true;
    }

    const allowedOrigin = resolveAllowedAppOrigin();
    const targetOrigin = parseHttpOrigin(url);

    return (
      allowedOrigin !== null &&
      targetOrigin !== null &&
      targetOrigin === allowedOrigin
    );
  }

  function openDisallowedExternalNavigation(url: string): void {
    const externalUrl = resolveDesktopExternalUrl(url);

    if (externalUrl !== null) {
      args.openExternalUrl({ url: externalUrl });
    }
  }

  async function createWindow(
    createArgs: CreateDesktopWindowArgs,
  ): Promise<DesktopBrowserWindow> {
    const stateKey = resolveWindowStateKey({
      activeWindows,
      createWindowStateKey: args.createWindowStateKey,
      pendingStateKeys,
      requestedStateKey: createArgs.stateKey,
    });

    pendingStateKeys.add(stateKey);

    try {
      const restoredState = await restoreBrowserWindowState({
        displayWorkAreas: args.displayWorkAreas,
        stateKey,
        userDataPath: args.userDataPath,
      });

      const role = createArgs.role ?? "app";

      const options = createWindowOptions({
        backgroundColor: args.isMac
          ? null
          : args.shouldUseDarkColors()
            ? "#0f1116"
            : "#ffffff",
        bounds: restoredState.bounds,
        icon: args.icon,
        isLinuxTransparent: args.isLinuxTransparent,
        isMac: args.isMac,
        isLinuxFrameless: args.isLinuxFrameless,
        preloadPath: args.preloadPath,
      });

      if (role === "settings") {
        Object.assign(options, {
          width: 720,
          height: 560,
          minWidth: 640,
          minHeight: 420,
          useContentSize: true,
          title: "Settings",
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          frame: true,
          titleBarStyle: "default",
          trafficLightPosition: undefined,
        });
        options.webPreferences = {
          ...options.webPreferences,
          additionalArguments: [
            ...(options.webPreferences?.additionalArguments ?? []),
            "--omnyo-window-role=settings",
          ],
        };
      }

      const browserWindow = args.browserWindowCreator.create(options);

      if (args.isMac) browserWindow.setSheetOffset(MACOS_WINDOW_TOOLBAR_HEIGHT);

      if (!args.isLinuxTransparent && !args.isMac) {
        browserWindow.webContents.on(
          "did-change-theme-color",
          (_event, color) => {
            if (color !== null) {
              browserWindow.setBackgroundColor(color);
            }
          },
        );
      }

      browserWindow.webContents.session.setSpellCheckerEnabled(true);

      const navigation = createDesktopWindowNavigation({
        browserWindow,
        getServerTargetGeneration: args.getServerTargetGeneration,
        isQuitting: args.isQuitting,
        logWarning: args.logWarning,
      });

      activeWindows.set(stateKey, { browserWindow, navigation, role });

      const onWillFrameNavigate = (
        event: DesktopWillFrameNavigateEvent,
      ): void => {
        if (
          !event.isMainFrame ||
          isAllowedTopLevelNavigation(navigation, event.url)
        ) {
          return;
        }

        event.preventDefault();

        if (
          args.openImportLink?.({
            url: event.url,
            webContentsId: browserWindow.webContents.id,
          }) === true
        ) {
          return;
        }

        openDisallowedExternalNavigation(event.url);
      };

      const onWillRedirect = (
        event: Event,
        url: string,
        _isInPlace: boolean,
        isMainFrame: boolean,
      ): void => {
        if (!isMainFrame || isAllowedTopLevelNavigation(navigation, url)) {
          return;
        }

        event.preventDefault();
        openDisallowedExternalNavigation(url);
      };

      const webContents = browserWindow.webContents;

      webContents.on("will-frame-navigate", onWillFrameNavigate);
      webContents.on("will-redirect", onWillRedirect);

      if (role !== "settings" && restoredState.isMaximized) {
        browserWindow.maximize();
      }

      if (role !== "settings" && restoredState.isFullScreen) {
        browserWindow.setFullScreen(true);
      }

      browserWindow.once("ready-to-show", () => {
        browserWindow.show();
      });
      browserWindow.on("closed", () => {
        webContents.removeListener("will-frame-navigate", onWillFrameNavigate);
        webContents.removeListener("will-redirect", onWillRedirect);
        navigation.stop();
        activeWindows.delete(stateKey);

        if (!args.isQuitting() && role !== "settings") {
          void removePersistedWindowState({
            stateKey,
            userDataPath: args.userDataPath,
          });
        }
      });
      browserWindow.webContents.setWindowOpenHandler((details) => {
        if (
          args.openImportLink?.({
            url: details.url,
            webContentsId: browserWindow.webContents.id,
          }) === true
        ) {
          return { action: "deny" };
        }

        const url = resolveDesktopExternalUrl(details.url);

        if (url !== null) {
          args.openExternalUrl({ url });
        }

        return { action: "deny" };
      });

      const initialUrl = createArgs.initialUrl;

      if (initialUrl !== null) {
        const origin = parseHttpOrigin(initialUrl);

        if (origin !== null) {
          lastLoadedHttpOrigin = origin;
        }

        browserWindow.webContents.setZoomFactor(1);
        await navigation.load(initialUrl);
      }

      return browserWindow;
    } finally {
      pendingStateKeys.delete(stateKey);
    }
  }

  async function restoreSavedWindows(
    restoreArgs: RestoreDesktopWindowsArgs,
  ): Promise<DesktopBrowserWindow[]> {
    const entries = await readPersistedWindowStateEntries({
      userDataPath: args.userDataPath,
    });

    if (entries.length === 0) {
      return [
        await createWindow({
          initialUrl: restoreArgs.initialUrl,
          stateKey: PRIMARY_WINDOW_STATE_KEY,
        }),
      ];
    }

    const restoredWindows: DesktopBrowserWindow[] = [];

    for (const entry of entries) {
      restoredWindows.push(
        await createWindow({
          initialUrl: restoreArgs.initialUrl,
          stateKey: entry.stateKey,
        }),
      );
    }

    return restoredWindows;
  }

  async function loadUrl(args: LoadDesktopWindowsUrlArgs): Promise<void> {
    const origin = parseHttpOrigin(args.url);

    if (origin !== null) {
      lastLoadedHttpOrigin = origin;
    }

    const targetWindows =
      args.webContentsId === undefined
        ? [...activeWindows.values()]
        : [...activeWindows.values()].filter(
            ({ browserWindow }) =>
              !browserWindow.isDestroyed() &&
              browserWindow.webContents.id === args.webContentsId,
          );

    const entriesToLoad =
      targetWindows.length > 0 ? targetWindows : [...activeWindows.values()];

    const loadPromises: Promise<void>[] = [];

    for (const { browserWindow, navigation, role } of entriesToLoad) {
      browserWindow.webContents.setZoomFactor(1);

      const url =
        role === "settings"
          ? new URL("/settings?window=settings", args.url).href
          : args.url;

      loadPromises.push(navigation.load(url).then(() => undefined));
    }

    await Promise.all(loadPromises);
  }

  function isAllowedLocalViewUrl(webContentsId: number, url: string): boolean {
    if (!url.startsWith("data:")) return false;

    for (const { browserWindow, navigation } of activeWindows.values()) {
      if (
        !browserWindow.isDestroyed() &&
        browserWindow.webContents.id === webContentsId
      ) {
        return navigation.isExpectedUrl(url);
      }
    }

    return false;
  }

  function focusFirstWindow(): boolean {
    for (const { browserWindow, role } of activeWindows.values()) {
      if (role === "settings") continue;

      if (browserWindow.isMinimized()) {
        browserWindow.restore();
      }

      browserWindow.focus();

      return true;
    }

    return false;
  }

  function openDevTools(): void {
    for (const { browserWindow } of activeWindows.values()) {
      browserWindow.webContents.openDevTools({ mode: "detach" });
    }
  }

  async function persistOpenWindows(): Promise<void> {
    const snapshots: PersistBrowserWindowStateSnapshot[] = [];

    for (const [stateKey, { browserWindow, role }] of activeWindows.entries()) {
      if (role === "settings") continue;
      snapshots.push({ browserWindow, stateKey });
    }

    await persistBrowserWindowStates({
      snapshots,
      userDataPath: args.userDataPath,
    });
  }

  return {
    createWindow,
    focusFirstWindow,
    hasOpenWindows() {
      return activeWindows.size > 0;
    },
    isAllowedLocalViewUrl,
    loadUrl,
    openDevTools,
    persistOpenWindows,
    restoreSavedWindows,
  };
}
