import {
  desktopPaletteTokens,
  omnyoDesktopWindowPaletteSchema,
} from "@omnyo/desktop-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCommandId } from "@omnyo/domain";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopBrowserFindResult,
  OmnyoDesktopBrowserOpenTabRequest,
  OmnyoDesktopBrowserScopedOpenTabRequest,
  OmnyoDesktopBrowserSnapshot,
  OmnyoDesktopBrowserState,
  OmnyoDesktopInfo,
  OmnyoDesktopWindowState,
} from "@omnyo/desktop-contract";
import {
  OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
  OMNYO_DESKTOP_GET_INFO_CHANNEL,
  OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
  OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
  OMNYO_DESKTOP_SET_THEME_CHANNEL,
  OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
} from "../src/desktop-update-ipc.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
} from "../src/toast-overlay-ipc.js";
import {
  OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DISMISS_MACOS_PERMISSION_HELPER_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_MACOS_PRIVACY_SETTINGS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_MACOS_SPOTLIGHT_SETTINGS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_REVEAL_MACOS_APP_BUNDLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_START_MACOS_APP_DRAG_CHANNEL,
  OMNYO_DESKTOP_BROWSER_START_MACOS_SPOTLIGHT_DRAG_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
} from "../src/desktop-browser-ipc.js";
import {
  OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
  OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
  OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL,
  OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL,
  OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
  OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
  OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
  OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
} from "../src/desktop-window-command-ipc.js";

const electronMock = vi.hoisted(() => {
  interface IpcRendererEvent {}

  interface SendCall {
    channel: string;
    payload: unknown;
  }

  type IpcRendererListener = (
    event: IpcRendererEvent,
    payload: unknown,
  ) => void;

  const desktopInfo: OmnyoDesktopInfo = {
    lastCheckedAt: null,
    latestVersion: null,
    pendingVersion: null,
    platform: "macos",
    updateAvailable: false,
    updateDownloaded: false,
    version: "0.0.0-test",
  };

  const desktopWindowState: OmnyoDesktopWindowState = {
    isFullScreen: false,
    isFocused: true,
    systemAccent: null,
  };

  const invokeCalls: string[] = [];
  const invokePayloads: Array<{ channel: string; payload: unknown }> = [];
  const invokeErrors = new Map<string, Error>();
  const listeners = new Map<string, IpcRendererListener>();
  const sendCalls: SendCall[] = [];
  const visualZoomLimitsCalls: Array<[number, number]> = [];
  let exposedApi: OmnyoDesktopApi | null = null;
  let exposedName: string | null = null;
  let zoomFactor = 1;

  return {
    get exposedApi() {
      return exposedApi;
    },
    get exposedName() {
      return exposedName;
    },
    invokeCalls,
    invokePayloads,
    invokeErrors,
    listeners,
    sendCalls,
    visualZoomLimitsCalls,
    reset(): void {
      exposedApi = null;
      exposedName = null;
      invokeCalls.length = 0;
      invokePayloads.length = 0;
      invokeErrors.clear();
      listeners.clear();
      sendCalls.length = 0;
      visualZoomLimitsCalls.length = 0;
      zoomFactor = 1;
    },
    setZoomFactor(nextZoomFactor: number): void {
      zoomFactor = nextZoomFactor;
    },
    contextBridge: {
      exposeInMainWorld(name: string, api: unknown): void {
        if (name === "omnyoDesktop") {
          exposedName = name;
          exposedApi = api as OmnyoDesktopApi;
        }
      },
    },
    ipcRenderer: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        invokeCalls.push(channel);
        invokePayloads.push({ channel, payload });
        const error = invokeErrors.get(channel);

        if (error !== undefined) return Promise.reject(error);

        if (channel === "omnyo-desktop:show-context-menu")
          return Promise.resolve(null);

        if (channel === "omnyo-desktop:get-server-choices")
          return Promise.resolve([
            { id: "builtin", name: "Local", active: true },
          ]);

        if (channel === "omnyo-desktop:get-window-state") {
          return Promise.resolve(desktopWindowState);
        }

        if (channel === "omnyo-desktop:browser:verify-macos-spotlight")
          return Promise.resolve("verified");

        return Promise.resolve(desktopInfo);
      },
      on(channel: string, listener: IpcRendererListener): void {
        listeners.set(channel, listener);
      },
      send(channel: string, payload: unknown): void {
        sendCalls.push({ channel, payload });
      },
    },
    webFrame: {
      getZoomFactor(): number {
        return zoomFactor;
      },
      setVisualZoomLevelLimits(
        minimumLevel: number,
        maximumLevel: number,
      ): void {
        visualZoomLimitsCalls.push([minimumLevel, maximumLevel]);
      },
    },
  };
});

vi.mock("electron", () => ({
  contextBridge: electronMock.contextBridge,
  ipcRenderer: electronMock.ipcRenderer,
  webFrame: electronMock.webFrame,
}));

interface EmitIpcPayloadArgs {
  channel: string;
  payload: unknown;
}

async function loadPreload(): Promise<OmnyoDesktopApi> {
  electronMock.reset();
  vi.resetModules();
  process.env.OMNYO_DESKTOP_VERSION = "0.0.0-test";
  await import("../src/preload.js");
  const api = electronMock.exposedApi;
  expect(electronMock.exposedName).toBe("omnyoDesktop");
  expect(api).not.toBeNull();

  if (api === null) {
    throw new Error("Expected preload to expose window.omnyoDesktop.");
  }

  return api;
}

function emitIpcPayload(args: EmitIpcPayloadArgs): void {
  const listener = electronMock.listeners.get(args.channel);
  expect(listener).toBeDefined();

  if (listener === undefined) {
    throw new Error(`Expected listener for ${args.channel}.`);
  }

  listener({}, args.payload);
}

describe("desktop preload browser API", () => {
  let api: OmnyoDesktopApi;

  beforeEach(async () => {
    api = await loadPreload();
  }, 30_000);

  it("accepts a failed storage result without discarding the saved selection", async () => {
    const status = {
      source: { sourceId: "chrome", sourceProfileDirectory: "Default" },
      lastRun: { ok: false, at: 1, reason: "storageFailed" },
      running: false,
      nextRunAt: null,
    };

    const invoke = vi
      .spyOn(electronMock.ipcRenderer, "invoke")
      .mockResolvedValue(status);

    try {
      await expect(api.browser.cookieSyncStatus?.()).resolves.toEqual(status);
    } finally {
      invoke.mockRestore();
    }
  });

  it("validates server updates and unsubscribes while sending only opaque selection IDs", async () => {
    expect(await api.getServerChoices?.()).toEqual([
      { id: "builtin", name: "Local", active: true },
    ]);
    const updates = vi.fn();
    const stop = api.onServerChoicesChange?.(updates);
    emitIpcPayload({
      channel: "omnyo-desktop:server-choices-changed",
      payload: [
        { id: "remote", name: "Remote", active: false, url: "private" },
      ],
    });
    expect(updates).not.toHaveBeenCalled();
    emitIpcPayload({
      channel: "omnyo-desktop:server-choices-changed",
      payload: [{ id: "remote", name: "Remote", active: false }],
    });
    expect(updates).toHaveBeenCalledWith([
      { id: "remote", name: "Remote", active: false },
    ]);
    stop?.();
    emitIpcPayload({
      channel: "omnyo-desktop:server-choices-changed",
      payload: [],
    });
    expect(updates).toHaveBeenCalledTimes(1);
    api.selectServer?.("remote");
    expect(electronMock.sendCalls).toContainEqual({
      channel: "omnyo-desktop:select-server",
      payload: "remote",
    });
  });

  it("requires a user gesture for read-only Spotlight verification", async () => {
    const userActivation = { isActive: false };
    vi.stubGlobal("navigator", { userActivation });

    try {
      expect(await api.browser.verifyMacosSpotlight?.(["/tmp"])).toBe(
        "unavailable",
      );
      const channel = "omnyo-desktop:browser:verify-macos-spotlight";
      expect(electronMock.invokeCalls).not.toContain(channel);
      userActivation.isActive = true;
      expect(await api.browser.verifyMacosSpotlight?.(["/tmp"])).toBe(
        "verified",
      );
      expect(electronMock.invokeCalls).toContain(channel);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("exposes only the typed browser commands and forwards them over fixed channels", async () => {
    const attachRequest = {
      threadId: "thread-1",
      existingOnly: true as const,
      tabId: "browser:a",
      url: "http://localhost:5173/",
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      visible: true,
    };

    const navigateRequest = {
      tabId: "browser:a",
      url: "https://example.com/",
    };

    const boundsRequest = {
      tabId: "browser:a",
      bounds: { x: 10, y: 20, width: 300, height: 200 },
    };

    const visibleRequest = {
      tabId: "browser:a",
      visible: false,
    };

    const findRequest = {
      tabId: "browser:a",
      text: "needle",
      forward: true,
      newSession: true,
    };

    const stopFindRequest = {
      tabId: "browser:a",
      action: "clearSelection" as const,
    };

    expect(Object.keys(api.browser).sort()).toEqual([
      "attach",
      "checkFullDiskAccess",
      "configureCookieSync",
      "cookieSyncStatus",
      "detach",
      "dismissMacosPermissionHelper",
      "evaluate",
      "findInPage",
      "focus",
      "getControl",
      "getTarget",
      "goBack",
      "goForward",
      "importCookies",
      "listImportSources",
      "navigate",
      "onControl",
      "onFindResult",
      "onFocus",
      "onMacosFullDiskAccessGranted",
      "onOpenTab",
      "onPageMessage",
      "onReveal",
      "onScopedOpenTab",
      "onSnapshot",
      "onState",
      "openFullDiskAccessSettings",
      "openMacosPrivacySettings",
      "openMacosSpotlightSettings",
      "releaseControl",
      "reload",
      "revealMacosAppBundle",
      "runCookieSync",
      "setBounds",
      "setHostFocus",
      "setVisible",
      "setVisibleWithoutFocus",
      "startMacosAppBundleDrag",
      "startMacosSpotlightFoldersDrag",
      "stop",
      "stopFindInPage",
      "verifyMacosSpotlight",
    ]);
    expect(api.browser).not.toHaveProperty("send");
    expect(api.browser).not.toHaveProperty("invoke");

    api.browser.attach(attachRequest);
    api.browser.detach("browser:a");
    api.browser.navigate(navigateRequest);
    api.browser.goBack("browser:a");
    api.browser.goForward("browser:a");
    api.browser.reload("browser:a");
    api.browser.stop("browser:a");
    api.browser.focus?.("browser:a");
    api.browser.setHostFocus?.("browser:a");
    api.browser.setHostFocus?.(null);
    api.browser.setBounds(boundsRequest);
    api.browser.setVisible(visibleRequest);
    api.browser.setVisibleWithoutFocus?.(visibleRequest);
    api.browser.findInPage?.(findRequest);
    api.browser.stopFindInPage?.(stopFindRequest);
    api.browser.openMacosPrivacySettings?.("fullDiskAccess");
    api.browser.openMacosSpotlightSettings?.();
    api.browser.startMacosAppBundleDrag?.();
    api.browser.startMacosSpotlightFoldersDrag?.(["/Users/alex/projects"]);
    api.browser.revealMacosAppBundle?.();
    api.browser.dismissMacosPermissionHelper?.();
    expect(api.focusWindow).toBeTypeOf("function");
    api.focusWindow?.();
    api.setTheme("dark");

    const palette = omnyoDesktopWindowPaletteSchema.parse({
      scheme: "dark",
      colors: Object.fromEntries(
        desktopPaletteTokens.map((key) => [key, "#abcdefff"]),
      ),
    });

    api.setWindowPalette?.(palette);
    await api.checkForUpdates();
    await expect(api.getWindowState?.()).resolves.toEqual({
      isFullScreen: false,
      isFocused: true,
      systemAccent: null,
    });
    await api.installUpdate();

    expect(electronMock.sendCalls).toEqual([
      { channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL, payload: attachRequest },
      {
        channel: OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
        payload: navigateRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
        payload: { tabId: "browser:a" },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
        payload: { tabId: null },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
        payload: boundsRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
        payload: visibleRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
        payload: visibleRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
        payload: findRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
        payload: stopFindRequest,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_OPEN_MACOS_PRIVACY_SETTINGS_CHANNEL,
        payload: "fullDiskAccess",
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_OPEN_MACOS_SPOTLIGHT_SETTINGS_CHANNEL,
        payload: undefined,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_START_MACOS_APP_DRAG_CHANNEL,
        payload: undefined,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_START_MACOS_SPOTLIGHT_DRAG_CHANNEL,
        payload: { paths: ["/Users/alex/projects"] },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_REVEAL_MACOS_APP_BUNDLE_CHANNEL,
        payload: undefined,
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_DISMISS_MACOS_PERMISSION_HELPER_CHANNEL,
        payload: undefined,
      },
      { channel: OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL, payload: undefined },
      { channel: OMNYO_DESKTOP_SET_THEME_CHANNEL, payload: "dark" },
      { channel: OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL, payload: palette },
    ]);
    expect(electronMock.invokeCalls).toContain(OMNYO_DESKTOP_GET_INFO_CHANNEL);
    expect(electronMock.invokeCalls).toContain(
      OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
    );
    expect(electronMock.invokeCalls).toContain(
      OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
    );
    expect(electronMock.invokeCalls).toContain(
      OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
    );
  }, 10_000);

  it("converts zoomed renderer bounds to native window coordinates", () => {
    expect(electronMock.visualZoomLimitsCalls).toEqual([[1, 1]]);
    electronMock.setZoomFactor(1.25);

    api.browser.attach({
      threadId: "thread-1",
      tabId: "browser:zoomed",
      url: "https://example.com/",
      bounds: { x: 800, y: 40, width: 400, height: 600 },
      visible: false,
    });
    api.browser.setBounds({
      tabId: "browser:zoomed",
      bounds: { x: 801, y: 41, width: 399, height: 599 },
    });

    expect(electronMock.sendCalls).toEqual([
      {
        channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
        payload: {
          threadId: "thread-1",
          tabId: "browser:zoomed",
          url: "https://example.com/",
          bounds: { x: 1000, y: 50, width: 500, height: 750 },
          visible: false,
        },
      },
      {
        channel: OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
        payload: {
          tabId: "browser:zoomed",
          bounds: { x: 1001, y: 51, width: 499, height: 749 },
        },
      },
    ]);
  });

  it("validates browser event payloads before notifying renderer listeners", () => {
    const states: OmnyoDesktopBrowserState[] = [];
    const openTabs: OmnyoDesktopBrowserOpenTabRequest[] = [];
    const scopedOpenTabs: OmnyoDesktopBrowserScopedOpenTabRequest[] = [];
    const focusedTabs: string[] = [];
    const snapshots: OmnyoDesktopBrowserSnapshot[] = [];
    const findResults: OmnyoDesktopBrowserFindResult[] = [];
    let closeWindowRequestCount = 0;
    let openNewTabCount = 0;
    const appCommands: AppCommandId[] = [];
    const windowStates: OmnyoDesktopWindowState[] = [];

    const state: OmnyoDesktopBrowserState = {
      tabId: "browser:a",
      url: "https://example.com/",
      title: "Example",
      isLoading: false,
      canGoBack: false,
      canGoForward: true,
      errorText: null,
    };

    const openTab: OmnyoDesktopBrowserOpenTabRequest = {
      url: "https://example.com/popup",
    };

    const scopedOpenTab: OmnyoDesktopBrowserScopedOpenTabRequest = {
      tabId: "browser:a",
      url: "https://example.com/scoped-popup",
    };

    const snapshot: OmnyoDesktopBrowserSnapshot = {
      tabId: "browser:a",
      dataUrl: null,
    };

    const findResult: OmnyoDesktopBrowserFindResult = {
      tabId: "browser:a",
      requestId: 3,
      activeMatchOrdinal: 1,
      matches: 4,
      finalUpdate: true,
    };

    api.browser.onState((nextState) => {
      states.push(nextState);
    });
    api.browser.onOpenTab((request) => {
      openTabs.push(request);
    });
    api.browser.onScopedOpenTab?.((request) => {
      scopedOpenTabs.push(request);
    });
    api.browser.onFocus?.((tabId) => {
      focusedTabs.push(tabId);
    });
    api.browser.onSnapshot?.((nextSnapshot) => {
      snapshots.push(nextSnapshot);
    });
    api.browser.onFindResult?.((result) => {
      findResults.push(result);
    });
    api.onOpenNewTab?.(() => {
      openNewTabCount += 1;
    });
    api.onAppCommand?.((command) => {
      appCommands.push(command);
    });
    api.onCloseWindowRequest?.(() => {
      closeWindowRequestCount += 1;

      return true;
    });
    api.onWindowStateChange?.((windowState) => {
      windowStates.push(windowState);
    });

    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
      payload: { ...state, extra: true },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
      payload: { url: "" },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
      payload: { tabId: "", url: "https://example.com/scoped-popup" },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
      payload: { tabId: "", extra: true },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
      payload: { tabId: "browser:a", dataUrl: 42 },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
      payload: { ...findResult, matches: -1 },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
      payload: { ...findResult, selectionArea: {} },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
      payload: { isFullScreen: false, extra: true },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
      payload: state,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
      payload: openTab,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
      payload: scopedOpenTab,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
      payload: { tabId: "browser:a" },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
      payload: snapshot,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
      payload: findResult,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
      payload: { isFullScreen: true, isFocused: true, systemAccent: null },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL,
      payload: null,
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
      payload: "not-a-command",
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
      payload: "thread.new",
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
      payload: null,
    });

    expect(states).toEqual([state]);
    expect(openTabs).toEqual([openTab]);
    expect(scopedOpenTabs).toEqual([scopedOpenTab]);
    expect(focusedTabs).toEqual(["browser:a"]);
    expect(snapshots).toEqual([snapshot]);
    expect(findResults).toEqual([findResult]);
    expect(windowStates).toEqual([
      { isFullScreen: true, isFocused: true, systemAccent: null },
    ]);
    expect(closeWindowRequestCount).toBe(1);
    expect(openNewTabCount).toBe(1);
    expect(appCommands).toEqual(["thread.new"]);
    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
      payload: true,
    });
  });

  it("keeps a download notification newer than a pending initial read", async () => {
    const snapshot = api.getInfo();
    emitIpcPayload({
      channel: OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
      payload: {
        lastCheckedAt: null,
        latestVersion: "1.0.363",
        pendingVersion: "1.0.363",
        platform: "macos",
        updateImpact: "desktop-only",
        updateAvailable: true,
        updateDownloaded: true,
        version: "1.0.362",
      },
    });
    await expect(snapshot).resolves.toMatchObject({
      updateDownloaded: true,
      updateImpact: "desktop-only",
    });
    expect(api.updateDownloaded).toBe(true);
  });

  it("routes the log viewer request to main and mirrors its availability", async () => {
    await api.openServerDaemonLogs?.();
    expect(electronMock.invokeCalls).toContain(
      OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
    );

    expect(api.serverDaemonLogsAvailable).toBeUndefined();
    emitIpcPayload({
      channel: OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
      payload: {
        lastCheckedAt: null,
        latestVersion: null,
        pendingVersion: null,
        platform: "macos",
        serverDaemonLogsAvailable: true,
        updateAvailable: false,
        updateDownloaded: false,
        version: "0.0.0-test",
      },
    });
    expect(api.serverDaemonLogsAvailable).toBe(true);
  });

  it("passes the main process's install refusal to the caller", async () => {
    electronMock.invokeErrors.set(
      OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
      new Error(
        "Error invoking remote method 'omnyo-desktop:install-update': Error: Private update admission is already held",
      ),
    );

    await expect(api.installUpdate()).rejects.toThrow(
      /^Private update admission is already held$/u,
    );
  });

  it("hands open-thread requests to the app and acknowledges them", () => {
    const opened: string[] = [];
    const unsubscribe = api.onOpenThread?.((threadId) => opened.push(threadId));

    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
      payload: { threadId: "thr_missing_request" },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
      payload: { requestId: "request-1", threadId: "thr_one" },
    });

    expect(opened).toEqual(["thr_one"]);
    expect(
      electronMock.sendCalls.filter(
        (call) => call.channel === OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
      ),
    ).toEqual([
      {
        channel: OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
        payload: { requestId: "request-1", handled: true },
      },
    ]);

    unsubscribe?.();
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
      payload: { requestId: "request-2", threadId: "thr_two" },
    });

    expect(opened).toEqual(["thr_one"]);
    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
      payload: { requestId: "request-2", handled: false },
    });
  });

  it("hands skill pack import requests to the app and acknowledges them", () => {
    const opened: Array<{ kind: string; slug: string; digest: string }> = [];

    const unsubscribe = api.onOpenSkillPackImport?.((link) =>
      opened.push(link),
    );

    const digest = "a".repeat(64);

    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
      payload: { kind: "import", slug: "seo-skills", digest },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
      payload: {
        requestId: "pack-req-bad",
        kind: "import",
        slug: "../bad",
        digest,
      },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
      payload: {
        requestId: "pack-req-1",
        kind: "import",
        slug: "seo-skills",
        digest,
      },
    });

    expect(opened).toEqual([{ kind: "import", slug: "seo-skills", digest }]);
    expect(
      electronMock.sendCalls.filter(
        (call) =>
          call.channel ===
          OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
      ),
    ).toEqual([
      {
        channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
        payload: { requestId: "pack-req-1", handled: true },
      },
    ]);

    unsubscribe?.();
    emitIpcPayload({
      channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
      payload: {
        requestId: "pack-req-2",
        kind: "source",
        slug: "seo-audit",
        digest,
      },
    });

    expect(opened).toEqual([{ kind: "import", slug: "seo-skills", digest }]);
    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
      payload: { requestId: "pack-req-2", handled: false },
    });
  });

  it("answers unhandled close-window requests so main closes the window", () => {
    emitIpcPayload({
      channel: OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
      payload: null,
    });

    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
      payload: false,
    });
  });

  it("scales showContextMenu coordinates by the active zoom factor", async () => {
    const baseRequest = {
      items: [
        { type: "item" as const, id: "open", label: "Open", enabled: true },
      ],
    };

    electronMock.setZoomFactor(1.25);
    await api.showContextMenu?.({ ...baseRequest, x: 100, y: 201 });
    expect(electronMock.invokePayloads.at(-1)).toEqual({
      channel: "omnyo-desktop:show-context-menu",
      payload: { ...baseRequest, x: 125, y: 251 },
    });

    electronMock.setZoomFactor(0.8);
    await api.showContextMenu?.({ ...baseRequest, x: 100, y: 201 });
    expect(electronMock.invokePayloads.at(-1)).toEqual({
      channel: "omnyo-desktop:show-context-menu",
      payload: { ...baseRequest, x: 80, y: 161 },
    });

    await api.showContextMenu?.(baseRequest);
    expect(electronMock.invokePayloads.at(-1)).toEqual({
      channel: "omnyo-desktop:show-context-menu",
      payload: baseRequest,
    });
  });

  it("zoom-scales toast overlay bounds, forwards null, and delivers parsed overlay events", async () => {
    const api = await loadPreload();
    electronMock.setZoomFactor(1.25);

    expect(api.supportsMeasuredToasts).toBe(true);

    const state = {
      bounds: { x: 800, y: 40, width: 320, height: 100 },
      items: [],
    };

    api.setToastOverlay?.(state);
    api.setToastOverlay?.(null);

    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
      payload: {
        bounds: { x: 1000, y: 50, width: 400, height: 125 },
        items: [],
      },
    });
    expect(electronMock.sendCalls).toContainEqual({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
      payload: null,
    });

    const events: unknown[] = [];

    const unsubscribe = api.onToastOverlayEvent?.((event) =>
      events.push(event),
    );

    emitIpcPayload({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
      payload: { type: "hover", hovered: true },
    });
    emitIpcPayload({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
      payload: { type: "bogus" },
    });
    expect(events).toEqual([{ type: "hover", hovered: true }]);

    unsubscribe?.();
    emitIpcPayload({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
      payload: { type: "hover", hovered: false },
    });
    expect(events).toEqual([{ type: "hover", hovered: true }]);
  });
});
