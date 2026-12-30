import {
  desktopPaletteTokens,
  omnyoDesktopWindowPaletteSchema,
  type OmnyoDesktopToastOverlayState,
} from "@omnyo/desktop-contract";
import type { WebContentsView } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL } from "../src/desktop-update-ipc.js";
import {
  createDesktopToastOverlayManager,
  type ToastOverlayHostContentView,
  type ToastOverlayHostWindow,
} from "../src/desktop-toast-overlay-view.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
} from "../src/toast-overlay-ipc.js";

const electronMock = vi.hoisted(() => {
  interface FakeIpcEvent {
    sender: { id: number };
  }

  type FakeIpcListener = (event: FakeIpcEvent, payload: unknown) => void;

  const listeners = new Map<string, FakeIpcListener>();

  class FakeWebContentsView {
    public bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null = null;
    public readonly boundsCalls: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];

    public visible: boolean | null = null;
    public destroyed = false;
    public focused = false;
    public loading = true;
    public zoomFactor = 1;
    public html = "";
    public finishLoad?: () => void;
    public readonly sendCalls: { channel: string; payload?: unknown }[] = [];
    public readonly webContents;

    constructor() {
      const id = 100 + createdViews.length;

      this.webContents = {
        id,
        on: vi.fn(),
        focus: vi.fn(),
        isDestroyed: () => this.destroyed,
        isFocused: () => this.focused,
        isLoadingMainFrame: () => this.loading,
        setWindowOpenHandler: vi.fn(),
        setZoomFactor: (zoom: number) => {
          this.zoomFactor = zoom;
        },
        send: (channel: string, payload?: unknown) => {
          this.sendCalls.push({ channel, payload });
        },
        once: (_event: "did-finish-load", listener: () => void) => {
          this.finishLoad = () => {
            this.loading = false;
            listener();
          };
        },
        loadURL: async (url: string) => {
          this.html = decodeURIComponent(url);
        },
        close: () => {
          this.destroyed = true;
        },
      };
    }

    setBackgroundColor(): void {}

    getBounds(): { x: number; y: number; width: number; height: number } {
      return this.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
    }

    setBounds(bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    }): void {
      this.bounds = bounds;
      this.boundsCalls.push(bounds);
    }

    setVisible(visible: boolean): void {
      this.visible = visible;
    }
  }

  const createdViews: FakeWebContentsView[] = [];

  return {
    createdViews,
    listeners,
    WebContentsView: class extends FakeWebContentsView {
      constructor() {
        super();
        createdViews.push(this);
      }
    },
    ipcMain: {
      on(channel: string, listener: FakeIpcListener): void {
        listeners.set(channel, listener);
      },
    },
  };
});

vi.mock("electron", () => ({
  BrowserWindow: class {},
  Menu: {
    buildFromTemplate() {
      return { popup: vi.fn() };
    },
  },
  ipcMain: electronMock.ipcMain,
  WebContentsView: electronMock.WebContentsView,
}));

class FakeContentView implements ToastOverlayHostContentView {
  public readonly views: object[] = [];

  addChildView(view: WebContentsView): void {
    this.removeChildView(view);
    this.views.push(view);
  }

  removeChildView(view: WebContentsView): void {
    const index = this.views.indexOf(view);

    if (index >= 0) this.views.splice(index, 1);
  }
}

class FakeHostWindow implements ToastOverlayHostWindow {
  private destroyed = false;
  public zoom = 1;
  public readonly contentView = new FakeContentView();
  public readonly sendCalls: { channel: string; payload?: unknown }[] = [];
  public focusCount = 0;
  public readonly webContents;

  constructor(id = 7) {
    this.webContents = {
      id,
      focus: () => {
        this.focusCount += 1;
      },
      getZoomFactor: () => this.zoom,
      isDestroyed: () => this.destroyed,
      send: (channel: string, payload?: unknown) => {
        this.sendCalls.push({ channel, payload });
      },
    };
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getContentBounds() {
    return { x: 0, y: 0, width: 1200, height: 800 };
  }
}

function makeState(
  overrides: Partial<OmnyoDesktopToastOverlayState> = {},
): OmnyoDesktopToastOverlayState {
  return {
    bounds: { x: 850, y: 60, width: 340, height: 120 },
    items: [
      {
        key: "toast-1",
        variant: "sonner",
        tone: "default",
        title: "Finished",
        description: "Done",
        actions: [{ index: 0, label: "Open chat", emphasis: "soft" }],
        dismissible: true,
        hasCloseButton: false,
        x: 12,
        y: 12,
        width: 316,
        height: 64,
        opacity: 1,
      },
    ],
    ...overrides,
  };
}

describe("createDesktopToastOverlayManager", () => {
  beforeEach(() => {
    electronMock.listeners.clear();
    electronMock.createdViews.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates lazily, replays palette and latest state on load, clamps bounds, and syncs zoom", () => {
    const host = new FakeHostWindow();
    const onRaised = vi.fn();

    const manager = createDesktopToastOverlayManager({
      preloadPath: "/tmp/toast-overlay-preload.cjs",
      onRaised,
    });

    manager.sync(host, null);
    expect(electronMock.createdViews).toHaveLength(0);

    const dark = omnyoDesktopWindowPaletteSchema.parse({
      scheme: "dark",
      colors: Object.fromEntries(
        desktopPaletteTokens.map((key) => [key, "#252529ff"]),
      ),
    });

    const light = {
      scheme: "light" as const,
      colors: { ...dark.colors, popover: "#edededff" },
    };

    manager.setWindowPalette(7, dark);
    host.zoom = 1.25;
    manager.sync(
      host,
      makeState({ bounds: { x: 1000, y: -20, width: 400, height: 150 } }),
    );
    expect(electronMock.createdViews).toHaveLength(1);
    const view = electronMock.createdViews[0]!;
    expect(host.contentView.views).toEqual([]);
    expect(view.visible).toBe(false);

    manager.setWindowPalette(7, light);
    expect(view.sendCalls).toHaveLength(0);

    view.finishLoad?.();
    expect(view.zoomFactor).toBe(1.25);
    expect(view.bounds).toEqual({ x: 1000, y: 0, width: 200, height: 130 });
    expect(view.visible).toBe(true);
    expect(host.contentView.views).toEqual([view]);
    expect(onRaised).toHaveBeenCalledWith(7);
    expect(view.sendCalls).toEqual([
      { channel: OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL, payload: light },
      {
        channel: OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
        payload: expect.objectContaining({
          bounds: { x: 1000, y: 0, width: 200, height: 130 },
        }),
      },
    ]);

    manager.raise(7);
    expect(onRaised).toHaveBeenCalledTimes(2);
  });

  it("forwards owned events, returns focus after action, and resets hover on hide", () => {
    const host = new FakeHostWindow();

    const manager = createDesktopToastOverlayManager({
      preloadPath: "/tmp/toast-overlay-preload.cjs",
    });

    manager.sync(host, makeState());
    const view = electronMock.createdViews[0]!;
    view.finishLoad?.();
    view.focused = true;

    const handler = electronMock.listeners.get(
      OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL,
    );

    expect(handler).toBeDefined();
    const size = { type: "size", key: "toast-1", height: 94, width: 316 };
    handler?.({ sender: { id: view.webContents.id } }, size);
    expect(host.sendCalls.pop()?.payload).toEqual(size);
    expect(host.focusCount).toBe(0);
    handler?.({ sender: { id: view.webContents.id } }, { ...size, height: -1 });
    handler?.({ sender: { id: 999 } }, { type: "hover", hovered: true });
    expect(host.sendCalls).toEqual([]);

    handler?.(
      { sender: { id: view.webContents.id } },
      { type: "hover", hovered: true },
    );
    expect(host.sendCalls).toEqual([
      {
        channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
        payload: { type: "hover", hovered: true },
      },
    ]);

    handler?.(
      { sender: { id: view.webContents.id } },
      { type: "action", key: "toast-1", actionIndex: 0 },
    );
    expect(host.focusCount).toBe(1);
    expect(host.sendCalls.at(-1)).toEqual({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
      payload: { type: "action", key: "toast-1", actionIndex: 0 },
    });

    manager.clear(host);
    expect(view.visible).toBe(false);
    expect(host.contentView.views).toEqual([]);
    expect(host.focusCount).toBe(2);
    expect(host.sendCalls.at(-1)).toEqual({
      channel: OMNYO_DESKTOP_TOAST_OVERLAY_EVENT_CHANNEL,
      payload: { type: "hover", hovered: false },
    });
  });

  it("disposes an idle hidden overlay view after 60s and supports releaseWindow and destroyAll", () => {
    vi.useFakeTimers();
    const host = new FakeHostWindow(7);
    const other = new FakeHostWindow(8);

    const manager = createDesktopToastOverlayManager({
      preloadPath: "/tmp/toast-overlay-preload.cjs",
    });

    manager.sync(host, makeState());
    const first = electronMock.createdViews[0]!;
    first.finishLoad?.();
    manager.sync(host, null);
    expect(first.destroyed).toBe(false);

    vi.advanceTimersByTime(59_999);
    expect(first.destroyed).toBe(false);

    vi.advanceTimersByTime(1);
    expect(first.destroyed).toBe(true);

    manager.sync(host, makeState());
    manager.sync(other, makeState());
    const second = electronMock.createdViews[1]!;
    const third = electronMock.createdViews[2]!;
    second.finishLoad?.();
    third.finishLoad?.();

    manager.releaseWindow(7);
    expect(second.destroyed).toBe(true);
    expect(third.destroyed).toBe(false);

    manager.destroyAll();
    expect(third.destroyed).toBe(true);
  });

  it("skips redundant setBounds when the clamped rect is unchanged and re-applies after hide", () => {
    const host = new FakeHostWindow();

    const manager = createDesktopToastOverlayManager({
      preloadPath: "/tmp/toast-overlay-preload.cjs",
    });

    manager.sync(host, makeState());
    const view = electronMock.createdViews[0]!;
    expect(view.boundsCalls).toHaveLength(1);

    view.finishLoad?.();
    expect(view.boundsCalls).toHaveLength(1);

    manager.sync(
      host,
      makeState({
        items: [{ ...makeState().items[0]!, title: "Updated title" }],
      }),
    );
    expect(view.boundsCalls).toHaveLength(1);

    manager.sync(
      host,
      makeState({ bounds: { x: 840, y: 60, width: 340, height: 120 } }),
    );
    expect(view.boundsCalls).toHaveLength(2);

    manager.clear(host);
    manager.sync(
      host,
      makeState({ bounds: { x: 840, y: 60, width: 340, height: 120 } }),
    );
    expect(view.boundsCalls).toHaveLength(3);
  });
});
