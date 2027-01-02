import { desktopWindowIsFocused } from "./desktop-window-chrome-state.js";
import { registerDesktopNativeMenuIpc } from "./desktop-native-menu-ipc.js";
import { createSettingsOpener } from "./desktop-open-settings.js";
import {
  parseSkillPackImportLink,
  SkillPackImportQueue,
  type SkillPackImportLink,
} from "./skill-pack-import.js";
import {
  StateMachineTemplateSelection,
  WorkflowImportQueue,
  parseWorkflowImportLink,
  readWorkflowImportFile,
  readOrcaRole,
  workflowImportDestination,
} from "./workflow-import.js";
import {
  TAKE_WORKFLOW_IMPORT_CHANNEL,
  READ_ORCA_ROLE_CHANNEL,
  WORKFLOW_IMPORT_READY_CHANNEL,
} from "./workflow-import-ipc.js";
import {
  captureProcessError,
  initProcessErrorReporting,
  setProcessErrorReportingEnabled,
} from "@omnyo/process-utils/error-reporting";
import {
  omnyoDesktopConnectServerSchema,
  type WorkflowImportReference,
} from "@omnyo/desktop-contract";
import {
  createOnboardingAccountController,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_CONTROLLER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_WORKER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_DISCOVER_CHANNEL,
  OMNYO_DESKTOP_ONBOARDING_ACCOUNT_SERVER_MODE_CHANNEL,
} from "./onboarding-account-ipc.js";
import { publicBetaUpdateFeed } from "./public-beta-update.js";
import { createPublicBetaEnvironment } from "./public-beta.js";
import {
  createDesktopReleaseConfig,
  resolveDesktopBuildPlatform,
} from "../scripts/desktop-release-channel.mjs";
import { profileDesktopRenderer } from "./desktop-renderer-profile.js";
import { registerServerChoiceIpc } from "./server-choice-ipc.js";
import {
  countElectronLoopbackOutboxEntries,
  recoverPendingLoopbackOutbox,
} from "./loopback-outbox-recovery.js";
import { randomUUID } from "node:crypto";
import { prepareDesktopProfilePathV1 } from "./desktop-profile-v1.js";
import { arch, homedir, release, type as osType } from "node:os";
import { appendFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  app,
  autoUpdater as nativeAutoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  nativeTheme,
  systemPreferences,
  net,
  powerMonitor,
  safeStorage,
  session,
  shell,
  webContents as electronWebContents,
  type Event,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type WebContents,
} from "electron";
import { autoUpdater } from "electron-updater";
import { readSystemAccent } from "./desktop-system-accent.js";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import {
  PRIVATE_GATEWAY_ORIGIN,
  readPrivateUpdateConfig,
} from "./private-update-config.js";
import {
  inspectDownloadedPrivateLinuxUpdate,
  inspectInstalledPrivateLinuxUpdate,
} from "./private-linux-update-artifact.js";
import {
  inspectDownloadedPrivateUpdate,
  inspectInstalledPrivateUpdate,
} from "./private-update-artifact.js";
import {
  inspectDownloadedPrivateWindowsUpdate,
  inspectInstalledPrivateWindowsUpdate,
} from "./private-windows-update-artifact.js";
import {
  createPrivateDesktopUpdateInstaller,
  PrivateUpdateInstallError,
  resolvePrivateDesktopUpdateRuntime,
  type PrivateDesktopUpdateRuntime,
  type PrivateUpdateArtifact,
} from "./private-update-install.js";
import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_ENV_NAME,
} from "@omnyo/config/app-surface";
import { verifySpotlightWithAdmin } from "@omnyo/config/macos-spotlight";
import { spotlightRecommendation } from "@omnyo/domain";
import { formatProcessExit } from "@omnyo/config/child-process-exit";
import { resolveProdDataDir } from "@omnyo/config/runtime";
import { isLoopbackServerUrl } from "@omnyo/config/local-auth";
import {
  buildDesktopLocalFetch,
  installLocalServerSessionCookie,
  readDesktopLocalAuthHeaders,
  resolveLocalAuthDataDirForServer,
} from "./local-server-auth.js";
import { findMachineServiceFile } from "@omnyo/config/machine-service";
import {
  deriveConnectBaseUrl,
  type ConnectCredential,
} from "@omnyo/connect-client";
import {
  appCommandIdSchema,
  DEFAULT_APP_KEYBINDINGS,
  type AppCommandId,
  type AppKeybindings,
} from "@omnyo/domain";
import {
  omnyoDesktopBrowserImportCookiesRequestSchema,
  omnyoDesktopInstallUpdateOptionsSchema,
  omnyoDesktopThemeSchema,
  omnyoDesktopWindowVibrancySchema,
  omnyoDesktopMenuStateSchema,
  omnyoDesktopVersionSummarySchema,
  OMNYO_DESKTOP_SET_MENU_STATE_CHANNEL,
  OMNYO_DESKTOP_SET_VERSION_SUMMARY_CHANNEL,
  type OmnyoDesktopMenuState,
  type OmnyoDesktopVersionSummary,
  type OmnyoDesktopInfo,
  type OmnyoDesktopInstallUpdateOptions,
  type OmnyoDesktopWindowState,
} from "@omnyo/desktop-contract";
import { z } from "zod";
import {
  assertTrustedDedicatedWindowIpcSender,
  createTrustedIpcRegistrar,
  isTrustedApplicationIpcSender,
  parseHttpOrigin,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";
import {
  desktopNotificationGroupId,
  desktopNotificationId,
  macNotificationAudio,
  parseDesktopNotificationGroupThreadId,
  parseDesktopNotificationKind,
  startDesktopNotifications,
  type DesktopPresence,
} from "./desktop-notifications.js";
import { openDesktopNotificationThread } from "./desktop-notification-target.js";
import {
  DESKTOP_NOTIFICATION_DELIVER_CHANNEL,
  DESKTOP_NOTIFICATION_PRESENTATION_CHANNEL,
} from "./desktop-notifications-ipc.js";
import { registerDesktopClipboardIpc } from "./desktop-clipboard.js";
import { registerDesktopLocalDaemonStatusIpc } from "./desktop-local-daemon-status.js";
import { registerDesktopNativeFilesIpc } from "./desktop-native-files.js";
import { registerDesktopWindowFocusIpc } from "./desktop-window-focus.js";
import { registerDesktopAttentionIpc } from "./desktop-attention.js";
import {
  assertPathExists,
  resolveDesktopBridgePath,
  resolveDesktopIconPath,
  resolveDesktopMachineInstallerPath,
  type DesktopPathContext,
} from "./app-paths.js";
import {
  keepMovedMachineConnected,
  MACHINE_SERVICE_INSTALL_LOG_FILE_NAME,
  MACHINE_SERVICE_NOTICE_FILE_NAME,
  runMachineInstaller,
} from "./moved-machine-service.js";
import {
  resolveOmnyoAppProcessRuntime,
  type OmnyoAppProcess,
  type OmnyoAppProcessExit,
  startOmnyoAppProcess,
} from "./app-process.js";
import { openExistingServerDialog } from "./existing-server-dialog.js";
import {
  readForeignRuntimeDetails,
  stopForeignRuntime,
} from "./foreign-runtime.js";
import {
  createLocalViewUrl,
  STARTUP_ACTION_CHANNEL,
  startupActionIdSchema,
  type StartupAction,
  type StartupActionId,
} from "./local-view.js";
import {
  createServerMenuItems,
  installApplicationMenu,
  updateApplicationMenuState,
  type ServerMenuArgs,
} from "./menu.js";

import {
  clearOwnedRuntimePidFile,
  reapStaleOwnedRuntime,
  writeOwnedRuntimePidFile,
} from "./owned-runtime-supervisor.js";
import {
  probeOmnyoServer,
  waitForCompatibleServer,
  type CompatibleServerProbeResult,
  type ServerProbeResult,
} from "./server-probe.js";
import { activateRemoteServer } from "./remote-server-load.js";
import {
  applyServerMove,
  createDesktopServerMoveCoordinator,
  createServerMoveNoticeStore,
  ensureServerMovedRuntime,
  openServerMoveTarget,
  readServerMovedConnectCredential,
  SERVER_MOVE_NOTICE_FILE_NAME,
  type DesktopServerMove,
  type ServerMovedNotice,
  type ServerMoveNoticeStore,
} from "./server-moved.js";
import {
  createServerTargetStore,
  SERVER_TARGET_FILE_NAME,
  type ConnectServerRef,
  type ServerTargetStore,
} from "./server-target.js";
import { buildDesktopServerChoices, customServerId } from "./server-list.js";
import { openServerUrlDialog } from "./server-url-dialog.js";
import {
  createConnectServerSync,
  type ConnectAccountServer,
  type ConnectServerSync,
  type ConnectServerSyncSkipReason,
} from "./connect-server-sync.js";
import {
  BOT_ACCESS_COOKIE,
  createAccountCookieSource,
  leaveDesktopBotSession,
  createCredentialCookieSource,
  createLocalServerCookieSource,
  installConnectDesktopSession,
  type ConnectDesktopSessionResult,
} from "./connect-desktop-session.js";
import { attachBotOwnerDialog } from "./bot-owner-dialog.js";
import { CONNECT_ACCOUNT_SESSION_COOKIE } from "./connect-account-cookie.js";
import {
  createConnectCredentialCache,
  type ConnectCredentialCache,
} from "./connect-credential-cache.js";
import { enrollDesktopMachine } from "./connect-machine-enrollment.js";
import {
  createConnectSessionRenewal,
  type ConnectSessionRenewal,
} from "./connect-session-renewal.js";
import { registerDesktopShutdownSignalHandlers } from "./desktop-shutdown.js";
import {
  createDesktopWindowFactory,
  type DesktopBrowserWindow,
  type DesktopBrowserWindowCreator,
  type DesktopWindowFactory,
} from "./desktop-window-factory.js";
import {
  hasLinuxWindowArgument,
  LINUX_FRAMELESS_WINDOW_ARGUMENT,
  LINUX_TRANSPARENT_WINDOW_ARGUMENT,
} from "./desktop-linux-window-options.js";
import {
  createDesktopAboutDialogOptions,
  createDesktopAboutPanelOptions,
  type DesktopAboutFacts,
} from "./desktop-about-panel.js";
import {
  registerAuxiliaryWindowContextMenu,
  registerDesktopContextMenu,
} from "./desktop-context-menu.js";
import {
  getDesktopVersion,
  resolveDesktopPlatform,
} from "./desktop-platform.js";
import {
  DESKTOP_RELEASE_CHANNEL,
  DESKTOP_RELEASE_INFO,
  resolveDesktopUpdateSupport,
  type DesktopAutoUpdateFeedConfig,
} from "./desktop-update-provider.js";
import {
  createDesktopAutoUpdateService,
  createElectronAutoUpdaterAdapter,
  shouldEnableDesktopAutoUpdate,
  type DesktopAutoUpdateLogger,
  type DesktopAutoUpdateService,
} from "./desktop-auto-update.js";
import {
  OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
  OMNYO_DESKTOP_GET_INFO_CHANNEL,
  OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
  OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
  OMNYO_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL,
  OMNYO_DESKTOP_SET_THEME_CHANNEL,
  OMNYO_DESKTOP_SET_WINDOW_VIBRANCY_CHANNEL,
  OMNYO_DESKTOP_ZOOM_COMMAND_CHANNEL,
} from "./desktop-update-ipc.js";
import {
  OMNYO_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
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
  OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL,
  OMNYO_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL,
  OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
  OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
  CLOSE_WINDOW_REQUEST_TIMEOUT_MS,
  OPEN_THREAD_REQUEST_TIMEOUT_MS,
  OPEN_SKILL_PACK_IMPORT_REQUEST_TIMEOUT_MS,
} from "./desktop-window-command-ipc.js";
import {
  createDesktopBrowserViewManager,
  type DesktopBrowserViewManager,
} from "./desktop-browser-view.js";
import { resolveDesktopBrowserAppCommand } from "./desktop-browser-shortcuts.js";
import { registerDesktopBrowserIpc } from "./desktop-browser-main-ipc.js";
import { resolveDesktopExternalUrl } from "./desktop-external-url.js";
import {
  createDesktopFindViewManager,
  registerDesktopWindowPaletteIpc,
  type DesktopFindViewManager,
} from "./desktop-find-view.js";
import {
  createDesktopToastOverlayManager,
  type DesktopToastOverlayManager,
} from "./desktop-toast-overlay-view.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
  toastOverlaySyncRequestSchema,
} from "./toast-overlay-ipc.js";
import { createBrowserImportService } from "./browser-import/browser-import.js";
import { readMacAppIcon } from "./browser-import/mac-app-icon.js";
import {
  createDesktopBrowserBroker,
  type DesktopBrowserBroker,
} from "./desktop-browser-broker.js";
import { createDesktopBrowserBrokerClient } from "./desktop-browser-broker-client.js";
import {
  omnyoDesktopBrowserTabRefSchema,
  omnyoDesktopMacosPrivacyPaneSchema,
  omnyoDesktopOpenMacosPrivacySettingsOptionsSchema,
  omnyoDesktopMacosSpotlightDragSchema,
  omnyoDesktopZoomCommandSchema,
  omnyoDesktopWindowFindRequestSchema,
  type OmnyoDesktopZoomCommand,
} from "@omnyo/desktop-contract";
import { nextZoomFactor } from "./desktop-zoom.js";
import {
  OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
  OMNYO_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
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
} from "./desktop-browser-ipc.js";
import {
  createMacosPermissionGuidanceController,
  probeFullDiskAccessInFreshProcess,
  type MacosPermissionGuidanceController,
} from "./macos-permission-guidance.js";
import { parseDesktopSystemConfig } from "./desktop-system-config.js";
import { ensurePackagedUserShellPath } from "./desktop-shell-path.js";
import { resolveDesktopReloadShortcut } from "./desktop-reload-shortcut.js";
import {
  createLogTailer,
  createLogLineBuffer,
  createLogViewerViewUrl,
  LOG_VIEWER_IPC_BATCH_INTERVAL_MS,
  LOG_VIEWER_IPC_BATCH_LINE_LIMIT,
  type LogLineBuffer,
  type LogTailer,
} from "./log-viewer.js";
import {
  LOG_VIEWER_APPEND_CHANNEL,
  LOG_VIEWER_COPY_CHANNEL,
  LOG_VIEWER_OPEN_LOGS_FOLDER_CHANNEL,
  LOG_VIEWER_SNAPSHOT_CHANNEL,
  LOG_VIEWER_VISIBLE_LINE_LIMIT,
  type LogViewerLine,
  type LogViewerCopyRequest,
  type LogViewerOpenLogsFolderResult,
} from "./log-viewer-contract.js";
import {
  ATTACH_PROBE_TIMEOUT_MS,
  DEFAULT_OMNYO_SERVER_URL,
  PROCESS_LOG_LINE_LIMIT,
  STARTUP_POLL_INTERVAL_MS,
  STARTUP_TIMEOUT_MS,
  type RuntimeOwnership,
  type WindowStateKey,
} from "./types.js";

const OWNED_RUNTIME_STOP_TIMEOUT_MS = 6_000;

function openDesktopExternalUrl(rawUrl: string): void {
  const url = resolveDesktopExternalUrl(rawUrl);

  if (url !== null) {
    void shell.openExternal(url);
  }
}

const OWNED_RUNTIME_KILL_TIMEOUT_MS = 1_000;

const FOREIGN_RUNTIME_STOP_TIMEOUT_MS = 15_000;

const FOREIGN_RUNTIME_KILL_TIMEOUT_MS = 3_000;

interface DesktopRuntime {
  appProcess: OmnyoAppProcess | null;
  ownership: RuntimeOwnership;
  serverUrl: string;
  userDataPath: string | null;
}

interface LoadStartupErrorArgs {
  actions: StartupAction[];
  details: string;
  logs: string;
  title: string;
}

const PUBLIC_LOCAL_ADDRESS_BUSY_ERROR: LoadStartupErrorArgs = {
  title: "Local address is busy",
  details: "Close the other instance using port 47431 before opening Omnyo.",
  logs: "",
  actions: [],
};

interface StartupErrorPage {
  actions: StartupActionId[];
  url: string;
}

interface LoadWindowUrlArgs {
  url: string;
  webContentsId?: number;
}

interface CreateApplicationWindowArgs {
  initialUrl: string | null;
  stateKey: WindowStateKey | null;
}

interface StartOwnedRuntimeArgs {
  bridgePath: string;
  serverUrl: string;
  userDataPath: string;
}

interface OwnedRuntime {
  appProcess: OmnyoAppProcess;
  runtime: DesktopRuntime;
}

interface SendLogViewerSnapshotArgs {
  browserWindow: BrowserWindow;
  lines: LogViewerLine[];
  logDir: string;
}

interface LoadLogViewerWindowArgs {
  logDir: string;
  preloadPath: string;
}

type StartupRaceResult =
  | ProcessExitedStartupRaceResult
  | ServerProbeStartupRaceResult;

interface ProcessExitedStartupRaceResult {
  exit: OmnyoAppProcessExit;
  kind: "process-exited";
}

interface ServerProbeStartupRaceResult {
  kind: "server-probe";
  result: ServerProbeResult;
}

interface ResolveDataDirFromEnvArgs {
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

interface ResolveDesktopServerUrlArgs {
  env: NodeJS.ProcessEnv;
}

interface ResolveDesktopWindowUrlArgs {
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

interface SystemConfigRequestArgs {
  fetchImpl: typeof fetch;
  serverUrl: string;
}

const logViewerCopyRequestSchema = z
  .object({
    text: z.string(),
  })
  .strict();

let desktopWindowFactory: DesktopWindowFactory | null = null;

let desktopBrowserViewManager: DesktopBrowserViewManager | null = null;

let desktopFindViewManager: DesktopFindViewManager | null = null;

let desktopToastOverlayManager: DesktopToastOverlayManager | null = null;

let desktopBrowserBroker: DesktopBrowserBroker | null = null;

let desktopBrowserBrokerClient: ReturnType<
  typeof createDesktopBrowserBrokerClient
> | null = null;

let currentAppKeybindings: AppKeybindings = DEFAULT_APP_KEYBINDINGS.flatMap(
  (binding) =>
    binding.shortcut === null
      ? []
      : [{ ...binding, shortcut: binding.shortcut }],
);

let lastFocusedApplicationWindowId: number | null = null;

const applicationMenuStates = new Map<number, OmnyoDesktopMenuState>();

const applicationVersionSummaries = new Map<
  number,
  OmnyoDesktopVersionSummary
>();

let menuOpenCount = 0;

let menuRefreshQueued = false;

let menuRefreshPending = false;

function scheduleApplicationMenuRefresh(): void {
  menuRefreshPending = true;

  if (menuRefreshQueued || menuOpenCount > 0) return;
  menuRefreshQueued = true;
  setImmediate(() => {
    menuRefreshQueued = false;

    if (menuOpenCount > 0 || !menuRefreshPending) return;
    menuRefreshPending = false;
    refreshApplicationMenu();
  });
}

let desktopAutoUpdateService: DesktopAutoUpdateService | null = null;

let shellPathReady: Promise<void> = Promise.resolve();

let privateUpdateInstaller: ReturnType<
  typeof createPrivateDesktopUpdateInstaller
> | null = null;

let currentRuntime: DesktopRuntime | null = null;

let currentWindowUrl: string | null = null;

let logViewerLineBuffer: LogLineBuffer | null = null;

let logViewerPreloadPath: string | null = null;

let logViewerTailer: LogTailer | null = null;

let logViewerWindow: BrowserWindow | null = null;

let logViewerWindowUrl: string | null = null;

let macosPermissionGuidance: MacosPermissionGuidanceController | null = null;

let systemConfigServerUrl: string | null = null;

let systemConfigRefreshToken = 0;

const applicationWindowWebContentsIds = new Set<number>();

function getAllowedApplicationOrigin(): string | null {
  return parseHttpOrigin(currentWindowUrl);
}

function isAllowedApplicationLocalViewUrl(url: string): boolean {
  if (!url.startsWith("data:")) return false;

  if (url === currentWindowUrl) return true;

  for (const id of applicationWindowWebContentsIds) {
    if (desktopWindowFactory?.isAllowedLocalViewUrl(id, url) === true) {
      return true;
    }
  }

  return false;
}

const applicationIpcSenderOptions: TrustedApplicationIpcSenderOptions = {
  applicationWindowWebContentsIds,
  getAllowedAppOrigin: getAllowedApplicationOrigin,
};

const bootstrapApplicationIpcSenderOptions: TrustedApplicationIpcSenderOptions =
  {
    applicationWindowWebContentsIds,
    getAllowedAppOrigin: getAllowedApplicationOrigin,
    allowLocalViewUrl: isAllowedApplicationLocalViewUrl,
  };

const applicationWindowNavigationGenerations = new Map<number, number>();

const splitNavigationEnabledWebContentsIds = new Set<number>();

const splitNavigationCommandsByWebContentsId = new Map<
  number,
  readonly AppCommandId[]
>();

let omnyoAppLoaded = false;

const workflowImports = new WorkflowImportQueue();

const templateSelection = new StateMachineTemplateSelection();

const skillPackImports = new SkillPackImportQueue();

let workflowImportServerUrl: string | null = null;

async function enqueueWorkflowImport(
  entry: WorkflowImportReference,
  webContentsId?: number,
): Promise<void> {
  workflowImports.add(entry);

  if (omnyoAppLoaded && workflowImportServerUrl !== null) {
    await loadWindowUrl({
      url: workflowImportDestination(workflowImportServerUrl),
      ...(webContentsId === undefined ? {} : { webContentsId }),
    });
  }
}

async function openSkillPackImport(
  serverUrl: string,
  webContentsId?: number,
): Promise<void> {
  try {
    await skillPackImports.open(serverUrl, async (url, entry) => {
      const targetWindow = resolveSkillPackImportWindow(webContentsId);

      if (targetWindow !== null) {
        const handled = await requestRendererOpenSkillPackImport(
          targetWindow,
          entry,
        );

        if (handled) {
          if (targetWindow.isMinimized()) {
            targetWindow.restore();
          }

          targetWindow.show();
          targetWindow.focus();
          targetWindow.webContents.focus();

          return;
        }
      }

      await loadWindowUrl({
        url,
        ...(webContentsId === undefined ? {} : { webContentsId }),
      });
    });
  } catch {
    dialog.showErrorBox(
      "Skills",
      "The skill review could not be opened. Open the link again after connecting Omnyo.",
    );
  }
}

async function openPendingPluginPage(
  serverUrl: string,
  webContentsId?: number,
): Promise<void> {
  try {
    const opened = await templateSelection.open(serverUrl, async (url) => {
      await loadWindowUrl({
        url,
        ...(webContentsId === undefined ? {} : { webContentsId }),
      });
    });

    if (!opened) await openSkillPackImport(serverUrl, webContentsId);
  } catch {
    dialog.showErrorBox(
      "State Machines",
      "The template could not be opened. Open the link again after connecting Omnyo.",
    );
  }
}

function acceptImportLink(url: string, webContentsId?: number): boolean {
  if (templateSelection.accept(url)) {
    if (omnyoAppLoaded && workflowImportServerUrl !== null)
      void openPendingPluginPage(workflowImportServerUrl, webContentsId);

    return true;
  }

  const skillPack = parseSkillPackImportLink(url);

  if (skillPack !== null) {
    skillPackImports.add(skillPack);

    if (omnyoAppLoaded && workflowImportServerUrl !== null)
      void openSkillPackImport(workflowImportServerUrl, webContentsId);

    return true;
  }

  const reference = parseWorkflowImportLink(url);

  if (reference === null) {
    return false;
  }

  void enqueueWorkflowImport(reference, webContentsId).catch(() =>
    dialog.showErrorBox(
      "Workflow import",
      "The workflow could not be opened. Use a valid workflow file under 256 KiB.",
    ),
  );

  return true;
}

function acceptImportArgument(argument: string): void {
  if (process.platform !== "darwin") return;

  if (acceptImportLink(argument)) return;

  if (argument.toLowerCase().endsWith(".omnyoworkflow")) {
    void readWorkflowImportFile(argument)
      .then((reference) => enqueueWorkflowImport(reference))
      .catch(() =>
        dialog.showErrorBox(
          "Workflow import",
          "The workflow could not be opened. Use a valid workflow file under 256 KiB.",
        ),
      );
  }
}

let startupErrorPage: StartupErrorPage | null = null;

let startupActionPending = false;

let connectSignInWindow: BrowserWindow | null = null;

let stoppingForQuit = false;

let quitting = false;

let serverTargetStore: ServerTargetStore | null = null;

let connectServerSync: ConnectServerSync | null = null;

let connectCredentialCache: ConnectCredentialCache | null = null;

let cachedConnectCredential: ConnectCredential | null = null;

let enrollingDesktopMachine: Promise<void> | null = null;

let connectSessionRenewal: ConnectSessionRenewal | null = null;

let serverTargetGeneration = 0;

let connectAccountServers: ConnectAccountServer[] = [];

let connectServerSyncSkipReason: ConnectServerSyncSkipReason | null = null;

let builtinServerUrl: string = DEFAULT_OMNYO_SERVER_URL;

let desktopBridgePath: string | null = null;

let desktopUserDataPath: string | null = null;

let builtinDataDir: string | null = null;

let serverMoveNoticeStore: ServerMoveNoticeStore | null = null;

let machineServiceNoticeStore: ServerMoveNoticeStore | null = null;

let movedMachineConnection: Promise<void> | null = null;

let localServerMove: DesktopServerMove | null = null;

function activeServerOrigin(): string {
  const target = serverTargetStore?.getTarget();

  if (target?.kind === "connect") return target.server.url;

  if (target?.kind === "custom") return target.url;

  return currentRuntime?.serverUrl ?? builtinServerUrl;
}

let watchingBrokerCookies = false;

function onSessionCookieChanged(
  _event: Event,
  cookie: Electron.Cookie,
  _cause: string,
  removed: boolean,
): void {
  if (removed) return;

  const cookieHost = (cookie.domain ?? "").replace(/^\./u, "").toLowerCase();

  if (cookieHost.length === 0) return;

  let targetHost: string;

  try {
    targetHost = new URL(activeServerOrigin()).hostname.toLowerCase();
  } catch {
    return;
  }

  if (targetHost === cookieHost || targetHost.endsWith(`.${cookieHost}`)) {
    desktopBrowserBrokerClient?.retryIfDisconnected();
  }
}

const serverMoveCoordinator = createDesktopServerMoveCoordinator({
  applyTarget: () => applyServerTarget(),
  fetchImpl: (input, init) => net.fetch(input, init),
  getDataDir: () => builtinDataDir,
  getGeneration: () => serverTargetGeneration,
  getLocalMove: () => localServerMove,
  getLocalServerUrl: () => builtinServerUrl,
  getTargetKind: () => serverTargetStore?.getTarget().kind,
  hasSpawnedRuntime: () => currentRuntime?.ownership === "spawned",
  isQuitting: () => quitting,
  logInfo: (message) => desktopLogger.info(message),
  logWarning: (message) => desktopLogger.warn(message),
  onActivateMove: (move) => activateLocalServerMove(move),
  onClearLocalMove: () => {
    localServerMove = null;
  },
  onSyncNow: () => {
    connectServerSync?.syncNow().catch(() => {});
  },
  probeTimeoutMs: ATTACH_PROBE_TIMEOUT_MS,
});

const trustedApplicationIpc = createTrustedIpcRegistrar(
  ipcMain,
  applicationIpcSenderOptions,
);

const bootstrapTrustedApplicationIpc = createTrustedIpcRegistrar(
  ipcMain,
  bootstrapApplicationIpcSenderOptions,
);

let serverUrlDialogPreloadPath: string | null = null;

let existingServerDialogPreloadPath: string | null = null;

function resolveDesktopServerUrl(args: ResolveDesktopServerUrlArgs): string {
  const rawPort = args.env.OMNYO_SERVER_PORT?.trim();

  if (rawPort === undefined || rawPort.length === 0) {
    return DEFAULT_OMNYO_SERVER_URL;
  }

  const port = Number(rawPort);

  if (Number.isInteger(port) && port >= 1 && port <= 65_535) {
    return `http://127.0.0.1:${port}`;
  }

  throw new Error("OMNYO_SERVER_PORT must be a valid TCP port");
}

function resolveDesktopWindowUrl(args: ResolveDesktopWindowUrlArgs): string {
  const rawAppUrl = args.env.OMNYO_DESKTOP_APP_URL?.trim();

  if (rawAppUrl === undefined || rawAppUrl.length === 0) {
    return args.serverUrl;
  }

  let parsedAppUrl: URL;

  try {
    parsedAppUrl = new URL(rawAppUrl);
  } catch {
    throw new Error("OMNYO_DESKTOP_APP_URL must be a valid URL");
  }

  if (parsedAppUrl.protocol !== "http:" && parsedAppUrl.protocol !== "https:") {
    throw new Error("OMNYO_DESKTOP_APP_URL must be an http(s) URL");
  }

  return rawAppUrl;
}

function readDesktopAboutFacts(applicationName: string): DesktopAboutFacts {
  return {
    applicationName,
    buildDate: process.env.OMNYO_DESKTOP_BUILD_DATE ?? "",
    channel: DESKTOP_RELEASE_CHANNEL,
    commit: process.env.OMNYO_DESKTOP_COMMIT ?? "",
    electronVersion: process.versions.electron,
    osArch: arch(),
    osRelease: release(),
    osType: osType(),
    platform: process.platform,
    pluginSdkVersion: process.env.OMNYO_DESKTOP_PLUGIN_SDK_VERSION ?? "",
    version: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
  };
}

function installAboutPanel(applicationName: string): void {
  app.setAboutPanelOptions(
    createDesktopAboutPanelOptions(readDesktopAboutFacts(applicationName)),
  );
}

async function showAboutDialog(): Promise<void> {
  const { copyButtonId, ...messageBoxOptions } =
    createDesktopAboutDialogOptions(
      readDesktopAboutFacts(app.getName()),
      Date.now(),
    );

  const parentWindow = getFocusedApplicationWindow();

  const result =
    parentWindow === null
      ? await dialog.showMessageBox(messageBoxOptions)
      : await dialog.showMessageBox(parentWindow, messageBoxOptions);

  if (result.response === copyButtonId) {
    await clipboard.writeText(messageBoxOptions.detail);
  }
}

function desktopUpdateRuntime(): PrivateDesktopUpdateRuntime {
  return resolvePrivateDesktopUpdateRuntime({
    targetKind: serverTargetStore?.getTarget().kind,
    currentRuntime:
      currentRuntime === null
        ? null
        : {
            ownership: currentRuntime.ownership,
            child: currentRuntime.appProcess?.childProcess ?? null,
            serverUrl: currentRuntime.serverUrl,
          },
    builtinDataDir,
  });
}

function getCurrentDesktopInfo(): OmnyoDesktopInfo | null {
  const info = desktopAutoUpdateService?.getInfo() ?? null;

  if (info === null) {
    return null;
  }

  const runtime = desktopUpdateRuntime();

  return {
    ...info,
    updateImpact:
      runtime.kind === "owned"
        ? "server-restart"
        : runtime.kind === "remote-only" && serverTargetStore !== null
          ? "desktop-only"
          : undefined,
    serverDaemonLogsAvailable: shouldEnableServerDaemonLogsMenu(),
  };
}

function resolveApplicationWindow(
  webContents: WebContents,
): BrowserWindow | null {
  return BrowserWindow.fromWebContents(webContents);
}

function zoomWebContents(
  target: WebContents | null | undefined,
  command: OmnyoDesktopZoomCommand,
): void {
  if (!target) {
    return;
  }

  target.setZoomFactor(nextZoomFactor(target.getZoomFactor(), command));
}

function sendToApplicationRenderer(
  browserWindow: BrowserWindow,
  channel: string,
  payload: unknown,
): void {
  if (!browserWindow.webContents.isDestroyed()) {
    browserWindow.webContents.send(channel, payload);
  }
}

function registerApplicationRendererReloadShortcut(
  webContents: WebContents,
): void {
  webContents.on("before-input-event", (event, input) => {
    const shortcut = resolveDesktopReloadShortcut(input);

    if (shortcut === null) {
      return;
    }

    event.preventDefault();
    webContents.send(OMNYO_DESKTOP_SHORTCUT_HINT_INTERRUPTED_CHANNEL);
    const browserWindow = resolveApplicationWindow(webContents);

    if (
      browserWindow !== null &&
      desktopBrowserViewManager?.reloadHostFocusedTab(browserWindow) !== true
    ) {
      reloadApplicationWindow(browserWindow, shortcut === "force-reload");
    }
  });
}

function reloadApplicationWindow(
  browserWindow: BrowserWindow,
  ignoreCache: boolean,
): void {
  desktopBrowserViewManager?.prepareWindowReload(browserWindow);
  desktopToastOverlayManager?.clear(browserWindow);

  if (ignoreCache) {
    browserWindow.webContents.reloadIgnoringCache();
  } else {
    browserWindow.webContents.reload();
  }
}

function sendDesktopInfoChanged(): void {
  const info = getCurrentDesktopInfo();

  if (info === null) {
    return;
  }

  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (
      browserWindow.isDestroyed() ||
      browserWindow.webContents.isDestroyed()
    ) {
      continue;
    }

    if (applicationWindowWebContentsIds.has(browserWindow.webContents.id)) {
      sendToApplicationRenderer(
        browserWindow,
        OMNYO_DESKTOP_INFO_CHANGED_CHANNEL,
        info,
      );
    } else {
      browserWindow.webContents.send(OMNYO_DESKTOP_INFO_CHANGED_CHANNEL, info);
    }
  }
}

let currentSystemAccent: OmnyoDesktopWindowState["systemAccent"] = null;

const publishedWindowStates = new Map<number, string>();

function getDesktopWindowState(
  browserWindow: DesktopBrowserWindow | null,
): OmnyoDesktopWindowState {
  return {
    isFullScreen: browserWindow?.isFullScreen() ?? false,
    isFocused: desktopWindowIsFocused(
      browserWindow as BrowserWindow | null,
      process.platform === "darwin",
    ),
    systemAccent: currentSystemAccent,
  };
}

function getSenderDesktopWindowState(
  event: IpcMainInvokeEvent,
): OmnyoDesktopWindowState {
  return getDesktopWindowState(resolveApplicationWindow(event.sender));
}

function sendDesktopWindowStateChanged(
  browserWindow: DesktopBrowserWindow,
): void {
  const state = getDesktopWindowState(browserWindow);
  const key = JSON.stringify(state);

  if (publishedWindowStates.get(browserWindow.webContents.id) === key) return;
  publishedWindowStates.set(browserWindow.webContents.id, key);
  sendToApplicationRenderer(
    browserWindow as BrowserWindow,
    OMNYO_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
    state,
  );
}

const DESKTOP_UPDATER_LOG_MAX_BYTES = 256 * 1024;

function appendDesktopUpdaterLog(
  level: "ERROR" | "INFO" | "WARN",
  message: string,
): void {
  if (desktopUserDataPath === null) return;

  const logPath = join(desktopUserDataPath, "desktop-updater.log");
  const entry = `${new Date().toISOString()} [${level}] ${message}\n`;

  try {
    try {
      if (statSync(logPath).size >= DESKTOP_UPDATER_LOG_MAX_BYTES) {
        writeFileSync(logPath, entry, { encoding: "utf8", mode: 0o600 });

        return;
      }
    } catch {}

    appendFileSync(logPath, entry, { encoding: "utf8", mode: 0o600 });
  } catch {}
}

const desktopLogger: DesktopAutoUpdateLogger = {
  error(message) {
    process.stderr.write(`${message}\n`);
    appendDesktopUpdaterLog("ERROR", message);
  },
  info(message) {
    process.stderr.write(`${message}\n`);
    appendDesktopUpdaterLog("INFO", message);
  },
  warn(message) {
    process.stderr.write(`${message}\n`);
    appendDesktopUpdaterLog("WARN", message);
  },
};

function resolveDataDirFromEnv(args: ResolveDataDirFromEnvArgs): string {
  const rawDataDir = args.env.OMNYO_DATA_DIR?.trim();

  if (rawDataDir === undefined || rawDataDir.length === 0) {
    return resolveProdDataDir({ homeDir: args.homeDir });
  }

  if (rawDataDir === "~") {
    return args.homeDir;
  }

  if (rawDataDir.startsWith("~/")) {
    return resolve(args.homeDir, rawDataDir.slice(2));
  }

  return resolve(rawDataDir);
}

function formatLogDirectory(): string {
  return join(
    resolveDataDirFromEnv({
      env: process.env,
      homeDir: homedir(),
    }),
    "logs",
  );
}

function formatExitResult(result: OmnyoAppProcessExit): string {
  return formatProcessExit(result, {
    codePrefix: "exit code",
    fallback: "without an exit code",
  });
}

function createDesktopPathContext(): DesktopPathContext {
  return {
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  };
}

function shouldEnableServerDaemonLogsMenu(): boolean {
  return (
    (process.platform === "darwin" || process.platform === "win32") &&
    currentRuntime?.ownership === "spawned"
  );
}

const pendingCloseWindowRequests = new Map<number, NodeJS.Timeout>();

function requestRendererWindowClose(browserWindow: BrowserWindow): void {
  const webContentsId = browserWindow.webContents.id;
  const pending = pendingCloseWindowRequests.get(webContentsId);

  if (pending !== undefined) {
    clearTimeout(pending);
  }

  pendingCloseWindowRequests.set(
    webContentsId,
    setTimeout(() => {
      pendingCloseWindowRequests.delete(webContentsId);

      if (!browserWindow.isDestroyed()) {
        browserWindow.close();
      }
    }, CLOSE_WINDOW_REQUEST_TIMEOUT_MS),
  );
  sendToApplicationRenderer(
    browserWindow,
    OMNYO_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
    null,
  );
}

const pendingOpenThreadRequests = new Map<string, (handled: boolean) => void>();

const openThreadResponseSchema = z.object({
  requestId: z.string(),
  handled: z.boolean(),
});

function requestRendererOpenThread(
  browserWindow: BrowserWindow,
  threadId: string,
): Promise<boolean> {
  if (browserWindow.isDestroyed() || browserWindow.webContents.isLoading()) {
    return Promise.resolve(false);
  }

  const requestId = randomUUID();

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingOpenThreadRequests.delete(requestId);
      resolve(false);
    }, OPEN_THREAD_REQUEST_TIMEOUT_MS);

    pendingOpenThreadRequests.set(requestId, (handled) => {
      clearTimeout(timer);
      pendingOpenThreadRequests.delete(requestId);
      resolve(handled);
    });
    sendToApplicationRenderer(
      browserWindow,
      OMNYO_DESKTOP_OPEN_THREAD_REQUEST_CHANNEL,
      { requestId, threadId },
    );
  });
}

const pendingOpenSkillPackImportRequests = new Map<
  string,
  (handled: boolean) => void
>();

const openSkillPackImportResponseSchema = z.object({
  requestId: z.string(),
  handled: z.boolean(),
});

function resolveSkillPackImportWindow(
  webContentsId?: number,
): BrowserWindow | null {
  if (webContentsId !== undefined) {
    for (const browserWindow of BrowserWindow.getAllWindows()) {
      if (
        !browserWindow.isDestroyed() &&
        applicationWindowWebContentsIds.has(browserWindow.webContents.id) &&
        browserWindow.webContents.id === webContentsId
      ) {
        return browserWindow;
      }
    }
  }

  return getFocusedApplicationWindow();
}

function requestRendererOpenSkillPackImport(
  browserWindow: BrowserWindow,
  entry: SkillPackImportLink,
): Promise<boolean> {
  if (browserWindow.isDestroyed() || browserWindow.webContents.isLoading()) {
    return Promise.resolve(false);
  }

  const requestId = randomUUID();

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingOpenSkillPackImportRequests.delete(requestId);
      resolve(false);
    }, OPEN_SKILL_PACK_IMPORT_REQUEST_TIMEOUT_MS);

    pendingOpenSkillPackImportRequests.set(requestId, (handled) => {
      clearTimeout(timer);
      pendingOpenSkillPackImportRequests.delete(requestId);
      resolve(handled);
    });
    sendToApplicationRenderer(
      browserWindow,
      OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_REQUEST_CHANNEL,
      {
        requestId,
        kind: entry.kind,
        slug: entry.slug,
        digest: entry.digest,
      },
    );
  });
}

function closeFocusedDetachedDevTools(): void {
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (browserWindow.webContents.isDevToolsFocused()) {
      browserWindow.webContents.closeDevTools();

      return;
    }
  }
}

function getFocusedApplicationWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();

  if (
    focused !== null &&
    !focused.isDestroyed() &&
    applicationWindowWebContentsIds.has(focused.webContents.id)
  ) {
    return focused;
  }

  const lastFocused =
    lastFocusedApplicationWindowId === null
      ? null
      : BrowserWindow.fromId(lastFocusedApplicationWindowId);

  if (lastFocused !== null && !lastFocused.isDestroyed()) return lastFocused;

  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (
      !browserWindow.isDestroyed() &&
      applicationWindowWebContentsIds.has(browserWindow.webContents.id)
    ) {
      return browserWindow;
    }
  }

  return null;
}

function listMenuConnectServers(): ConnectServerRef[] {
  const servers: ConnectServerRef[] = connectAccountServers.map((server) => ({
    handle: server.handle,
    name: server.name,
    url: server.url,
  }));

  const selected = serverTargetStore?.getConnectServer() ?? null;

  if (
    selected !== null &&
    !servers.some((server) => server.handle === selected.handle)
  ) {
    servers.push(selected);
  }

  return servers;
}

function listServerChoices() {
  return buildDesktopServerChoices(serverTargetStore, listMenuConnectServers());
}

function buildMenuServerItems(connectServers: ConnectServerRef[]) {
  return buildDesktopServerChoices(serverTargetStore, connectServers).map(
    ({ active, id, name }) => ({ checked: active, id, name }),
  );
}

function buildServerMenuArgs(): ServerMenuArgs {
  const connectServers = listMenuConnectServers();

  return {
    addServer() {
      void openSetServerUrlDialog(true);
    },
    connectServersSkipReason:
      connectServers.length === 0 ? connectServerSyncSkipReason : null,
    selectServer(serverId) {
      void setActiveServerTarget(serverId);
    },
    ...(serverTargetStore?.getTarget().kind === "connect"
      ? {
          signInToConnect: () =>
            openConnectSignIn(getFocusedApplicationWindow()),
        }
      : {}),
    servers: buildMenuServerItems(connectServers),
    setServerUrl() {
      void openSetServerUrlDialog();
    },
  };
}

function popupServerMenu(browserWindow: BrowserWindow | null): void {
  connectServerSync?.onListRequested();
  Menu.buildFromTemplate(createServerMenuItems(buildServerMenuArgs())).popup(
    browserWindow === null ? {} : { window: browserWindow },
  );
}

function dispatchFocusedWindowCommand(
  command: string,
  extraChannel?: string,
): void {
  const browserWindow = command.startsWith("edit.")
    ? BrowserWindow.getFocusedWindow()
    : getFocusedApplicationWindow();

  if (browserWindow === null) return;

  if (extraChannel !== undefined) {
    sendToApplicationRenderer(browserWindow, extraChannel, null);
  }

  sendToApplicationRenderer(
    browserWindow,
    OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
    command,
  );
}

const openSettingsInApplicationWindow = createSettingsOpener({
  getApplicationWindow: getFocusedApplicationWindow,
  getCurrentWindowUrl: () => currentWindowUrl,
  isAppLoaded: () => omnyoAppLoaded,
  sendOpenSettings(browserWindow) {
    sendToApplicationRenderer(
      browserWindow,
      OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
      "settings.open",
    );
  },
  createWindow: (initialUrl) =>
    createApplicationWindow({ initialUrl, stateKey: null }),
  logWarning: (message) => desktopLogger.warn(message),
});

/** The focused window's summary, else any window's: Help stays filled while Settings or DevTools has focus. */
function focusedVersionSummary(): OmnyoDesktopVersionSummary | undefined {
  return (
    applicationVersionSummaries.get(
      BrowserWindow.getFocusedWindow()?.webContents.id ?? -1,
    ) ?? applicationVersionSummaries.values().next().value
  );
}

let lastBroadcastServerChoicesJson: string | null = null;

function applyApplicationMenuStateInPlace(): boolean {
  if (menuOpenCount > 0) {
    menuRefreshPending = true;

    return true;
  }

  return updateApplicationMenuState(
    applicationMenuStates.get(
      BrowserWindow.getFocusedWindow()?.webContents.id ?? -1,
    ),
  );
}

function refreshApplicationMenu(): void {
  if (menuOpenCount > 0) {
    menuRefreshPending = true;

    return;
  }

  const choices = listServerChoices();
  const choicesJson = JSON.stringify(choices);

  if (choicesJson !== lastBroadcastServerChoicesJson) {
    lastBroadcastServerChoicesJson = choicesJson;

    for (const browserWindow of BrowserWindow.getAllWindows()) {
      if (applicationWindowWebContentsIds.has(browserWindow.webContents.id)) {
        sendToApplicationRenderer(
          browserWindow,
          OMNYO_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
          choices,
        );
      }
    }
  }

  installApplicationMenu({
    ...buildServerMenuArgs(),
    keybindings: currentAppKeybindings,
    menuState: applicationMenuStates.get(
      BrowserWindow.getFocusedWindow()?.webContents.id ?? -1,
    ),
    versionSummary: focusedVersionSummary(),
    showDeveloperMenu:
      !app.isPackaged || process.env.OMNYO_DESKTOP_OPEN_DEVTOOLS === "1",
    dispatchCommand: dispatchFocusedWindowCommand,
    undoText(direction) {
      const contents = electronWebContents.getFocusedWebContents();

      if (direction === "undo") contents?.undo();
      else contents?.redo();
    },
    onMenuWillShow() {
      menuOpenCount += 1;
    },
    onMenuWillClose() {
      menuOpenCount = Math.max(0, menuOpenCount - 1);

      if (menuRefreshPending) scheduleApplicationMenuRefresh();
    },
    isMac: process.platform === "darwin",
    createNewWindow() {
      void createApplicationWindow({
        initialUrl: currentWindowUrl,
        stateKey: null,
      });
    },
    openAbout() {
      void showAboutDialog();
    },
    version: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
    build: process.env.OMNYO_DESKTOP_COMMIT ?? "",
    openNewTab() {
      dispatchFocusedWindowCommand(
        "panel.newTab",
        OMNYO_DESKTOP_OPEN_NEW_TAB_CHANNEL,
      );
    },
    openNewThread() {
      dispatchFocusedWindowCommand("thread.new");
    },
    reopenClosedTab() {
      dispatchFocusedWindowCommand("panel.reopenClosedTab");
    },
    openSettings: openSettingsInApplicationWindow,
    zoomFocusedPage(command) {
      zoomWebContents(electronWebContents.getFocusedWebContents(), command);
    },
    reloadWindow(browserWindow, ignoreCache) {
      if (!(browserWindow instanceof BrowserWindow)) {
        return;
      }

      reloadApplicationWindow(browserWindow, ignoreCache);
    },
    closeWindowOrSideTab(browserWindow) {
      if (browserWindow === undefined) {
        closeFocusedDetachedDevTools();

        return;
      }

      if (
        !(browserWindow instanceof BrowserWindow) ||
        browserWindow === logViewerWindow ||
        macosPermissionGuidance?.isGuidanceWindow(browserWindow)
      ) {
        browserWindow.close();

        return;
      }

      requestRendererWindowClose(browserWindow);
    },
    openServerDaemonLogs() {
      void openServerDaemonLogs();
    },
    onServerMenuWillShow() {
      connectServerSync?.onListRequested();
    },
    serverDaemonLogsMenuEnabled: shouldEnableServerDaemonLogsMenu(),
  });
}

function setCurrentRuntime(runtime: DesktopRuntime | null): void {
  currentRuntime = runtime;

  if (runtime === null) {
    stopSystemConfigSync();
  } else {
    connectServerSync?.onRuntimeReady();
  }

  refreshApplicationMenu();

  if (runtime?.ownership !== "spawned") {
    closeServerDaemonLogsWindow();
  }

  sendDesktopInfoChanged();
}

function formatApiUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.pathname = "/api/v1/system/config";
  url.search = "";
  url.hash = "";

  return url.toString();
}

async function fetchSystemConfig(args: SystemConfigRequestArgs) {
  const response = await args.fetchImpl(formatApiUrl(args.serverUrl));

  if (!response.ok) {
    throw new Error(
      `System config request failed with HTTP ${response.status}`,
    );
  }

  const payload: unknown = await response.json();

  return parseDesktopSystemConfig(payload);
}

function localAuthDataDirForServer(serverUrl: string): string | null {
  return resolveLocalAuthDataDirForServer({
    builtinDataDir,
    builtinServerUrl,
    serverUrl,
  });
}

function buildServerFetch(serverUrl: string): typeof fetch {
  const baseFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    net.fetch(input as string | Request, { ...init, credentials: "include" });

  return isLoopbackServerUrl(serverUrl)
    ? buildDesktopLocalFetch({
        dataDir: localAuthDataDirForServer(serverUrl),
        fetchImpl: baseFetch,
        serverUrl,
      })
    : baseFetch;
}

async function refreshSystemConfig(
  args: SystemConfigRequestArgs,
): Promise<void> {
  const token = systemConfigRefreshToken + 1;
  systemConfigRefreshToken = token;

  try {
    const config = await fetchSystemConfig(args);

    if (token !== systemConfigRefreshToken) {
      return;
    }

    currentAppKeybindings = config.keybindings;

    const dsn = config.diagnostics?.sentryDsn?.trim();

    const release =
      config.diagnostics?.release?.trim() ||
      process.env.OMNYO_DESKTOP_VERSION ||
      "0.0.0";

    if (dsn) {
      initProcessErrorReporting({
        service: "desktop",
        dsn,
        release,
        homeDir: homedir(),
        nodeEnv: process.env.NODE_ENV,
      });
    }

    if (config.crashReportsEnabled !== undefined) {
      setProcessErrorReportingEnabled(config.crashReportsEnabled);
    }

    refreshApplicationMenu();
  } catch (error) {
    if (token !== systemConfigRefreshToken) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Could not refresh system config: ${message}\n`);
  }
}

function refreshSystemConfigForServer(serverUrl: string): void {
  void refreshSystemConfig({
    fetchImpl: buildServerFetch(serverUrl),
    serverUrl,
  });
}

const desktopNotificationClientId = randomUUID();

let desktopNotifications: ReturnType<typeof startDesktopNotifications> | null =
  null;

function readDesktopPresence(locked = false): DesktopPresence {
  return {
    idleSeconds: powerMonitor.getSystemIdleTime(),
    locked: locked || powerMonitor.getSystemIdleState(1) === "locked",
  };
}

function watchDesktopPresence(): void {
  const reportCurrent = () => desktopNotifications?.reportPresence();

  const reportCurrentAndReconcile = () => {
    desktopNotifications?.reportPresence();
    desktopNotifications?.reconcile();
  };

  const reportAway = () =>
    desktopNotifications?.reportPresence(readDesktopPresence(true));

  powerMonitor.on("lock-screen", reportAway);
  powerMonitor.on("suspend", reportAway);
  powerMonitor.on("user-did-resign-active", reportAway);
  powerMonitor.on("unlock-screen", reportCurrentAndReconcile);
  powerMonitor.on("resume", reportCurrentAndReconcile);
  powerMonitor.on("user-did-become-active", reportCurrent);
}

function startSystemNotifications(serverUrl: string): void {
  desktopNotifications?.stop();
  const authDataDir = localAuthDataDirForServer(serverUrl);

  desktopNotifications = startDesktopNotifications({
    serverUrl,
    clientId: desktopNotificationClientId,
    fetchImpl: buildServerFetch(serverUrl),
    onSystemConfigChanged() {
      refreshSystemConfigForServer(serverUrl);
    },
    async getCookie() {
      const cookies = await session.defaultSession.cookies.get({
        url: serverUrl,
      });

      return cookies
        .filter((cookie) => cookie.name !== BOT_ACCESS_COOKIE)
        .map(({ name, value }) => `${name}=${value}`)
        .join("; ");
    },
    getHeaders: () =>
      readDesktopLocalAuthHeaders({
        dataDir: authDataDir,
        serverUrl,
      }),
    readPresence: () => readDesktopPresence(),
    isSupported: () => !quitting && Notification.isSupported(),
    foregroundWindowId() {
      const focused = BrowserWindow.getFocusedWindow();

      if (!focused || focused.isDestroyed()) return null;
      const owner = focused.getParentWindow() ?? focused;

      return !owner.isDestroyed() &&
        !owner.webContents.isDestroyed() &&
        applicationWindowWebContentsIds.has(owner.webContents.id) &&
        owner.isVisible() &&
        !owner.isMinimized()
        ? owner.webContents.id
        : null;
    },
    createNotification: ({ id, title, body, threadId, kind, sound }) =>
      new Notification({
        ...(process.platform === "darwin"
          ? {
              ...macNotificationAudio(sound),
              id: desktopNotificationId(id, kind),
            }
          : {}),
        title,
        body,
        ...(threadId === null
          ? {}
          : { groupId: desktopNotificationGroupId(threadId) }),
      }),
    removeThreadNotifications(threadId) {
      if (process.platform === "darwin")
        Notification.removeGroup(desktopNotificationGroupId(threadId));
    },
    removeNotificationIds(ids) {
      if (process.platform === "darwin" && ids.length > 0)
        Notification.remove([...ids]);
    },
    async listDeliveredNotifications() {
      if (process.platform !== "darwin") return [];
      const history = await Notification.getHistory();

      return history.flatMap((notification) => {
        const threadId = parseDesktopNotificationGroupThreadId(
          notification.groupId,
        );

        if (threadId === null) return [];

        return [
          {
            id: notification.id,
            threadId,
            kind: parseDesktopNotificationKind(notification.id),
          },
        ];
      });
    },
    openThread(threadId) {
      void openDesktopNotificationThread({
        serverUrl,
        threadId,
        window: getFocusedApplicationWindow(),
        createWindow: (url) =>
          createApplicationWindow({ initialUrl: url, stateKey: null }),
        async openThreadInWindow(browserWindow, openedThreadId) {
          const handled = await requestRendererOpenThread(
            browserWindow,
            openedThreadId,
          );

          desktopLogger.info(
            handled
              ? "Notification opened its chat in the running window"
              : "Notification chat open fell back to reloading the window",
          );

          return handled;
        },
        async navigateWindow(browserWindow, url) {
          if (browserWindow.webContents.getURL() === url) return;
          desktopBrowserViewManager?.prepareWindowReload(browserWindow);
          await browserWindow.loadURL(url);
        },
      }).catch((error: unknown) => desktopLogger.warn(String(error)));
    },
    onError: (error) =>
      desktopLogger.warn(
        `Desktop notification delivery failed: ${String(error)}`,
      ),
  });
}

function stopSystemConfigSync(): void {
  desktopNotifications?.stop();
  desktopNotifications = null;
  systemConfigServerUrl = null;
}

function startSystemConfigSync(serverUrl: string): void {
  systemConfigServerUrl = serverUrl;
  startSystemNotifications(serverUrl);
  refreshSystemConfigForServer(serverUrl);
}

function registerApplicationWindow(browserWindow: DesktopBrowserWindow): void {
  const webContentsId = browserWindow.webContents.id;
  applicationWindowWebContentsIds.add(webContentsId);
  browserWindow.webContents.on("did-finish-load", () => {
    if (workflowImports.pending)
      electronWebContents
        .fromId(webContentsId)
        ?.send(WORKFLOW_IMPORT_READY_CHANNEL);
  });
  applicationWindowNavigationGenerations.set(webContentsId, 0);
  const nativeWindow = BrowserWindow.fromId(browserWindow.id);

  if (nativeWindow !== null) {
    nativeWindow.webContents.on("render-process-gone", (_event, details) => {
      captureProcessError(
        new Error(`Renderer process gone: ${details.reason}`),
        {
          level: "fatal",
          stage: "uncaught-exception",
          diagnostic: {
            operation: "web-runtime",
            stage: "execute",
            outcome: "terminal",
            failureClass: "internal",
          },
        },
      );
    });
    desktopBrowserBroker?.registerWindow(nativeWindow);
    nativeWindow.webContents.on(
      "did-start-navigation",
      (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame) {
          applicationWindowNavigationGenerations.set(
            webContentsId,
            (applicationWindowNavigationGenerations.get(webContentsId) ?? 0) +
              1,
          );
        }

        if (isMainFrame && !isInPlace) {
          applicationMenuStates.delete(webContentsId);
          scheduleApplicationMenuRefresh();
          splitNavigationEnabledWebContentsIds.delete(webContentsId);
          splitNavigationCommandsByWebContentsId.delete(webContentsId);
          desktopBrowserViewManager?.prepareWindowReload(nativeWindow);
          desktopToastOverlayManager?.clear(nativeWindow);
          desktopFindViewManager?.close(nativeWindow);
        }
      },
    );

    const layoutFindView = () => {
      desktopFindViewManager?.layout(nativeWindow);
    };

    nativeWindow.on("resize", layoutFindView);
    nativeWindow.on("enter-full-screen", layoutFindView);
    nativeWindow.on("leave-full-screen", layoutFindView);
  }

  registerApplicationRendererReloadShortcut(
    (browserWindow as BrowserWindow).webContents,
  );
  registerDesktopContextMenu({
    window: nativeWindow ?? undefined,
    webContents: browserWindow.webContents,
    mode: "app",
    openExternalUrl: openDesktopExternalUrl,
  });
  browserWindow.on("enter-full-screen", () => {
    sendDesktopWindowStateChanged(browserWindow);
  });
  browserWindow.on("leave-full-screen", () => {
    sendDesktopWindowStateChanged(browserWindow);
  });
  browserWindow.on("closed", () => {
    desktopToastOverlayManager?.releaseWindow(webContentsId);
    desktopFindViewManager?.releaseWindow(webContentsId);
    desktopBrowserBroker?.releaseWindow(webContentsId);
    applicationWindowWebContentsIds.delete(webContentsId);
    publishedWindowStates.delete(webContentsId);
    applicationMenuStates.delete(webContentsId);
    applicationVersionSummaries.delete(webContentsId);
    applicationWindowNavigationGenerations.delete(webContentsId);
    splitNavigationEnabledWebContentsIds.delete(webContentsId);
    splitNavigationCommandsByWebContentsId.delete(webContentsId);
  });
}

async function ensureBuiltinRuntimeAttached(): Promise<boolean> {
  if (localServerMove !== null) {
    return false;
  }

  if (currentRuntime !== null) {
    return true;
  }

  if (desktopBridgePath === null || desktopUserDataPath === null) {
    return false;
  }

  const existingProbe = await probeOmnyoServer({
    dataDir: builtinDataDir,
    expectedAppVersion: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
    serverUrl: builtinServerUrl,
    timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
  });

  if (
    DESKTOP_RELEASE_CHANNEL === "public-beta" &&
    existingProbe.kind !== "unavailable"
  ) {
    await loadStartupError(PUBLIC_LOCAL_ADDRESS_BUSY_ERROR);

    return false;
  }

  if (existingProbe.kind === "compatible") {
    setCurrentRuntime({
      appProcess: null,
      ownership: "attached",
      serverUrl: existingProbe.serverUrl,
      userDataPath: null,
    });

    return true;
  }

  if (existingProbe.kind === "incompatible") {
    await loadStartupError({
      details: existingProbe.reason,
      logs: "",
      actions: [],
      title: "Could not connect Omnyo",
    });

    return false;
  }

  const runtime = await startOwnedRuntime({
    bridgePath: desktopBridgePath,
    serverUrl: builtinServerUrl,
    userDataPath: desktopUserDataPath,
  });

  return runtime !== null;
}

async function authenticateConnectTarget(
  remoteServerUrl: string,
  targetHandle: string,
  isCurrent: () => boolean,
  signIn: "automatic" | "account" = "automatic",
): Promise<ConnectDesktopSessionResult> {
  const cookieStore = session.defaultSession.cookies;
  let cachedFailure: ConnectDesktopSessionResult | null = null;

  const accountUrl = deriveConnectBaseUrl(remoteServerUrl);

  const accountCookieName = CONNECT_ACCOUNT_SESSION_COOKIE;

  const accountCookies = await cookieStore.get({
    name: accountCookieName,
    url: accountUrl,
  });

  const accountCookie = accountCookies.find(
    (cookie) => cookie.name === accountCookieName,
  );

  if (accountCookie !== undefined) {
    const accountResult = await installConnectDesktopSession({
      cookieStore,
      isCurrent,
      mintCookie: createAccountCookieSource({
        accountCookie,
        remoteServerUrl,
        targetHandle,
      }),
      remoteServerUrl,
    });

    if (signIn === "account" && accountResult.ok && isCurrent()) {
      await cookieStore.remove(remoteServerUrl, "__Host-omnyo-gate");
    }

    if (
      signIn === "account" ||
      accountResult.ok ||
      accountResult.code !== "unauthorized"
    ) {
      return accountResult;
    }

    cachedFailure = accountResult;
  } else if (signIn === "account") {
    return {
      code: "unauthorized",
      detail: "Omnyo Connect sign-in is no longer valid",
      ok: false,
    };
  }

  if (cachedConnectCredential !== null) {
    const cachedResult = await installConnectDesktopSession({
      cookieStore,
      isCurrent,
      mintCookie: createCredentialCookieSource({
        credential: cachedConnectCredential,
      }),
      remoteServerUrl,
    });

    if (cachedResult.ok) {
      return cachedResult;
    }

    if (cachedResult.code === "unauthorized") {
      desktopLogger.info(
        "[desktop] Omnyo Connect refused the cached machine credential — dropping it",
      );
      await clearCachedConnectCredential();
    } else if (cachedResult.code === "network") {
      return cachedResult;
    }

    cachedFailure = cachedResult;
  }

  if (!isCurrent()) {
    return (
      cachedFailure ?? {
        code: "network",
        detail: "the app no longer targets this server",
        ok: false,
      }
    );
  }

  const movedCredential = await readLocalServerMoveCredential(remoteServerUrl);

  if (movedCredential !== null) {
    return installConnectDesktopSession({
      cookieStore,
      isCurrent,
      mintCookie: createCredentialCookieSource({ credential: movedCredential }),
      remoteServerUrl,
    });
  }

  const localRuntimeReady = await ensureBuiltinRuntimeAttached();

  if (!localRuntimeReady || currentRuntime === null) {
    return (
      cachedFailure ?? {
        code: "network",
        detail:
          "the local Omnyo server is unavailable, and this app has no stored Omnyo Connect credential",
        ok: false,
      }
    );
  }

  const localResult = await installConnectDesktopSession({
    cookieStore,
    isCurrent,
    mintCookie: createLocalServerCookieSource({
      headers: readDesktopLocalAuthHeaders({
        dataDir: builtinDataDir,
        serverUrl: currentRuntime.serverUrl,
      }),
      localServerUrl: currentRuntime.serverUrl,
    }),
    remoteServerUrl,
  });

  if (localResult.ok) {
    void ensureDesktopMachineEnrolled();
  }

  return localResult;
}

async function clearCachedConnectCredential(): Promise<void> {
  cachedConnectCredential = null;
  await connectCredentialCache?.clear();
}

async function readLocalServerMoveCredential(
  remoteServerUrl: string,
): Promise<ConnectCredential | null> {
  if (localServerMove === null || builtinDataDir === null) {
    return null;
  }

  return readServerMovedConnectCredential({
    dataDir: builtinDataDir,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    move: localServerMove,
    remoteServerUrl,
  });
}

function showServerMovedNotice(notice: ServerMovedNotice): void {
  const options: MessageBoxOptions = {
    buttons: ["OK"],
    detail: notice.detail,
    message: notice.message,
    type: "info",
  };

  const parentWindow = getFocusedApplicationWindow();

  const shown =
    parentWindow === null
      ? dialog.showMessageBox(options)
      : dialog.showMessageBox(parentWindow, options);

  shown.catch((error: unknown) => {
    desktopLogger.warn(
      `[desktop] could not show the server move notice: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

async function activateLocalServerMove(move: DesktopServerMove): Promise<void> {
  if (
    serverTargetStore === null ||
    serverMoveNoticeStore === null ||
    machineServiceNoticeStore === null ||
    desktopBridgePath === null ||
    desktopUserDataPath === null ||
    builtinDataDir === null
  ) {
    return;
  }

  const bridgePath = desktopBridgePath;
  const userDataPath = desktopUserDataPath;
  localServerMove = move;
  serverMoveCoordinator.stopWatcher();
  desktopLogger.info(
    `[desktop] this computer's Omnyo server moved to ${move.toHostName}; the app now opens that server and runs this computer as a regular machine`,
  );
  await applyServerMove({
    move,
    noticeStore: serverMoveNoticeStore,
    showNotice: showServerMovedNotice,
    targetStore: serverTargetStore,
  });
  refreshApplicationMenu();
  connectMovedMachine({
    bridgePath,
    dataDir: builtinDataDir,
    move,
    noticeStore: machineServiceNoticeStore,
    userDataPath,
  });
}

function connectMovedMachine(args: {
  bridgePath: string;
  dataDir: string;
  move: DesktopServerMove;
  noticeStore: ServerMoveNoticeStore;
  userDataPath: string;
}): void {
  if (movedMachineConnection !== null) {
    return;
  }

  const logPath = join(
    args.dataDir,
    "logs",
    MACHINE_SERVICE_INSTALL_LOG_FILE_NAME,
  );

  movedMachineConnection = (async () => {
    const connection = await keepMovedMachineConnected({
      findService: () =>
        findMachineServiceFile({
          dataDir: args.dataDir,
          homeDir: homedir(),
          platform: process.platform,
        }),
      install: async () => {
        await shellPathReady;

        if (quitting) throw new Error("Desktop app is quitting");

        return runMachineInstaller({
          dataDir: args.dataDir,
          env: process.env,
          installerPath: resolveDesktopMachineInstallerPath(args.bridgePath),
          logPath,
        });
      },
      logInfo: (message) => {
        desktopLogger.info(message);
      },
      logPath,
      move: args.move,
      noticeStore: args.noticeStore,
      showNotice: showServerMovedNotice,
      stopLocalRuntime: stopOwnedRuntime,
    });

    if (quitting) {
      return;
    }

    await ensureServerMovedRuntime({
      hasLocalRuntime: () => currentRuntime !== null,
      machineServiceConnected:
        connection !== "install-failed" &&
        serverTargetStore !== null &&
        serverTargetStore.getTarget().kind !== "builtin",
      async isLocalAddressFree() {
        const probe = await probeOmnyoServer({
          serverUrl: builtinServerUrl,
          timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
        });

        return probe.kind === "unavailable";
      },
      localServerUrl: builtinServerUrl,
      logInfo: (message) => {
        desktopLogger.info(message);
      },
      async startLocalRuntime() {
        await spawnOwnedRuntime({
          bridgePath: args.bridgePath,
          serverUrl: builtinServerUrl,
          userDataPath: args.userDataPath,
        });
      },
    });
    refreshApplicationMenu();
  })()
    .catch((error: unknown) => {
      desktopLogger.warn(
        `[desktop] could not keep this computer connected as a machine: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      movedMachineConnection = null;
    });
}

function ensureDesktopMachineEnrolled(): void {
  const cache = connectCredentialCache;
  const localServerUrl = currentRuntime?.serverUrl;

  if (
    cache === null ||
    cachedConnectCredential !== null ||
    enrollingDesktopMachine !== null ||
    localServerUrl === undefined
  ) {
    return;
  }

  if (!cache.canPersist()) {
    desktopLogger.info(
      "[desktop] no OS keychain available — keeping the local Omnyo server for Omnyo Connect sessions",
    );

    return;
  }

  enrollingDesktopMachine = (async () => {
    const result = await enrollDesktopMachine({
      headers: readDesktopLocalAuthHeaders({
        dataDir: builtinDataDir,
        serverUrl: localServerUrl,
      }),
      localServerUrl,
    });

    if (!result.ok) {
      desktopLogger.info(
        `[desktop] could not enroll this app with Omnyo Connect (${result.code}): ${result.detail}`,
      );

      return;
    }

    cachedConnectCredential = result.credential;
    await cache.write(result.credential);
    desktopLogger.info(
      "[desktop] enrolled this app as an Omnyo Connect machine",
    );
  })().finally(() => {
    enrollingDesktopMachine = null;
  });
}

async function runStartupAction(
  action: StartupActionId,
  browserWindow: BrowserWindow | null,
): Promise<void> {
  if (action === "choose-server") {
    popupServerMenu(browserWindow);

    return;
  }

  if (action === "reconnect-connect") {
    openConnectSignIn(browserWindow);

    return;
  }

  if (startupActionPending) {
    return;
  }

  startupActionPending = true;

  try {
    startupErrorPage = null;
    await loadLoadingView();

    if (
      action === "open-moved-server" &&
      localServerMove !== null &&
      serverTargetStore !== null
    ) {
      await openServerMoveTarget({
        move: localServerMove,
        targetStore: serverTargetStore,
      });
    }

    await applyServerTarget();
  } catch (error) {
    await loadStartupError({
      actions: [],
      details: error instanceof Error ? error.message : String(error),
      logs: "",
      title: "Could not open Omnyo",
    });
  } finally {
    startupActionPending = false;
  }
}

async function endBotAccess(origin: string): Promise<void> {
  await leaveDesktopBotSession({
    origin,
    cookies: session.defaultSession.cookies,
    fetch: (url, init) => net.fetch(url, init),
    warn: (message) => desktopLogger.warn(`[desktop] ${message}`),
  });
}

function openConnectSignIn(
  parentWindow: BrowserWindow | null,
  options?: {
    accountUrl?: string;
    title?: string;
    returnTo?: string | null;
    onResult?: (signedIn: boolean) => void;
  },
): void {
  let targetUrl: string | null = null;

  if (options?.accountUrl === undefined) {
    const target = serverTargetStore?.getTarget();

    if (target?.kind !== "connect") {
      options?.onResult?.(false);

      return;
    }

    targetUrl = target.server.url;
  }

  if (connectSignInWindow !== null && !connectSignInWindow.isDestroyed()) {
    connectSignInWindow.focus();
    options?.onResult?.(false);

    return;
  }

  const accountUrl = options?.accountUrl ?? deriveConnectBaseUrl(targetUrl!);
  const accountHost = new URL(accountUrl).hostname;

  const cookieName = CONNECT_ACCOUNT_SESSION_COOKIE;

  const signInUrl = new URL("/dashboard", accountUrl);

  const returnTo =
    options?.returnTo !== undefined ? options.returnTo : targetUrl;

  if (returnTo) signInUrl.searchParams.set("returnTo", returnTo);

  const signInWindow = new BrowserWindow({
    height: 720,
    parent: parentWindow ?? undefined,
    title: options?.title ?? "Reconnect Omnyo Connect",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    width: 520,
  });

  registerAuxiliaryWindowContextMenu(signInWindow, {
    mode: "auth",
    pageNavigation: {
      canGoBack: () => signInWindow.webContents.navigationHistory.canGoBack(),
      canGoForward: () =>
        signInWindow.webContents.navigationHistory.canGoForward(),
      goBack: () => {
        if (!signInWindow.isDestroyed())
          signInWindow.webContents.navigationHistory.goBack();
      },
      goForward: () => {
        if (!signInWindow.isDestroyed())
          signInWindow.webContents.navigationHistory.goForward();
      },
      reload: () => {
        if (!signInWindow.isDestroyed()) signInWindow.webContents.reload();
      },
    },
  });
  connectSignInWindow = signInWindow;
  let completed = false;

  const onCookieChanged = (
    _event: Electron.Event,
    cookie: Electron.Cookie,
    _cause: string,
    removed: boolean,
  ): void => {
    if (
      completed ||
      removed ||
      cookie.name !== cookieName ||
      (cookie.domain ?? "").replace(/^\./u, "") !== accountHost
    )
      return;
    completed = true;
    session.defaultSession.cookies.removeListener("changed", onCookieChanged);

    if (!signInWindow.isDestroyed()) signInWindow.close();

    if (options?.onResult) {
      options.onResult(true);

      return;
    }

    const currentTarget = serverTargetStore?.getTarget();

    if (
      targetUrl !== null &&
      currentTarget?.kind === "connect" &&
      currentTarget.server.url === targetUrl
    ) {
      void applyServerTarget("account");
    }
  };

  session.defaultSession.cookies.on("changed", onCookieChanged);
  signInWindow.on("closed", () => {
    session.defaultSession.cookies.removeListener("changed", onCookieChanged);

    if (connectSignInWindow === signInWindow) connectSignInWindow = null;

    if (!completed) {
      completed = true;
      options?.onResult?.(false);
    }
  });

  const prepareSignIn =
    targetUrl !== null
      ? endBotAccess(new URL(targetUrl).origin).then(() =>
          session.defaultSession.cookies.remove(accountUrl, cookieName),
        )
      : session.defaultSession.cookies
          .remove(accountUrl, cookieName)
          .catch(() => undefined);

  void prepareSignIn
    .then(async () => {
      if (!signInWindow.isDestroyed()) {
        await signInWindow.loadURL(signInUrl.toString());
      }
    })
    .catch((error: unknown) => {
      desktopLogger.warn(
        `[desktop] could not open Omnyo Connect sign-in: ${error instanceof Error ? error.message : String(error)}`,
      );

      if (!signInWindow.isDestroyed()) signInWindow.close();
      else if (!completed) {
        completed = true;
        options?.onResult?.(false);
      }
    });
}

async function selectBuiltinServer(): Promise<void> {
  if (serverTargetStore === null) {
    return;
  }

  const move = await serverMoveCoordinator.readCommittedMove();

  if (move !== null) {
    localServerMove = move;
    await loadServerMovedView(move);
    refreshApplicationMenu();

    return;
  }

  const switched = await serverTargetStore.setTarget("builtin");

  if (!switched) {
    refreshApplicationMenu();

    return;
  }

  await applyServerTarget();
}

async function loadServerMovedView(move: DesktopServerMove): Promise<void> {
  await loadActionView({
    actions: [
      { id: "open-moved-server", label: `Open ${move.toHostName}` },
      { id: "choose-server", label: "Choose server…" },
    ],
    details: move.oldCopyKept
      ? "The old copy on this computer is locked after the move."
      : "The old copy on this computer was deleted.",
    logs: "",
    title: `Omnyo moved to ${move.toHostName}`,
  });
}

async function applyServerTarget(
  signIn: "automatic" | "account" = "automatic",
): Promise<void> {
  workflowImportServerUrl = null;
  startupErrorPage = null;
  desktopBrowserBrokerClient?.reconnect();

  if (serverTargetStore === null) {
    return;
  }

  connectSessionRenewal?.stop();
  serverTargetGeneration += 1;
  const generation = serverTargetGeneration;

  const isCurrent = (): boolean =>
    !quitting && serverTargetGeneration === generation;

  const previous = parseHttpOrigin(currentWindowUrl);

  if (previous !== null && previous !== parseHttpOrigin(activeServerOrigin())) {
    await endBotAccess(previous);

    if (!isCurrent()) return;
  }

  if (serverTargetStore.getTarget().kind === "builtin") {
    await serverMoveCoordinator.activateIfLocked();

    if (!isCurrent()) {
      return;
    }
  }

  const target = serverTargetStore.getTarget();

  if (target.kind === "builtin") {
    serverMoveCoordinator.startWatcher();
    const attached = await ensureBuiltinRuntimeAttached();

    if (!isCurrent()) {
      return;
    }

    if (!attached) {
      await loadStartupError({
        actions: [
          { id: "retry", label: "Try again" },
          { id: "choose-server", label: "Choose server…" },
        ],
        details:
          `Could not connect to the local Omnyo server on ${process.platform === "darwin" ? "this Mac" : "this computer"}. ` +
          "Check that the port is free or that a compatible Omnyo server is running.",
        logs: "",
        title: "Could not connect to Omnyo server",
      });
      refreshApplicationMenu();

      return;
    }

    const localServerUrl = currentRuntime?.serverUrl ?? builtinServerUrl;
    startSystemConfigSync(localServerUrl);
    await loadOmnyoApp(
      resolveDesktopWindowUrl({
        env: process.env,
        serverUrl: localServerUrl,
      }),
    );
  } else if (target.kind === "connect") {
    serverMoveCoordinator.stopWatcher();

    const result = await authenticateConnectTarget(
      target.server.url,
      target.server.handle,
      isCurrent,
      signIn,
    );

    if (!isCurrent()) {
      return;
    }

    if (!result.ok) {
      desktopLogger.warn(
        `[desktop] Connect authentication failed (${result.code}): ${result.detail}`,
      );
      const unauthorized = result.code === "unauthorized";

      await loadStartupError({
        actions: [
          ...(unauthorized
            ? [
                {
                  id: "reconnect-connect" as const,
                  label: "Reconnect",
                },
              ]
            : [{ id: "retry" as const, label: "Try again" }]),
          { id: "choose-server", label: "Choose server…" },
        ],
        details: unauthorized
          ? "The desktop app could not establish a session for this Connect server. " +
            (result.detail === "this account does not own the selected server"
              ? `(unauthorized: This account does not own ${target.server.name}.)`
              : "(unauthorized: The app was rejected.)")
          : "The desktop app could not establish a session for this Connect server. " +
            `(${result.code}: ${result.detail})`,
        logs: "",
        title: "Could not authenticate with Omnyo Connect",
      });
      refreshApplicationMenu();

      return;
    }

    connectSessionRenewal?.start({
      expiresAt: result.expiresAt,
      remoteServerUrl: target.server.url,
    });
    desktopBrowserBrokerClient?.retryIfDisconnected();
    const loaded = await loadRemoteServerTarget(target.server.url, isCurrent);

    if (!isCurrent()) {
      return;
    }

    if (!loaded) {
      connectSessionRenewal?.stop();
    }
  } else {
    serverMoveCoordinator.stopWatcher();
    await loadRemoteServerTarget(target.url, isCurrent);

    if (!isCurrent()) {
      return;
    }
  }

  refreshApplicationMenu();
}

let loopbackOutboxCheckCompleted = false;

async function checkLoopbackOutboxOnRemoteLoad(
  remoteServerUrl: string,
  isCurrent: () => boolean,
): Promise<void> {
  if (loopbackOutboxCheckCompleted) {
    return;
  }

  loopbackOutboxCheckCompleted = true;

  await recoverPendingLoopbackOutbox({
    builtinServerUrl,
    remoteServerUrl,
    userDataPath: app.getPath("userData"),
    countPendingEntries: (builtinOrigin) =>
      countElectronLoopbackOutboxEntries({
        builtinOrigin,
        createWindow: () =>
          new BrowserWindow({
            show: false,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          }),
        protocol: session.defaultSession.protocol,
        bypassFetch: (request) =>
          net.fetch(request, { bypassCustomProtocolHandlers: true }),
      }),
    promptUser: async (waitingCount) => {
      const noun =
        waitingCount === 1
          ? "1 message is still waiting to send"
          : `${waitingCount} messages are still waiting to send`;

      const messageBoxOptions: MessageBoxOptions = {
        type: "info",
        buttons: ["Switch to Built-in Local Server", "Keep Remote Server"],
        defaultId: 0,
        cancelId: 1,
        title: "Pending messages in local session",
        message: `${noun} from your previous local Omnyo session.`,
        detail:
          "For security, pending local messages are never replayed under a remote Connect account. Switch to the built-in local server to finish sending them under your local owner identity, or keep the remote server with those drafts preserved.",
      };

      const parentWindow = getFocusedApplicationWindow();

      const result =
        parentWindow === null
          ? await dialog.showMessageBox(messageBoxOptions)
          : await dialog.showMessageBox(parentWindow, messageBoxOptions);

      return result.response === 0 ? "switch-builtin" : "keep-remote";
    },
    switchToBuiltin: selectBuiltinServer,
    logInfo: (message) => desktopLogger.info(message),
    isCurrent,
  });
}

async function loadRemoteServerTarget(
  serverUrl: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  const loaded = await activateRemoteServer({
    ...(isLoopbackServerUrl(serverUrl)
      ? {
          beforeLoad: async () => {
            await installLocalServerSessionCookie({
              cookies: session.defaultSession.cookies,
              dataDir: localAuthDataDirForServer(serverUrl),
              serverUrl,
              windowUrl: serverUrl,
            });
          },
        }
      : {}),
    isCurrent,
    loadStartupError,
    loadUrl: loadWindowUrl,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    async onPageLoaded() {
      omnyoAppLoaded = true;
      workflowImportServerUrl = serverUrl;
      desktopBrowserBrokerClient?.retryIfDisconnected();

      if (workflowImports.pending) {
        await loadWindowUrl({ url: workflowImportDestination(serverUrl) });
      } else {
        await openPendingPluginPage(serverUrl);
      }
    },
    serverUrl,
    stopOwnedRuntime,
    startRemoteSystemConfigSync: startSystemConfigSync,
  });

  if (loaded && isCurrent()) {
    void checkLoopbackOutboxOnRemoteLoad(serverUrl, isCurrent);
  }

  return loaded;
}

async function setActiveServerTarget(serverId: string): Promise<void> {
  if (
    serverTargetStore === null ||
    !listServerChoices().some(
      (choice) => choice.id === serverId && !choice.active,
    )
  ) {
    return;
  }

  if (serverId.startsWith("connect:")) {
    const handle = serverId.slice("connect:".length);

    const server = listMenuConnectServers().find(
      (candidate) => candidate.handle === handle,
    );

    if (server === undefined) {
      refreshApplicationMenu();

      return;
    }

    await serverTargetStore.setConnectServer(server);
    await applyServerTarget();

    return;
  }

  if (serverId.startsWith("custom:")) {
    const url = serverTargetStore
      .getCustomServerUrls()
      .find((url) => customServerId(url) === serverId);

    if (url === undefined) {
      return;
    }

    await serverTargetStore.setCustomServerUrl(url);
    await applyServerTarget();

    return;
  }

  if (serverId === "builtin") await selectBuiltinServer();
}

async function openSetServerUrlDialog(add = false): Promise<void> {
  if (serverTargetStore === null || serverUrlDialogPreloadPath === null) {
    return;
  }

  const previousUrl = add ? null : serverTargetStore.getCustomServerUrl();

  const result = await openServerUrlDialog({
    initialUrl: previousUrl,
    parentWindow: getFocusedApplicationWindow(),
    preloadPath: serverUrlDialogPreloadPath,
  });

  if (result.kind === "cancelled") {
    return;
  }

  if (
    result.kind === "clear" &&
    serverTargetStore.getCustomServerUrl() === null
  ) {
    return;
  }

  await serverTargetStore.setCustomServerUrl(
    result.kind === "set" ? result.url : null,
    previousUrl ?? undefined,
  );
  await applyServerTarget();
}

function sendLogViewerSnapshot(args: SendLogViewerSnapshotArgs): void {
  if (args.browserWindow.isDestroyed()) {
    return;
  }

  args.browserWindow.webContents.send(LOG_VIEWER_SNAPSHOT_CHANNEL, {
    lines: args.lines,
    logDir: args.logDir,
  });
}

function closeServerDaemonLogsWindow(): void {
  logViewerTailer?.stop();
  logViewerTailer = null;
  logViewerLineBuffer?.stop();
  logViewerLineBuffer = null;

  const browserWindow = logViewerWindow;
  logViewerWindow = null;
  logViewerWindowUrl = null;

  if (browserWindow !== null && !browserWindow.isDestroyed()) {
    browserWindow.close();
  }
}

async function handleOpenLogsFolder(): Promise<LogViewerOpenLogsFolderResult> {
  if (!shouldEnableServerDaemonLogsMenu()) {
    throw new Error(
      "Server and daemon logs are only available for owned runtimes",
    );
  }

  const logDir = formatLogDirectory();
  const errorMessage = await shell.openPath(logDir);

  if (errorMessage.length > 0) {
    throw new Error(errorMessage);
  }

  return { path: logDir };
}

function installLogViewerIpcHandlers(): void {
  const logViewerSenderOptions = {
    getWindowWebContentsId: () =>
      logViewerWindow !== null && !logViewerWindow.isDestroyed()
        ? logViewerWindow.webContents.id
        : null,
    getAllowedUrl: () => logViewerWindowUrl,
    errorMessage: "Log viewer actions are limited to the log viewer window",
  };

  ipcMain.handle(
    LOG_VIEWER_COPY_CHANNEL,
    (event, request: LogViewerCopyRequest) => {
      assertTrustedDedicatedWindowIpcSender(event, logViewerSenderOptions);

      return clipboard.writeText(
        logViewerCopyRequestSchema.parse(request).text,
      );
    },
  );
  ipcMain.handle(LOG_VIEWER_OPEN_LOGS_FOLDER_CHANNEL, (event) => {
    assertTrustedDedicatedWindowIpcSender(event, logViewerSenderOptions);

    return handleOpenLogsFolder();
  });
}

async function loadLogViewerWindow(
  args: LoadLogViewerWindowArgs,
): Promise<void> {
  const browserWindow = new BrowserWindow({
    height: 720,
    minHeight: 520,
    minWidth: 840,
    show: false,
    title: "Server & Daemon Logs",
    titleBarStyle: "default",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: args.preloadPath,
      sandbox: true,
    },
    width: 1180,
  });

  registerAuxiliaryWindowContextMenu(browserWindow, { mode: "logs" });

  if (process.platform === "darwin")
    browserWindow.setRepresentedFilename(args.logDir);

  const tailer = createLogTailer({
    shellPathReady,
    logDir: args.logDir,
    onLines(lines) {
      logViewerLineBuffer?.append(lines);
    },
  });

  const lineBuffer = createLogLineBuffer({
    flushIntervalMs: LOG_VIEWER_IPC_BATCH_INTERVAL_MS,
    flushLineCount: LOG_VIEWER_IPC_BATCH_LINE_LIMIT,
    maxLines: LOG_VIEWER_VISIBLE_LINE_LIMIT,
    onFlush(lines) {
      if (logViewerWindow === null || logViewerWindow.isDestroyed()) {
        return;
      }

      logViewerWindow.webContents.send(LOG_VIEWER_APPEND_CHANNEL, {
        lines,
      });
    },
  });

  const viewUrl = createLogViewerViewUrl({ logDir: args.logDir });

  logViewerLineBuffer = lineBuffer;
  logViewerTailer = tailer;
  logViewerWindow = browserWindow;
  logViewerWindowUrl = viewUrl;

  browserWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  browserWindow.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame && event.url !== viewUrl) {
      event.preventDefault();
    }
  });
  browserWindow.webContents.on(
    "will-redirect",
    (event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame && url !== viewUrl) {
        event.preventDefault();
      }
    },
  );

  browserWindow.once("ready-to-show", () => {
    browserWindow.show();
  });
  browserWindow.on("closed", () => {
    if (logViewerTailer === tailer) {
      logViewerTailer = null;
      tailer.stop();
    }

    if (logViewerWindow === browserWindow) {
      logViewerWindow = null;
      logViewerWindowUrl = null;
    }

    if (logViewerLineBuffer === lineBuffer) {
      logViewerLineBuffer = null;
    }

    lineBuffer.stop();
  });

  await browserWindow.loadURL(viewUrl);
  sendLogViewerSnapshot({
    browserWindow,
    lines: lineBuffer.lines(),
    logDir: args.logDir,
  });
  await tailer.start();
}

async function openServerDaemonLogs(): Promise<void> {
  if (!shouldEnableServerDaemonLogsMenu() || logViewerPreloadPath === null) {
    return;
  }

  if (logViewerWindow !== null && !logViewerWindow.isDestroyed()) {
    logViewerWindow.focus();

    return;
  }

  await loadLogViewerWindow({
    logDir: formatLogDirectory(),
    preloadPath: logViewerPreloadPath,
  });
}

async function openDataDirectory(): Promise<void> {
  const dataDir = resolveDataDirFromEnv({
    env: process.env,
    homeDir: homedir(),
  });

  const errorMessage = await shell.openPath(dataDir);

  if (errorMessage.length > 0) {
    desktopLogger.error(
      `[desktop] could not open the data directory ${dataDir}: ${errorMessage}`,
    );
  }
}

async function loadWindowUrl(args: LoadWindowUrlArgs): Promise<void> {
  startupErrorPage = null;
  currentWindowUrl = args.url;

  if (desktopWindowFactory === null) {
    return;
  }

  await desktopWindowFactory.loadUrl(args);
}

async function loadLoadingView(): Promise<void> {
  omnyoAppLoaded = false;
  await loadWindowUrl({
    url: createLocalViewUrl({
      viewModel: {
        kind: "loading",
        message: "Starting local services and opening the Omnyo workspace.",
        title: "Opening Omnyo",
      },
    }),
  });
}

async function loadStartupError(args: LoadStartupErrorArgs): Promise<void> {
  await loadActionView({
    ...args,
    details:
      args.actions.length === 0
        ? `${args.details} Logs are under ${formatLogDirectory()}/.`
        : args.details,
  });
}

async function loadActionView(args: LoadStartupErrorArgs): Promise<void> {
  omnyoAppLoaded = false;

  const url = createLocalViewUrl({
    viewModel: {
      actions: args.actions,
      details: args.details,
      kind: "error",
      logText: args.logs,
      title: args.title,
    },
  });

  const loading = loadWindowUrl({ url });
  startupErrorPage =
    args.actions.length === 0
      ? null
      : { actions: args.actions.map((action) => action.id), url };
  await loading;
}

async function loadOmnyoApp(serverUrl: string): Promise<void> {
  omnyoAppLoaded = true;
  workflowImportServerUrl = serverUrl;

  const localServerUrl = isLoopbackServerUrl(serverUrl)
    ? serverUrl
    : (currentRuntime?.serverUrl ?? builtinServerUrl);

  await installLocalServerSessionCookie({
    cookies: session.defaultSession.cookies,
    dataDir: localAuthDataDirForServer(localServerUrl),
    serverUrl: localServerUrl,
    windowUrl: serverUrl,
  });
  desktopBrowserBrokerClient?.retryIfDisconnected();
  await loadWindowUrl({
    url: workflowImports.pending
      ? workflowImportDestination(serverUrl)
      : serverUrl,
  });

  if (!workflowImports.pending) await openPendingPluginPage(serverUrl);
  desktopBrowserBrokerClient?.retryIfDisconnected();

  if (shouldOpenDevTools()) {
    desktopWindowFactory?.openDevTools();
  }
}

function shouldOpenDevTools(): boolean {
  return process.env.OMNYO_DESKTOP_OPEN_DEVTOOLS === "1";
}

async function createApplicationWindow(
  args: CreateApplicationWindowArgs,
): Promise<DesktopBrowserWindow | null> {
  if (desktopWindowFactory === null) {
    return null;
  }

  const browserWindow = await desktopWindowFactory.createWindow({
    initialUrl: args.initialUrl,
    stateKey: args.stateKey,
  });

  registerApplicationWindow(browserWindow);

  if (omnyoAppLoaded && shouldOpenDevTools()) {
    browserWindow.webContents.openDevTools({ mode: "detach" });
  }

  return browserWindow;
}

async function stopOwnedRuntime(): Promise<void> {
  const runtime = currentRuntime;

  if (runtime === null || runtime.ownership !== "spawned") {
    setCurrentRuntime(null);

    return;
  }

  setCurrentRuntime(null);

  try {
    await runtime.appProcess?.stop({
      killSignal: "SIGKILL",
      killTimeoutMs: OWNED_RUNTIME_KILL_TIMEOUT_MS,
      signal: "SIGTERM",
      timeoutMs: OWNED_RUNTIME_STOP_TIMEOUT_MS,
    });
  } finally {
    if (runtime.userDataPath !== null) {
      await clearOwnedRuntimePidFile({ userDataPath: runtime.userDataPath });
    }
  }
}

function handleBeforeQuit(event: Event): void {
  if (
    !stoppingForQuit &&
    privateUpdateInstaller !== null &&
    !privateUpdateInstaller.canQuitOrdinarily()
  ) {
    event.preventDefault();
    desktopLogger.error(
      "Private update handoff is pending; quit is deferred until compatible recovery.",
    );

    return;
  }

  quitting = true;

  if (stoppingForQuit) {
    return;
  }

  event.preventDefault();
  stoppingForQuit = true;
  void finishQuit().finally(() => {
    app.quit();
  });
}

async function finishQuit(): Promise<void> {
  serverMoveCoordinator.stopWatcher();

  if (watchingBrokerCookies) {
    session.defaultSession.cookies.removeListener(
      "changed",
      onSessionCookieChanged,
    );
    watchingBrokerCookies = false;
  }

  desktopBrowserBrokerClient?.stop();
  desktopBrowserBroker?.dispose();
  stopSystemConfigSync();
  connectSessionRenewal?.stop();
  desktopAutoUpdateService?.stop();
  desktopBrowserViewManager?.destroyAll();
  desktopToastOverlayManager?.destroyAll();
  desktopFindViewManager?.destroyAll();
  macosPermissionGuidance?.dismiss();
  await desktopWindowFactory?.persistOpenWindows();
  await stopOwnedRuntime();
}

function registerDesktopUpdateIpc(): void {
  registerServerChoiceIpc({
    applicationWindowWebContentsIds,
    getAllowedAppOrigin: getAllowedApplicationOrigin,
    onListRequested: () => connectServerSync?.onListRequested(),
    list: listServerChoices,
    select: setActiveServerTarget,
    onError: (error) =>
      desktopLogger.error(`Could not switch server: ${String(error)}`),
  });
  registerDesktopWindowFocusIpc(applicationIpcSenderOptions);
  registerDesktopClipboardIpc(applicationIpcSenderOptions);
  registerDesktopNativeMenuIpc({
    ...applicationIpcSenderOptions,
    logWarning: (message) => desktopLogger.warn(message),
  });
  registerDesktopLocalDaemonStatusIpc(applicationIpcSenderOptions);
  registerDesktopNativeFilesIpc({
    applicationWindowWebContentsIds,
    getApplicationNavigation(webContentsId) {
      const navigationGeneration =
        applicationWindowNavigationGenerations.get(webContentsId);

      if (
        !omnyoAppLoaded ||
        currentWindowUrl === null ||
        navigationGeneration === undefined
      )
        return null;

      return {
        url: currentWindowUrl,
        serverGeneration: serverTargetGeneration,
        navigationGeneration,
      };
    },
  });
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_ZOOM_COMMAND_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopZoomCommandSchema.safeParse(payload);

      if (parsed.success) {
        zoomWebContents(
          resolveApplicationWindow(event.sender)?.webContents,
          parsed.data,
        );
      }
    },
  );
  bootstrapTrustedApplicationIpc.handle(OMNYO_DESKTOP_GET_INFO_CHANNEL, () => {
    return getCurrentDesktopInfo();
  });
  bootstrapTrustedApplicationIpc.handle(
    OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
    (event) => {
      return getSenderDesktopWindowState(event);
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
    async () => {
      await openServerDaemonLogs();
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL,
    async () => {
      await openDataDirectory();
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
    async () => {
      await (desktopAutoUpdateService?.checkForUpdates() ??
        Promise.resolve(null));

      return getCurrentDesktopInfo();
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_INSTALL_UPDATE_CHANNEL,
    async (_event, rawOptions?: unknown) => {
      if (privateUpdateInstaller === null)
        throw new Error("Private update installation is unavailable");

      let options: OmnyoDesktopInstallUpdateOptions | undefined;

      if (rawOptions !== undefined) {
        const parsed =
          omnyoDesktopInstallUpdateOptionsSchema.safeParse(rawOptions);

        if (!parsed.success) {
          throw new Error("Invalid desktop update install options");
        }

        options = parsed.data;
      }

      try {
        await privateUpdateInstaller.install(options);
      } catch (error) {
        if (error instanceof PrivateUpdateInstallError) {
          desktopLogger.error(
            `Desktop update install failed [${error.code}]: ${error.message}`,
          );

          throw new Error(
            error.code === "desktop_update_busy"
              ? `[desktop_update_busy:${String(error.runningThreads ?? 0)}] ${error.message}`
              : error.message,
          );
        }

        const safeMessage =
          error instanceof Error && error.message.length > 0
            ? error.message
            : "Private update installation failed";

        desktopLogger.error(`Desktop update install failed: ${safeMessage}`);

        throw new Error(safeMessage);
      }
    },
    {
      ...applicationIpcSenderOptions,
      frameErrorMessage: "Private update installation is unavailable",
      originErrorMessage: "Private update installation is unavailable",
    },
  );
  app.on("browser-window-focus", (_event, window) => {
    if (applicationWindowWebContentsIds.has(window.webContents.id))
      lastFocusedApplicationWindowId = window.id;

    if (!applyApplicationMenuStateInPlace()) {
      scheduleApplicationMenuRefresh();
    }
  });
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_SET_MENU_STATE_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopMenuStateSchema.safeParse(payload);

      if (!parsed.success) return;

      if (
        JSON.stringify(applicationMenuStates.get(event.sender.id)) ===
        JSON.stringify(parsed.data)
      )
        return;
      applicationMenuStates.set(event.sender.id, parsed.data);

      if (!applyApplicationMenuStateInPlace()) {
        scheduleApplicationMenuRefresh();
      }
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_SET_VERSION_SUMMARY_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopVersionSummarySchema.safeParse(payload);

      if (!parsed.success) return;

      if (
        JSON.stringify(applicationVersionSummaries.get(event.sender.id)) ===
        JSON.stringify(parsed.data)
      )
        return;
      applicationVersionSummaries.set(event.sender.id, parsed.data);
      scheduleApplicationMenuRefresh();
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_SET_SPLIT_NAVIGATION_ENABLED_CHANNEL,
    (event, enabled: unknown, directionalCommands: unknown) => {
      if (typeof enabled !== "boolean") {
        return;
      }

      const parsed = appCommandIdSchema
        .array()
        .safeParse(directionalCommands ?? []);

      if (!parsed.success) return;

      if (enabled) {
        splitNavigationEnabledWebContentsIds.add(event.sender.id);

        if (directionalCommands !== undefined) {
          splitNavigationCommandsByWebContentsId.set(
            event.sender.id,
            parsed.data,
          );
        }
      } else {
        splitNavigationEnabledWebContentsIds.delete(event.sender.id);
        splitNavigationCommandsByWebContentsId.delete(event.sender.id);
      }
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_SET_THEME_CHANNEL,
    (_event, payload: unknown) => {
      const parsed = omnyoDesktopThemeSchema.safeParse(payload);

      if (!parsed.success) {
        return;
      }

      nativeTheme.themeSource = parsed.data;
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_SET_WINDOW_VIBRANCY_CHANNEL,
    (event, payload: unknown) => {
      if (process.platform !== "darwin") return;

      const parsed = omnyoDesktopWindowVibrancySchema.safeParse(payload);

      if (!parsed.success) {
        return;
      }

      const targetWindow = resolveApplicationWindow(event.sender);

      if (targetWindow === null) return;

      desktopWindowFactory?.setWindowVibrancy(targetWindow, parsed.data);
    },
  );
  ipcMain.on(STARTUP_ACTION_CHANNEL, (event, ...payload: unknown[]) => {
    const action = startupActionIdSchema.safeParse(payload[0]);
    const page = startupErrorPage;

    if (
      payload.length !== 1 ||
      !action.success ||
      page === null ||
      !page.actions.includes(action.data) ||
      !applicationWindowWebContentsIds.has(event.sender.id) ||
      event.sender.isDestroyed() ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame?.url !== page.url
    ) {
      return;
    }

    void runStartupAction(action.data, resolveApplicationWindow(event.sender));
  });

  trustedApplicationIpc.on(
    OMNYO_DESKTOP_OPEN_THREAD_RESPONSE_CHANNEL,
    (_event, payload) => {
      const parsed = openThreadResponseSchema.safeParse(payload);

      if (parsed.success) {
        pendingOpenThreadRequests.get(parsed.data.requestId)?.(
          parsed.data.handled,
        );
      }
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_OPEN_SKILL_PACK_IMPORT_RESPONSE_CHANNEL,
    (_event, payload) => {
      const parsed = openSkillPackImportResponseSchema.safeParse(payload);

      if (parsed.success) {
        pendingOpenSkillPackImportRequests.get(parsed.data.requestId)?.(
          parsed.data.handled,
        );
      }
    },
  );
  bootstrapTrustedApplicationIpc.on(
    OMNYO_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
    (event, payload) => {
      const pending = pendingCloseWindowRequests.get(event.sender.id);

      if (pending !== undefined) {
        clearTimeout(pending);
        pendingCloseWindowRequests.delete(event.sender.id);
      }

      if (payload === false) {
        resolveApplicationWindow(event.sender)?.close();
      }
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL,
    (event, payload: unknown) => {
      if (
        typeof payload === "string" &&
        acceptImportLink(payload, event.sender.id)
      ) {
        return;
      }

      openDesktopExternalUrl(typeof payload === "string" ? payload : "");
    },
  );
}

interface DesktopBrowserWindowLifecycleArgs {
  browserWindow: BrowserWindow;
  manager: DesktopBrowserViewManager;
}

function registerDesktopBrowserWindowLifecycle({
  browserWindow,
  manager,
}: DesktopBrowserWindowLifecycleArgs): void {
  const hostWebContentsId = browserWindow.webContents.id;

  const syncWindowBounds = () => {
    if (!browserWindow.isDestroyed()) {
      manager.beginWindowResize(browserWindow);
    }
  };

  browserWindow.on("resize", syncWindowBounds);
  browserWindow.on("resized", () => {
    if (!browserWindow.isDestroyed()) {
      manager.endWindowResize(browserWindow);
    }
  });
  browserWindow.once("closed", () => {
    manager.releaseWindow(hostWebContentsId);
  });
}

async function spawnOwnedRuntime(
  args: StartOwnedRuntimeArgs,
): Promise<OwnedRuntime> {
  await shellPathReady;

  if (quitting) throw new Error("Desktop app is quitting");

  const omnyoProcess = startOmnyoAppProcess({
    bridgePath: args.bridgePath,
    cwd: homedir(),
    env: {
      ...process.env,
      [APP_SURFACE_ENV_NAME]: APP_SURFACE_DESKTOP,
      OMNYO_PUBLIC_HOT_UPDATES:
        app.isPackaged && DESKTOP_RELEASE_CHANNEL === "public-beta"
          ? (process.env.OMNYO_PUBLIC_HOT_UPDATES ?? "1")
          : "0",
    },
    logLineLimit: PROCESS_LOG_LINE_LIMIT,
    runtime: resolveOmnyoAppProcessRuntime({
      env: process.env,
      isPackaged: app.isPackaged,
      platform: process.platform,
      processExecPath: process.execPath,
    }),
  });

  attachBotOwnerDialog(omnyoProcess.childProcess, async (options) => {
    if (quitting || currentRuntime?.appProcess !== omnyoProcess) return 0;
    const generation = serverTargetGeneration;
    const parent = getFocusedApplicationWindow();

    if (parent === null) return 0;
    const result = await dialog.showMessageBox(parent, options);

    return !quitting &&
      generation === serverTargetGeneration &&
      currentRuntime?.appProcess === omnyoProcess
      ? result.response
      : 0;
  });

  const runtime: DesktopRuntime = {
    appProcess: omnyoProcess,
    ownership: "spawned",
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  };

  await writeOwnedRuntimePidFile({
    bridgePath: args.bridgePath,
    pid: omnyoProcess.pid,
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  });
  setCurrentRuntime(runtime);

  void omnyoProcess.exit.then((exit) => {
    void clearOwnedRuntimePidFile({ userDataPath: args.userDataPath });

    if (quitting || currentRuntime !== runtime) {
      return;
    }

    setCurrentRuntime(null);

    if (localServerMove !== null) {
      desktopLogger.warn(
        `[desktop] the Electron-owned omnyo-app process that runs this computer as a machine stopped with ${formatExitResult(exit)}`,
      );

      return;
    }

    void loadStartupError({
      details: `The Electron-owned omnyo-app process stopped with ${formatExitResult(
        exit,
      )}.`,
      logs: omnyoProcess.logs.text(),
      actions: [],
      title: "Omnyo stopped",
    });
  });

  return { appProcess: omnyoProcess, runtime };
}

async function startOwnedRuntime(
  args: StartOwnedRuntimeArgs,
): Promise<DesktopRuntime | null> {
  const { appProcess: omnyoProcess, runtime } = await spawnOwnedRuntime(args);

  const raceResult = await Promise.race<StartupRaceResult>([
    waitForCompatibleServer({
      dataDir: builtinDataDir,
      expectedAppVersion: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
      intervalMs: STARTUP_POLL_INTERVAL_MS,
      serverUrl: args.serverUrl,
      timeoutMs: STARTUP_TIMEOUT_MS,
    }).then((result) => ({
      kind: "server-probe",
      result,
    })),
    omnyoProcess.exit.then((exit) => ({
      exit,
      kind: "process-exited",
    })),
  ]);

  if (raceResult.kind === "process-exited") {
    await loadStartupError({
      details: `omnyo-app exited before the server was ready with ${formatExitResult(
        raceResult.exit,
      )}.`,
      logs: omnyoProcess.logs.text(),
      actions: [],
      title: "Could not start Omnyo",
    });
    setCurrentRuntime(null);

    return null;
  }

  if (raceResult.result.kind === "compatible") {
    return runtime;
  }

  await loadStartupError({
    details:
      raceResult.result.kind === "incompatible"
        ? `Port ${args.serverUrl} is responding, but it does not look like Omnyo: ${raceResult.result.reason}.`
        : `Timed out waiting for Omnyo at ${args.serverUrl}: ${raceResult.result.reason}.`,
    logs: omnyoProcess.logs.text(),
    actions: [],
    title: "Could not start Omnyo",
  });
  await stopOwnedRuntime();

  return null;
}

interface InitializeRuntimeArgs {
  bridgePath: string;
  serverUrl: string;
  userDataPath: string;
}

function shouldAskBeforeAttaching(): boolean {
  if (!app.isPackaged || existingServerDialogPreloadPath === null) {
    return false;
  }

  if (process.env.OMNYO_DESKTOP_ATTACH_WITHOUT_PROMPT === "1") {
    return false;
  }

  return (process.env.OMNYO_DESKTOP_APP_URL ?? "").trim().length === 0;
}

async function waitForServerToStop(serverUrl: string): Promise<boolean> {
  const deadline = Date.now() + FOREIGN_RUNTIME_STOP_TIMEOUT_MS;

  while (Date.now() <= deadline) {
    const probe = await probeOmnyoServer({
      serverUrl,
      timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
    });

    if (probe.kind === "unavailable") {
      return true;
    }

    await new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, STARTUP_POLL_INTERVAL_MS);
    });
  }

  return false;
}

type ExistingServerDecision = "attach" | "quit" | "start-fresh";

async function decideOnExistingServer(
  probe: CompatibleServerProbeResult,
): Promise<ExistingServerDecision> {
  if (!shouldAskBeforeAttaching()) {
    return "attach";
  }

  const preloadPath = existingServerDialogPreloadPath;

  if (preloadPath === null) {
    return "attach";
  }

  const details = await readForeignRuntimeDetails({
    dataDir: probe.dataDir,
    serverUrl: probe.serverUrl,
  });

  const choice = await openExistingServerDialog({
    details,
    parentWindow: getFocusedApplicationWindow(),
    preloadPath,
    serverUrl: probe.serverUrl,
  });

  if (choice === "quit") {
    return "quit";
  }

  if (choice === "connect" || details === null) {
    return "attach";
  }

  const stopResult = await stopForeignRuntime({
    details,
    killTimeoutMs: FOREIGN_RUNTIME_KILL_TIMEOUT_MS,
    timeoutMs: FOREIGN_RUNTIME_STOP_TIMEOUT_MS,
  });

  if (stopResult.kind === "unverified") {
    await loadStartupError({
      details:
        `The Omnyo at ${probe.serverUrl} records process ${String(stopResult.pid)}, but that ` +
        "process no longer matches the record. Omnyo did not stop it. Stop it yourself, then open Omnyo again.",
      logs: "",
      actions: [],
      title: "Could not stop the running Omnyo",
    });

    return "quit";
  }

  if (stopResult.kind === "still-running") {
    await loadStartupError({
      details: `Omnyo could not stop process ${String(stopResult.pid)}, even after SIGKILL.`,
      logs: "",
      actions: [],
      title: "Could not stop the running Omnyo",
    });

    return "quit";
  }

  if (stopResult.kind === "replaced") {
    await loadStartupError({
      details:
        `Another Omnyo started at ${probe.serverUrl} while the question was open, so Omnyo stopped nothing. ` +
        "Open Omnyo again to see the copy that runs now.",
      logs: "",
      actions: [],
      title: "Could not stop the running Omnyo",
    });

    return "quit";
  }

  if (!(await waitForServerToStop(probe.serverUrl))) {
    await loadStartupError({
      details: `The Omnyo at ${probe.serverUrl} stopped, but the address is still in use.`,
      logs: "",
      actions: [],
      title: "Could not stop the running Omnyo",
    });

    return "quit";
  }

  return "start-fresh";
}

async function initializeRuntime(args: InitializeRuntimeArgs): Promise<void> {
  const existingProbe = await probeOmnyoServer({
    dataDir: builtinDataDir,
    expectedAppVersion: getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION),
    serverUrl: args.serverUrl,
    timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
  });

  if (
    DESKTOP_RELEASE_CHANNEL === "public-beta" &&
    existingProbe.kind !== "unavailable"
  ) {
    await loadStartupError(PUBLIC_LOCAL_ADDRESS_BUSY_ERROR);

    return;
  }

  if (existingProbe.kind === "compatible") {
    const decision = await decideOnExistingServer(existingProbe);

    if (decision === "quit") {
      app.quit();

      return;
    }

    if (decision === "start-fresh") {
      await loadLoadingView();

      const freshRuntime = await startOwnedRuntime({
        bridgePath: args.bridgePath,
        serverUrl: args.serverUrl,
        userDataPath: args.userDataPath,
      });

      if (freshRuntime !== null) {
        await loadOmnyoApp(freshRuntime.serverUrl);
        startSystemConfigSync(freshRuntime.serverUrl);
        refreshApplicationMenu();
      }

      return;
    }

    setCurrentRuntime({
      appProcess: null,
      ownership: "attached",
      serverUrl: existingProbe.serverUrl,
      userDataPath: null,
    });
    await loadOmnyoApp(
      resolveDesktopWindowUrl({
        env: process.env,
        serverUrl: existingProbe.serverUrl,
      }),
    );
    startSystemConfigSync(existingProbe.serverUrl);
    refreshApplicationMenu();

    return;
  }

  if (existingProbe.kind === "incompatible") {
    await loadStartupError({
      details: `Port ${args.serverUrl} is already in use, but it is not a compatible Omnyo server: ${existingProbe.reason}.`,
      logs: "",
      actions: [],
      title: "Port conflict",
    });

    return;
  }

  const runtime = await startOwnedRuntime({
    bridgePath: args.bridgePath,
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  });

  if (runtime !== null) {
    await loadOmnyoApp(runtime.serverUrl);
    startSystemConfigSync(runtime.serverUrl);
    refreshApplicationMenu();
  }
}

async function runDesktopApp(): Promise<void> {
  const applicationName = app.isPackaged
    ? DESKTOP_RELEASE_INFO.profileName
    : "omnyo-dev";

  const displayName = app.isPackaged
    ? DESKTOP_RELEASE_INFO.applicationName
    : applicationName;

  let profilePath: string;

  try {
    if (app.isReady())
      throw new Error(
        "Desktop profile admission must precede Electron readiness",
      );
    profilePath = prepareDesktopProfilePathV1({
      appDataPath: app.getPath("appData"),
      applicationName,
      explicitUserDataPath:
        app.commandLine.getSwitchValue("user-data-dir") || null,
    });

    if (DESKTOP_RELEASE_CHANNEL === "public-beta")
      Object.assign(process.env, createPublicBetaEnvironment(profilePath));
    app.setPath("userData", profilePath);
    app.setName(displayName);
  } catch (error) {
    process.stderr.write(
      `Desktop profile startup refused: ${error instanceof Error ? error.message : "profile ownership is uncertain"}\n`,
    );
    app.exit(1);

    return;
  }

  installAboutPanel(displayName);

  shellPathReady = ensurePackagedUserShellPath({
    env: process.env,
    isPackaged: app.isPackaged,
    logger: desktopLogger,
    platform: process.platform,
  }).then(() => {});

  if (!app.requestSingleInstanceLock()) {
    app.quit();

    return;
  }

  app.on("open-url", (event, url) => {
    event.preventDefault();
    acceptImportArgument(url);
  });
  app.on("open-file", (event, path) => {
    event.preventDefault();
    acceptImportArgument(path);
  });

  for (const argument of process.argv.slice(1)) acceptImportArgument(argument);

  const atWorkflowImport = (event: IpcMainInvokeEvent) =>
    omnyoAppLoaded &&
    workflowImportServerUrl !== null &&
    isTrustedApplicationIpcSender(event, applicationIpcSenderOptions) &&
    event.sender.getURL() ===
      workflowImportDestination(workflowImportServerUrl);

  ipcMain.handle(TAKE_WORKFLOW_IMPORT_CHANNEL, (event) =>
    atWorkflowImport(event) ? workflowImports.take() : null,
  );

  const selectedRoots = new WeakMap<
    IpcMainInvokeEvent["sender"],
    { id: string; path: string; expires: number }
  >();

  ipcMain.handle(
    READ_ORCA_ROLE_CHANNEL,
    async (event, selectionId: unknown) => {
      if (!atWorkflowImport(event)) return null;
      let selected = selectedRoots.get(event.sender);

      if (selectionId === undefined) {
        const parent = BrowserWindow.fromWebContents(event.sender);

        if (!parent) return null;

        const result = await dialog.showOpenDialog(parent, {
          title: "Choose an Orca folder to read SOUL.md",
          properties: ["openDirectory", "dontAddToRecent"],
        });

        if (result.canceled || !result.filePaths[0] || !atWorkflowImport(event))
          return null;
        selected = {
          id: randomUUID(),
          path: result.filePaths[0],
          expires: Date.now() + 600000,
        };
        selectedRoots.set(event.sender, selected);
      } else if (
        !selected ||
        selectionId !== selected.id ||
        Date.now() >= selected.expires
      ) {
        throw new Error("Select the Orca folder again.");
      }

      try {
        const text = await readOrcaRole(selected.path);

        return atWorkflowImport(event)
          ? { selectionId: selected.id, text }
          : null;
      } catch {
        throw new Error(
          "Choose a folder with a plain UTF-8 SOUL.md up to 256 KiB.",
        );
      }
    },
  );
  app.on("second-instance", (_event, argv) => {
    for (const argument of argv.slice(1)) acceptImportArgument(argument);

    if (desktopWindowFactory?.focusFirstWindow() === true) {
      return;
    }

    void createApplicationWindow({
      initialUrl: currentWindowUrl,
      stateKey: null,
    });
  });
  app.on("before-quit", handleBeforeQuit);
  ipcMain.handle(
    DESKTOP_NOTIFICATION_PRESENTATION_CHANNEL,
    (event, id: unknown) => {
      if (!isTrustedApplicationIpcSender(event, applicationIpcSenderOptions))
        return "skip";
      const parsed = z.string().min(1).max(200).optional().safeParse(id);

      if (!parsed.success) return "skip";

      return (
        desktopNotifications?.presentation(event.sender.id, parsed.data) ??
        "skip"
      );
    },
  );
  ipcMain.handle(
    DESKTOP_NOTIFICATION_DELIVER_CHANNEL,
    async (event, id: unknown, route: unknown) => {
      if (!isTrustedApplicationIpcSender(event, applicationIpcSenderOptions))
        return false;
      const parsed = z.string().min(1).max(200).safeParse(id);

      if (!parsed.success || (route !== undefined && route !== "background"))
        return false;

      return (
        desktopNotifications?.deliver(
          parsed.data,
          route === undefined ? event.sender.id : undefined,
        ) ?? false
      );
    },
  );
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
  app.on("activate", () => {
    if (desktopWindowFactory?.hasOpenWindows() === false) {
      void createApplicationWindow({
        initialUrl: currentWindowUrl,
        stateKey: null,
      });
    }
  });
  app.on("did-become-active", () => {
    desktopNotifications?.refresh();
    void desktopAutoUpdateService?.checkAfterActive();

    if (systemConfigServerUrl !== null) {
      refreshSystemConfigForServer(systemConfigServerUrl);
    }

    connectSessionRenewal?.renewIfDue();
  });
  app.on("browser-window-created", (_event, browserWindow) => {
    if (desktopBrowserViewManager === null) {
      return;
    }

    registerDesktopBrowserWindowLifecycle({
      browserWindow,
      manager: desktopBrowserViewManager,
    });
  });
  registerDesktopShutdownSignalHandlers({
    exitProcess(code) {
      process.exitCode = code;
    },
    processEvents: process,
    quitApplication() {
      app.quit();
    },
    async stopOwnedRuntime() {
      quitting = true;
      await stopOwnedRuntime();
    },
  });

  await app.whenReady();

  if (process.platform === "darwin") {
    currentSystemAccent = readSystemAccent();

    const publishWindowStates = () => {
      setImmediate(() => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (applicationWindowWebContentsIds.has(win.webContents.id))
            sendDesktopWindowStateChanged(win);
        }
      });
    };

    app.on("browser-window-focus", publishWindowStates);
    app.on("browser-window-blur", publishWindowStates);

    const refreshAccent = () => {
      currentSystemAccent = readSystemAccent();
      publishWindowStates();
    };

    const accentSubscription = systemPreferences.subscribeNotification(
      "AppleColorPreferencesChangedNotification",
      refreshAccent,
    );

    nativeTheme.on("updated", refreshAccent);
    app.once("will-quit", () => {
      systemPreferences.unsubscribeNotification(accentSubscription);
      nativeTheme.removeListener("updated", refreshAccent);
    });
  }

  watchDesktopPresence();

  const paths = createDesktopPathContext();

  const iconPath = resolveDesktopIconPath({
    packagedIconFileName: DESKTOP_RELEASE_INFO.iconFileName,
    paths,
  });

  const bridgePath = resolveDesktopBridgePath({ paths });

  const distPreloadPath = (fileName: string) =>
    join(paths.appPath, "dist", fileName);

  const resolvedLogViewerPreloadPath = distPreloadPath(
    "log-viewer-preload.cjs",
  );

  const preloadPath = distPreloadPath("preload.cjs");
  const browserPagePreloadPath = distPreloadPath("browser-page-preload.cjs");
  const findBarPreloadPath = distPreloadPath("find-bar-preload.cjs");
  const toastOverlayPreloadPath = distPreloadPath("toast-overlay-preload.cjs");

  const resolvedExistingServerDialogPreloadPath = distPreloadPath(
    "existing-server-dialog-preload.cjs",
  );

  const resolvedServerUrlDialogPreloadPath = distPreloadPath(
    "server-url-dialog-preload.cjs",
  );

  const resolvedMacosGuidancePreloadPath = distPreloadPath(
    "macos-permission-guidance-preload.cjs",
  );

  const serverUrl = resolveDesktopServerUrl({ env: process.env });
  builtinServerUrl = serverUrl;
  desktopBridgePath = bridgePath;
  const desktopVersion = getDesktopVersion(process.env.OMNYO_DESKTOP_VERSION);
  const desktopPlatform = resolveDesktopPlatform(process.platform);
  const userDataPath = app.getPath("userData");
  desktopUserDataPath = userDataPath;

  for (const [label, path] of [
    ["omnyo-app bridge", bridgePath],
    [
      "existing server dialog preload script",
      resolvedExistingServerDialogPreloadPath,
    ],
    ["log viewer preload script", resolvedLogViewerPreloadPath],
    [
      "macOS permission guidance preload script",
      resolvedMacosGuidancePreloadPath,
    ],
    ["preload script", preloadPath],
    ["browser page preload script", browserPagePreloadPath],
    ["find bar preload script", findBarPreloadPath],
    ["toast overlay preload script", toastOverlayPreloadPath],
    ["server URL dialog preload script", resolvedServerUrlDialogPreloadPath],
    ["app icon", iconPath],
  ] as const) {
    assertPathExists({ label, path });
  }

  macosPermissionGuidance = createMacosPermissionGuidanceController({
    preloadPath: resolvedMacosGuidancePreloadPath,
    iconPath,
    onFullDiskAccessGranted: () => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (
          !win.isDestroyed() &&
          applicationWindowWebContentsIds.has(win.webContents.id)
        ) {
          win.webContents.send(OMNYO_DESKTOP_BROWSER_MACOS_FDA_GRANTED_CHANNEL);
        }
      }
    },
    logWarning: (message) => desktopLogger.warn(message),
  });

  if (
    process.platform === "darwin" &&
    app.dock !== undefined &&
    !paths.isPackaged
  ) {
    app.dock.setIcon(iconPath);
  }

  if (process.platform === "darwin" && app.dock !== undefined) {
    const dock = app.dock;
    registerDesktopAttentionIpc({
      applicationWindowWebContentsIds,
      getAllowedAppOrigin: getAllowedApplicationOrigin,
      onChange: (active) => dock.setBadge(active ? "•" : ""),
    });
  }

  await reapStaleOwnedRuntime({
    signal: "SIGTERM",
    timeoutMs: 5_000,
    userDataPath,
  });

  serverTargetStore = createServerTargetStore({
    storagePath: join(userDataPath, SERVER_TARGET_FILE_NAME),
    defaultCustomServerUrl:
      DESKTOP_RELEASE_CHANNEL !== "public-beta"
        ? PRIVATE_GATEWAY_ORIGIN
        : undefined,
  });
  await serverTargetStore.load();

  const dataDir = resolveDataDirFromEnv({
    env: process.env,
    homeDir: homedir(),
  });

  builtinDataDir = dataDir;
  serverMoveNoticeStore = createServerMoveNoticeStore({
    storagePath: join(userDataPath, SERVER_MOVE_NOTICE_FILE_NAME),
  });
  machineServiceNoticeStore = createServerMoveNoticeStore({
    storagePath: join(userDataPath, MACHINE_SERVICE_NOTICE_FILE_NAME),
  });
  connectCredentialCache = createConnectCredentialCache({
    encryption: safeStorage,
    userDataPath,
  });
  cachedConnectCredential = await connectCredentialCache.read();
  connectServerSync = createConnectServerSync({
    getCredential: () => cachedConnectCredential,
    getLocalServerUrl: () =>
      localServerMove === null ? (currentRuntime?.serverUrl ?? null) : null,
    onUnauthorized() {
      void clearCachedConnectCredential();
    },
    onSkipped(reason) {
      connectServerSyncSkipReason = reason;
      refreshApplicationMenu();
    },
    onServers(servers) {
      connectAccountServers = servers;
      connectServerSyncSkipReason = null;
      const selected = serverTargetStore?.getConnectServer() ?? null;

      const synced = servers.find(
        (server) => server.handle === selected?.handle,
      );

      if (synced !== undefined) {
        void serverTargetStore?.refreshConnectServer({
          handle: synced.handle,
          name: synced.name,
          url: synced.url,
        });
      }

      refreshApplicationMenu();
    },
    log: (message) => {
      desktopLogger.info(`[desktop] ${message}`);
    },
  });
  connectServerSync.start();
  connectSessionRenewal = createConnectSessionRenewal({
    async authenticate(remoteServerUrl, isCurrent) {
      const target = serverTargetStore?.getTarget();

      if (target?.kind !== "connect" || target.server.url !== remoteServerUrl) {
        return { detail: "the app no longer targets this server", ok: false };
      }

      const result = await authenticateConnectTarget(
        remoteServerUrl,
        target.server.handle,
        isCurrent,
      );

      return result.ok
        ? result
        : { detail: `${result.code}: ${result.detail}`, ok: false };
    },
    log: (message) => {
      desktopLogger.warn(`[desktop] ${message}`);
    },
  });

  let privateFeed: DesktopAutoUpdateFeedConfig | null = null;

  const expectedAppId = createDesktopReleaseConfig(
    DESKTOP_RELEASE_CHANNEL,
    resolveDesktopBuildPlatform(process.platform),
  ).appId;

  const updaterCurrentVersion = app.isPackaged
    ? app.getVersion()
    : desktopVersion;

  const inspectInstalledArtifact = async (): Promise<PrivateUpdateArtifact> => {
    try {
      const installed =
        desktopPlatform === "windows"
          ? await inspectInstalledPrivateWindowsUpdate(
              dirname(process.execPath),
            )
          : desktopPlatform === "linux"
            ? await inspectInstalledPrivateLinuxUpdate(
                dirname(process.execPath),
              )
            : await inspectInstalledPrivateUpdate(
                resolve(process.execPath, "../../.."),
              );

      if (
        installed.appId !== expectedAppId ||
        installed.runtimeVersion !== updaterCurrentVersion ||
        installed.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION
      )
        throw new Error(
          "Private installed update bootstrap identity is invalid",
        );

      return installed;
    } catch (error) {
      desktopLogger.error(
        `Private installed update identity check failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
      throw error;
    }
  };

  if (
    DESKTOP_RELEASE_CHANNEL !== "public-beta" &&
    (desktopPlatform === "macos" || desktopPlatform === "windows")
  ) {
    try {
      privateFeed = await readPrivateUpdateConfig(
        userDataPath,
        desktopPlatform,
        DESKTOP_RELEASE_CHANNEL,
      );

      if (
        privateFeed !== null &&
        privateFeed.channel !== DESKTOP_RELEASE_CHANNEL
      )
        throw new Error("Private update configuration is invalid (channel)");
    } catch (error) {
      privateFeed = null;
      desktopLogger.error(
        `Private updates disabled: ${error instanceof Error ? error.message : "invalid configuration"}`,
      );
    }
  }

  if (
    DESKTOP_RELEASE_CHANNEL === "public-beta" &&
    (desktopPlatform === "macos" ||
      desktopPlatform === "windows" ||
      desktopPlatform === "linux")
  )
    privateFeed = publicBetaUpdateFeed(desktopPlatform, process.arch);

  const desktopUpdateSupport = resolveDesktopUpdateSupport({
    feedConfig: privateFeed,
    platform: desktopPlatform,
  });

  desktopAutoUpdateService = createDesktopAutoUpdateService({
    feedConfig: privateFeed,
    appId: expectedAppId,
    currentVersion: updaterCurrentVersion,
    enabled:
      desktopUpdateSupport.autoUpdate &&
      shouldEnableDesktopAutoUpdate({
        env: process.env,
        isPackaged: app.isPackaged,
        platform: desktopPlatform,
      }),
    forceDevUpdateConfig:
      !app.isPackaged && process.env.OMNYO_DESKTOP_AUTO_UPDATE === "1",
    inspectArtifact(candidate) {
      const inspect =
        desktopPlatform === "windows"
          ? inspectDownloadedPrivateWindowsUpdate
          : desktopPlatform === "linux"
            ? inspectDownloadedPrivateLinuxUpdate
            : inspectDownloadedPrivateUpdate;

      return inspect({
        ...candidate,
        currentVersion: updaterCurrentVersion,
        expectedAppId,
        expectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      });
    },
    isInstalling: () => privateUpdateInstaller?.isInstalling() ?? false,
    logger: desktopLogger,
    platform: desktopPlatform,
    updater: createElectronAutoUpdaterAdapter(autoUpdater),
  });

  if (
    desktopPlatform === "macos" ||
    desktopPlatform === "windows" ||
    desktopPlatform === "linux"
  ) {
    let installCandidate: ReturnType<
      DesktopAutoUpdateService["getDownloadedCandidate"]
    > | null = null;

    let stagedNativeCandidate: ReturnType<
      DesktopAutoUpdateService["getDownloadedCandidate"]
    > | null = null;

    const assertInstallCandidate = () => {
      if (
        installCandidate === null ||
        desktopAutoUpdateService?.getDownloadedCandidate() !== installCandidate
      )
        throw new Error("Private update candidate changed before installation");
    };

    privateUpdateInstaller = createPrivateDesktopUpdateInstaller({
      journalPath: join(userDataPath, "private-update-handoff.json"),
      currentVersion: () => updaterCurrentVersion,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      runtime: desktopUpdateRuntime,
      async inspectArtifact() {
        if (desktopAutoUpdateService === null)
          throw new Error("Private update is unavailable");

        installCandidate = await desktopAutoUpdateService.getInstallCandidate();

        return installCandidate.artifact;
      },
      inspectInstalledArtifact,
      stageNativeUpdate: () =>
        new Promise<void>((resolveStage, rejectStage) => {
          assertInstallCandidate();

          if (
            desktopPlatform === "windows" ||
            desktopPlatform === "linux" ||
            stagedNativeCandidate === installCandidate
          ) {
            resolveStage();

            return;
          }

          const currentCandidate = installCandidate;

          const cleanup = () => {
            clearTimeout(timeout);
            nativeAutoUpdater.removeListener("update-downloaded", ready);
            nativeAutoUpdater.removeListener("error", failed);
          };

          const ready = () => {
            cleanup();
            stagedNativeCandidate = currentCandidate;
            resolveStage();
          };

          const failed = (error?: unknown) => {
            cleanup();

            const reason =
              error instanceof Error
                ? `${error.name}: ${error.message.slice(0, 200)}`
                : "Squirrel native update staging failed or timed out";

            desktopLogger.error(`Native Squirrel stage failed: ${reason}`);
            rejectStage(
              new Error(`Private native update acceptance failed (${reason})`),
            );
          };

          const timeout = setTimeout(failed, 180_000);
          nativeAutoUpdater.once("update-downloaded", ready);
          nativeAutoUpdater.once("error", failed);

          try {
            nativeAutoUpdater.checkForUpdates();
          } catch (error) {
            failed(error);
          }
        }),
      async finishQuit() {
        assertInstallCandidate();
        quitting = true;
        stoppingForQuit = true;
        await finishQuit();
      },
      quitAndInstall: () => {
        if (desktopPlatform === "linux") {
          app.releaseSingleInstanceLock();
          autoUpdater.quitAndInstall(false, true);

          return;
        }

        autoUpdater.quitAndInstall();
      },
    });
  }

  desktopAutoUpdateService.subscribe(() => {
    sendDesktopInfoChanged();
  });
  registerDesktopUpdateIpc();
  desktopFindViewManager = createDesktopFindViewManager({
    preloadPath: findBarPreloadPath,
    onBounds(hostId, bounds) {
      const host = electronWebContents.fromId(hostId);

      if (host && !host.isDestroyed())
        host.send(WINDOW_FIND_BOUNDS_CHANNEL, bounds);
    },
  });
  desktopToastOverlayManager = createDesktopToastOverlayManager({
    preloadPath: toastOverlayPreloadPath,
    onRaised: (hostId) => desktopFindViewManager?.raise(hostId),
  });
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
    (event, payload: unknown) => {
      const parsed = toastOverlaySyncRequestSchema.safeParse(payload);
      const browserWindow = resolveApplicationWindow(event.sender);

      if (!parsed.success || browserWindow === null) {
        return;
      }

      desktopToastOverlayManager?.sync(browserWindow, parsed.data);
    },
  );
  trustedApplicationIpc.on(
    WINDOW_FIND_OCCLUSION_CHANNEL,
    (event, occluded: unknown) => {
      if (
        typeof occluded === "boolean" &&
        resolveApplicationWindow(event.sender)
      ) {
        desktopFindViewManager?.setOccluded(event.sender.id, occluded);
      }
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_OPEN_WINDOW_FIND_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopWindowFindRequestSchema.safeParse(payload);
      const browserWindow = resolveApplicationWindow(event.sender);

      if (!parsed.success || browserWindow === null) {
        return;
      }

      desktopFindViewManager?.open(browserWindow, parsed.data);
    },
  );
  trustedApplicationIpc.on(OMNYO_DESKTOP_RELOAD_WINDOW_CHANNEL, (event) => {
    const browserWindow = resolveApplicationWindow(event.sender);

    if (browserWindow !== null) {
      reloadApplicationWindow(browserWindow, false);
    }
  });
  desktopBrowserViewManager = createDesktopBrowserViewManager({
    pagePreloadPath: browserPagePreloadPath,
    onViewAttached: (hostId) => {
      desktopToastOverlayManager?.raise(hostId);
      desktopFindViewManager?.raise(hostId);
    },
    openExternalUrl: openDesktopExternalUrl,
    openImportLink: ({ hostWebContentsId, url }) =>
      acceptImportLink(url, hostWebContentsId),
    dispatchAppCommand({ command, hostWebContentsId }) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId,
      );

      if (browserWindow === undefined) {
        return;
      }

      sendToApplicationRenderer(
        browserWindow,
        OMNYO_DESKTOP_APP_COMMAND_CHANNEL,
        command,
      );
    },
    focusHostWebContents(hostWebContentsId) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId,
      );

      if (browserWindow !== undefined) {
        browserWindow.webContents.focus();
      }
    },
    resolveAppCommand(input, hostWebContentsId) {
      return resolveDesktopBrowserAppCommand({
        input,
        platform: process.platform,
        keybindings: currentAppKeybindings,
        splitNavigationEnabled:
          splitNavigationEnabledWebContentsIds.has(hostWebContentsId),
        splitNavigationCommands:
          splitNavigationCommandsByWebContentsId.get(hostWebContentsId),
      });
    },
    shouldUseDarkColors: () => nativeTheme.shouldUseDarkColors,
  });
  registerDesktopWindowPaletteIpc(trustedApplicationIpc, [
    desktopFindViewManager,
    desktopToastOverlayManager,
    desktopBrowserViewManager,
  ]);
  registerDesktopBrowserIpc(
    desktopBrowserViewManager,
    applicationIpcSenderOptions,
  );

  const browserImportService = createBrowserImportService({
    shellPathReady,
    context: {
      platform: process.platform,
      home: homedir(),
      configHome: process.env.XDG_CONFIG_HOME,
      excludedDirectories: [app.getPath("userData")],
    },
    resolveIcon: (appPath) => readMacAppIcon(appPath),
    ...(process.platform === "darwin"
      ? {
          resolveDefaultBrowserApp: async () =>
            (await app.getApplicationInfoForProtocol("https://")).path,
        }
      : {}),
    log(message, details) {
      desktopLogger.info(
        `[desktop] ${message}${details ? ` ${JSON.stringify(details)}` : ""}`,
      );
    },
  });

  desktopBrowserBroker = createDesktopBrowserBroker({
    manager: desktopBrowserViewManager,
    product: `Chrome/${process.versions.chrome}`,
    browserImport: browserImportService,
    profileRenderer: ({ webContentsId, durationMs }) => {
      const webContents = electronWebContents.fromId(webContentsId);

      if (
        webContents === undefined ||
        webContents === null ||
        webContents.isDestroyed()
      )
        throw new Error("Desktop renderer is unavailable");

      return profileDesktopRenderer({ webContents, durationMs });
    },
  });
  ipcMain.handle(
    OMNYO_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
    async (event) => {
      if (!isTrustedApplicationIpcSender(event, applicationIpcSenderOptions))
        return null;

      return browserImportService.listImportSources();
    },
  );
  ipcMain.handle(
    OMNYO_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
    async (event, payload: unknown) => {
      const parsed =
        omnyoDesktopBrowserImportCookiesRequestSchema.safeParse(payload);

      if (
        !parsed.success ||
        !isTrustedApplicationIpcSender(event, applicationIpcSenderOptions)
      )
        return null;
      const manager = desktopBrowserViewManager;

      if (!manager) return null;

      return browserImportService.importCookies(
        {
          sourceId: parsed.data.sourceId,
          sourceProfileDirectory: parsed.data.sourceProfileDirectory,
        },
        manager.session(),
      );
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_OPEN_FULL_DISK_ACCESS_SETTINGS_CHANNEL,
    () => {
      macosPermissionGuidance?.openSettingsWithGuidance("fullDiskAccess");
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_OPEN_MACOS_PRIVACY_SETTINGS_CHANNEL,
    (_event, payload: unknown) => {
      const barePane = omnyoDesktopMacosPrivacyPaneSchema.safeParse(payload);

      if (barePane.success) {
        macosPermissionGuidance?.openSettingsWithGuidance(barePane.data);

        return;
      }

      const withOptions = omnyoDesktopOpenMacosPrivacySettingsOptionsSchema
        .extend({ pane: omnyoDesktopMacosPrivacyPaneSchema })
        .safeParse(payload);

      if (!withOptions.success) return;

      const { pane, ...options } = withOptions.data;
      macosPermissionGuidance?.openSettingsWithGuidance(pane, options);
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_BROWSER_CHECK_FULL_DISK_ACCESS_CHANNEL,
    () => probeFullDiskAccessInFreshProcess(),
  );

  const onboardingAccountController = createOnboardingAccountController({
    builtinDataDir,
    fetchImpl: (url, init) => net.fetch(url.toString(), init),
    getCookies: (filter) => session.defaultSession.cookies.get(filter),
    promptAccountSignIn: (accountBaseUrl) =>
      new Promise<boolean>((resolvePromise) => {
        openConnectSignIn(getFocusedApplicationWindow(), {
          accountUrl: accountBaseUrl,
          title: "Sign in to Omnyo",
          returnTo: null,
          onResult: resolvePromise,
        });
      }),
    authenticateConnectTarget: (serverUrl, handle) =>
      authenticateConnectTarget(serverUrl, handle, () => true, "account"),
    getServerTargetStore: () => serverTargetStore,
    applyServerTarget,
    stopOwnedRuntime,
    isLocalRuntimeRunning: () => currentRuntime !== null,
    waitForShellPath: () => shellPathReady,
  });

  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_ONBOARDING_ACCOUNT_DISCOVER_CHANNEL,
    () => onboardingAccountController.signInAndDiscoverServers(),
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_CONTROLLER_CHANNEL,
    (_event, payload: unknown) => {
      const parsed = omnyoDesktopConnectServerSchema.safeParse(payload);

      if (!parsed.success) {
        return { ok: false as const, error: "Invalid server selection." };
      }

      return onboardingAccountController.connectControllerOnly(parsed.data);
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_ONBOARDING_ACCOUNT_CONNECT_WORKER_CHANNEL,
    (_event, payload: unknown) => {
      const parsed = omnyoDesktopConnectServerSchema.safeParse(payload);

      if (!parsed.success) {
        return { ok: false as const, error: "Invalid server selection." };
      }

      return onboardingAccountController.connectAndLinkWorker(parsed.data);
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_ONBOARDING_ACCOUNT_SERVER_MODE_CHANNEL,
    () => onboardingAccountController.getServerMode(),
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_START_MACOS_APP_DRAG_CHANNEL,
    (event) => {
      macosPermissionGuidance?.startAppBundleDrag(event.sender);
    },
  );
  trustedApplicationIpc.handle(
    OMNYO_DESKTOP_BROWSER_VERIFY_MACOS_SPOTLIGHT_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopMacosSpotlightDragSchema.safeParse(payload);

      if (!parsed.success || !event.sender.isFocused()) return "unavailable";
      const home = homedir();

      const allowed = parsed.data.paths.every(
        (path) =>
          path.startsWith(home + "/") &&
          path === resolve(path) &&
          spotlightRecommendation("~" + path.slice(home.length), "omnyo") !==
            null,
      );

      return allowed
        ? verifySpotlightWithAdmin(parsed.data.paths)
        : "unavailable";
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_OPEN_MACOS_SPOTLIGHT_SETTINGS_CHANNEL,
    (_event, payload: unknown) => {
      if (payload === undefined) {
        macosPermissionGuidance?.openSpotlightSettings();

        return;
      }

      const parsed = omnyoDesktopMacosSpotlightDragSchema.safeParse(payload);

      if (parsed.success)
        macosPermissionGuidance?.openSpotlightSettings(parsed.data.paths);
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_START_MACOS_SPOTLIGHT_DRAG_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopMacosSpotlightDragSchema.safeParse(payload);

      if (!parsed.success) return;

      macosPermissionGuidance?.startSpotlightFoldersDrag(
        event.sender,
        parsed.data.paths,
      );
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_REVEAL_MACOS_APP_BUNDLE_CHANNEL,
    () => {
      macosPermissionGuidance?.revealAppBundle();
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_DISMISS_MACOS_PERMISSION_HELPER_CHANNEL,
    () => {
      macosPermissionGuidance?.dismiss();
    },
  );
  ipcMain.handle(OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL, (event) => {
    return isTrustedApplicationIpcSender(event, applicationIpcSenderOptions)
      ? (desktopBrowserBroker?.getTarget(event.sender.id) ?? null)
      : null;
  });
  ipcMain.handle(
    OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopBrowserTabRefSchema.safeParse(payload);

      return parsed.success &&
        isTrustedApplicationIpcSender(event, applicationIpcSenderOptions)
        ? (desktopBrowserBroker?.getControl(
            event.sender.id,
            parsed.data.tabId,
          ) ?? null)
        : null;
    },
  );
  trustedApplicationIpc.on(
    OMNYO_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopBrowserTabRefSchema.safeParse(payload);

      if (parsed.success)
        desktopBrowserBroker?.takeOver(event.sender.id, parsed.data.tabId);
    },
  );
  desktopBrowserBrokerClient = createDesktopBrowserBrokerClient({
    broker: desktopBrowserBroker,
    dataDir,
    homeDir: homedir(),
    getServerUrl: activeServerOrigin,
    fetchSelectedServer: (input, init) =>
      net.fetch(input, { ...init, credentials: "include" }),
    fetchBrokerServer: (input, init) =>
      net.fetch(input, { ...init, credentials: "omit" }),
    logInfo: (message) => desktopLogger.info(message),
    logWarning: (message) => desktopLogger.warn(message),
  });

  if (!watchingBrokerCookies) {
    session.defaultSession.cookies.on("changed", onSessionCookieChanged);
    watchingBrokerCookies = true;
  }

  if (desktopUpdateSupport.autoUpdate) {
    desktopAutoUpdateService.start();
  } else {
    desktopLogger.info(
      DESKTOP_RELEASE_CHANNEL === "public-beta"
        ? "Updates are unavailable in this build."
        : "Private updates are disabled until a valid feed is configured.",
    );
  }

  const browserWindowCreator: DesktopBrowserWindowCreator = {
    create(options) {
      return new BrowserWindow(options);
    },
  };

  logViewerPreloadPath = resolvedLogViewerPreloadPath;
  serverUrlDialogPreloadPath = resolvedServerUrlDialogPreloadPath;
  existingServerDialogPreloadPath = resolvedExistingServerDialogPreloadPath;
  desktopWindowFactory = createDesktopWindowFactory({
    browserWindowCreator,
    getAllowedAppOrigin: getAllowedApplicationOrigin,
    createWindowStateKey() {
      return `window-${randomUUID()}`;
    },
    shouldUseDarkColors() {
      return nativeTheme.shouldUseDarkColors;
    },
    displayWorkAreas: null,
    getServerTargetGeneration() {
      return serverTargetGeneration;
    },
    logWarning(message) {
      desktopLogger.warn(message);
    },
    icon: nativeImage.createFromPath(iconPath),
    isLinuxTransparent: hasLinuxWindowArgument({
      argument: LINUX_TRANSPARENT_WINDOW_ARGUMENT,
      argv: process.argv,
      platform: process.platform,
    }),
    isMac: process.platform === "darwin",
    isLinuxFrameless: hasLinuxWindowArgument({
      argument: LINUX_FRAMELESS_WINDOW_ARGUMENT,
      argv: process.argv,
      platform: process.platform,
    }),
    isQuitting() {
      return quitting;
    },
    openExternalUrl(openArgs) {
      void shell.openExternal(openArgs.url);
    },
    openImportLink: ({ url, webContentsId }) =>
      acceptImportLink(url, webContentsId),
    preloadPath,
    userDataPath,
  });
  installLogViewerIpcHandlers();

  refreshApplicationMenu();
  await loadLoadingView();

  const restoredWindows = await desktopWindowFactory.restoreSavedWindows({
    initialUrl: currentWindowUrl,
  });

  for (const browserWindow of restoredWindows) {
    registerApplicationWindow(browserWindow);
  }

  await serverMoveCoordinator.activateIfLocked();

  if (
    serverTargetStore.getTarget().kind === "builtin" &&
    localServerMove === null
  ) {
    serverMoveCoordinator.startWatcher();
    await initializeRuntime({ bridgePath, serverUrl, userDataPath });
  } else {
    await applyServerTarget();
    connectServerSync.syncNow().catch(() => {});
  }

  if (privateUpdateInstaller !== null) {
    try {
      await privateUpdateInstaller.recover();
    } catch (error) {
      desktopLogger.error(
        `Private update handoff recovery failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }
}

void runDesktopApp().catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);

  process.stderr.write(`${message}\n`);
  void loadStartupError({
    details: message,
    logs: "",
    actions: [],
    title: "Could not open Omnyo",
  });
});
