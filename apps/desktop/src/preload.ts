import { appCommandIdSchema } from "@omnyo/domain";
import {
  OMNYO_DESKTOP_SET_MENU_STATE_CHANNEL,
  OMNYO_DESKTOP_SET_VERSION_SUMMARY_CHANNEL,
  OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL,
  omnyoDesktopInstallUpdateOptionsSchema,
  type OmnyoDesktopInstallUpdateOptions,
  omnyoDesktopBrowserCookieSyncStatusSchema,
  omnyoDesktopFullDiskAccessStatusSchema,
  spotlightVerificationSchema,
  omnyoDesktopBrowserEvaluateResultSchema,
  omnyoDesktopBrowserFindResultSchema,
  omnyoDesktopBrowserOpenTabRequestSchema,
  omnyoDesktopBrowserPageMessageSchema,
  omnyoDesktopBrowserScopedOpenTabRequestSchema,
  omnyoDesktopBrowserTabRefSchema,
  omnyoDesktopBrowserSnapshotSchema,
  omnyoDesktopBrowserStateSchema,
  omnyoDesktopBrowserTargetSchema,
  omnyoDesktopBrowserViewBoundsSchema,
  omnyoDesktopBrowserControlStateSchema,
  omnyoDesktopBrowserRevealRequestSchema,
  omnyoDesktopInfoSchema,
  omnyoDesktopLocalDaemonStatusPortSchema,
  omnyoDesktopNativeFileClassificationsSchema,
  omnyoDesktopAccountDiscoveryResultSchema,
  omnyoDesktopConnectResultSchema,
  omnyoDesktopConnectServerSchema,
  omnyoDesktopLinkWorkerResultSchema,
  omnyoDesktopServerModeSchema,
  omnyoDesktopServerChoicesSchema,
  omnyoDesktopSkillPackImportLinkSchema,
  omnyoDesktopToastOverlayEventSchema,
  omnyoDesktopWindowStateSchema,
  workflowImportReferenceSchema,
  type OmnyoDesktopApi,
  type OmnyoDesktopBrowserApi,
  type OmnyoDesktopBrowserViewBounds,
  type OmnyoDesktopClipboardContent,
  type OmnyoDesktopCloseWindowRequestHandler,
  type OmnyoDesktopInfo,
  type OmnyoDesktopInfoChangeHandler,
  type OmnyoDesktopInfoUnsubscribe,
  type OmnyoDesktopOpenNewTabHandler,
  type OmnyoDesktopOpenSkillPackImportHandler,
  type OmnyoDesktopOpenThreadHandler,
  type OmnyoDesktopWindowFindRequest,
  type OmnyoDesktopWindowState,
  type OmnyoDesktopWindowStateChangeHandler,
  type OmnyoDesktopZoomChangeHandler,
} from "@omnyo/desktop-contract";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import {
  DESKTOP_NOTIFICATION_DELIVER_CHANNEL,
  DESKTOP_NOTIFICATION_PRESENTATION_CHANNEL,
} from "./desktop-notifications-ipc.js";
import { OMNYO_DESKTOP_SET_ATTENTION_CHANNEL } from "./desktop-attention-ipc.js";
import {
  TAKE_WORKFLOW_IMPORT_CHANNEL,
  READ_ORCA_ROLE_CHANNEL,
  WORKFLOW_IMPORT_READY_CHANNEL,
} from "./workflow-import-ipc.js";
import {
  desktopBrowserImportOutcomeSchema,
  desktopBrowserImportSelectionSchema,
  desktopBrowserImportSourceSchema,
  statusResponseSchema,
  type StatusResponse,
} from "@omnyo/host-daemon-contract";
import { OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL } from "./desktop-local-daemon-ipc.js";
import { z } from "zod";
import {
  OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
  OMNYO_DESKTOP_GET_INFO_CHANNEL,
  OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
  OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
  OMNYO_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL,
  OMNYO_DESKTOP_SET_THEME_CHANNEL,
  OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
  OMNYO_DESKTOP_SET_WINDOW_VIBRANCY_CHANNEL,
  OMNYO_DESKTOP_ZOOM_COMMAND_CHANNEL,
} from "./desktop-update-ipc.js";
import {
  OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_REVEAL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
  OMNYO_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
  OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_STATUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_CONFIGURE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_RUN_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_FULL_DISK_ACCESS_SETTINGS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_MACOS_PRIVACY_SETTINGS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_CHECK_FULL_DISK_ACCESS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_MACOS_FDA_GRANTED_CHANNEL,
  OMNYO_DESKTOP_BROWSER_VERIFY_MACOS_SPOTLIGHT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_OPEN_MACOS_SPOTLIGHT_SETTINGS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_START_MACOS_APP_DRAG_CHANNEL,
  OMNYO_DESKTOP_BROWSER_START_MACOS_SPOTLIGHT_DRAG_CHANNEL,
  OMNYO_DESKTOP_BROWSER_REVEAL_MACOS_APP_BUNDLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DISMISS_MACOS_PERMISSION_HELPER_CHANNEL,
  OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
} from "./desktop-browser-ipc.js";
import {
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_CONTROLLER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_WORKER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_DISCOVER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_SERVER_MODE_CHANNEL,
} from "./onboarding-account-ipc.js";
import {
  OMNYO_DESKTOP_GET_SERVER_CHOICES_CHANNEL,
  OMNYO_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
  OMNYO_DESKTOP_SELECT_SERVER_CHANNEL,
  OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
  OMNYO_DESKTOP_SHORTCUT_HINT_INTERRUPTED_CHANNEL,
  OMNYO_DESKTOP_OPEN_WINDOW_FIND_CHANNEL,
  WINDOW_FIND_BOUNDS_CHANNEL,
  WINDOW_FIND_OCCLUSION_CHANNEL,
  OMNYO_DESKTOP_RELOAD_WINDOW_CHANNEL,
  OMNYO_DESKTOP_SET_SPLIT_NAVIGATION_ENABLED_CHANNEL,
  OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
  OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
  OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
  OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
  OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL,
  OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL,
  OMNYO_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL,
  OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
  OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
  OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
  OMNYO_DESKTOP_UPLOAD_MANAGED_CHANNEL,
  OMNYO_DESKTOP_CANCEL_MANAGED_CHANNEL,
  OMNYO_DESKTOP_MANAGED_PROGRESS_CHANNEL,
  OMNYO_DESKTOP_RESOLVE_NATIVE_FILES_CHANNEL,
} from "./desktop-window-command-ipc.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
} from "./toast-overlay-ipc.js";
import {
  applyDesktopPlatformAttribute,
  getDesktopVersion,
  resolveDesktopPlatform,
} from "./desktop-platform.js";
import { STARTUP_ACTION_CHANNEL } from "./local-view.js";

function supportsWindowVibrancy(): boolean {
  return (
    process.argv.includes("--omnyo-window-vibrancy=sidebar") ||
    process.argv.includes("--omnyo-window-vibrancy=supported")
  );
}

function createInitialDesktopInfo(): OmnyoDesktopInfo {
  return {
    downloadState: "idle",
    lastCheckedAt: null,
    latestVersion: null,
    pendingVersion: null,
    platform: resolveDesktopPlatform(process.platform),
    windowVibrancy: supportsWindowVibrancy(),
    updateAvailable: false,
    updateDownloaded: false,
    version: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
  };
}

function createInitialDesktopWindowState(): OmnyoDesktopWindowState {
  return {
    isFullScreen: false,
    isFocused: true,
    systemAccent: null,
  };
}

const listeners = new Set<OmnyoDesktopInfoChangeHandler>();

const openThreadListeners = new Set<OmnyoDesktopOpenThreadHandler>();

const openThreadRequestSchema = z.object({
  requestId: z.string(),
  threadId: z.string(),
});

const openSkillPackImportListeners =
  new Set<OmnyoDesktopOpenSkillPackImportHandler>();

const openSkillPackImportRequestSchema =
  omnyoDesktopSkillPackImportLinkSchema.extend({
    requestId: z.string(),
  });

const windowStateListeners = new Set<OmnyoDesktopWindowStateChangeHandler>();

const closeWindowRequestListeners =
  new Set<OmnyoDesktopCloseWindowRequestHandler>();

const openNewTabListeners = new Set<OmnyoDesktopOpenNewTabHandler>();

const zoomListeners = new Set<OmnyoDesktopZoomChangeHandler>();

let currentInfo = createInitialDesktopInfo();

let currentWindowState = createInitialDesktopWindowState();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener(currentInfo);
  }
}

function notifyWindowStateListeners(): void {
  for (const listener of windowStateListeners) {
    listener(currentWindowState);
  }
}

function applyDesktopInfoPayload(payload: unknown): OmnyoDesktopInfo | null {
  const parsed = omnyoDesktopInfoSchema.safeParse(payload);

  if (!parsed.success) {
    return null;
  }

  currentInfo = parsed.data;
  notifyListeners();

  return currentInfo;
}

function applyDesktopWindowStatePayload(
  payload: unknown,
): OmnyoDesktopWindowState | null {
  const parsed = omnyoDesktopWindowStateSchema.safeParse(payload);

  if (!parsed.success) {
    return null;
  }

  currentWindowState = parsed.data;
  notifyWindowStateListeners();

  return currentWindowState;
}

async function invokeDesktopInfo(channel: string): Promise<OmnyoDesktopInfo> {
  try {
    const before = currentInfo;
    const payload: unknown = await ipcRenderer.invoke(channel);

    if (channel === OMNYO_DESKTOP_GET_INFO_CHANNEL && currentInfo !== before)
      return currentInfo;

    return applyDesktopInfoPayload(payload) ?? currentInfo;
  } catch {
    return currentInfo;
  }
}

async function invokeDesktopWindowState(): Promise<OmnyoDesktopWindowState> {
  try {
    const payload: unknown = await ipcRenderer.invoke(
      OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
    );

    return applyDesktopWindowStatePayload(payload) ?? currentWindowState;
  } catch {
    return currentWindowState;
  }
}

const REMOTE_METHOD_ERROR_PREFIX =
  /^Error invoking remote method '[^']+': (?:Error: )?/u;

async function invokeInstallUpdate(
  options?: OmnyoDesktopInstallUpdateOptions,
): Promise<void> {
  try {
    if (options === undefined) {
      await ipcRenderer.invoke(OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL);

      return;
    }

    const parsed = omnyoDesktopInstallUpdateOptionsSchema.parse(options);
    await ipcRenderer.invoke(OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL, parsed);
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? error.message.replace(REMOTE_METHOD_ERROR_PREFIX, "")
        : "The update did not install.",
    );
  }
}

let lastZoomFactor = webFrame.getZoomFactor();

function notifyZoomChangeIfChanged(): void {
  const zoomFactor = webFrame.getZoomFactor();

  if (zoomFactor === lastZoomFactor) {
    return;
  }

  lastZoomFactor = zoomFactor;

  for (const listener of zoomListeners) {
    listener(zoomFactor);
  }
}

function addListener<T>(target: Set<T>, listener: T): () => void {
  target.add(listener);

  return () => {
    target.delete(listener);
  };
}

async function invokeParsed<T>(
  channel: string,
  schema: z.ZodType<T>,
  ...args: unknown[]
): Promise<T> {
  return schema.parse(await ipcRenderer.invoke(channel, ...args));
}

function sendChannel<TArgs extends unknown[]>(
  channel: string,
): (...args: TArgs) => void {
  return (...args) => {
    ipcRenderer.send(channel, ...args);
  };
}

function sendTabChannel(channel: string): (tabId: string) => void {
  return (tabId) => {
    ipcRenderer.send(channel, { tabId });
  };
}

function onParsed<T>(
  channel: string,
  schema: z.ZodType<T>,
  handle: (value: T) => void,
): void {
  ipcRenderer.on(channel, (_event, payload: unknown) => {
    const parsed = schema.safeParse(payload);

    if (parsed.success) {
      handle(parsed.data);
    }
  });
}

function subscribeChannel<T>(
  channel: string,
  schema: z.ZodType<T>,
): (listener: (value: T) => void) => () => void {
  const subscribers = new Set<(value: T) => void>();

  onParsed(channel, schema, (value) => {
    for (const listener of subscribers) {
      listener(value);
    }
  });

  return (listener) => addListener(subscribers, listener);
}

function subscribeSelectedChannel<T, U>(
  channel: string,
  schema: z.ZodType<T>,
  select: (value: T) => U,
): (listener: (value: U) => void) => () => void {
  const subscribers = new Set<(value: U) => void>();

  onParsed(channel, schema, (value) => {
    const selected = select(value);

    for (const listener of subscribers) {
      listener(selected);
    }
  });

  return (listener) => addListener(subscribers, listener);
}

function browserViewBoundsAtWindowScale(
  bounds: OmnyoDesktopBrowserViewBounds,
): OmnyoDesktopBrowserViewBounds {
  const zoomFactor = webFrame.getZoomFactor();

  if (zoomFactor === 1) {
    return bounds;
  }

  const x = Math.round(bounds.x * zoomFactor);
  const y = Math.round(bounds.y * zoomFactor);

  return {
    x,
    y,
    width: Math.max(0, Math.round((bounds.x + bounds.width) * zoomFactor) - x),
    height: Math.max(
      0,
      Math.round((bounds.y + bounds.height) * zoomFactor) - y,
    ),
  };
}

const subscribeFindBounds = subscribeChannel(
  WINDOW_FIND_BOUNDS_CHANNEL,
  omnyoDesktopBrowserViewBoundsSchema.nullable(),
);

const subscribeToastOverlayEvents = subscribeChannel(
  OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
  omnyoDesktopToastOverlayEventSchema,
);

const desktopBrowserImportSourcesSchema = z.object({
  sources: z.array(desktopBrowserImportSourceSchema),
  recommended: desktopBrowserImportSelectionSchema.optional(),
});

const omnyoBrowserApi: OmnyoDesktopBrowserApi = {
  getTarget: () =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL,
      omnyoDesktopBrowserTargetSchema.nullable(),
    ),
  getControl: (tabId) =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
      omnyoDesktopBrowserControlStateSchema.nullable(),
      { tabId },
    ),
  releaseControl: sendTabChannel(OMNYO_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL),
  onControl: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_CONTROL_CHANNEL,
    omnyoDesktopBrowserControlStateSchema,
  ),
  onReveal: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_REVEAL_CHANNEL,
    omnyoDesktopBrowserRevealRequestSchema,
  ),
  evaluate: (request) =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
      omnyoDesktopBrowserEvaluateResultSchema,
      request,
    ),
  onPageMessage: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
    omnyoDesktopBrowserPageMessageSchema,
  ),
  attach(request): void {
    ipcRenderer.send(OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL, {
      ...request,
      bounds: browserViewBoundsAtWindowScale(request.bounds),
    });
  },
  detach: sendTabChannel(OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL),
  navigate: sendChannel(OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL),
  goBack: sendTabChannel(OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL),
  goForward: sendTabChannel(OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL),
  reload: sendTabChannel(OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL),
  stop: sendTabChannel(OMNYO_DESKTOP_BROWSER_STOP_CHANNEL),
  focus: sendTabChannel(OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL),
  setHostFocus: sendTabChannel(OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL),
  setBounds(request): void {
    ipcRenderer.send(OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL, {
      ...request,
      bounds: browserViewBoundsAtWindowScale(request.bounds),
    });
  },
  setVisible: sendChannel(OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL),
  setVisibleWithoutFocus: sendChannel(
    OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
  ),
  onState: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
    omnyoDesktopBrowserStateSchema,
  ),
  onOpenTab: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
    omnyoDesktopBrowserOpenTabRequestSchema,
  ),
  onScopedOpenTab: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
    omnyoDesktopBrowserScopedOpenTabRequestSchema,
  ),
  onFocus: subscribeSelectedChannel(
    OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    (value) => value.tabId,
  ),
  onSnapshot: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
    omnyoDesktopBrowserSnapshotSchema,
  ),
  findInPage: sendChannel(OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL),
  stopFindInPage: sendChannel(OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL),
  onFindResult: subscribeChannel(
    OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
    omnyoDesktopBrowserFindResultSchema,
  ),
  listImportSources: () =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
      desktopBrowserImportSourcesSchema,
    ),
  importCookies: (request) =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
      desktopBrowserImportOutcomeSchema,
      request,
    ),
  cookieSyncStatus: () =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_STATUS_CHANNEL,
      omnyoDesktopBrowserCookieSyncStatusSchema,
    ),
  configureCookieSync: (source) =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_CONFIGURE_CHANNEL,
      omnyoDesktopBrowserCookieSyncStatusSchema,
      source,
    ),
  runCookieSync: () =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_COOKIE_SYNC_RUN_CHANNEL,
      omnyoDesktopBrowserCookieSyncStatusSchema,
    ),
  openFullDiskAccessSettings: sendChannel(
    OMNYO_DESKTOP_BROWSER_OPEN_FULL_DISK_ACCESS_SETTINGS_CHANNEL,
  ),
  openMacosPrivacySettings: (pane, options) => {
    ipcRenderer.send(
      OMNYO_DESKTOP_BROWSER_OPEN_MACOS_PRIVACY_SETTINGS_CHANNEL,
      options === undefined ? pane : { pane, ...options },
    );
  },
  checkFullDiskAccess: () =>
    invokeParsed(
      OMNYO_DESKTOP_BROWSER_CHECK_FULL_DISK_ACCESS_CHANNEL,
      omnyoDesktopFullDiskAccessStatusSchema,
    ),
  onMacosFullDiskAccessGranted: (listener) => {
    const handler = () => {
      listener();
    };

    ipcRenderer.on(OMNYO_DESKTOP_BROWSER_MACOS_FDA_GRANTED_CHANNEL, handler);

    return () => {
      ipcRenderer.removeListener(
        OMNYO_DESKTOP_BROWSER_MACOS_FDA_GRANTED_CHANNEL,
        handler,
      );
    };
  },
  verifyMacosSpotlight: async (paths) => {
    if (!navigator.userActivation.isActive) return "unavailable";

    return invokeParsed(
      OMNYO_DESKTOP_BROWSER_VERIFY_MACOS_SPOTLIGHT_CHANNEL,
      spotlightVerificationSchema,
      { paths: [...paths] },
    );
  },
  openMacosSpotlightSettings: sendChannel(
    OMNYO_DESKTOP_BROWSER_OPEN_MACOS_SPOTLIGHT_SETTINGS_CHANNEL,
  ),
  startMacosAppBundleDrag: sendChannel(
    OMNYO_DESKTOP_BROWSER_START_MACOS_APP_DRAG_CHANNEL,
  ),
  startMacosSpotlightFoldersDrag: (paths) => {
    ipcRenderer.send(OMNYO_DESKTOP_BROWSER_START_MACOS_SPOTLIGHT_DRAG_CHANNEL, {
      paths: [...paths],
    });
  },
  revealMacosAppBundle: sendChannel(
    OMNYO_DESKTOP_BROWSER_REVEAL_MACOS_APP_BUNDLE_CHANNEL,
  ),
  dismissMacosPermissionHelper: sendChannel(
    OMNYO_DESKTOP_BROWSER_DISMISS_MACOS_PERMISSION_HELPER_CHANNEL,
  ),
};

const omnyoDesktopApi: OmnyoDesktopApi = {
  browser: omnyoBrowserApi,
  readOrcaRole: (selectionId) =>
    invokeParsed(
      READ_ORCA_ROLE_CHANNEL,
      z
        .strictObject({
          selectionId: z.uuid(),
          text: z.string().max(256 * 1024),
        })
        .nullable(),
      selectionId,
    ),
  takeWorkflowImport: () =>
    invokeParsed(
      TAKE_WORKFLOW_IMPORT_CHANNEL,
      workflowImportReferenceSchema.nullable(),
    ),
  onWorkflowImport(listener) {
    const handler = () => listener();
    ipcRenderer.on(WORKFLOW_IMPORT_READY_CHANNEL, handler);

    return () =>
      ipcRenderer.removeListener(WORKFLOW_IMPORT_READY_CHANNEL, handler);
  },
  getServerChoices: () =>
    invokeParsed(
      OMNYO_DESKTOP_GET_SERVER_CHOICES_CHANNEL,
      omnyoDesktopServerChoicesSchema,
    ),
  onServerChoicesChange: subscribeChannel(
    OMNYO_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
    omnyoDesktopServerChoicesSchema,
  ),
  selectServer: sendChannel(OMNYO_DESKTOP_SELECT_SERVER_CHANNEL),
  get lastCheckedAt() {
    return currentInfo.lastCheckedAt;
  },
  get latestVersion() {
    return currentInfo.latestVersion;
  },
  get pendingVersion() {
    return currentInfo.pendingVersion;
  },
  platform: resolveDesktopPlatform(process.platform),
  windowVibrancy: supportsWindowVibrancy(),
  get serverDaemonLogsAvailable() {
    return currentInfo.serverDaemonLogsAvailable;
  },
  get updateAvailable() {
    return currentInfo.updateAvailable;
  },
  get updateDownloaded() {
    return currentInfo.updateDownloaded;
  },
  version: currentInfo.version,
  checkForUpdates() {
    return invokeDesktopInfo(OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL);
  },
  getInfo() {
    return invokeDesktopInfo(OMNYO_DESKTOP_GET_INFO_CHANNEL);
  },
  focusWindow: sendChannel(OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL),
  getWindowState() {
    return invokeDesktopWindowState();
  },
  installUpdate(options?: OmnyoDesktopInstallUpdateOptions) {
    return invokeInstallUpdate(options);
  },
  onChange(
    listener: OmnyoDesktopInfoChangeHandler,
  ): OmnyoDesktopInfoUnsubscribe {
    return addListener(listeners, listener);
  },
  onWindowStateChange(
    listener: OmnyoDesktopWindowStateChangeHandler,
  ): OmnyoDesktopInfoUnsubscribe {
    return addListener(windowStateListeners, listener);
  },
  onZoomChange(listener): OmnyoDesktopInfoUnsubscribe {
    return addListener(zoomListeners, listener);
  },
  zoom: sendChannel(OMNYO_DESKTOP_ZOOM_COMMAND_CHANNEL),
  onOpenNewTab(listener): OmnyoDesktopInfoUnsubscribe {
    return addListener(openNewTabListeners, listener);
  },
  onAppCommand: subscribeChannel(
    OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
    appCommandIdSchema,
  ),
  onShortcutHintInterrupted: subscribeChannel(
    OMNYO_DESKTOP_SHORTCUT_HINT_INTERRUPTED_CHANNEL,
    z.undefined(),
  ),
  onCloseWindowRequest(listener): OmnyoDesktopInfoUnsubscribe {
    return addListener(closeWindowRequestListeners, listener);
  },
  onOpenThread(listener): OmnyoDesktopInfoUnsubscribe {
    return addListener(openThreadListeners, listener);
  },
  onOpenSkillPackImport(listener): OmnyoDesktopInfoUnsubscribe {
    return addListener(openSkillPackImportListeners, listener);
  },
  onWindowFindBoundsChange(listener) {
    let current: OmnyoDesktopBrowserViewBounds | null = null;

    const publish = () => {
      const scale = webFrame.getZoomFactor();
      listener(
        current && {
          x: current.x / scale,
          y: current.y / scale,
          width: current.width / scale,
          height: current.height / scale,
        },
      );
    };

    const unsubscribe = subscribeFindBounds((bounds) => {
      current = bounds;
      publish();
    });

    const unsubscribeZoom = addListener(zoomListeners, publish);

    return () => {
      unsubscribe();
      unsubscribeZoom();
    };
  },
  setWindowFindOccluded: sendChannel(WINDOW_FIND_OCCLUSION_CHANNEL),
  supportsMeasuredToasts: true,
  setToastOverlay(state): void {
    ipcRenderer.send(
      OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
      state === null
        ? null
        : {
            ...state,
            bounds: browserViewBoundsAtWindowScale(state.bounds),
          },
    );
  },
  onToastOverlayEvent: subscribeToastOverlayEvents,
  openWindowFind(request): void {
    ipcRenderer.send(OMNYO_DESKTOP_OPEN_WINDOW_FIND_CHANNEL, {
      topOffset: Math.round(request.topOffset * webFrame.getZoomFactor()),
    } satisfies OmnyoDesktopWindowFindRequest);
  },
  async openDataDirectory(): Promise<void> {
    await ipcRenderer.invoke(OMNYO_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL);
  },
  openExternalUrl: sendChannel(OMNYO_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL),
  async openServerDaemonLogs(): Promise<void> {
    await ipcRenderer.invoke(OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL);
  },
  reloadWindow: sendChannel(OMNYO_DESKTOP_RELOAD_WINDOW_CHANNEL),
  setMenuState: sendChannel(OMNYO_DESKTOP_SET_MENU_STATE_CHANNEL),
  setVersionSummary: sendChannel(OMNYO_DESKTOP_SET_VERSION_SUMMARY_CHANNEL),
  async showContextMenu(request) {
    const zoomFactor = webFrame.getZoomFactor();

    const scaledRequest =
      zoomFactor === 1 || (request.x === undefined && request.y === undefined)
        ? request
        : {
            ...request,
            ...(request.x !== undefined
              ? { x: Math.max(0, Math.round(request.x * zoomFactor)) }
              : {}),
            ...(request.y !== undefined
              ? { y: Math.max(0, Math.round(request.y * zoomFactor)) }
              : {}),
          };

    const chosen: unknown = await ipcRenderer.invoke(
      OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL,
      scaledRequest,
    );

    if (chosen === null || typeof chosen === "string") return chosen;

    throw new Error("Invalid desktop context-menu response");
  },
  setSplitNavigationEnabled: sendChannel(
    OMNYO_DESKTOP_SET_SPLIT_NAVIGATION_ENABLED_CHANNEL,
  ),
  setAttention: sendChannel(OMNYO_DESKTOP_SET_ATTENTION_CHANNEL),
  setTheme: sendChannel(OMNYO_DESKTOP_SET_THEME_CHANNEL),
  setWindowPalette: sendChannel(OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL),
  setWindowVibrancy: sendChannel(OMNYO_DESKTOP_SET_WINDOW_VIBRANCY_CHANNEL),
  async writeClipboard(content: OmnyoDesktopClipboardContent): Promise<void> {
    await ipcRenderer.invoke(OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL, content);
  },
  async uploadManagedFile(file, target, onProgress) {
    const path = webUtils.getPathForFile(file);

    if (!path) throw new Error("Choose a local file.");

    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const result = z
        .object({ id: z.string(), message: z.string() })
        .safeParse(value);

      if (result.success && result.data.id === target.id)
        onProgress(result.data.message);
    };

    ipcRenderer.on(OMNYO_DESKTOP_MANAGED_PROGRESS_CHANNEL, listener);

    try {
      return await invokeParsed(
        OMNYO_DESKTOP_UPLOAD_MANAGED_CHANNEL,
        z.object({
          type: z.literal("localFile"),
          path: z.string(),
          name: z.string(),
          sourceProjectId: z.string(),
          sizeBytes: z.number(),
        }),
        { ...target, path },
      );
    } finally {
      ipcRenderer.removeListener(
        OMNYO_DESKTOP_MANAGED_PROGRESS_CHANNEL,
        listener,
      );
    }
  },
  async cancelManagedFile(id) {
    await ipcRenderer.invoke(OMNYO_DESKTOP_CANCEL_MANAGED_CHANNEL, id);
  },
  hasNativePaths(files) {
    if (!Array.isArray(files) || files.length === 0) return false;

    return files.some((file) => webUtils.getPathForFile(file) !== "");
  },
  async resolveNativeFiles(files) {
    if (!Array.isArray(files) || files.length > 64)
      throw new Error("Native file requests accept at most 64 Files");

    const paths = files.flatMap((file, index) => {
      const path = webUtils.getPathForFile(file);

      return path === "" ? [] : [{ index, path }];
    });

    if (paths.length === 0) {
      return files.map(() => null);
    }

    const result = await invokeParsed(
      OMNYO_DESKTOP_RESOLVE_NATIVE_FILES_CHANNEL,
      omnyoDesktopNativeFileClassificationsSchema,
      { count: files.length, paths },
    );

    if (result.length !== files.length)
      throw new Error("Native file result count changed");

    return result;
  },
  async getLocalDaemonStatus(port: number): Promise<StatusResponse | null> {
    const parsedPort = omnyoDesktopLocalDaemonStatusPortSchema.safeParse(port);

    if (!parsedPort.success) {
      return null;
    }

    try {
      const payload: unknown = await ipcRenderer.invoke(
        OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
        parsedPort.data,
      );

      if (payload === null) {
        return null;
      }

      const parsed = statusResponseSchema.safeParse(payload);

      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  onboardingAccount: {
    signInAndDiscoverServers: () =>
      invokeParsed(
        OMNYO_DESKTOP_ONBOARDING_ACCOUNT_DISCOVER_CHANNEL,
        omnyoDesktopAccountDiscoveryResultSchema,
      ),
    connectControllerOnly: (server) =>
      invokeParsed(
        OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_CONTROLLER_CHANNEL,
        omnyoDesktopConnectResultSchema,
        omnyoDesktopConnectServerSchema.parse(server),
      ),
    connectAndLinkWorker: (server) =>
      invokeParsed(
        OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_WORKER_CHANNEL,
        omnyoDesktopLinkWorkerResultSchema,
        omnyoDesktopConnectServerSchema.parse(server),
      ),
    getServerMode: () =>
      invokeParsed(
        OMNYO_DESKTOP_ONBOARDING_ACCOUNT_SERVER_MODE_CHANNEL,
        omnyoDesktopServerModeSchema,
      ),
  },
};

ipcRenderer.on(
  OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
  (_event, payload: unknown) => {
    applyDesktopInfoPayload(payload);
  },
);

ipcRenderer.on(
  OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
  (_event, payload: unknown) => {
    applyDesktopWindowStatePayload(payload);
  },
);

ipcRenderer.on(OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL, () => {
  for (const listener of openNewTabListeners) {
    listener();
  }
});

ipcRenderer.on(OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL, () => {
  let handled = false;

  for (const listener of closeWindowRequestListeners) {
    handled = listener() || handled;
  }

  ipcRenderer.send(OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL, handled);
});

onParsed(
  OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
  openThreadRequestSchema,
  (data) => {
    const handled = openThreadListeners.size > 0;

    for (const listener of openThreadListeners) {
      listener(data.threadId);
    }

    ipcRenderer.send(OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL, {
      requestId: data.requestId,
      handled,
    });
  },
);

onParsed(
  OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
  openSkillPackImportRequestSchema,
  (data) => {
    const handled = openSkillPackImportListeners.size > 0;

    const link = {
      kind: data.kind,
      slug: data.slug,
      digest: data.digest,
    };

    for (const listener of openSkillPackImportListeners) {
      listener(link);
    }

    ipcRenderer.send(OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL, {
      requestId: data.requestId,
      handled,
    });
  },
);

webFrame.setVisualZoomLevelLimits?.(1, 1);

if (typeof window !== "undefined" && typeof document !== "undefined") {
  applyDesktopPlatformAttribute(document, omnyoDesktopApi.platform);
  window.addEventListener("resize", notifyZoomChangeIfChanged);
  window.addEventListener("DOMContentLoaded", () => {
    for (const button of document.querySelectorAll<HTMLElement>(
      "[data-startup-action]",
    )) {
      button.addEventListener("click", () => {
        ipcRenderer.send(STARTUP_ACTION_CHANNEL, button.dataset.startupAction);
      });
    }
  });
}

void invokeDesktopInfo(OMNYO_DESKTOP_GET_INFO_CHANNEL);

void invokeDesktopWindowState();

contextBridge.exposeInMainWorld("omnyoDesktop", omnyoDesktopApi);

contextBridge.exposeInMainWorld("omnyoDesktopNotifications", {
  async presentation(id?: string) {
    const route: unknown = await ipcRenderer.invoke(
      DESKTOP_NOTIFICATION_PRESENTATION_CHANNEL,
      id,
    );

    return route === "foreground" || route === "background" ? route : "skip";
  },
  async deliver(id: string, route?: "background"): Promise<boolean> {
    return (
      (await ipcRenderer.invoke(
        DESKTOP_NOTIFICATION_DELIVER_CHANNEL,
        id,
        route,
      )) === true
    );
  },
});
