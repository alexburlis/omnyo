import {
  BrowserWindow,
  WebContentsView,
  ipcMain,
  type IpcMainEvent,
} from "electron";
import {
  clampOmnyoDesktopBrowserViewBounds,
  omnyoDesktopToastOverlayEventSchema,
  type OmnyoDesktopBrowserViewBounds,
  type OmnyoDesktopToastOverlayState,
  type OmnyoDesktopWindowPalette,
} from "@omnyo/desktop-contract";
import { registerDesktopContextMenu } from "./desktop-context-menu.js";
import { TRANSPARENT_WINDOW_BACKGROUND } from "./desktop-document-theme.js";
import { OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL } from "./desktop-update-ipc.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
} from "./toast-overlay-ipc.js";
import { createToastOverlayViewUrl } from "./toast-overlay-view.js";

const TOAST_OVERLAY_IDLE_DISPOSE_MS = 60_000;

export interface ToastOverlayHostWebContents {
  id: number;
  focus(): void;
  getZoomFactor?(): number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface ToastOverlayHostContentView {
  addChildView(view: WebContentsView): void;
  removeChildView(view: WebContentsView): void;
}

export interface ToastOverlayHostWindow {
  contentView: ToastOverlayHostContentView;
  getContentBounds(): OmnyoDesktopBrowserViewBounds;
  isDestroyed(): boolean;
  webContents: ToastOverlayHostWebContents;
}

export interface DesktopToastOverlayManager {
  sync(
    hostWindow: ToastOverlayHostWindow,
    state: OmnyoDesktopToastOverlayState | null,
  ): void;
  setWindowPalette(hostId: number, palette: OmnyoDesktopWindowPalette): void;
  raise(hostId: number): void;
  clear(hostWindow: ToastOverlayHostWindow): void;
  releaseWindow(hostWebContentsId: number): void;
  destroyAll(): void;
}

export interface CreateDesktopToastOverlayManagerArgs {
  preloadPath: string;
  onRaised?: (hostId: number) => void;
}

interface ToastOverlayEntry {
  hostWebContentsId: number;
  hostWindow: ToastOverlayHostWindow;
  view: WebContentsView;
  viewWebContentsId: number;
  attached: boolean;
  loaded: boolean;
  visible: boolean;
  hovered: boolean;
  lastAppliedBounds: OmnyoDesktopBrowserViewBounds | null;
  lastZoomFactor: number | null;
  latestState: OmnyoDesktopToastOverlayState | null;
  idleDisposeTimer: ReturnType<typeof setTimeout> | null;
}

function overlayBoundsEqual(
  a: OmnyoDesktopBrowserViewBounds | null,
  b: OmnyoDesktopBrowserViewBounds,
): boolean {
  return (
    a !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function createToastOverlayView(preloadPath: string): WebContentsView {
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

function clampOverlayBounds(
  hostWindow: ToastOverlayHostWindow,
  bounds: OmnyoDesktopBrowserViewBounds,
): OmnyoDesktopBrowserViewBounds {
  const contentBounds = hostWindow.getContentBounds();

  return clampOmnyoDesktopBrowserViewBounds({
    bounds,
    viewport: { width: contentBounds.width, height: contentBounds.height },
  });
}

export function createDesktopToastOverlayManager({
  preloadPath,
  onRaised,
}: CreateDesktopToastOverlayManagerArgs): DesktopToastOverlayManager {
  const entriesByHostId = new Map<number, ToastOverlayEntry>();
  const entriesByViewId = new Map<number, ToastOverlayEntry>();
  const palettes = new Map<number, OmnyoDesktopWindowPalette>();

  function clearIdleDisposeTimer(entry: ToastOverlayEntry): void {
    if (entry.idleDisposeTimer !== null) {
      clearTimeout(entry.idleDisposeTimer);
      entry.idleDisposeTimer = null;
    }
  }

  function syncZoom(entry: ToastOverlayEntry): void {
    const hostZoom = entry.hostWindow.webContents.getZoomFactor?.() ?? 1;

    if (entry.lastZoomFactor === hostZoom) return;
    entry.lastZoomFactor = hostZoom;

    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.setZoomFactor?.(hostZoom);
    }
  }

  function resetHover(entry: ToastOverlayEntry): void {
    if (!entry.hovered) return;
    entry.hovered = false;

    if (!entry.hostWindow.webContents.isDestroyed()) {
      entry.hostWindow.webContents.send(
        OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
        { type: "hover", hovered: false },
      );
    }
  }

  function returnFocusIfOwned(entry: ToastOverlayEntry): void {
    if (
      entry.view.webContents.isFocused?.() &&
      !entry.hostWindow.webContents.isDestroyed()
    ) {
      entry.hostWindow.webContents.focus();
    }
  }

  function presentEntry(
    entry: ToastOverlayEntry,
    state: OmnyoDesktopToastOverlayState,
  ): void {
    const clamped = clampOverlayBounds(entry.hostWindow, state.bounds);

    if (clamped.width <= 0 || clamped.height <= 0 || state.items.length === 0) {
      hideEntry(entry);

      return;
    }

    if (!entry.attached && !entry.hostWindow.isDestroyed()) {
      entry.hostWindow.contentView.addChildView(entry.view);
      entry.attached = true;
    }

    syncZoom(entry);

    if (!overlayBoundsEqual(entry.lastAppliedBounds, clamped)) {
      entry.lastAppliedBounds = clamped;
      entry.view.setBounds(clamped);
    }

    entry.view.setVisible(true);

    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.send(
        OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
        { ...state, bounds: clamped },
      );
    }

    onRaised?.(entry.hostWebContentsId);
  }

  function hideEntry(entry: ToastOverlayEntry): void {
    entry.visible = false;
    entry.lastAppliedBounds = null;
    entry.latestState = null;
    resetHover(entry);
    returnFocusIfOwned(entry);
    entry.view.setVisible(false);

    if (entry.attached && !entry.hostWindow.isDestroyed()) {
      entry.hostWindow.contentView.removeChildView(entry.view);
      entry.attached = false;
    }

    clearIdleDisposeTimer(entry);

    const timer = setTimeout(() => {
      entry.idleDisposeTimer = null;

      if (!entry.visible) {
        destroyEntry(entry);
      }
    }, TOAST_OVERLAY_IDLE_DISPOSE_MS);

    timer.unref?.();
    entry.idleDisposeTimer = timer;
  }

  function destroyEntry(entry: ToastOverlayEntry): void {
    clearIdleDisposeTimer(entry);
    resetHover(entry);
    entriesByHostId.delete(entry.hostWebContentsId);
    entriesByViewId.delete(entry.viewWebContentsId);

    if (entry.attached && !entry.hostWindow.isDestroyed()) {
      entry.hostWindow.contentView.removeChildView(entry.view);
      entry.attached = false;
    }

    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  }

  function ensureEntry(
    hostWindow: ToastOverlayHostWindow,
    initialBounds: OmnyoDesktopBrowserViewBounds,
  ): ToastOverlayEntry {
    const existing = entriesByHostId.get(hostWindow.webContents.id);

    if (existing !== undefined) {
      existing.hostWindow = hostWindow;

      return existing;
    }

    const view = createToastOverlayView(preloadPath);
    const hostId = hostWindow.webContents.id;
    const initialPalette = palettes.get(hostId);
    view.setBackgroundColor(TRANSPARENT_WINDOW_BACKGROUND);
    view.setVisible(false);
    view.setBounds(initialBounds);
    view.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => {
      event.preventDefault();
    });

    const entry: ToastOverlayEntry = {
      hostWebContentsId: hostId,
      hostWindow,
      view,
      viewWebContentsId: view.webContents.id,
      attached: false,
      loaded: false,
      visible: false,
      hovered: false,
      lastAppliedBounds: initialBounds,
      lastZoomFactor: null,
      latestState: null,
      idleDisposeTimer: null,
    };

    view.webContents.once("did-finish-load", () => {
      if (entriesByHostId.get(hostId) !== entry) return;
      entry.loaded = true;
      const currentPalette = palettes.get(hostId);

      if (
        currentPalette &&
        currentPalette !== initialPalette &&
        !view.webContents.isDestroyed()
      ) {
        view.webContents.send(
          OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
          currentPalette,
        );
      }

      if (entry.visible && entry.latestState !== null) {
        presentEntry(entry, entry.latestState);
      }
    });

    registerDesktopContextMenu({
      window: hostWindow instanceof BrowserWindow ? hostWindow : undefined,
      webContents: view.webContents,
      mode: "panel",
      getViewOffset: () => entry.view.getBounds(),
    });
    void view.webContents.loadURL(createToastOverlayViewUrl(initialPalette));
    entriesByHostId.set(hostId, entry);
    entriesByViewId.set(view.webContents.id, entry);

    return entry;
  }

  function handleViewEvent(event: IpcMainEvent, payload: unknown): void {
    const entry = entriesByViewId.get(event.sender.id);

    if (entry === undefined) {
      return;
    }

    const parsed = omnyoDesktopToastOverlayEventSchema.safeParse(payload);

    if (!parsed.success) {
      return;
    }

    if (parsed.data.type === "hover") {
      entry.hovered = parsed.data.hovered;
    }

    if (!entry.hostWindow.webContents.isDestroyed()) {
      entry.hostWindow.webContents.send(
        OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
        parsed.data,
      );
    }

    if (parsed.data.type !== "hover" && parsed.data.type !== "size") {
      returnFocusIfOwned(entry);
    }
  }

  ipcMain.on(OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL, handleViewEvent);

  return {
    sync(hostWindow, state) {
      const hostId = hostWindow.webContents.id;

      if (state === null || state.items.length === 0) {
        const existing = entriesByHostId.get(hostId);

        if (existing !== undefined) {
          hideEntry(existing);
        }

        return;
      }

      const clamped = clampOverlayBounds(hostWindow, state.bounds);

      if (clamped.width <= 0 || clamped.height <= 0) {
        const existing = entriesByHostId.get(hostId);

        if (existing !== undefined) {
          hideEntry(existing);
        }

        return;
      }

      const entry = ensureEntry(hostWindow, clamped);
      clearIdleDisposeTimer(entry);
      entry.visible = true;
      entry.latestState = state;

      if (!entry.loaded) {
        return;
      }

      presentEntry(entry, state);
    },
    setWindowPalette(hostId, palette) {
      palettes.set(hostId, palette);
      const entry = entriesByHostId.get(hostId);

      if (
        entry &&
        entry.loaded &&
        !entry.view.webContents.isDestroyed() &&
        !entry.view.webContents.isLoadingMainFrame?.()
      ) {
        entry.view.webContents.send(
          OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
          palette,
        );
      }
    },
    raise(hostId) {
      const entry = entriesByHostId.get(hostId);

      if (entry?.visible && entry.loaded && !entry.hostWindow.isDestroyed()) {
        entry.hostWindow.contentView.addChildView(entry.view);
        entry.attached = true;
        onRaised?.(hostId);
      }
    },
    clear(hostWindow) {
      const entry = entriesByHostId.get(hostWindow.webContents.id);

      if (entry !== undefined) {
        hideEntry(entry);
      }
    },
    releaseWindow(hostWebContentsId) {
      palettes.delete(hostWebContentsId);
      const entry = entriesByHostId.get(hostWebContentsId);

      if (entry !== undefined) {
        destroyEntry(entry);
      }
    },
    destroyAll() {
      palettes.clear();

      for (const entry of [...entriesByHostId.values()]) {
        destroyEntry(entry);
      }
    },
  };
}
