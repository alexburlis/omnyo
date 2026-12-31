import {
  DESKTOP_STARTUP_BACKGROUND,
  TRANSPARENT_WINDOW_BACKGROUND,
} from "./desktop-document-theme.js";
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

export const MACOS_WINDOW_TOOLBAR_HEIGHT = 64;

const MACOS_TRAFFIC_LIGHT_POSITION = {
  x: 18,
  y: 24,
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
  setVisualZoomLevelLimits?(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void>;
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
  setVibrancy?(
    type: Electron.BrowserWindowConstructorOptions["vibrancy"] | null,
  ): void;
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

export interface DesktopWindowVibrancy {
  enabled: boolean;
  backgroundColor?: string;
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
  setWindowVibrancy(
    browserWindow: DesktopBrowserWindow,
    vibrancy: DesktopWindowVibrancy,
  ): void;
}

interface DesktopWindowEntry {
  browserWindow: DesktopBrowserWindow;
  navigation: ReturnType<typeof createDesktopWindowNavigation>;
  vibrancy?: DesktopWindowVibrancy;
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
  macVibrancyEnabled: boolean;
  preloadPath: string;
}

function vibrancyFromPersistedState(state: {
  backgroundColor?: string;
  vibrancyEnabled?: boolean;
}): DesktopWindowVibrancy | undefined {
  if (
    state.vibrancyEnabled === undefined &&
    state.backgroundColor === undefined
  ) {
    return undefined;
  }

  return {
    enabled: state.vibrancyEnabled ?? true,
    ...(state.backgroundColor === undefined
      ? {}
      : { backgroundColor: state.backgroundColor }),
  };
}

function normalizeVibrancy(
  vibrancy: DesktopWindowVibrancy,
): DesktopWindowVibrancy {
  return vibrancy.backgroundColor === undefined
    ? { enabled: vibrancy.enabled }
    : { enabled: vibrancy.enabled, backgroundColor: vibrancy.backgroundColor };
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
      ? { backgroundColor: TRANSPARENT_WINDOW_BACKGROUND, transparent: true }
      : {}),
    ...(args.isMac
      ? {
          ...(args.macVibrancyEnabled
            ? {
                vibrancy: "sidebar" as const,
                visualEffectState: "followWindow" as const,
              }
            : {}),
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
        ? {
            additionalArguments: [
              args.macVibrancyEnabled
                ? "--omnyo-window-vibrancy=sidebar"
                : "--omnyo-window-vibrancy=supported",
            ],
          }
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

const VIBRANCY_PERSIST_DEBOUNCE_MS = 100;

export function createDesktopWindowFactory(
  args: CreateDesktopWindowFactoryArgs,
): DesktopWindowFactory {
  const activeWindows = new Map<WindowStateKey, DesktopWindowEntry>();
  const pendingStateKeys = new Set<WindowStateKey>();
  let lastLoadedHttpOrigin: string | null = null;
  let lastKnownVibrancy: DesktopWindowVibrancy | undefined;
  let persistVibrancyTimer: ReturnType<typeof setTimeout> | null = null;

  function resolveFallbackBackgroundColor(): string {
    return args.shouldUseDarkColors()
      ? DESKTOP_STARTUP_BACKGROUND.dark
      : DESKTOP_STARTUP_BACKGROUND.light;
  }

  function clearPersistVibrancyTimer(): void {
    if (persistVibrancyTimer !== null) {
      clearTimeout(persistVibrancyTimer);
      persistVibrancyTimer = null;
    }
  }

  function schedulePersistOpenWindows(): void {
    clearPersistVibrancyTimer();
    persistVibrancyTimer = setTimeout(() => {
      persistVibrancyTimer = null;
      void persistOpenWindows().catch((error: unknown) => {
        args.logWarning(
          `Could not persist desktop window vibrancy state: ${String(error)}`,
        );
      });
    }, VIBRANCY_PERSIST_DEBOUNCE_MS);
    persistVibrancyTimer.unref?.();
  }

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

      const entryVibrancy = vibrancyFromPersistedState(restoredState);

      if (entryVibrancy !== undefined && lastKnownVibrancy === undefined) {
        lastKnownVibrancy = entryVibrancy;
      }

      const resolvedVibrancy = entryVibrancy ?? lastKnownVibrancy;
      const macVibrancyEnabled = resolvedVibrancy?.enabled !== false;

      const options = createWindowOptions({
        backgroundColor: args.isMac
          ? macVibrancyEnabled
            ? null
            : (resolvedVibrancy?.backgroundColor ??
              resolveFallbackBackgroundColor())
          : resolveFallbackBackgroundColor(),
        bounds: restoredState.bounds,
        icon: args.icon,
        isLinuxTransparent: args.isLinuxTransparent,
        isMac: args.isMac,
        isLinuxFrameless: args.isLinuxFrameless,
        macVibrancyEnabled,
        preloadPath: args.preloadPath,
      });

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

      activeWindows.set(stateKey, {
        browserWindow,
        navigation,
        ...(resolvedVibrancy === undefined
          ? {}
          : { vibrancy: resolvedVibrancy }),
      });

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

      const onDidFinishLoad = (): void => {
        void webContents
          .setVisualZoomLevelLimits?.(1, 1)
          .catch((error: unknown) => {
            if (!webContents.isDestroyed())
              args.logWarning(
                `Could not set window zoom limits: ${String(error)}`,
              );
          });
      };

      onDidFinishLoad();
      webContents.on("did-finish-load", onDidFinishLoad);
      webContents.on("will-frame-navigate", onWillFrameNavigate);
      webContents.on("will-redirect", onWillRedirect);

      if (restoredState.isMaximized) {
        browserWindow.maximize();
      }

      if (restoredState.isFullScreen) {
        browserWindow.setFullScreen(true);
      }

      browserWindow.once("ready-to-show", () => {
        browserWindow.show();
      });
      browserWindow.on("closed", () => {
        webContents.removeListener("did-finish-load", onDidFinishLoad);
        webContents.removeListener("will-frame-navigate", onWillFrameNavigate);
        webContents.removeListener("will-redirect", onWillRedirect);
        navigation.stop();
        activeWindows.delete(stateKey);

        if (activeWindows.size === 0 || args.isQuitting()) {
          clearPersistVibrancyTimer();
        }

        if (!args.isQuitting()) {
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

    for (const entry of entries) {
      const entryVibrancy = vibrancyFromPersistedState(entry);

      if (entryVibrancy !== undefined) {
        if (
          entry.stateKey === PRIMARY_WINDOW_STATE_KEY ||
          lastKnownVibrancy === undefined
        ) {
          lastKnownVibrancy = entryVibrancy;
        }

        if (entry.stateKey === PRIMARY_WINDOW_STATE_KEY) {
          break;
        }
      }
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

    for (const { browserWindow, navigation } of entriesToLoad) {
      browserWindow.webContents.setZoomFactor(1);
      loadPromises.push(navigation.load(args.url).then(() => undefined));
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
    for (const { browserWindow } of activeWindows.values()) {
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

  function findEntryByWindow(
    browserWindow: DesktopBrowserWindow,
  ): DesktopWindowEntry | undefined {
    for (const entry of activeWindows.values()) {
      if (entry.browserWindow === browserWindow) {
        return entry;
      }
    }

    return undefined;
  }

  function setWindowVibrancy(
    browserWindow: DesktopBrowserWindow,
    vibrancy: DesktopWindowVibrancy,
  ): void {
    if (browserWindow.isDestroyed()) return;

    const nextVibrancy = normalizeVibrancy(vibrancy);
    const entry = findEntryByWindow(browserWindow);
    const currentVibrancy = entry?.vibrancy ?? { enabled: true };

    if (
      currentVibrancy.enabled === nextVibrancy.enabled &&
      currentVibrancy.backgroundColor === nextVibrancy.backgroundColor
    ) {
      return;
    }

    if (entry !== undefined) {
      entry.vibrancy = nextVibrancy;
    }

    lastKnownVibrancy = nextVibrancy;

    if (nextVibrancy.enabled) {
      browserWindow.setVibrancy?.("sidebar");
      browserWindow.setBackgroundColor(TRANSPARENT_WINDOW_BACKGROUND);
    } else {
      browserWindow.setVibrancy?.(null);
      browserWindow.setBackgroundColor(
        nextVibrancy.backgroundColor ?? resolveFallbackBackgroundColor(),
      );
    }

    if (entry !== undefined) {
      schedulePersistOpenWindows();
    }
  }

  async function persistOpenWindows(): Promise<void> {
    clearPersistVibrancyTimer();

    const snapshots: PersistBrowserWindowStateSnapshot[] = [];

    for (const [
      stateKey,
      { browserWindow, vibrancy },
    ] of activeWindows.entries()) {
      snapshots.push({
        browserWindow,
        stateKey,
        ...(vibrancy === undefined
          ? {}
          : {
              ...(vibrancy.backgroundColor === undefined
                ? {}
                : { backgroundColor: vibrancy.backgroundColor }),
              vibrancyEnabled: vibrancy.enabled,
            }),
      });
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
    setWindowVibrancy,
  };
}
