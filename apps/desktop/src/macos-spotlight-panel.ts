import {
  groupSpotlightChoices,
  spotlightRecommendation,
  type SpotlightChoice,
} from "@omnyo/domain";
import type { OmnyoDesktopWindowState } from "@omnyo/desktop-contract";
import { escapeHtmlText } from "@omnyo/domain/text-utils";
import {
  lstatSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  type IpcMainEvent,
} from "electron";
import { z } from "zod";
import { registerAuxiliaryWindowContextMenu } from "./desktop-context-menu.js";
import { desktopDialogAccentCss } from "./desktop-dialog-accent.js";
import { readSystemAccent } from "./desktop-system-accent.js";
import {
  OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
  OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
} from "./macos-permission-guidance-ipc.js";
import {
  MACOS_GUIDANCE_COMMON_CSS,
  MACOS_GUIDANCE_PANEL_HEIGHT,
  MACOS_GUIDANCE_PANEL_WIDTH,
  MACOS_SPOTLIGHT_SETTINGS_URL,
  loadMacosGuidanceIcon,
  startSpotlightDragForPaths,
} from "./macos-permission-guidance.js";

export const SPOTLIGHT_CHOOSE_PANEL_WIDTH = 420;

export const SPOTLIGHT_CHOOSE_PANEL_HEIGHT = 400;

export type SpotlightPanelOutcome = "skip" | "done" | "verify" | "unavailable";

const spotlightPanelInputSchema = z.object({
  exclusionsReadable: z.boolean(),
  folders: z
    .array(
      z.object({
        path: z.string().min(1),
        label: z.string().min(1),
        recommended: z.boolean(),
        group: z.enum(["omnyo", "agents", "caches"]),
      }),
    )
    .max(64),
});

export interface ValidatedSpotlightPanelInput {
  exclusionsReadable: boolean;
  folders: SpotlightChoice[];
}

type SpotlightPanelState =
  | { kind: "choose"; allowedPaths: ReadonlySet<string> }
  | { kind: "drag"; paths: readonly string[] };

function isSafeSpotlightDirectoryPath(
  candidate: string,
  homeDir: string,
  isDirectory: (targetPath: string) => boolean,
): boolean {
  if (
    candidate.length === 0 ||
    /[\r\n\0]/u.test(candidate) ||
    !candidate.startsWith(homeDir + "/")
  ) {
    return false;
  }

  const normalized = path.posix.normalize(candidate);

  if (normalized !== candidate || path.resolve(candidate) !== candidate) {
    return false;
  }

  const relativeLabel = "~" + candidate.slice(homeDir.length);

  if (spotlightRecommendation(relativeLabel, "omnyo") === null) {
    return false;
  }

  return isDirectory(candidate);
}

export function readValidatedSpotlightPanelInput({
  profileDir,
  inputPath,
  homeDir = homedir(),
  isDirectory = (targetPath) => {
    try {
      return statSync(targetPath).isDirectory();
    } catch {
      return false;
    }
  },
  lstatFile = (targetPath) => lstatSync(targetPath),
  readText = (targetPath) => readFileSync(targetPath, "utf8"),
}: {
  profileDir: string;
  inputPath: string;
  homeDir?: string;
  isDirectory?: (targetPath: string) => boolean;
  lstatFile?: (
    targetPath: string,
  ) => Pick<Stats, "isFile" | "isSymbolicLink" | "uid">;
  readText?: (targetPath: string) => string;
}): ValidatedSpotlightPanelInput {
  if (!profileDir || !inputPath) {
    throw new Error("Missing Spotlight panel input arguments");
  }

  const resolvedProfile = path.resolve(profileDir);
  const resolvedInput = path.resolve(inputPath);

  if (path.dirname(resolvedInput) !== resolvedProfile) {
    throw new Error("Spotlight panel input must stay inside profile directory");
  }

  const stats = lstatFile(resolvedInput);
  const uid = process.getuid?.();

  if (
    !stats.isFile() ||
    stats.isSymbolicLink() ||
    (uid !== undefined && stats.uid !== uid)
  ) {
    throw new Error("Invalid Spotlight panel input file");
  }

  const parsed = spotlightPanelInputSchema.parse(
    JSON.parse(readText(resolvedInput)),
  );

  const seen = new Set<string>();
  const folders: SpotlightChoice[] = [];

  for (const folder of parsed.folders) {
    if (seen.has(folder.path)) continue;

    if (!isSafeSpotlightDirectoryPath(folder.path, homeDir, isDirectory)) {
      continue;
    }

    seen.add(folder.path);
    folders.push(folder);
  }

  return {
    exclusionsReadable: parsed.exclusionsReadable,
    folders,
  };
}

export function writeSpotlightSelectedPathsAtomically(
  profileDir: string,
  selectedPaths: readonly string[],
): string {
  const destination = path.join(profileDir, "selected.json");
  const tempPath = path.join(profileDir, `.selected-${process.pid}.tmp`);

  writeFileSync(tempPath, JSON.stringify(selectedPaths), { mode: 0o600 });
  renameSync(tempPath, destination);

  return destination;
}

export function renderSpotlightChooseHtml({
  folders,
  iconDataUrl = "",
  accent = null,
}: {
  folders: readonly SpotlightChoice[];
  iconDataUrl?: string;
  accent?: OmnyoDesktopWindowState["systemAccent"];
}): string {
  const groups = groupSpotlightChoices(folders);
  const initialCount = folders.filter((folder) => folder.recommended).length;

  const initialLabel =
    initialCount === 1 ? "Exclude 1 folder" : `Exclude ${initialCount} folders`;

  const headerIcon = iconDataUrl.startsWith("data:image/")
    ? `<img class="header-icon" src="${escapeHtmlText(iconDataUrl)}" alt="" width="20" height="20">`
    : `<div class="header-icon-fallback" aria-hidden="true">O</div>`;

  const groupMarkup = groups
    .map((group) => {
      const folderCountText =
        group.folders.length === 1
          ? "1 folder"
          : `${group.folders.length} folders`;

      const checkedAttr = group.recommended ? "checked" : "";

      const folderItems = group.folders
        .map(
          (
            folder,
          ) => `<label class="folder-item" title="${escapeHtmlText(folder.path)}">
            <input type="checkbox" class="folder-check" data-folder-checkbox="true" data-group="${group.id}" data-folder-path="${escapeHtmlText(folder.path)}" ${folder.recommended ? "checked" : ""}>
            <span class="folder-label">${escapeHtmlText(folder.label)}</span>
          </label>`,
        )
        .join("");

      return `<div class="group-card">
        <div class="group-header">
          <label class="group-select">
            <input type="checkbox" class="group-check" data-group-checkbox="${group.id}" aria-label="${escapeHtmlText(group.title)}" ${checkedAttr}>
            <span class="group-copy">
              <span class="group-title-row">
                <span class="group-title">${escapeHtmlText(group.title)}</span>
                <span class="group-count">${escapeHtmlText(folderCountText)}</span>
              </span>
              <span class="group-sub">${escapeHtmlText(group.subtitle)}</span>
            </span>
          </label>
          <button type="button" class="expand-btn" data-toggle-group="${group.id}" data-expanded="false" aria-expanded="false" aria-label="Show ${escapeHtmlText(group.title)} folders">
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4.5 2.5L8 6L4.5 9.5" />
            </svg>
          </button>
        </div>
        <div class="group-folders" data-group-folders="${group.id}" hidden>
          ${folderItems}
        </div>
      </div>`;
    })
    .join("");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
  <title>Keep Spotlight fast</title>
  <style>
    ${desktopDialogAccentCss(accent)}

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

    .panel {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      padding: 16px 18px;
      gap: 12px;
      background: light-dark(rgba(250, 250, 252, 0.98), rgba(28, 29, 34, 0.98));
      border: 1px solid light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.14));
      color: light-dark(#14151a, #f4f5f7);
    }

    .top-bar {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      -webkit-app-region: drag;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }

    .header-icon {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      flex: 0 0 22px;
    }

    .header-icon-fallback {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      flex: 0 0 22px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--dialog-accent);
      color: var(--dialog-accent-text);
      font-size: 12px;
      font-weight: 700;
    }

    .title {
      font-size: 15px;
      font-weight: 600;
      line-height: 1.25;
      letter-spacing: -0.01em;
    }

    .lead {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.4;
      color: light-dark(rgba(20, 21, 26, 0.68), rgba(244, 245, 247, 0.68));
    }

    .close-btn {
      -webkit-app-region: no-drag;
      flex: 0 0 22px;
      width: 22px;
      height: 22px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 7px;
      border: 1px solid light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.12));
      background: light-dark(rgba(0, 0, 0, 0.04), rgba(255, 255, 255, 0.06));
      color: light-dark(rgba(20, 21, 26, 0.65), rgba(244, 245, 247, 0.65));
      cursor: pointer;
      font-size: 12px;
      padding: 0;
    }

    .groups {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-right: 2px;
    }

    .group-card {
      border-radius: 10px;
      border: 1px solid light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.1));
      background: light-dark(rgba(0, 0, 0, 0.025), rgba(255, 255, 255, 0.035));
      overflow: hidden;
    }

    .group-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 11px;
    }

    .group-select {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: flex-start;
      gap: 10px;
      cursor: pointer;
    }

    input[type="checkbox"] {
      accent-color: var(--dialog-accent);
      margin-top: 2px;
      width: 14px;
      height: 14px;
      flex: 0 0 14px;
      cursor: pointer;
    }

    .group-copy {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .group-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .group-title {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.25;
    }

    .group-count {
      font-size: 11px;
      line-height: 1.2;
      padding: 1px 6px;
      border-radius: 999px;
      background: light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.09));
      color: light-dark(rgba(20, 21, 26, 0.7), rgba(244, 245, 247, 0.72));
    }

    .group-sub {
      font-size: 11.5px;
      line-height: 1.3;
      color: light-dark(rgba(20, 21, 26, 0.62), rgba(244, 245, 247, 0.6));
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .expand-btn {
      flex: 0 0 24px;
      width: 24px;
      height: 24px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: light-dark(rgba(20, 21, 26, 0.6), rgba(244, 245, 247, 0.6));
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }

    .expand-btn:hover {
      background: light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.08));
    }

    .expand-btn[data-expanded="true"] svg {
      transform: rotate(90deg);
    }

    .group-folders {
      border-top: 1px solid light-dark(rgba(0, 0, 0, 0.07), rgba(255, 255, 255, 0.08));
      padding: 6px 11px 8px 34px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .group-folders[hidden] {
      display: none;
    }

    .folder-item {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 11.5px;
      line-height: 1.3;
      color: light-dark(rgba(20, 21, 26, 0.84), rgba(244, 245, 247, 0.84));
      cursor: pointer;
    }

    .folder-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
    }

    .footer {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      padding-top: 2px;
    }

    .btn-secondary {
      appearance: none;
      border-radius: 8px;
      border: 1px solid light-dark(rgba(0, 0, 0, 0.14), rgba(255, 255, 255, 0.16));
      background: transparent;
      color: inherit;
      font: 500 12.5px -apple-system, sans-serif;
      padding: 7px 13px;
      cursor: pointer;
    }

    .btn-primary {
      appearance: none;
      border: 0;
      border-radius: 8px;
      background: var(--dialog-accent);
      color: var(--dialog-accent-text);
      font: 500 12.5px -apple-system, sans-serif;
      padding: 7px 14px;
      cursor: pointer;
    }

    .btn-primary:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
  </style>
</head>
<body>
  <div class="panel">
    <div class="top-bar">
      <div class="brand">
        ${headerIcon}
        <div class="title">Keep Spotlight fast</div>
      </div>
      <button type="button" class="close-btn" data-action="skip" aria-label="Skip" title="Skip">✕</button>
    </div>
    <p class="lead">Exclude busy folders from Spotlight search.</p>
    <div class="groups">
      ${groupMarkup}
    </div>
    <div class="footer">
      <button type="button" class="btn-secondary" data-action="skip">Skip</button>
      <button type="button" class="btn-primary" data-action="proceed" ${initialCount === 0 ? "disabled" : ""}>${escapeHtmlText(initialLabel)}</button>
    </div>
  </div>
</body>
</html>`;
}

export function renderSpotlightDragHtml({
  paths,
  exclusionsReadable,
  accent = null,
}: {
  paths: readonly string[];
  exclusionsReadable: boolean;
  accent?: OmnyoDesktopWindowState["systemAccent"];
}): string {
  const countLabel =
    paths.length === 1 ? "1 folder" : `${paths.length} folders`;

  const subtitle = exclusionsReadable
    ? "Drop the tile onto the list, then click Done. Closes automatically."
    : "Drop the tile onto the list, then click Done.";

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
  <title>Drag ${escapeHtmlText(countLabel)} into Search Privacy</title>
  <style>
    ${desktopDialogAccentCss(accent)}
    ${MACOS_GUIDANCE_COMMON_CSS}

    .folder-badge {
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
      border-radius: 7px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--dialog-accent) 16%, transparent);
      color: var(--dialog-accent);
    }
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
      <div class="title">Search Privacy</div>
      <div class="subtitle">${escapeHtmlText(subtitle)}</div>
      <div class="panel-actions">
        <button type="button" class="check-btn" data-action="done">Done</button>
        ${!exclusionsReadable ? '<button type="button" class="finder-btn" data-action="verify">Check list</button>' : ""}
      </div>
    </div>
    <div class="drag-tile" data-drag-app-tile="true" draggable="true" role="img" aria-label="Drag ${escapeHtmlText(countLabel)} into Search Privacy">
      <div class="folder-badge" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z" />
        </svg>
      </div>
      <div class="tile-meta">
        <div class="tile-name">${escapeHtmlText(countLabel)}</div>
        <div class="tile-hint">Drag all at once</div>
      </div>
      <svg class="grip" width="10" height="14" viewBox="0 0 10 14" aria-hidden="true">
        <line x1="1" y1="2" x2="9" y2="2" />
        <line x1="1" y1="7" x2="9" y2="7" />
        <line x1="1" y1="12" x2="9" y2="12" />
      </svg>
    </div>
    <button type="button" class="close-btn" data-action="done" aria-label="Done" title="Done">✕</button>
  </div>
</body>
</html>`;
}

function centeredChooseBounds(
  workArea: Electron.Rectangle,
): Electron.Rectangle {
  const width = Math.min(SPOTLIGHT_CHOOSE_PANEL_WIDTH, workArea.width);
  const height = Math.min(SPOTLIGHT_CHOOSE_PANEL_HEIGHT, workArea.height);

  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  };
}

function bottomLeftDragBounds(
  workArea: Electron.Rectangle,
): Electron.Rectangle {
  const width = Math.min(MACOS_GUIDANCE_PANEL_WIDTH, workArea.width);
  const height = Math.min(MACOS_GUIDANCE_PANEL_HEIGHT, workArea.height);

  return {
    x: workArea.x + 12,
    y: Math.max(workArea.y + 12, workArea.y + workArea.height - height - 12),
    width,
    height,
  };
}

export function openMacosSpotlightPanel({
  profileDir,
  inputPath,
  preloadPath,
  iconPath,
  onClosed,
  homeDir = homedir(),
  isDirectory,
}: {
  profileDir: string;
  inputPath: string;
  preloadPath: string;
  iconPath: string;
  onClosed: (outcome: SpotlightPanelOutcome) => void;
  homeDir?: string;
  isDirectory?: (targetPath: string) => boolean;
}): { dismiss: () => void } {
  const input = readValidatedSpotlightPanelInput({
    profileDir,
    inputPath,
    homeDir,
    isDirectory,
  });

  if (input.folders.length === 0) {
    onClosed("skip");

    return { dismiss: () => {} };
  }

  let state: SpotlightPanelState = {
    kind: "choose",
    allowedPaths: new Set(input.folders.map((folder) => folder.path)),
  };

  let outcome: SpotlightPanelOutcome = "skip";

  const accent = readSystemAccent();
  const { dataUrl } = loadMacosGuidanceIcon(iconPath);
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  const win = new BrowserWindow({
    ...centeredChooseBounds(display.workArea),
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
    show: false,
    title: "Keep Spotlight fast",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: preloadPath,
      sandbox: true,
    },
  });

  registerAuxiliaryWindowContextMenu(win);
  const webContentsId = win.webContents.id;
  let closed = false;

  const handleProceed = (event: IpcMainEvent, rawSelected: unknown) => {
    if (event.sender.id !== webContentsId || state.kind !== "choose") return;

    if (!Array.isArray(rawSelected)) return;

    const deduped: string[] = [];
    const seen = new Set<string>();

    for (const entry of rawSelected) {
      if (typeof entry !== "string" || seen.has(entry)) continue;

      if (!state.allowedPaths.has(entry)) continue;

      seen.add(entry);
      deduped.push(entry);
    }

    if (deduped.length === 0) return;

    state = { kind: "drag", paths: deduped };
    outcome = "done";

    try {
      writeSpotlightSelectedPathsAtomically(profileDir, deduped);
    } catch {
      failed();

      return;
    }

    const activeDisplay = screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    );

    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.setBounds(bottomLeftDragBounds(activeDisplay.workArea));

    const dragHtml = renderSpotlightDragHtml({
      paths: deduped,
      exclusionsReadable: input.exclusionsReadable,
      accent,
    });

    void Promise.all([
      win.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(dragHtml)}`,
      ),
      shell.openExternal(MACOS_SPOTLIGHT_SETTINGS_URL),
    ])
      .then(() => {
        if (!win.isDestroyed()) win.showInactive();
      })
      .catch(failed);
  };

  const handleAction = (event: IpcMainEvent, action: unknown) => {
    if (event.sender.id !== webContentsId) return;

    if (action === "skip" && state.kind === "choose") {
      outcome = "skip";
    } else if (action === "done" && state.kind === "drag") {
      outcome = "done";
    } else if (
      action === "verify" &&
      state.kind === "drag" &&
      !input.exclusionsReadable
    ) {
      outcome = "verify";
    } else {
      return;
    }

    dismiss();
  };

  const handleStartDrag = (event: IpcMainEvent) => {
    if (event.sender.id !== webContentsId || state.kind !== "drag") return;

    if (
      !startSpotlightDragForPaths({
        sender: event.sender,
        rawPaths: state.paths,
        iconPath,
      })
    ) {
      failed();
    }
  };

  const removeListeners = () => {
    ipcMain.removeListener(
      OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
      handleProceed,
    );
    ipcMain.removeListener(
      OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL,
      handleAction,
    );
    ipcMain.removeListener(
      OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL,
      handleStartDrag,
    );
  };

  const dismiss = () => {
    removeListeners();

    if (!win.isDestroyed()) win.close();
  };

  const failed = () => {
    if (closed) return;

    outcome = "unavailable";
    dismiss();
  };

  ipcMain.on(
    OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_PROCEED_CHANNEL,
    handleProceed,
  );
  ipcMain.on(OMNYO_DESKTOP_MACOS_SPOTLIGHT_PANEL_ACTION_CHANNEL, handleAction);
  ipcMain.on(OMNYO_DESKTOP_MACOS_GUIDANCE_START_DRAG_CHANNEL, handleStartDrag);

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("data:text/html")) event.preventDefault();
  });
  win.webContents.once("preload-error", failed);
  win.webContents.once("render-process-gone", failed);

  const timeout = setTimeout(dismiss, 600_000);

  let shown = false;

  const showOnce = () => {
    if (shown || win.isDestroyed()) return;

    shown = true;
    win.show();
  };

  win.once("ready-to-show", showOnce);
  win.webContents.once("did-finish-load", showOnce);

  win.on("closed", () => {
    closed = true;
    clearTimeout(timeout);
    removeListeners();
    onClosed(outcome);
  });

  const chooseHtml = renderSpotlightChooseHtml({
    folders: input.folders,
    iconDataUrl: dataUrl,
    accent,
  });

  void win
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(chooseHtml)}`)
    .catch(failed);

  return { dismiss };
}
