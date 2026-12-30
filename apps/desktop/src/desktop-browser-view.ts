import { randomUUID } from "node:crypto";
import { captureDesktopBrowserPage } from "./desktop-browser-capture.js";
import {
  registerDesktopContextMenu,
  type DesktopContextMenuPageNavigation,
} from "./desktop-context-menu.js";
import { resolveDesktopReloadShortcut } from "./desktop-reload-shortcut.js";
import {
  BrowserWindow,
  WebContentsView,
  session,
  type BrowserWindowConstructorOptions,
  type Session,
  type WebContents,
  type WebPreferences,
} from "electron";
import {
  OMNYO_DESKTOP_BROWSER_MAX_TITLE_LENGTH,
  OMNYO_DESKTOP_BROWSER_MAX_URL_LENGTH,
  omnyoDesktopBrowserEvaluateResultSchema,
  omnyoDesktopBrowserPageMessageSchema,
  clampOmnyoDesktopBrowserViewBounds,
  type OmnyoDesktopBrowserEvaluateRequest,
  type OmnyoDesktopBrowserEvaluateResult,
  type OmnyoDesktopBrowserPageMessage,
  type OmnyoDesktopBrowserAttachRequest,
  type OmnyoDesktopBrowserFindInPageRequest,
  type OmnyoDesktopBrowserFindResult,
  type OmnyoDesktopBrowserNavigateRequest,
  type OmnyoDesktopBrowserOpenTabRequest,
  type OmnyoDesktopBrowserScopedOpenTabRequest,
  type OmnyoDesktopBrowserSetBoundsRequest,
  type OmnyoDesktopBrowserSetVisibleRequest,
  type OmnyoDesktopBrowserSnapshot,
  type OmnyoDesktopBrowserState,
  type OmnyoDesktopBrowserControlState,
  type OmnyoDesktopBrowserRevealRequest,
  type OmnyoDesktopBrowserTabRef,
  type OmnyoDesktopBrowserStopFindInPageRequest,
  type OmnyoDesktopBrowserViewportBounds,
  type OmnyoDesktopBrowserViewBounds,
  type OmnyoDesktopWindowPalette,
} from "@omnyo/desktop-contract";
import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  type AppCommandId,
  type AppShortcutInput,
} from "@omnyo/domain";
import {
  OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_PAGE_BRIDGE_KEY,
  OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_PAGE_WORLD_ID,
  OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
} from "./desktop-browser-ipc.js";
import { DESKTOP_STARTUP_BACKGROUND } from "./desktop-document-theme.js";
import {
  evaluatePopupRate,
  isAllowedBrowserUrl,
} from "./desktop-browser-policy.js";

const POPUP_RATE_WINDOW_MS = 10_000;

const POPUP_RATE_MAX_IN_WINDOW = 3;

const POPUP_MAX_OPEN_PER_TAB = 3;

const POPUP_MAX_OPEN_GLOBAL = 8;

const POPUP_DEFAULT_WIDTH = 520;

const POPUP_DEFAULT_HEIGHT = 700;

const POPUP_MIN_WIDTH = 320;

const POPUP_MIN_HEIGHT = 240;

const POPUP_MAX_WIDTH = 960;

const POPUP_MAX_HEIGHT = 900;

const RENDERER_RECOVERY_DELAY_MS = 250;

const RENDERER_RECOVERY_MAX_ATTEMPTS = 2;

export const MAX_HIDDEN_LIVE_BROWSER_VIEWS = 1;

export const MAX_HIDDEN_LIVE_AGENT_VIEWS = 2;

export const LEASE_WATCHDOG_TTL_MS = 10 * 60_000;

export const HIDDEN_VIEW_SUSPEND_DELAY_MS = 60_000;

export const AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS = 60_000;

export const LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS = 5 * 60_000;

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function clampPopupDimension(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, Math.round(value)));
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

function isAllowedPopupNavigationUrl(url: string): boolean {
  if (url === "about:blank") {
    return true;
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  return (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))
  );
}

function popupWindowTitle(url: string | null): string {
  if (url === null || url === "about:blank" || url.length === 0) {
    return "Omnyo browser popup";
  }

  try {
    return `Omnyo browser — ${new URL(url).origin}`;
  } catch {
    return "Omnyo browser popup";
  }
}

type PopupCreateWindowOptions = BrowserWindowConstructorOptions & {
  webContents?: WebContents;
};

function guardMainFrameNavigation(
  webContents: WebContents,
  isAllowedUrl: (url: string) => boolean,
  onBlockedMainFrameNavigation?: (url: string) => void,
): void {
  webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame && !isAllowedUrl(event.url)) {
      event.preventDefault();
      onBlockedMainFrameNavigation?.(event.url);
    }
  });
  webContents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isAllowedUrl(url)) {
      event.preventDefault();
    }
  });
}

const BROWSER_PARTITION = "persist:omnyo-browser";

const ERR_ABORTED = -3;

export interface DesktopBrowserNativeTab extends OmnyoDesktopBrowserState {
  threadId: string;
  generation: string;
  presentation: "hidden" | "reveal";
}

interface NativeTabScope {
  hostWebContentsId: number;
  threadId: string | null;
}

interface NativeTabRef extends NativeTabScope {
  threadId: string;
  tabId: string;
  generation: string;
}

export interface OpenedChildTab extends NativeTabRef {
  openerTabId: string;
}

interface BrowserViewResizeAnchor {
  bounds: OmnyoDesktopBrowserViewBounds;
  contentBounds: OmnyoDesktopBrowserViewportBounds;
  insets: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
}

interface BrowserViewEntry {
  webContents: WebContents;
  view: WebContentsView;
  hostWindow: DesktopBrowserHostWindow;
  threadId: string;
  generation: string;
  lastErrorText: string | null;
  desiredBounds: OmnyoDesktopBrowserViewBounds;
  lastAppliedBounds: OmnyoDesktopBrowserViewBounds | null;
  lastBackgroundColor: string;
  resizeAnchor: BrowserViewResizeAnchor | null;
  popupTimestamps: number[];
  popupWindows: Set<BrowserWindow>;
  rendererRecoveryAttempts: number;
  rendererRecoveryState: "healthy" | "pending" | "blocked";
  rendererRecoveryTimer: ReturnType<typeof setTimeout> | null;
  suppressNextFocusNotification: boolean;
  visible: boolean;
  lastHiddenAtMs: number | null;
  lastActivityAtMs: number;
  activeFindRequestId: number | null;
  agentOwned: boolean;
}

interface SuspendedBrowserEntry {
  hostWindow: DesktopBrowserHostWindow;
  tabId: string;
  threadId: string;
  generation: string;
  url: string;
  title: string | null;
  lastErrorText: string | null;
  desiredBounds: OmnyoDesktopBrowserViewBounds;
  agentOwned: boolean;
}

export type DesktopBrowserHostWebContentsPayload =
  | OmnyoDesktopBrowserControlState
  | OmnyoDesktopBrowserRevealRequest
  | OmnyoDesktopBrowserState
  | OmnyoDesktopBrowserOpenTabRequest
  | OmnyoDesktopBrowserScopedOpenTabRequest
  | OmnyoDesktopBrowserSnapshot
  | OmnyoDesktopBrowserTabRef
  | OmnyoDesktopBrowserFindResult
  | OmnyoDesktopBrowserPageMessage;

export interface DesktopBrowserHostContentBounds {
  height: number;
  width: number;
}

export interface DesktopBrowserHostContentView {
  addChildView(view: WebContentsView): void;
  removeChildView(view: WebContentsView): void;
}

export interface DesktopBrowserHostWebContents {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: DesktopBrowserHostWebContentsPayload): void;
}

export interface DesktopBrowserHostWindow {
  contentView: DesktopBrowserHostContentView;
  getContentBounds(): DesktopBrowserHostContentBounds;
  isDestroyed(): boolean;
  isFocused(): boolean;
  once(event: "focus", listener: () => void): unknown;
  webContents: DesktopBrowserHostWebContents;
}

interface DispatchDesktopBrowserAppCommandArgs {
  command: AppCommandId;
  hostWebContentsId: number;
}

export interface CreateDesktopBrowserViewManagerArgs {
  onViewAttached?: (hostWebContentsId: number) => void;
  dispatchAppCommand: (args: DispatchDesktopBrowserAppCommandArgs) => void;
  focusHostWebContents: (hostWebContentsId: number) => void;
  openExternalUrl?: (url: string) => void;
  openImportLink?: (args: {
    hostWebContentsId: number;
    url: string;
  }) => boolean;
  pagePreloadPath: string | null;
  partition?: string;
  resolveAppCommand: (
    input: AppShortcutInput,
    hostWebContentsId: number,
  ) => AppCommandId | null;
  shouldUseDarkColors?: () => boolean;
}

interface HostScopedRequestArgs<TRequest> {
  hostWindow: DesktopBrowserHostWindow;
  request: TRequest;
}

interface HostScopedTabArgs {
  hostWindow: DesktopBrowserHostWindow;
  tabId: string;
}

interface CreateEntryArgs {
  view?: WebContentsView;
  desiredBounds: OmnyoDesktopBrowserViewBounds;
  generation?: string;
  hostWindow: DesktopBrowserHostWindow;
  tabId: string;
  threadId: string;
}

interface HostWindowViewportBoundsArgs {
  hostWindow: DesktopBrowserHostWindow;
}

interface SetEntryDesiredBoundsArgs {
  bounds: OmnyoDesktopBrowserViewBounds;
  entry: BrowserViewEntry;
  hostWindow: DesktopBrowserHostWindow;
}

export interface DesktopBrowserViewManager {
  createTab(args: {
    hostWindow: DesktopBrowserHostWindow;
    tabId: string;
    threadId: string;
    url: string;
    viewport: OmnyoDesktopBrowserViewportBounds;
  }): DesktopBrowserNativeTab;
  listTabs(args: NativeTabScope): DesktopBrowserNativeTab[];
  closeTab(args: NativeTabRef): void;
  captureTab(
    args: NativeTabRef & {
      maxWidth: number;
      maxHeight: number;
      quality: number;
    },
  ): Promise<{ data: Buffer; width: number; height: number }>;
  getAutomationTabs(args: {
    hostWebContentsId: number;
    threadId: string;
  }): Array<{ tabId: string; webContents: WebContents }>;
  subscribeAutomationTabs(
    listener: (opened?: OpenedChildTab) => void,
  ): () => void;
  setAutomationControlled(webContents: WebContents, controlled: boolean): void;
  recordAutomationActivity?(webContents: WebContents): void;
  setTabLeased(ref: NativeTabRef, leased: boolean): void;
  session(): Session;
  attach(args: HostScopedRequestArgs<OmnyoDesktopBrowserAttachRequest>): void;
  detach(args: HostScopedTabArgs): void;
  focus(args: HostScopedTabArgs): void;
  setHostFocus(args: {
    hostWindow: DesktopBrowserHostWindow;
    tabId: string | null;
  }): void;
  reloadHostFocusedTab(hostWindow: DesktopBrowserHostWindow): boolean;
  navigate(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserNavigateRequest>,
  ): void;
  goBack(args: HostScopedTabArgs): void;
  goForward(args: HostScopedTabArgs): void;
  reload(args: HostScopedTabArgs): void;
  stop(args: HostScopedTabArgs): void;
  setBounds(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserSetBoundsRequest>,
  ): void;
  setVisible(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserSetVisibleRequest>,
  ): void;
  setVisibleWithoutFocus(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserSetVisibleRequest>,
  ): void;
  setWindowPalette(hostId: number, palette: OmnyoDesktopWindowPalette): void;
  findInPage(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserFindInPageRequest>,
  ): void;
  stopFindInPage(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserStopFindInPageRequest>,
  ): void;
  evaluate(
    args: HostScopedRequestArgs<OmnyoDesktopBrowserEvaluateRequest>,
  ): Promise<OmnyoDesktopBrowserEvaluateResult>;
  beginWindowResize(hostWindow: DesktopBrowserHostWindow): void;
  endWindowResize(hostWindow: DesktopBrowserHostWindow): void;
  prepareWindowReload(hostWindow: DesktopBrowserHostWindow): void;
  releaseWindow(hostWebContentsId: number): void;
  destroyAll(): void;
}

function browserViewKey(
  hostWindow: DesktopBrowserHostWindow,
  tabId: string,
): string {
  return `${hostWindow.webContents.id}:${tabId}`;
}

const OMNYO_DESKTOP_BROWSER_MAX_PAGE_MESSAGE_LENGTH = 1_000_000;

const guestPageMessageSchema = omnyoDesktopBrowserPageMessageSchema.omit({
  tabId: true,
});

function pageScriptString(value: string): string {
  const codeUnits = value
    .split("")
    .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"));

  return '"' + codeUnits.join("") + '"';
}

export function browserPageEvaluationSource(
  request: OmnyoDesktopBrowserEvaluateRequest,
): string {
  const bridge =
    request.world === "isolated"
      ? `{ postMessage: (data) => globalThis[${pageScriptString(OMNYO_DESKTOP_BROWSER_PAGE_BRIDGE_KEY)}].postMessage(${pageScriptString(request.channel)}, data) }`
      : "null";

  return [
    "(async (omnyo) => {",
    "  try {",
    `    const json = JSON.stringify(await (${request.expression}\n));`,
    "    return { ok: true, value: json === undefined ? null : JSON.parse(json) };",
    "  } catch (error) {",
    "    return { ok: false, error: error instanceof Error ? String(error.stack || error.message) : String(error) };",
    "  }",
    `})(${bridge})`,
  ].join("\n");
}

function send(
  hostWindow: DesktopBrowserHostWindow,
  channel: string,
  payload: DesktopBrowserHostWebContentsPayload,
): void {
  if (hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) {
    return;
  }

  hostWindow.webContents.send(channel, payload);
}

function hostWindowViewportBounds(
  args: HostWindowViewportBoundsArgs,
): OmnyoDesktopBrowserViewportBounds {
  const contentBounds = args.hostWindow.getContentBounds();

  return {
    width: contentBounds.width,
    height: contentBounds.height,
  };
}

function browserViewBoundsEqual(
  a: OmnyoDesktopBrowserViewBounds,
  b: OmnyoDesktopBrowserViewBounds,
): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

function createResizeAnchor(
  clampedBounds: OmnyoDesktopBrowserViewBounds,
  contentBounds: OmnyoDesktopBrowserViewportBounds,
): BrowserViewResizeAnchor {
  return {
    bounds: clampedBounds,
    contentBounds,
    insets: {
      left: clampedBounds.x,
      top: clampedBounds.y,
      right: Math.max(
        0,
        contentBounds.width - (clampedBounds.x + clampedBounds.width),
      ),
      bottom: Math.max(
        0,
        contentBounds.height - (clampedBounds.y + clampedBounds.height),
      ),
    },
  };
}

function predictAnchoredBounds(
  entry: BrowserViewEntry,
  viewport: OmnyoDesktopBrowserViewportBounds,
): OmnyoDesktopBrowserViewBounds {
  const anchor = entry.resizeAnchor;

  if (
    anchor === null ||
    anchor.bounds.width <= 0 ||
    anchor.bounds.height <= 0
  ) {
    return clampOmnyoDesktopBrowserViewBounds({
      bounds: entry.desiredBounds,
      viewport,
    });
  }

  return clampOmnyoDesktopBrowserViewBounds({
    bounds: {
      x: anchor.insets.left,
      y: anchor.insets.top,
      width: Math.max(
        0,
        viewport.width - anchor.insets.left - anchor.insets.right,
      ),
      height: Math.max(
        0,
        viewport.height - anchor.insets.top - anchor.insets.bottom,
      ),
    },
    viewport,
  });
}

function applyClampedBounds(
  entry: BrowserViewEntry,
  bounds: OmnyoDesktopBrowserViewBounds,
): void {
  if (
    entry.lastAppliedBounds !== null &&
    browserViewBoundsEqual(entry.lastAppliedBounds, bounds)
  ) {
    return;
  }

  entry.lastAppliedBounds = bounds;
  entry.view.setBounds(bounds);
}

function applyEntryDesiredBounds(
  entry: BrowserViewEntry,
  hostWindow: DesktopBrowserHostWindow,
): void {
  const viewport = hostWindowViewportBounds({ hostWindow });

  const clamped = clampOmnyoDesktopBrowserViewBounds({
    bounds: entry.desiredBounds,
    viewport,
  });

  entry.resizeAnchor = createResizeAnchor(clamped, viewport);
  applyClampedBounds(entry, clamped);
}

function applyEntryAnchoredBounds(
  entry: BrowserViewEntry,
  hostWindow: DesktopBrowserHostWindow,
): void {
  const viewport = hostWindowViewportBounds({ hostWindow });
  applyClampedBounds(entry, predictAnchoredBounds(entry, viewport));
}

function toOpaqueHexColor(color: string | undefined): string | null {
  if (color === undefined || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) {
    return null;
  }

  return color.slice(0, 7).toLowerCase();
}

function setEntryDesiredBounds(args: SetEntryDesiredBoundsArgs): void {
  args.entry.desiredBounds = args.bounds;
  applyEntryDesiredBounds(args.entry, args.hostWindow);
}

function buildBrowserState(
  tabId: string,
  entry: BrowserViewEntry,
): OmnyoDesktopBrowserState {
  const webContents = entry.webContents;
  const url = webContents.getURL();
  const rawTitle = webContents.getTitle();
  const title = rawTitle.length > 0 && rawTitle !== url ? rawTitle : null;

  return {
    tabId,
    url: truncate(url, OMNYO_DESKTOP_BROWSER_MAX_URL_LENGTH),
    title:
      title === null
        ? null
        : truncate(title, OMNYO_DESKTOP_BROWSER_MAX_TITLE_LENGTH),
    isLoading: webContents.isLoadingMainFrame(),
    canGoBack: webContents.navigationHistory.canGoBack(),
    canGoForward: webContents.navigationHistory.canGoForward(),
    errorText:
      entry.lastErrorText === null
        ? null
        : truncate(entry.lastErrorText, OMNYO_DESKTOP_BROWSER_MAX_TITLE_LENGTH),
  };
}

function isAllowedBrowserPermission(permission: string): boolean {
  return permission === "clipboard-sanitized-write";
}

export function createDesktopBrowserViewManager(
  args: CreateDesktopBrowserViewManagerArgs,
): DesktopBrowserViewManager {
  const { onViewAttached } = args;
  const partition = args.partition ?? BROWSER_PARTITION;
  const pagePreloadPath = args.pagePreloadPath;
  const entries = new Map<string, BrowserViewEntry>();
  const entriesByWebContents = new WeakMap<WebContents, BrowserViewEntry>();
  const suspendedEntries = new Map<string, SuspendedBrowserEntry>();
  const automationTabListeners = new Set<(opened?: OpenedChildTab) => void>();
  const popupWindows = new Set<BrowserWindow>();
  const palettes = new Map<number, OmnyoDesktopWindowPalette>();
  const hostFocusedTabIds = new Map<number, string>();
  let hardenedSession: Session | null = null;
  const automationControlled = new WeakSet<WebContents>();
  const leasedPages = new WeakSet<WebContents>();
  const leasedPageTimestamps = new WeakMap<WebContents, number>();
  const pendingHostFocusReturns = new WeakSet<DesktopBrowserHostWindow>();

  function resolveBackgroundColor(hostWebContentsId: number): string {
    const paletteColor = toOpaqueHexColor(
      palettes.get(hostWebContentsId)?.colors.background,
    );

    if (paletteColor !== null) {
      return paletteColor;
    }

    return (args.shouldUseDarkColors?.() ?? true)
      ? DESKTOP_STARTUP_BACKGROUND.dark
      : DESKTOP_STARTUP_BACKGROUND.light;
  }

  function notifyAutomationTabs(opened?: OpenedChildTab): void {
    for (const listener of automationTabListeners) {
      listener(opened);
    }
  }

  function pauseHiddenMedia(entry: BrowserViewEntry): void {
    if (
      entry.visible ||
      entry.webContents.isDestroyed() ||
      entry.rendererRecoveryState !== "healthy"
    ) {
      return;
    }

    for (const frame of entry.webContents.mainFrame.framesInSubtree) {
      if (frame.detached) continue;
      frame
        .executeJavaScript(
          `(() => {
            const roots = [document];
            for (const root of roots) {
              root.querySelectorAll("video, audio").forEach((media) => media.pause());
              for (const element of root.querySelectorAll("*")) {
                if (element.shadowRoot) roots.push(element.shadowRoot);
              }
            }
          })()`,
        )
        .catch(() => {});
    }
  }

  function applyEntryVisibility(entry: BrowserViewEntry): void {
    if (entry.webContents.isDestroyed()) {
      return;
    }

    entry.webContents.setAudioMuted(!entry.visible);
    pauseHiddenMedia(entry);
    entry.view.setVisible(
      entry.visible && entry.rendererRecoveryState === "healthy",
    );
  }

  function clearEntryRendererRecoveryTimer(entry: BrowserViewEntry): void {
    if (entry.rendererRecoveryTimer !== null) {
      clearTimeout(entry.rendererRecoveryTimer);
      entry.rendererRecoveryTimer = null;
    }
  }

  function resetEntryRendererRecovery(entry: BrowserViewEntry): void {
    clearEntryRendererRecoveryTimer(entry);
    entry.rendererRecoveryAttempts = 0;
    entry.rendererRecoveryState = "healthy";
  }

  function scheduleEntryRendererRecovery(
    entry: BrowserViewEntry,
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
  ): void {
    if (
      entry.rendererRecoveryState !== "pending" ||
      !entry.visible ||
      entry.rendererRecoveryTimer !== null
    ) {
      return;
    }

    if (entry.rendererRecoveryAttempts >= RENDERER_RECOVERY_MAX_ATTEMPTS) {
      entry.rendererRecoveryState = "blocked";
      entry.lastErrorText = "The page renderer stopped repeatedly";
      pushState(hostWindow, tabId);

      return;
    }

    entry.rendererRecoveryTimer = setTimeout(() => {
      entry.rendererRecoveryTimer = null;
      const webContents = entry.webContents;

      if (
        webContents.isDestroyed() ||
        entry.rendererRecoveryState !== "pending" ||
        !entry.visible
      ) {
        return;
      }

      entry.rendererRecoveryAttempts += 1;
      entry.rendererRecoveryState = "healthy";
      entry.lastErrorText = null;
      webContents.reload();
      applyEntryVisibility(entry);
    }, RENDERER_RECOVERY_DELAY_MS);
  }

  function ensureHardenedSession(): Session {
    if (hardenedSession !== null) {
      return hardenedSession;
    }

    const browserSession = session.fromPartition(partition);
    browserSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(isAllowedBrowserPermission(permission));
    });
    browserSession.setPermissionCheckHandler((_wc, permission) =>
      isAllowedBrowserPermission(permission),
    );
    hardenedSession = browserSession;

    return browserSession;
  }

  function pushState(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
  ): void {
    const entry = entries.get(browserViewKey(hostWindow, tabId));

    if (!entry || entry.webContents.isDestroyed()) {
      return;
    }

    send(
      hostWindow,
      OMNYO_DESKTOP_BROWSER_STATE_CHANNEL,
      buildBrowserState(tabId, entry),
    );
  }

  function hardenedWebPreferences(): WebPreferences {
    return {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    };
  }

  function pageNavigation(
    webContents: WebContents,
    tab?: { entry: BrowserViewEntry; hostWindow: DesktopBrowserHostWindow },
  ): DesktopContextMenuPageNavigation {
    function navigate(direction: "back" | "forward"): void {
      if (webContents.isDestroyed()) return;
      const history = webContents.navigationHistory;
      const back = direction === "back";

      if (!(back ? history.canGoBack() : history.canGoForward())) return;

      if (tab) {
        resetEntryRendererRecovery(tab.entry);
        applyEntryVisibility(tab.entry);
      }

      if (back) history.goBack();
      else history.goForward();
    }

    return {
      canGoBack: () => webContents.navigationHistory.canGoBack(),
      canGoForward: () => webContents.navigationHistory.canGoForward(),
      goBack: () => navigate("back"),
      goForward: () => navigate("forward"),
      reload: () => {
        if (webContents.isDestroyed()) return;

        if (tab) hardReloadEntry(tab.entry);
        else webContents.reload();
      },
    };
  }

  function createPopupWindow(
    options: PopupCreateWindowOptions,
    url: string,
    entry: BrowserViewEntry,
  ): WebContents {
    const popupOptions: PopupCreateWindowOptions = {
      center: true,
      frame: true,
      height: clampPopupDimension(
        options.height,
        POPUP_DEFAULT_HEIGHT,
        POPUP_MIN_HEIGHT,
        POPUP_MAX_HEIGHT,
      ),
      show: true,
      transparent: false,
      webContents: options.webContents,
      webPreferences: hardenedWebPreferences(),
      width: clampPopupDimension(
        options.width,
        POPUP_DEFAULT_WIDTH,
        POPUP_MIN_WIDTH,
        POPUP_MAX_WIDTH,
      ),
    };

    const popupWindow = new BrowserWindow(popupOptions);
    popupWindows.add(popupWindow);
    entry.popupWindows.add(popupWindow);
    popupWindow.once("closed", () => {
      popupWindows.delete(popupWindow);
      entry.popupWindows.delete(popupWindow);
    });
    const popupContents = popupWindow.webContents;

    const updatePopupTitle = (currentUrl: string | null): void => {
      if (!popupWindow.isDestroyed()) {
        popupWindow.setTitle(popupWindowTitle(currentUrl));
      }
    };

    updatePopupTitle(popupContents.getURL());
    guardMainFrameNavigation(popupContents, isAllowedPopupNavigationUrl);
    popupContents.on("did-navigate", (_event, currentUrl) => {
      updatePopupTitle(currentUrl);
    });
    popupContents.on("page-title-updated", (event) => {
      event.preventDefault();
      updatePopupTitle(popupContents.getURL());
    });
    popupContents.setWindowOpenHandler(() => ({ action: "deny" }));
    registerDesktopContextMenu({
      window: popupWindow,
      webContents: popupContents,
      mode: "browser",
      openExternalUrl: args.openExternalUrl,
      pageNavigation: pageNavigation(popupContents),
    });

    if (options.webContents === undefined) {
      void popupWindow.loadURL(url);
    }

    return popupContents;
  }

  function wireWebContents(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
    entry: BrowserViewEntry,
  ): void {
    const webContents = entry.webContents;
    const key = browserViewKey(hostWindow, tabId);

    webContents.on("destroyed", () => {
      if (entries.get(key) === entry) {
        destroyEntry(hostWindow, key);
      }
    });

    const notify = () => {
      if (entries.get(key) === entry) notifyAutomationTabs();
    };

    webContents.on("did-navigate", notify);
    webContents.on("did-navigate-in-page", notify);
    webContents.on("page-title-updated", notify);

    if (pagePreloadPath !== null) {
      webContents.ipc.on(
        OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
        (_event, payload: unknown) => {
          const parsed = guestPageMessageSchema.safeParse(payload);

          if (
            !parsed.success ||
            JSON.stringify(parsed.data.data).length >
              OMNYO_DESKTOP_BROWSER_MAX_PAGE_MESSAGE_LENGTH
          ) {
            return;
          }

          send(hostWindow, OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL, {
            tabId,
            channel: parsed.data.channel,
            data: parsed.data.data,
          });
        },
      );
    }

    webContents.on("focus", () => {
      if (entry.suppressNextFocusNotification) {
        entry.suppressNextFocusNotification = false;

        return;
      }

      if (automationControlled.has(webContents) || !entry.visible) {
        setTimeout(() => returnFocusToHost(hostWindow), 0);

        return;
      }

      send(hostWindow, OMNYO_DESKTOP_BROWSER_FOCUSED_CHANNEL, { tabId });
    });

    webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat || input.isComposing) {
        return;
      }

      const command = args.resolveAppCommand(
        {
          altKey: input.alt,
          code: input.code,
          ctrlKey: input.control,
          key: input.key,
          metaKey: input.meta,
          shiftKey: input.shift,
        },
        hostWindow.webContents.id,
      );

      if (
        command === "browser.reload" ||
        (command === null && resolveDesktopReloadShortcut(input) !== null)
      ) {
        event.preventDefault();
        hardReloadEntry(entry);

        return;
      }

      if (command === null) return;
      event.preventDefault();

      if (
        command === "browser.focusLocation" ||
        command === "browser.find" ||
        command === "panel.previousTab" ||
        command === "panel.nextTab" ||
        PANE_DIRECTION_APP_COMMAND_IDS.some((id) => id === command) ||
        command === "pane.focus.previous" ||
        command === "pane.focus.next"
      ) {
        args.focusHostWebContents(hostWindow.webContents.id);
      }

      args.dispatchAppCommand({
        command,
        hostWebContentsId: hostWindow.webContents.id,
      });
    });

    function notifyOpenTab(url: string): void {
      send(hostWindow, OMNYO_DESKTOP_BROWSER_OPEN_TAB_CHANNEL, {
        url,
      });
      send(hostWindow, OMNYO_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL, {
        tabId,
        url,
      });
    }

    guardMainFrameNavigation(webContents, isAllowedBrowserUrl, (url) => {
      args.openImportLink?.({
        hostWebContentsId: hostWindow.webContents.id,
        url,
      });
    });

    webContents.setWindowOpenHandler((details) => {
      const opensPopup = details.disposition === "new-window";

      const allowedUrl = opensPopup
        ? isAllowedPopupNavigationUrl(details.url)
        : isAllowedBrowserUrl(details.url);

      const popupCapReached =
        opensPopup &&
        (entry.popupWindows.size >= POPUP_MAX_OPEN_PER_TAB ||
          popupWindows.size >= POPUP_MAX_OPEN_GLOBAL);

      if (!allowedUrl || popupCapReached) {
        if (!allowedUrl && !opensPopup) {
          args.openImportLink?.({
            hostWebContentsId: hostWindow.webContents.id,
            url: details.url,
          });
        }

        return { action: "deny" };
      }

      const decision = evaluatePopupRate({
        timestamps: entry.popupTimestamps,
        now: Date.now(),
        windowMs: POPUP_RATE_WINDOW_MS,
        maxInWindow: POPUP_RATE_MAX_IN_WINDOW,
      });

      entry.popupTimestamps = decision.timestamps;

      if (!decision.allowed) {
        return { action: "deny" };
      }

      if (opensPopup) {
        return {
          action: "allow",
          createWindow: (options) =>
            createPopupWindow(options, details.url, entry),
        };
      }

      if (
        details.disposition === "foreground-tab" &&
        (entry.agentOwned || leasedPages.has(webContents))
      ) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: { webPreferences: tabWebPreferences() },
          createWindow: (options: PopupCreateWindowOptions) => {
            const view = createTabView(options.webContents);

            view.setBackgroundColor(
              resolveBackgroundColor(hostWindow.webContents.id),
            );

            if (
              entries.get(key) !== entry ||
              hostWindow.isDestroyed() ||
              hostWindow.webContents.isDestroyed()
            ) {
              queueMicrotask(() => {
                if (!view.webContents.isDestroyed()) view.webContents.close();
              });

              return view.webContents;
            }

            const childId = `browser:${randomUUID()}:none`;

            const child = createEntry({
              hostWindow,
              threadId: entry.threadId,
              tabId: childId,
              desiredBounds: entry.desiredBounds,
              view,
            });

            child.agentOwned = entry.agentOwned;
            applyEntryDesiredBounds(child, hostWindow);
            applyEntryVisibility(child);

            if (!options.webContents) loadIfNeeded(child, details.url);
            notifyAutomationTabs({
              hostWebContentsId: hostWindow.webContents.id,
              threadId: entry.threadId,
              tabId: childId,
              generation: child.generation,
              openerTabId: tabId,
            });
            sweepHiddenViews(hostWindow);

            return child.webContents;
          },
        };
      }

      notifyOpenTab(details.url);

      return { action: "deny" };
    });

    registerDesktopContextMenu({
      window: hostWindow instanceof BrowserWindow ? hostWindow : undefined,
      webContents,
      mode: "browser",
      openExternalUrl: args.openExternalUrl,
      openLinkInNewTab: notifyOpenTab,
      pageNavigation: pageNavigation(webContents, { entry, hostWindow }),
      getViewOffset: () => entry.view.getBounds(),
    });

    webContents.on("found-in-page", (_event, result) => {
      if (result.requestId !== entry.activeFindRequestId) {
        return;
      }

      send(hostWindow, OMNYO_DESKTOP_BROWSER_FIND_RESULT_CHANNEL, {
        tabId,
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });

    webContents.on("render-process-gone", (_event, details) => {
      if (webContents.isDestroyed() || webContents.getURL().length === 0) {
        return;
      }

      clearEntryRendererRecoveryTimer(entry);
      entry.rendererRecoveryState = "blocked";

      if (
        details.reason === "launch-failed" ||
        details.reason === "integrity-failure"
      ) {
        entry.lastErrorText = "The page renderer could not start";
        applyEntryVisibility(entry);
        pushState(hostWindow, tabId);

        return;
      }

      entry.rendererRecoveryState = "pending";
      entry.lastErrorText = null;
      applyEntryVisibility(entry);
      scheduleEntryRendererRecovery(entry, hostWindow, tabId);
    });

    webContents.on("media-started-playing", () => pauseHiddenMedia(entry));

    const refresh = () => pushState(hostWindow, tabId);
    webContents.on("did-finish-load", () => {
      resetEntryRendererRecovery(entry);
      applyEntryVisibility(entry);
      refresh();
    });
    webContents.on("did-start-loading", refresh);
    webContents.on("did-stop-loading", refresh);
    webContents.on("did-navigate", () => {
      entry.lastErrorText = null;
      refresh();
    });
    webContents.on("did-navigate-in-page", () => {
      refresh();
    });
    webContents.on("did-start-navigation", () => {
      entry.lastErrorText = null;
      refresh();
    });
    webContents.on("page-title-updated", refresh);
    webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === ERR_ABORTED) {
          return;
        }

        entry.lastErrorText =
          errorDescription.length > 0
            ? errorDescription
            : "Failed to load page";
        refresh();
      },
    );
  }

  function tabWebPreferences(): WebPreferences {
    return {
      ...hardenedWebPreferences(),
      backgroundThrottling: true,
      ...(pagePreloadPath === null ? {} : { preload: pagePreloadPath }),
    };
  }

  function createTabView(webContents?: WebContents): WebContentsView {
    return new WebContentsView({
      webPreferences: tabWebPreferences(),
      ...(webContents ? { webContents } : {}),
    });
  }

  function createEntry(args: CreateEntryArgs): BrowserViewEntry {
    ensureHardenedSession();

    const hostWebContentsId = args.hostWindow.webContents.id;
    const backgroundColor = resolveBackgroundColor(hostWebContentsId);
    const view = args.view ?? createTabView();

    view.setBackgroundColor(backgroundColor);

    const entry: BrowserViewEntry = {
      view,
      webContents: view.webContents,
      hostWindow: args.hostWindow,
      threadId: args.threadId,
      generation: args.generation ?? randomUUID(),
      lastErrorText: null,
      desiredBounds: args.desiredBounds,
      lastAppliedBounds: null,
      lastBackgroundColor: backgroundColor,
      resizeAnchor: null,
      popupTimestamps: [],
      popupWindows: new Set(),
      rendererRecoveryAttempts: 0,
      rendererRecoveryState: "healthy",
      rendererRecoveryTimer: null,
      suppressNextFocusNotification: false,
      visible: false,
      lastHiddenAtMs: Date.now(),
      lastActivityAtMs: Date.now(),
      activeFindRequestId: null,
      agentOwned: false,
    };

    wireWebContents(args.hostWindow, args.tabId, entry);
    args.hostWindow.contentView.addChildView(view);
    onViewAttached?.(args.hostWindow.webContents.id);
    entries.set(browserViewKey(args.hostWindow, args.tabId), entry);
    entriesByWebContents.set(view.webContents, entry);

    return entry;
  }

  function loadIfNeeded(entry: BrowserViewEntry, url: string): void {
    if (url.length === 0) {
      return;
    }

    if (entry.webContents.getURL() === url) {
      return;
    }

    if (!isAllowedBrowserUrl(url)) {
      return;
    }

    entry.lastErrorText = null;
    entry.webContents.loadURL(url).catch(() => {});
  }

  function disposeEntry(key: string, entry: BrowserViewEntry): void {
    entries.delete(key);
    entriesByWebContents.delete(entry.webContents);
    leasedPages.delete(entry.webContents);
    leasedPageTimestamps.delete(entry.webContents);
    clearEntryRendererRecoveryTimer(entry);

    for (const popupWindow of [...entry.popupWindows]) {
      if (!popupWindow.isDestroyed()) popupWindow.destroy();
    }

    entry.popupWindows.clear();

    if (!entry.webContents.isDestroyed()) {
      entry.webContents.close();
    }

    notifyAutomationTabs();
  }

  function destroyEntry(
    hostWindow: DesktopBrowserHostWindow,
    key: string,
  ): void {
    const entry = entries.get(key);

    if (!entry) {
      return;
    }

    if (!hostWindow.isDestroyed()) {
      hostWindow.contentView.removeChildView(entry.view);
    }

    disposeEntry(key, entry);
  }

  function hardReloadEntry(entry: BrowserViewEntry): void {
    resetEntryRendererRecovery(entry);
    entry.webContents.reloadIgnoringCache();
    applyEntryVisibility(entry);
  }

  function isActiveControlled(entry: BrowserViewEntry): boolean {
    return (
      leasedPages.has(entry.webContents) ||
      automationControlled.has(entry.webContents)
    );
  }

  function isSuspendEligible(entry: BrowserViewEntry): boolean {
    return (
      !entry.visible &&
      !entry.webContents.isDestroyed() &&
      (!isActiveControlled(entry) || entry.agentOwned)
    );
  }

  function suspendIdleStartMs(
    entry: BrowserViewEntry,
    fallback: number,
  ): number {
    const hiddenAtMs = entry.lastHiddenAtMs ?? fallback;

    return isActiveControlled(entry)
      ? Math.max(hiddenAtMs, entry.lastActivityAtMs)
      : hiddenAtMs;
  }

  function suspendDelayForEntry(entry: BrowserViewEntry): number {
    if (isActiveControlled(entry)) {
      return LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS;
    }

    return entry.agentOwned
      ? AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS
      : HIDDEN_VIEW_SUSPEND_DELAY_MS;
  }

  function recordEntryActivity(entry: BrowserViewEntry): void {
    entry.lastActivityAtMs = Date.now();

    if (!entry.visible && !entry.hostWindow.isDestroyed()) {
      sweepHiddenViews(entry.hostWindow);
    }
  }

  function suspendEntry(
    hostWindow: DesktopBrowserHostWindow,
    key: string,
    tabId: string,
    entry: BrowserViewEntry,
  ): void {
    const rawUrl = entry.webContents.getURL();
    const rawTitle = entry.webContents.getTitle();
    const title = rawTitle.length > 0 && rawTitle !== rawUrl ? rawTitle : null;

    suspendedEntries.set(key, {
      hostWindow,
      tabId,
      threadId: entry.threadId,
      generation: entry.generation,
      url: rawUrl,
      title,
      lastErrorText: entry.lastErrorText,
      desiredBounds: entry.desiredBounds,
      agentOwned: entry.agentOwned,
    });
    destroyEntry(hostWindow, key);
  }

  const hiddenSweepTimers = new Map<number, ReturnType<typeof setTimeout>>();

  function clearHiddenSweepTimer(hostWebContentsId: number): void {
    const existing = hiddenSweepTimers.get(hostWebContentsId);

    if (existing !== undefined) {
      clearTimeout(existing);
      hiddenSweepTimers.delete(hostWebContentsId);
    }
  }

  function sweepHiddenViews(hostWindow: DesktopBrowserHostWindow): void {
    const windowId = hostWindow.webContents.id;
    clearHiddenSweepTimer(windowId);
    const prefix = `${windowId}:`;
    const now = Date.now();

    const eligible: Array<{
      key: string;
      tabId: string;
      entry: BrowserViewEntry;
      idleStartMs: number;
    }> = [];

    for (const [key, entry] of entries) {
      if (!key.startsWith(prefix)) continue;

      if (leasedPages.has(entry.webContents)) {
        const leasedAt = leasedPageTimestamps.get(entry.webContents) ?? now;
        const lastActivity = entry.lastActivityAtMs ?? leasedAt;

        if (now - lastActivity >= LEASE_WATCHDOG_TTL_MS) {
          leasedPages.delete(entry.webContents);
          leasedPageTimestamps.delete(entry.webContents);
        }
      }

      if (!isSuspendEligible(entry)) continue;
      eligible.push({
        key,
        tabId: key.slice(prefix.length),
        entry,
        idleStartMs: suspendIdleStartMs(entry, now),
      });
    }

    eligible.sort((left, right) => left.idleStartMs - right.idleStartMs);

    const remaining: typeof eligible = [];
    const remainingUserOwned: typeof eligible = [];
    const remainingAgentOwned: typeof eligible = [];

    for (const item of eligible) {
      if (now - item.idleStartMs >= suspendDelayForEntry(item.entry)) {
        suspendEntry(hostWindow, item.key, item.tabId, item.entry);
      } else {
        remaining.push(item);

        if (item.entry.agentOwned && !isActiveControlled(item.entry)) {
          remainingAgentOwned.push(item);
        } else if (!item.entry.agentOwned && !isActiveControlled(item.entry)) {
          remainingUserOwned.push(item);
        }
      }
    }

    while (remainingUserOwned.length > MAX_HIDDEN_LIVE_BROWSER_VIEWS) {
      const oldest = remainingUserOwned.shift();

      if (!oldest) break;
      const index = remaining.indexOf(oldest);

      if (index >= 0) remaining.splice(index, 1);
      suspendEntry(hostWindow, oldest.key, oldest.tabId, oldest.entry);
    }

    while (remainingAgentOwned.length > MAX_HIDDEN_LIVE_AGENT_VIEWS) {
      const oldest = remainingAgentOwned.shift();

      if (!oldest) break;
      const index = remaining.indexOf(oldest);

      if (index >= 0) remaining.splice(index, 1);
      suspendEntry(hostWindow, oldest.key, oldest.tabId, oldest.entry);
    }

    if (remaining.length > 0 && !hostWindow.isDestroyed()) {
      const nextDueAt = Math.min(
        ...remaining.map(
          (item) => item.idleStartMs + suspendDelayForEntry(item.entry),
        ),
      );

      const delayMs = Math.max(1_000, nextDueAt - now);

      const timer = setTimeout(() => {
        hiddenSweepTimers.delete(windowId);

        if (!hostWindow.isDestroyed()) {
          sweepHiddenViews(hostWindow);
        }
      }, delayMs);

      timer.unref?.();
      hiddenSweepTimers.set(windowId, timer);
    }
  }

  function restoreSuspendedEntry(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
    expectedThreadId?: string,
  ): BrowserViewEntry | null {
    const key = browserViewKey(hostWindow, tabId);
    const suspended = suspendedEntries.get(key);

    if (!suspended) return null;

    if (
      expectedThreadId !== undefined &&
      suspended.threadId !== expectedThreadId
    ) {
      return null;
    }

    suspendedEntries.delete(key);

    const entry = createEntry({
      desiredBounds: suspended.desiredBounds,
      generation: suspended.generation,
      hostWindow,
      tabId,
      threadId: suspended.threadId,
    });

    entry.agentOwned = suspended.agentOwned;
    entry.lastErrorText = suspended.lastErrorText;
    applyEntryDesiredBounds(entry, hostWindow);
    applyEntryVisibility(entry);
    loadIfNeeded(entry, suspended.url);
    notifyAutomationTabs();

    return entry;
  }

  function withEntry(
    args: HostScopedTabArgs,
    fn: (entry: BrowserViewEntry) => void,
    options?: { restoreSuspended?: boolean },
  ): void {
    const key = browserViewKey(args.hostWindow, args.tabId);

    const entry =
      entries.get(key) ??
      (options?.restoreSuspended
        ? restoreSuspendedEntry(args.hostWindow, args.tabId)
        : null);

    if (!entry || entry.webContents.isDestroyed()) {
      return;
    }

    fn(entry);
  }

  function requireNativeEntry(
    ref: NativeTabRef,
    options?: { restoreSuspended?: boolean },
  ): BrowserViewEntry {
    const key = `${ref.hostWebContentsId}:${ref.tabId}`;
    let entry = entries.get(key);

    if (entry === undefined && options?.restoreSuspended) {
      const suspended = suspendedEntries.get(key);

      if (
        suspended !== undefined &&
        suspended.threadId === ref.threadId &&
        suspended.generation === ref.generation
      ) {
        entry =
          restoreSuspendedEntry(
            suspended.hostWindow,
            ref.tabId,
            ref.threadId,
          ) ?? undefined;
      }
    }

    if (
      entry === undefined ||
      entry.threadId !== ref.threadId ||
      entry.generation !== ref.generation ||
      entry.webContents.isDestroyed()
    ) {
      throw new Error("Native browser tab is unavailable or has been replaced");
    }

    return entry;
  }

  function nativeTab(
    tabId: string,
    entry: BrowserViewEntry,
  ): DesktopBrowserNativeTab {
    return {
      ...buildBrowserState(tabId, entry),
      threadId: entry.threadId,
      generation: entry.generation,
      presentation: entry.visible ? "reveal" : "hidden",
    };
  }

  function hasOtherVisibleEntry(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
  ): boolean {
    const hostPrefix = `${hostWindow.webContents.id}:`;
    const currentKey = browserViewKey(hostWindow, tabId);

    for (const [key, entry] of entries) {
      if (key !== currentKey && key.startsWith(hostPrefix) && entry.visible) {
        return true;
      }
    }

    return false;
  }

  function controlledViewHasFocus(
    hostWindow: DesktopBrowserHostWindow,
  ): boolean {
    const hostPrefix = `${hostWindow.webContents.id}:`;

    for (const [key, entry] of entries) {
      if (
        key.startsWith(hostPrefix) &&
        (automationControlled.has(entry.webContents) || !entry.visible) &&
        !entry.webContents.isDestroyed() &&
        entry.webContents.isFocused()
      ) {
        return true;
      }
    }

    return false;
  }

  function returnFocusToHost(hostWindow: DesktopBrowserHostWindow): void {
    if (hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) {
      return;
    }

    if (!hostWindow.isFocused()) {
      if (pendingHostFocusReturns.has(hostWindow)) return;
      pendingHostFocusReturns.add(hostWindow);
      hostWindow.once("focus", () => {
        pendingHostFocusReturns.delete(hostWindow);
        returnFocusToHost(hostWindow);
      });

      return;
    }

    if (controlledViewHasFocus(hostWindow)) {
      args.focusHostWebContents(hostWindow.webContents.id);
    }
  }

  function focusEntryWithoutNotifying(entry: BrowserViewEntry): void {
    entry.suppressNextFocusNotification = true;
    entry.webContents.focus();
    setTimeout(() => {
      entry.suppressNextFocusNotification = false;
    }, 0);
  }

  function setEntryVisibility(
    {
      hostWindow,
      request,
    }: HostScopedRequestArgs<OmnyoDesktopBrowserSetVisibleRequest>,
    focusOnShow: boolean,
  ): void {
    withEntry(
      { hostWindow, tabId: request.tabId },
      (entry) => {
        const wasVisible = entry.visible;
        entry.visible = request.visible;
        entry.lastHiddenAtMs = request.visible ? null : Date.now();
        applyEntryVisibility(entry);
        scheduleEntryRendererRecovery(entry, hostWindow, request.tabId);

        if (
          focusOnShow &&
          request.visible &&
          !wasVisible &&
          !hasOtherVisibleEntry(hostWindow, request.tabId) &&
          !entry.webContents.isDestroyed()
        ) {
          focusEntryWithoutNotifying(entry);
        }

        sweepHiddenViews(hostWindow);
      },
      { restoreSuspended: request.visible },
    );
  }

  function syncHostWindowResizeBounds(
    hostWindow: DesktopBrowserHostWindow,
  ): void {
    const prefix = `${hostWindow.webContents.id}:`;

    for (const [key, entry] of entries.entries()) {
      if (
        !key.startsWith(prefix) ||
        entry.webContents.isDestroyed() ||
        !entry.visible
      ) {
        continue;
      }

      applyEntryAnchoredBounds(entry, hostWindow);
    }
  }

  return {
    createTab(request) {
      if (!isAllowedBrowserUrl(request.url))
        throw new Error("Unsupported browser URL");

      if (
        request.hostWindow.isDestroyed() ||
        request.hostWindow.webContents.isDestroyed()
      ) {
        throw new Error("Desktop window is unavailable");
      }

      const key = browserViewKey(request.hostWindow, request.tabId);

      if (entries.has(key))
        throw new Error("Native browser tab already exists");

      suspendedEntries.delete(key);

      const entry = createEntry({
        ...request,
        desiredBounds: { x: 0, y: 0, ...request.viewport },
      });

      entry.agentOwned = true;
      applyEntryDesiredBounds(entry, request.hostWindow);
      applyEntryVisibility(entry);
      loadIfNeeded(entry, request.url);
      notifyAutomationTabs();
      pushState(request.hostWindow, request.tabId);
      sweepHiddenViews(request.hostWindow);

      return nativeTab(request.tabId, entry);
    },
    listTabs({ hostWebContentsId, threadId }) {
      const prefix = `${hostWebContentsId}:`;
      const tabs: DesktopBrowserNativeTab[] = [];

      for (const [key, entry] of entries) {
        if (
          key.startsWith(prefix) &&
          (threadId === null || entry.threadId === threadId) &&
          !entry.webContents.isDestroyed()
        ) {
          tabs.push(nativeTab(key.slice(prefix.length), entry));
        }
      }

      for (const [key, suspended] of suspendedEntries) {
        if (
          key.startsWith(prefix) &&
          (threadId === null || suspended.threadId === threadId)
        ) {
          tabs.push({
            tabId: suspended.tabId,
            url: truncate(suspended.url, OMNYO_DESKTOP_BROWSER_MAX_URL_LENGTH),
            title:
              suspended.title === null
                ? null
                : truncate(
                    suspended.title,
                    OMNYO_DESKTOP_BROWSER_MAX_TITLE_LENGTH,
                  ),
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
            errorText:
              suspended.lastErrorText === null
                ? null
                : truncate(
                    suspended.lastErrorText,
                    OMNYO_DESKTOP_BROWSER_MAX_TITLE_LENGTH,
                  ),
            threadId: suspended.threadId,
            generation: suspended.generation,
            presentation: "hidden",
          });
        }
      }

      return tabs;
    },
    closeTab(ref) {
      const key = `${ref.hostWebContentsId}:${ref.tabId}`;
      const suspended = suspendedEntries.get(key);

      if (
        suspended !== undefined &&
        suspended.threadId === ref.threadId &&
        suspended.generation === ref.generation
      ) {
        suspendedEntries.delete(key);
        notifyAutomationTabs();

        return;
      }

      const entry = requireNativeEntry(ref);
      destroyEntry(
        entry.hostWindow,
        browserViewKey(entry.hostWindow, ref.tabId),
      );
    },
    session() {
      return ensureHardenedSession();
    },
    async captureTab(request) {
      const entry = requireNativeEntry(request, { restoreSuspended: true });

      if (
        ![request.maxWidth, request.maxHeight].every(
          (size) => Number.isInteger(size) && size > 0 && size <= 4096,
        ) ||
        !Number.isInteger(request.quality) ||
        request.quality < 1 ||
        request.quality > 100
      ) {
        throw new Error("Invalid browser capture dimensions or quality");
      }

      const image = await captureDesktopBrowserPage(entry.webContents);
      const current = requireNativeEntry(request);
      recordEntryActivity(current);

      if (image.isEmpty()) throw new Error("Native browser capture is empty");
      const size = image.getSize();

      const scale = Math.min(
        1,
        request.maxWidth / size.width,
        request.maxHeight / size.height,
      );

      const resized =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(size.width * scale)),
              height: Math.max(1, Math.round(size.height * scale)),
            })
          : image;

      const data = resized.toJPEG(request.quality);

      if (data.byteLength > 8 * 1024 * 1024)
        throw new Error("Native browser capture exceeds the size limit");

      return { data, ...resized.getSize() };
    },
    getAutomationTabs({ hostWebContentsId, threadId }) {
      const prefix = `${hostWebContentsId}:`;
      const tabs: Array<{ tabId: string; webContents: WebContents }> = [];

      for (const [key, entry] of entries) {
        if (
          key.startsWith(prefix) &&
          entry.threadId === threadId &&
          !entry.webContents.isDestroyed()
        ) {
          tabs.push({
            tabId: key.slice(prefix.length),
            webContents: entry.webContents,
          });
        }
      }

      return tabs;
    },
    subscribeAutomationTabs(listener) {
      automationTabListeners.add(listener);

      return () => {
        automationTabListeners.delete(listener);
      };
    },
    setAutomationControlled(webContents, controlled) {
      if (controlled) automationControlled.add(webContents);
      else automationControlled.delete(webContents);

      const entry = entriesByWebContents.get(webContents);

      if (entry !== undefined) recordEntryActivity(entry);
    },
    recordAutomationActivity(webContents) {
      const entry = entriesByWebContents.get(webContents);

      if (entry !== undefined) recordEntryActivity(entry);
    },
    setTabLeased(ref, leased) {
      const entry = requireNativeEntry(ref);

      if (leased) {
        leasedPages.add(entry.webContents);
        leasedPageTimestamps.set(entry.webContents, Date.now());
      } else {
        leasedPages.delete(entry.webContents);
        leasedPageTimestamps.delete(entry.webContents);
      }

      recordEntryActivity(entry);
    },
    attach({ hostWindow, request }) {
      const key = browserViewKey(hostWindow, request.tabId);

      const existing =
        entries.get(key) ??
        restoreSuspendedEntry(hostWindow, request.tabId, request.threadId);

      if (existing === null && request.existingOnly === true) return;

      if (existing !== null && existing.threadId !== request.threadId) {
        return;
      }

      suspendedEntries.delete(key);
      const wasVisible = existing?.visible ?? false;

      const entry =
        existing ??
        createEntry({
          desiredBounds: request.bounds,
          hostWindow,
          tabId: request.tabId,
          threadId: request.threadId,
        });

      setEntryDesiredBounds({ bounds: request.bounds, entry, hostWindow });
      entry.visible = request.visible;
      entry.lastHiddenAtMs = request.visible ? null : Date.now();
      applyEntryVisibility(entry);

      if (
        request.visible &&
        !wasVisible &&
        !hasOtherVisibleEntry(hostWindow, request.tabId) &&
        !entry.webContents.isDestroyed()
      ) {
        focusEntryWithoutNotifying(entry);
      }

      if (existing === null) {
        loadIfNeeded(entry, request.url);
        notifyAutomationTabs();
      }

      if (!request.visible) {
        sweepHiddenViews(hostWindow);
      }

      pushState(hostWindow, request.tabId);
    },
    detach({ hostWindow, tabId }) {
      const key = browserViewKey(hostWindow, tabId);
      suspendedEntries.delete(key);
      destroyEntry(hostWindow, key);
    },
    focus({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, focusEntryWithoutNotifying);
    },
    async evaluate({ hostWindow, request }) {
      const entry = entries.get(browserViewKey(hostWindow, request.tabId));

      if (!entry || entry.webContents.isDestroyed()) {
        return { ok: false, error: "Browser tab is not available" };
      }

      if (request.world === "isolated" && pagePreloadPath === null) {
        return { ok: false, error: "Browser page scripts are not available" };
      }

      recordEntryActivity(entry);
      const source = browserPageEvaluationSource(request);

      try {
        const result: unknown =
          request.world === "main"
            ? await entry.webContents.executeJavaScript(source)
            : await entry.webContents.executeJavaScriptInIsolatedWorld(
                OMNYO_DESKTOP_BROWSER_PAGE_WORLD_ID,
                [{ code: source }],
              );

        const parsed =
          omnyoDesktopBrowserEvaluateResultSchema.safeParse(result);

        return parsed.success
          ? parsed.data
          : { ok: false, error: "Browser page script returned no result" };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    navigate({ hostWindow, request }) {
      withEntry(
        { hostWindow, tabId: request.tabId },
        (entry) => {
          recordEntryActivity(entry);
          resetEntryRendererRecovery(entry);
          applyEntryVisibility(entry);
          loadIfNeeded(entry, request.url);
        },
        { restoreSuspended: true },
      );
    },
    goBack({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        pageNavigation(entry.webContents, { entry, hostWindow }).goBack();
      });
    },
    goForward({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        pageNavigation(entry.webContents, { entry, hostWindow }).goForward();
      });
    },
    reload({ hostWindow, tabId }) {
      withEntry(
        { hostWindow, tabId },
        (entry) => {
          recordEntryActivity(entry);
          hardReloadEntry(entry);
        },
        { restoreSuspended: true },
      );
    },
    setHostFocus({ hostWindow, tabId }) {
      if (tabId === null) {
        hostFocusedTabIds.delete(hostWindow.webContents.id);
      } else {
        hostFocusedTabIds.set(hostWindow.webContents.id, tabId);
      }
    },
    reloadHostFocusedTab(hostWindow) {
      const tabId = hostFocusedTabIds.get(hostWindow.webContents.id);

      if (tabId === undefined) {
        return false;
      }

      let reloaded = false;
      withEntry({ hostWindow, tabId }, (entry) => {
        if (!entry.visible) {
          return;
        }

        hardReloadEntry(entry);
        reloaded = true;
      });

      return reloaded;
    },
    stop({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        entry.webContents.stop();
      });
    },
    setBounds({ hostWindow, request }) {
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        setEntryDesiredBounds({ bounds: request.bounds, entry, hostWindow });
      });
    },
    findInPage({ hostWindow, request }) {
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        entry.activeFindRequestId = entry.webContents.findInPage(request.text, {
          forward: request.forward,
          findNext: request.newSession,
        });
      });
    },
    stopFindInPage({ hostWindow, request }) {
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        entry.activeFindRequestId = null;
        entry.webContents.stopFindInPage(request.action);
      });
    },
    setVisible({ hostWindow, request }) {
      setEntryVisibility({ hostWindow, request }, true);
    },
    setVisibleWithoutFocus({ hostWindow, request }) {
      setEntryVisibility({ hostWindow, request }, false);
    },
    setWindowPalette(hostId, palette) {
      palettes.set(hostId, palette);
      const color = resolveBackgroundColor(hostId);
      const prefix = `${hostId}:`;

      for (const [key, entry] of entries) {
        if (
          !key.startsWith(prefix) ||
          entry.webContents.isDestroyed() ||
          entry.lastBackgroundColor === color
        ) {
          continue;
        }

        entry.lastBackgroundColor = color;
        entry.view.setBackgroundColor(color);
      }
    },
    beginWindowResize(hostWindow) {
      syncHostWindowResizeBounds(hostWindow);
    },
    endWindowResize(hostWindow) {
      syncHostWindowResizeBounds(hostWindow);
    },
    prepareWindowReload(hostWindow) {
      const prefix = `${hostWindow.webContents.id}:`;

      for (const [key, entry] of entries.entries()) {
        if (!key.startsWith(prefix) || entry.webContents.isDestroyed()) {
          continue;
        }

        entry.visible = false;
        entry.lastHiddenAtMs = Date.now();
        applyEntryVisibility(entry);
      }

      sweepHiddenViews(hostWindow);
    },
    releaseWindow(hostWebContentsId) {
      clearHiddenSweepTimer(hostWebContentsId);
      palettes.delete(hostWebContentsId);
      hostFocusedTabIds.delete(hostWebContentsId);
      const prefix = `${hostWebContentsId}:`;

      for (const key of [...suspendedEntries.keys()]) {
        if (key.startsWith(prefix)) {
          suspendedEntries.delete(key);
        }
      }

      for (const [key, entry] of [...entries.entries()]) {
        if (!key.startsWith(prefix)) {
          continue;
        }

        disposeEntry(key, entry);
      }
    },
    destroyAll() {
      for (const timer of hiddenSweepTimers.values()) {
        clearTimeout(timer);
      }

      hiddenSweepTimers.clear();
      palettes.clear();
      hostFocusedTabIds.clear();
      suspendedEntries.clear();

      for (const popupWindow of [...popupWindows]) {
        if (!popupWindow.isDestroyed()) {
          popupWindow.destroy();
        }
      }

      popupWindows.clear();

      for (const [key, entry] of [...entries.entries()]) {
        disposeEntry(key, entry);
      }
    },
  };
}
