import {
  BrowserWindow,
  WebContentsView,
  ipcMain,
  type IpcMainEvent,
} from "electron";
import { registerDesktopContextMenu } from "./desktop-context-menu.js";

import { TRANSPARENT_WINDOW_BACKGROUND } from "./desktop-document-theme.js";
import { OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL } from "./desktop-update-ipc.js";
import type { z } from "zod";
import {
  OMNYO_DESKTOP_FIND_BAR_ACTIVATE_CHANNEL,
  OMNYO_DESKTOP_FIND_BAR_CLOSE_CHANNEL,
  OMNYO_DESKTOP_FIND_BAR_QUERY_CHANNEL,
  OMNYO_DESKTOP_FIND_BAR_RESULT_CHANNEL,
  OMNYO_DESKTOP_FIND_BAR_STEP_CHANNEL,
  findBarQueryRequestSchema,
  findBarStepRequestSchema,
  type FindBarResult,
} from "./find-bar-ipc.js";
import {
  FIND_BAR_VIEW_HEIGHT,
  FIND_BAR_VIEW_WIDTH,
  createFindBarViewUrl,
} from "./find-bar-view.js";
import type { TrustedIpcRegistrar } from "./desktop-ipc-sender.js";
import {
  omnyoDesktopWindowPaletteSchema,
  type OmnyoDesktopWindowFindRequest,
  type OmnyoDesktopWindowPalette,
} from "@omnyo/desktop-contract";

export interface FindViewBounds {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface FindViewHostWebContents {
  id: number;
  focus(): void;
  isDestroyed(): boolean;
  findInPage(
    text: string,
    options: { findNext: boolean; forward: boolean },
  ): number;
  stopFindInPage(action: "clearSelection"): void;
  on(
    event: "found-in-page",
    listener: (
      event: unknown,
      result: {
        requestId: number;
        activeMatchOrdinal: number;
        matches: number;
      },
    ) => void,
  ): void;
}

export interface FindViewHostContentView {
  addChildView(view: WebContentsView): void;
  removeChildView(view: WebContentsView): void;
}

export interface FindViewHostWindow {
  contentView: FindViewHostContentView;
  getContentBounds(): FindViewBounds;
  isDestroyed(): boolean;
  webContents: FindViewHostWebContents;
}

export interface DesktopFindViewManager {
  open(
    hostWindow: FindViewHostWindow,
    request: OmnyoDesktopWindowFindRequest,
  ): void;
  setWindowPalette(hostId: number, palette: OmnyoDesktopWindowPalette): void;
  raise(hostId: number): void;
  setOccluded(hostId: number, occluded: boolean): void;
  close(hostWindow: FindViewHostWindow): void;
  layout(hostWindow: FindViewHostWindow): void;
  releaseWindow(hostWebContentsId: number): void;
  destroyAll(): void;
}

export interface CreateDesktopFindViewManagerArgs {
  onBounds?: (hostId: number, bounds: FindViewBounds | null) => void;
  preloadPath: string;
}

const FIND_VIEW_IDLE_DISPOSE_MS = 60_000;

interface FindViewEntry {
  activeRequestId: number | null;
  hostWebContentsId: number;
  hostWindow: FindViewHostWindow;
  idleDisposeTimer: ReturnType<typeof setTimeout> | null;
  lastBounds: FindViewBounds | null;
  query: string;
  topOffset: number;
  view: WebContentsView;
  viewWebContentsId: number;
  visible: boolean;
}

function findViewBoundsEqual(
  a: FindViewBounds | null,
  b: FindViewBounds,
): boolean {
  return (
    a !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function createFindBarView(preloadPath: string): WebContentsView {
  return new WebContentsView({
    webPreferences: {
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      transparent: true,
    },
  });
}

export function findBarViewBounds(
  contentBounds: FindViewBounds,
  topOffset: number,
): FindViewBounds {
  const height = Math.min(FIND_BAR_VIEW_HEIGHT, contentBounds.height);

  return {
    x: Math.max(0, contentBounds.width - FIND_BAR_VIEW_WIDTH),
    y: Math.max(0, Math.min(topOffset, contentBounds.height - height)),
    width: Math.min(FIND_BAR_VIEW_WIDTH, contentBounds.width),
    height,
  };
}

export function registerDesktopWindowPaletteIpc(
  trustedIpc: Pick<TrustedIpcRegistrar, "on">,
  manager:
    | Pick<DesktopFindViewManager, "setWindowPalette">
    | readonly Pick<DesktopFindViewManager, "setWindowPalette">[],
): void {
  const managers = Array.isArray(manager) ? manager : [manager];

  trustedIpc.on(
    OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
    (event, payload: unknown) => {
      const parsed = omnyoDesktopWindowPaletteSchema.safeParse(payload);

      if (!parsed.success) return;

      for (const target of managers) {
        target.setWindowPalette(event.sender.id, parsed.data);
      }
    },
  );
}

export function createDesktopFindViewManager({
  preloadPath,
  onBounds,
}: CreateDesktopFindViewManagerArgs): DesktopFindViewManager {
  const entriesByHostId = new Map<number, FindViewEntry>();
  const entriesByViewId = new Map<number, FindViewEntry>();
  const palettes = new Map<number, OmnyoDesktopWindowPalette>();
  const observedHostIds = new Set<number>();

  function observeHost(hostWindow: FindViewHostWindow): void {
    if (observedHostIds.has(hostWindow.webContents.id)) {
      return;
    }

    observedHostIds.add(hostWindow.webContents.id);
    hostWindow.webContents.on("found-in-page", (_event, result) => {
      const entry = entriesByHostId.get(hostWindow.webContents.id);

      if (
        entry === undefined ||
        entry.activeRequestId !== result.requestId ||
        entry.view.webContents.isDestroyed()
      ) {
        return;
      }

      entry.view.webContents.send(OMNYO_DESKTOP_FIND_BAR_RESULT_CHANNEL, {
        activeMatchOrdinal: Math.max(0, result.activeMatchOrdinal),
        matches: Math.max(0, result.matches),
      } satisfies FindBarResult);
    });
  }

  function ensureEntry(hostWindow: FindViewHostWindow): FindViewEntry {
    const existing = entriesByHostId.get(hostWindow.webContents.id);

    if (existing !== undefined) {
      return existing;
    }

    const view = createFindBarView(preloadPath);
    const hostId = hostWindow.webContents.id;
    const initialPalette = palettes.get(hostId);
    view.setBackgroundColor(TRANSPARENT_WINDOW_BACKGROUND);
    view.webContents.once("did-finish-load", () => {
      const current = palettes.get(hostId);

      if (
        current &&
        current !== initialPalette &&
        !view.webContents.isDestroyed()
      ) {
        view.webContents.send(
          OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
          current,
        );
      }
    });

    const entry: FindViewEntry = {
      activeRequestId: null,
      hostWebContentsId: hostWindow.webContents.id,
      hostWindow,
      idleDisposeTimer: null,
      lastBounds: null,
      query: "",
      topOffset: 0,
      view,
      viewWebContentsId: view.webContents.id,
      visible: false,
    };

    registerDesktopContextMenu({
      window: hostWindow instanceof BrowserWindow ? hostWindow : undefined,
      webContents: view.webContents,
      mode: "find-bar",
      getViewOffset: () => entry.view.getBounds(),
      fallback: {
        label: "Close Find",
        click: () => {
          if (entry.visible && !view.webContents.isDestroyed())
            closeEntry(entry);
        },
      },
    });
    void view.webContents.loadURL(createFindBarViewUrl(initialPalette));
    entriesByHostId.set(hostWindow.webContents.id, entry);
    entriesByViewId.set(view.webContents.id, entry);
    hostWindow.contentView.addChildView(view);
    observeHost(hostWindow);

    return entry;
  }

  function layoutEntry(entry: FindViewEntry): void {
    const bounds = findBarViewBounds(
      entry.hostWindow.getContentBounds(),
      entry.topOffset,
    );

    if (findViewBoundsEqual(entry.lastBounds, bounds)) {
      return;
    }

    entry.lastBounds = bounds;
    entry.view.setBounds(bounds);
    onBounds?.(entry.hostWebContentsId, bounds);
  }

  function stopFind(entry: FindViewEntry): void {
    entry.activeRequestId = null;

    if (!entry.hostWindow.webContents.isDestroyed()) {
      entry.hostWindow.webContents.stopFindInPage("clearSelection");
    }
  }

  function clearIdleDisposeTimer(entry: FindViewEntry): void {
    if (entry.idleDisposeTimer !== null) {
      clearTimeout(entry.idleDisposeTimer);
      entry.idleDisposeTimer = null;
    }
  }

  function closeEntry(entry: FindViewEntry): void {
    stopFind(entry);
    entry.visible = false;
    entry.lastBounds = null;
    onBounds?.(entry.hostWebContentsId, null);
    entry.view.setVisible(false);

    if (!entry.hostWindow.webContents.isDestroyed()) {
      entry.hostWindow.webContents.focus();
    }

    clearIdleDisposeTimer(entry);

    const timer = setTimeout(() => {
      entry.idleDisposeTimer = null;

      if (!entry.visible) {
        destroyEntry(entry);
      }
    }, FIND_VIEW_IDLE_DISPOSE_MS);

    timer.unref?.();
    entry.idleDisposeTimer = timer;
  }

  function destroyEntry(entry: FindViewEntry): void {
    clearIdleDisposeTimer(entry);
    entriesByHostId.delete(entry.hostWebContentsId);
    entriesByViewId.delete(entry.viewWebContentsId);
    observedHostIds.delete(entry.hostWebContentsId);

    if (!entry.hostWindow.isDestroyed()) {
      entry.hostWindow.contentView.removeChildView(entry.view);
    }

    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  }

  function entryForEvent(event: IpcMainEvent): FindViewEntry | null {
    return entriesByViewId.get(event.sender.id) ?? null;
  }

  function registerViewCommand<T>(
    channel: string,
    schema: z.ZodType<T>,
    run: (args: { entry: FindViewEntry; request: T }) => void,
  ): void {
    ipcMain.on(channel, (event, payload: unknown) => {
      const entry = entryForEvent(event);

      if (entry === null) {
        return;
      }

      const parsed = schema.safeParse(payload);

      if (!parsed.success) {
        return;
      }

      run({ entry, request: parsed.data });
    });
  }

  registerViewCommand(
    OMNYO_DESKTOP_FIND_BAR_QUERY_CHANNEL,
    findBarQueryRequestSchema,
    ({ entry, request }) => {
      entry.query = request.text;

      if (request.text.length === 0) {
        stopFind(entry);

        return;
      }

      entry.activeRequestId = entry.hostWindow.webContents.findInPage(
        request.text,
        { forward: true, findNext: true },
      );
    },
  );

  registerViewCommand(
    OMNYO_DESKTOP_FIND_BAR_STEP_CHANNEL,
    findBarStepRequestSchema,
    ({ entry, request }) => {
      if (entry.query.length === 0) {
        return;
      }

      entry.activeRequestId = entry.hostWindow.webContents.findInPage(
        entry.query,
        { forward: request.forward, findNext: false },
      );
    },
  );

  ipcMain.on(OMNYO_DESKTOP_FIND_BAR_CLOSE_CHANNEL, (event) => {
    const entry = entryForEvent(event);

    if (entry === null) {
      return;
    }

    closeEntry(entry);
  });

  return {
    open(hostWindow, request) {
      const entry = ensureEntry(hostWindow);
      clearIdleDisposeTimer(entry);
      entry.topOffset = request.topOffset;
      hostWindow.contentView.removeChildView(entry.view);
      hostWindow.contentView.addChildView(entry.view);
      layoutEntry(entry);
      entry.visible = true;
      entry.view.setVisible(true);
      entry.view.webContents.focus();
      entry.view.webContents.send(OMNYO_DESKTOP_FIND_BAR_ACTIVATE_CHANNEL);
    },
    setWindowPalette(hostId, palette) {
      palettes.set(hostId, palette);
      const view = entriesByHostId.get(hostId)?.view;

      if (
        view &&
        !view.webContents.isDestroyed() &&
        !view.webContents.isLoadingMainFrame()
      ) {
        view.webContents.send(
          OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
          palette,
        );
      }
    },
    raise(hostId) {
      const entry = entriesByHostId.get(hostId);

      if (entry?.visible) entry.hostWindow.contentView.addChildView(entry.view);
    },
    setOccluded(hostId, occluded) {
      const entry = entriesByHostId.get(hostId);

      if (!entry?.visible) return;
      const transferFocus = occluded && entry.view.webContents.isFocused();
      entry.view.setVisible(!occluded);

      if (transferFocus) {
        entry.hostWindow.webContents.focus();
      }
    },
    close(hostWindow) {
      const entry = entriesByHostId.get(hostWindow.webContents.id);

      if (entry === undefined || !entry.visible) {
        return;
      }

      closeEntry(entry);
    },
    layout(hostWindow) {
      const entry = entriesByHostId.get(hostWindow.webContents.id);

      if (entry === undefined || !entry.visible) {
        return;
      }

      layoutEntry(entry);
    },
    releaseWindow(hostWebContentsId) {
      palettes.delete(hostWebContentsId);
      const entry = entriesByHostId.get(hostWebContentsId);

      if (entry === undefined) {
        return;
      }

      destroyEntry(entry);
    },
    destroyAll() {
      palettes.clear();

      for (const entry of [...entriesByHostId.values()]) {
        destroyEntry(entry);
      }
    },
  };
}
