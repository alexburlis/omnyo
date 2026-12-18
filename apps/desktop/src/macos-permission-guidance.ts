import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  OmnyoDesktopMacosPrivacyPane,
  OmnyoDesktopWindowState,
} from "@omnyo/desktop-contract";
import { escapeHtmlText } from "@omnyo/domain/text-utils";
import {
  BrowserWindow,
  ipcMain,
  nativeImage,
  screen,
  shell,
  type IpcMainEvent,
  type NativeImage,
  type Rectangle,
  type WebContents,
} from "electron";
import { desktopDialogAccentCss } from "./desktop-dialog-accent.js";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
  OMNYO_DESKTOP_MACOS_GUIDANCE_REVEAL_IN_FINDER_CHANNEL,
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
} from "./macos-permission-guidance-ipc.js";
import { readSystemAccent } from "./desktop-system-accent.js";

export const MACOS_GUIDANCE_PANEL_WIDTH = 520;

export const MACOS_GUIDANCE_PANEL_HEIGHT = 124;

export const MACOS_SPOTLIGHT_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.Spotlight-Settings.extension?privacy";

export function resolveMacosSpotlightDragPaths(
  rawPaths: readonly string[],
  isDirectory: (targetPath: string) => boolean = (targetPath) => {
    try {
      return statSync(targetPath).isDirectory();
    } catch {
      return false;
    }
  },
): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];

  for (const rawPath of rawPaths) {
    const trimmed = rawPath.trim();

    if (
      trimmed.length === 0 ||
      !trimmed.startsWith("/") ||
      /[\r\n\0]/u.test(trimmed)
    ) {
      continue;
    }

    const normalized = trimmed === "/" ? "/" : trimmed.replace(/\/+$/u, "");

    if (seen.has(normalized) || !isDirectory(normalized)) {
      continue;
    }

    seen.add(normalized);
    resolved.push(normalized);
  }

  return resolved;
}

/** Valid 1x1 PNG fallback so macOS NSDraggingItem always receives a non-empty image. */
const FALLBACK_DRAG_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export interface MacosPrivacyPaneMeta {
  url: string;
  label: string;
  subtitle: string;
}

export const MACOS_PRIVACY_PANE_META: Record<
  OmnyoDesktopMacosPrivacyPane,
  MacosPrivacyPaneMeta
> = {
  fullDiskAccess: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    label: "Full Disk Access",
    subtitle: "Drop the app tile onto the list, then turn it on.",
  },
  filesAndFolders: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    label: "Files & Folders",
    subtitle: "Allow Omnyo here, or drag it onto Full Disk Access.",
  },
  accessibility: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    label: "Accessibility",
    subtitle: "Drop the app tile onto the list, then turn it on.",
  },
  screenRecording: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    label: "Screen & System Audio Recording",
    subtitle: "Drop the app tile onto the list, then turn it on.",
  },
  microphone: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    label: "Microphone",
    subtitle: "Enable Omnyo in Microphone access so voice input works.",
  },
  automation: {
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    label: "Automation",
    subtitle: "Enable Omnyo for the apps your agents automate.",
  },
};

export interface ResolvedMacosAppBundle {
  bundlePath: string;
  displayName: string;
}

const OMN_APP_BUNDLE_SEGMENT_PATTERN = /^Omnyo.*\.app$/i;

export function resolveMacosAppBundleForDrag({
  execPath = process.execPath,
  homeDir = homedir(),
  pathExists = existsSync,
}: {
  execPath?: string;
  homeDir?: string;
  pathExists?: (targetPath: string) => boolean;
} = {}): ResolvedMacosAppBundle | null {
  let cursor = path.posix.normalize(execPath);
  let outermostMatch: ResolvedMacosAppBundle | null = null;

  while (cursor.length > 1) {
    const base = path.posix.basename(cursor);

    if (OMN_APP_BUNDLE_SEGMENT_PATTERN.test(base) && pathExists(cursor)) {
      const stripped = base.replace(/\.app$/i, "").trim();

      outermostMatch = {
        bundlePath: cursor,
        displayName: stripped.length > 0 ? stripped : "Omnyo",
      };
    }

    const parent = path.posix.dirname(cursor);

    if (parent === cursor) {
      break;
    }

    cursor = parent;
  }

  if (outermostMatch !== null) {
    return outermostMatch;
  }

  for (const fallbackPath of [
    "/Applications/Omnyo.app",
    path.posix.join(homeDir, "Applications", "Omnyo.app"),
  ]) {
    if (pathExists(fallbackPath)) {
      return {
        bundlePath: fallbackPath,
        displayName: "Omnyo",
      };
    }
  }

  return null;
}

export function computeMacosGuidanceBounds({
  workArea,
  width = MACOS_GUIDANCE_PANEL_WIDTH,
  height = MACOS_GUIDANCE_PANEL_HEIGHT,
}: {
  workArea: Rectangle;
  width?: number;
  height?: number;
}): Rectangle {
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  const proposedX = workArea.x + Math.round((workArea.width - width) / 2);
  const proposedY = workArea.y + workArea.height - height - 36;

  return {
    x: Math.min(Math.max(proposedX, workArea.x), maxX),
    y: Math.min(Math.max(proposedY, workArea.y + 16), maxY),
    width,
    height,
  };
}

type GuidancePane = OmnyoDesktopMacosPrivacyPane | "spotlight";

function guidanceMeta(pane: GuidancePane) {
  return pane === "spotlight"
    ? {
        url: MACOS_SPOTLIGHT_SETTINGS_URL,
        label: "Search Privacy",
        subtitle: "Drop the tile onto the list, then click Done.",
      }
    : MACOS_PRIVACY_PANE_META[pane];
}

/** CSS shared between native macOS floating guidance panels. */
export const MACOS_GUIDANCE_COMMON_CSS = `
    :root {
      color-scheme: light dark;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      background: transparent;
      user-select: none;
      -webkit-user-select: none;
    }

    .card {
      position: relative;
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 14px;
      background: light-dark(rgba(250, 250, 252, 0.96), rgba(32, 33, 38, 0.96));
      border: 1px solid light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.14));
      color: light-dark(#14151a, #f4f5f7);
      -webkit-app-region: drag;
    }

    .arrow-badge {
      width: 40px;
      height: 40px;
      flex: 0 0 40px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--dialog-accent) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--dialog-accent) 42%, transparent);
      color: var(--dialog-accent);
    }

    .copy {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .title {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .subtitle {
      font-size: 11.5px;
      line-height: 1.3;
      color: light-dark(rgba(20, 21, 26, 0.68), rgba(244, 245, 247, 0.68));
    }

    .finder-row {
      margin-top: 2px;
      display: flex;
      align-items: center;
    }

    .finder-btn {
      -webkit-app-region: no-drag;
      appearance: none;
      border: 0;
      padding: 0;
      background: transparent;
      color: var(--dialog-accent);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }

    .card:has(.panel-actions) {
      padding: 10px 12px;
      gap: 10px;
    }

    .panel-actions {
      display: flex;
      gap: 12px;
      align-items: center;
      margin-top: 5px;
    }

    .panel-actions .finder-btn {
      color: inherit;
      text-decoration: underline;
    }

    .check-btn {
      -webkit-app-region: no-drag;
      appearance: none;
      border: 0;
      border-radius: 6px;
      background: var(--dialog-accent);
      color: var(--dialog-accent-text);
      padding: 5px 9px;
      font: 500 12px -apple-system, sans-serif;
      cursor: pointer;
    }

    .finder-btn:hover {
      text-decoration: underline;
    }

    .drag-tile {
      -webkit-app-region: no-drag;
      flex: 0 0 176px;
      height: 54px;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 12px;
      border-radius: 10px;
      background: color-mix(in srgb, var(--dialog-accent) 11%, transparent);
      border: 1px solid color-mix(in srgb, var(--dialog-accent) 46%, transparent);
      cursor: grab;
      transition: background 120ms ease, transform 120ms ease;
    }

    .drag-tile:hover {
      background: color-mix(in srgb, var(--dialog-accent) 17%, transparent);
    }

    .drag-tile:active {
      cursor: grabbing;
      transform: scale(0.985);
    }

    .app-icon {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      flex: 0 0 28px;
      pointer-events: none;
    }

    .app-icon-fallback {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      flex: 0 0 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--dialog-accent);
      color: var(--dialog-accent-text);
      font-size: 13px;
      font-weight: 700;
    }

    .tile-meta {
      flex: 1;
      min-width: 0;
    }

    .tile-name {
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .tile-hint {
      font-size: 10.5px;
      line-height: 1.25;
      color: light-dark(rgba(20, 21, 26, 0.72), rgba(244, 245, 247, 0.72));
    }

    .grip {
      flex: 0 0 auto;
      stroke: light-dark(rgba(20, 21, 26, 0.45), rgba(244, 245, 247, 0.45));
      stroke-width: 1.5;
      stroke-linecap: round;
    }

    .missing-bundle {
      flex: 0 0 176px;
      font-size: 11px;
      line-height: 1.35;
      color: light-dark(rgba(20, 21, 26, 0.7), rgba(244, 245, 247, 0.7));
    }

    .close-btn {
      -webkit-app-region: no-drag;
      flex: 0 0 22px;
      width: 22px;
      height: 22px;
      align-self: flex-start;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 7px;
      border: 1px solid light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.14));
      background: light-dark(rgba(0, 0, 0, 0.04), rgba(255, 255, 255, 0.06));
      color: light-dark(rgba(20, 21, 26, 0.65), rgba(244, 245, 247, 0.65));
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      padding: 0;
    }

    .close-btn:hover {
      background: light-dark(rgba(0, 0, 0, 0.09), rgba(255, 255, 255, 0.12));
      color: light-dark(#14151a, #ffffff);
    }`;

export function renderMacosPermissionGuidanceHtml({
  pane,
  displayName = "Omnyo",
  iconDataUrl = "",
  accent = null,
  hasAppBundle = true,
  worker = false,
  watchingAccess = false,
}: {
  pane: GuidancePane;
  displayName?: string;
  iconDataUrl?: string;
  accent?: OmnyoDesktopWindowState["systemAccent"];
  hasAppBundle?: boolean;
  worker?: boolean;
  watchingAccess?: boolean;
}): string {
  const meta = guidanceMeta(pane);
  const safeName = escapeHtmlText(displayName);
  const safePaneLabel = escapeHtmlText(meta.label);

  const safeSubtitle = escapeHtmlText(
    worker && watchingAccess
      ? "Drag Omnyo into the list if needed, then turn it on. Setup continues automatically."
      : worker
        ? "Drag Omnyo into the list, then turn it on. If it’s already listed, just turn it on."
        : meta.subtitle,
  );

  const iconMarkup = iconDataUrl.startsWith("data:image/")
    ? `<img class="app-icon" src="${escapeHtmlText(iconDataUrl)}" alt="" width="28" height="28">`
    : `<div class="app-icon-fallback" aria-hidden="true">O</div>`;

  const dragTileMarkup = hasAppBundle
    ? `<div class="drag-tile" data-drag-app-tile="true" draggable="true" role="img" aria-label="Drag ${safeName} into ${safePaneLabel}">
        ${iconMarkup}
        <div class="tile-meta">
          <div class="tile-name">${safeName}</div>
          <div class="tile-hint">${pane === "spotlight" ? "Drag to the list" : "Drag this app"}</div>
        </div>
        <svg class="grip" width="10" height="14" viewBox="0 0 10 14" aria-hidden="true">
          <line x1="1" y1="2" x2="9" y2="2" />
          <line x1="1" y1="7" x2="9" y2="7" />
          <line x1="1" y1="12" x2="9" y2="12" />
        </svg>
      </div>`
    : `<div class="missing-bundle">Install Omnyo in Applications to drag it into System Settings.</div>`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
  <title>Drag ${safeName} into ${safePaneLabel}</title>
  <style>
    ${desktopDialogAccentCss(accent)}
    ${MACOS_GUIDANCE_COMMON_CSS}
  </style>
</head>
<body>
  <div class="card">
    <div class="arrow-badge" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 17L17 7" />
        <path d="M8 7h9v9" />
      </svg>
    </div>
    <div class="copy">
      <div class="title">${worker || pane === "spotlight" ? safePaneLabel : `Drag ${safeName} into ${safePaneLabel}`}</div>
      <div class="subtitle">${safeSubtitle}</div>
      ${
        hasAppBundle && pane !== "spotlight"
          ? `<div class="${worker ? "panel-actions" : "finder-row"}">
            ${worker && !watchingAccess ? '<button type="button" class="check-btn" data-action="check">Check access</button>' : ""}
            <button type="button" class="finder-btn" data-action="reveal">Show in Finder</button>
          </div>`
          : ""
      }
    </div>
    ${dragTileMarkup}
    <button type="button" class="close-btn" data-action="dismiss" aria-label="${worker ? "Skip for now" : "Hide helper"}" title="${worker ? "Skip for now" : "Hide helper"}">✕</button>
  </div>
</body>
</html>`;
}

export interface MacosPermissionGuidanceController {
  openSettingsWithGuidance(pane: OmnyoDesktopMacosPrivacyPane): void;
  openSpotlightSettings(paths?: readonly string[]): boolean;
  startAppBundleDrag(sender: WebContents): boolean;
  startSpotlightFoldersDrag(
    sender: WebContents,
    rawPaths: readonly string[],
  ): boolean;
  revealAppBundle(): boolean;
  dismiss(): void;
  isGuidanceWindow(browserWindow: BrowserWindow): boolean;
}

export type WorkerPanelResult = "check" | "skip" | "unavailable";

export function loadMacosGuidanceIcon(iconPath: string): {
  image: NativeImage;
  dataUrl: string;
} {
  const raw = nativeImage.createFromPath(iconPath);

  if (!raw.isEmpty()) {
    const resized = raw.resize({ width: 48, height: 48 });

    if (!resized.isEmpty()) {
      return {
        image: resized,
        dataUrl: resized.toDataURL(),
      };
    }
  }

  const fallback = nativeImage.createFromDataURL(FALLBACK_DRAG_ICON_DATA_URL);

  return {
    image: fallback,
    dataUrl: FALLBACK_DRAG_ICON_DATA_URL,
  };
}

export function startSpotlightDragForPaths({
  sender,
  rawPaths,
  iconPath,
  logWarning,
}: {
  sender: WebContents;
  rawPaths: readonly string[];
  iconPath: string;
  logWarning?: (message: string) => void;
}): boolean {
  if (process.platform !== "darwin") {
    return false;
  }

  const validPaths = resolveMacosSpotlightDragPaths(rawPaths);
  const firstPath = validPaths[0];

  if (firstPath === undefined) {
    return false;
  }

  try {
    const { image } = loadMacosGuidanceIcon(iconPath);
    sender.startDrag({
      file: firstPath,
      files: validPaths,
      icon: image,
    });

    return true;
  } catch (error) {
    logWarning?.(
      `Could not start Spotlight folders drag: ${error instanceof Error ? error.message : String(error)}`,
    );

    return false;
  }
}

export function createMacosPermissionGuidanceController({
  preloadPath,
  iconPath,
  onWorkerPanelClosed,
  watchingAccess = false,
  logWarning,
}: {
  preloadPath: string;
  iconPath: string;
  onWorkerPanelClosed?: (result: WorkerPanelResult) => void;
  watchingAccess?: boolean;
  logWarning?: (message: string) => void;
}): MacosPermissionGuidanceController {
  let guidanceWindow: BrowserWindow | null = null;
  let panelPane: GuidancePane | null = null;
  let cleanupListeners: (() => void) | null = null;

  const loadDragIcon = () => loadMacosGuidanceIcon(iconPath);

  function startAppBundleDrag(sender: WebContents): boolean {
    if (process.platform !== "darwin") {
      return false;
    }

    const bundle = resolveMacosAppBundleForDrag();

    if (bundle === null) {
      return false;
    }

    try {
      const { image } = loadDragIcon();
      sender.startDrag({
        file: bundle.bundlePath,
        icon: image,
      });

      return true;
    } catch (error) {
      logWarning?.(
        `Could not start native app drag: ${error instanceof Error ? error.message : String(error)}`,
      );

      return false;
    }
  }

  function openSpotlightSettings(paths?: readonly string[]): boolean {
    if (process.platform !== "darwin") {
      return false;
    }

    if (paths?.length) {
      openSettingsWithGuidance("spotlight", paths);
    } else {
      void shell.openExternal(MACOS_SPOTLIGHT_SETTINGS_URL);
    }

    return true;
  }

  function startSpotlightFoldersDrag(
    sender: WebContents,
    rawPaths: readonly string[],
  ): boolean {
    return startSpotlightDragForPaths({
      sender,
      rawPaths,
      iconPath,
      logWarning,
    });
  }

  function revealAppBundle(): boolean {
    if (process.platform !== "darwin") {
      return false;
    }

    const bundle = resolveMacosAppBundleForDrag();

    if (bundle === null) {
      return false;
    }

    shell.showItemInFolder(bundle.bundlePath);

    return true;
  }

  function dismiss(): void {
    cleanupListeners?.();
    cleanupListeners = null;

    if (guidanceWindow !== null && !guidanceWindow.isDestroyed()) {
      guidanceWindow.close();
    }

    guidanceWindow = null;
  }

  function positionOnActiveDisplay(win: BrowserWindow): void {
    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    const bounds = computeMacosGuidanceBounds({ workArea: display.workArea });
    win.setBounds(bounds);
  }

  function openSettingsWithGuidance(
    pane: GuidancePane,
    paths?: readonly string[],
  ): void {
    if (process.platform !== "darwin") {
      return;
    }

    const meta = guidanceMeta(pane);

    if (pane === "spotlight" || panelPane !== pane) dismiss();
    panelPane = pane;

    const bundle = paths
      ? {
          displayName:
            paths.length === 1 ? "1 folder" : `${paths.length} folders`,
        }
      : resolveMacosAppBundleForDrag();

    const { dataUrl } = loadDragIcon();

    const html = renderMacosPermissionGuidanceHtml({
      pane,
      displayName: bundle?.displayName ?? "Omnyo",
      iconDataUrl: dataUrl,
      accent: readSystemAccent(),
      hasAppBundle: bundle !== null,
      worker: !!onWorkerPanelClosed,
      watchingAccess,
    });

    const showPanel = (target: BrowserWindow) =>
      Promise.all([
        shell.openExternal(meta.url),
        target.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
        ),
      ]);

    if (guidanceWindow !== null && !guidanceWindow.isDestroyed()) {
      positionOnActiveDisplay(guidanceWindow);
      void showPanel(guidanceWindow).catch(() =>
        logWarning?.("Could not display macOS permission guidance."),
      );
      guidanceWindow.showInactive();

      return;
    }

    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    const bounds = computeMacosGuidanceBounds({ workArea: display.workArea });

    const win = new BrowserWindow({
      ...bounds,
      ...(paths
        ? {
            x: display.workArea.x + 12,
            y:
              display.workArea.y + display.workArea.height - bounds.height - 12,
          }
        : {}),
      type: "panel",
      frame: false,
      transparent: true,
      hasShadow: true,
      roundedCorners: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: `Drag ${bundle?.displayName ?? "Omnyo"} into ${meta.label}`,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: preloadPath,
        sandbox: true,
      },
    });

    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    guidanceWindow = win;

    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith("data:text/html")) {
        event.preventDefault();
      }
    });

    const webContentsId = win.webContents.id;

    let result: WorkerPanelResult = "skip";

    const failed = () => {
      if (win.isDestroyed()) return;
      logWarning?.("Could not display macOS permission guidance.");

      if (onWorkerPanelClosed) {
        result = "unavailable";
        dismiss();
      }
    };

    const handleStartDrag = (event: IpcMainEvent) => {
      if (event.sender.id !== webContentsId) {
        return;
      }

      if (paths) {
        if (!startSpotlightFoldersDrag(event.sender, paths)) failed();
      } else if (!startAppBundleDrag(event.sender) && onWorkerPanelClosed)
        failed();
    };

    const handleReveal = (event: IpcMainEvent) => {
      if (event.sender.id !== webContentsId) {
        return;
      }

      if (!paths) revealAppBundle();
    };

    const handleDismiss = (event: IpcMainEvent, action?: unknown) => {
      if (event.sender.id !== webContentsId) {
        return;
      }

      if (onWorkerPanelClosed && action === "check") result = "check";
      dismiss();
    };

    const removeListeners = () => {
      ipcMain.removeListener(
        OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
        handleStartDrag,
      );
      ipcMain.removeListener(
        OMNYO_DESKTOP_MACOS_GUIDANCE_REVEAL_IN_FINDER_CHANNEL,
        handleReveal,
      );
      ipcMain.removeListener(
        OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL,
        handleDismiss,
      );
    };

    cleanupListeners = removeListeners;

    ipcMain.on(
      OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
      handleStartDrag,
    );
    ipcMain.on(
      OMNYO_DESKTOP_MACOS_GUIDANCE_REVEAL_IN_FINDER_CHANNEL,
      handleReveal,
    );
    ipcMain.on(OMNYO_DESKTOP_MACOS_GUIDANCE_DISMISS_CHANNEL, handleDismiss);

    let shown = false;

    const showOnce = () => {
      if (shown || win.isDestroyed()) {
        return;
      }

      shown = true;
      win.showInactive();
    };

    win.once("ready-to-show", showOnce);
    win.webContents.once("did-finish-load", showOnce);

    const timeout = paths
      ? setTimeout(() => {
          if (guidanceWindow === win) dismiss();
        }, 120_000)
      : undefined;

    win.on("closed", () => {
      clearTimeout(timeout);
      removeListeners();

      if (cleanupListeners === removeListeners) {
        cleanupListeners = null;
      }

      if (guidanceWindow === win) {
        guidanceWindow = null;
      }

      onWorkerPanelClosed?.(result);
    });

    if (onWorkerPanelClosed) {
      win.webContents.once("preload-error", failed);
      win.webContents.once("render-process-gone", failed);
    }

    void showPanel(win).catch(failed);
  }

  function isGuidanceWindow(browserWindow: BrowserWindow): boolean {
    return (
      guidanceWindow !== null &&
      !guidanceWindow.isDestroyed() &&
      browserWindow.id === guidanceWindow.id
    );
  }

  return {
    openSettingsWithGuidance,
    openSpotlightSettings,
    startAppBundleDrag,
    startSpotlightFoldersDrag,
    revealAppBundle,
    dismiss,
    isGuidanceWindow,
  };
}
