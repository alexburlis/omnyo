import type { MenuItemConstructorOptions, WebContentsView } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OMNYO_DESKTOP_FIND_BAR_ACTIVATE_CHANNEL } from "../src/find-bar-ipc.js";
import {
  createDesktopFindViewManager,
  type FindViewBounds,
  type FindViewHostContentView,
  type FindViewHostWindow,
} from "../src/desktop-find-view.js";
import {
  FIND_BAR_VIEW_HEIGHT,
  FIND_BAR_VIEW_WIDTH,
} from "../src/find-bar-view.js";

const electronMock = vi.hoisted(() => {
  interface FakeIpcEvent {
    sender: { id: number };
  }

  type FakeIpcListener = (event: FakeIpcEvent, payload: unknown) => void;

  const listeners = new Map<string, FakeIpcListener>();

  class FakeWebContentsView {
    public bounds: FindViewBounds | null = null;
    public visible: boolean | null = null;
    public destroyed = false;
    public focusCount = 0;
    public readonly sendCalls: { channel: string; payload?: unknown }[] = [];
    public readonly webContents;

    constructor() {
      this.webContents = {
        id: 42,
        on: vi.fn(),
        focus: () => {
          this.focusCount += 1;
        },
        isDestroyed: () => this.destroyed,
        isFocused: () => false,
        send: (channel: string, payload?: unknown) => {
          this.sendCalls.push({ channel, payload });
        },
        loadURL: async () => {},
        close: () => {
          this.destroyed = true;
        },
      };
    }

    setBackgroundColor(): void {}

    setBounds(bounds: FindViewBounds): void {
      this.bounds = bounds;
    }

    setVisible(visible: boolean): void {
      this.visible = visible;
    }
  }

  const createdViews: FakeWebContentsView[] = [];

  return {
    createdViews,
    popup: vi.fn(),
    menus: [] as MenuItemConstructorOptions[][],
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
    buildFromTemplate(template: MenuItemConstructorOptions[]) {
      electronMock.menus.push(template);

      return { popup: electronMock.popup };
    },
  },
  ipcMain: electronMock.ipcMain,
  WebContentsView: electronMock.WebContentsView,
}));

class FakeContentView implements FindViewHostContentView {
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

class FakeHostWindow implements FindViewHostWindow {
  private destroyed = false;
  private readonly liveContentView = new FakeContentView();
  private readonly liveWebContents = {
    id: 7,
    focus: () => {},
    isDestroyed: () => this.destroyed,
    findInPage: () => 1,
    stopFindInPage: () => {},
    on: () => {},
  };

  get contentView(): FakeContentView {
    this.assertAlive();

    return this.liveContentView;
  }

  get webContents() {
    this.assertAlive();

    return this.liveWebContents;
  }

  destroy(): void {
    this.destroyed = true;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getContentBounds(): FindViewBounds {
    this.assertAlive();

    return { x: 0, y: 0, width: 1200, height: 800 };
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new TypeError("Object has been destroyed");
    }
  }
}

describe("createDesktopFindViewManager", () => {
  beforeEach(() => {
    electronMock.listeners.clear();
    electronMock.createdViews.length = 0;
    electronMock.menus.length = 0;
    electronMock.popup.mockClear();
  });

  it("opens the find bar clear of the window chrome the renderer reported", () => {
    const host = new FakeHostWindow();

    const manager = createDesktopFindViewManager({
      preloadPath: "/tmp/find-bar-preload.cjs",
    });

    manager.open(host, { topOffset: 48 });

    const view = electronMock.createdViews.at(-1);
    expect(view?.bounds).toEqual({
      x: 1200 - FIND_BAR_VIEW_WIDTH,
      y: 48,
      width: FIND_BAR_VIEW_WIDTH,
      height: FIND_BAR_VIEW_HEIGHT,
    });
    expect(host.contentView.views).toEqual([view]);
    expect(view?.visible).toBe(true);
    expect(view?.focusCount).toBe(1);
    expect(view?.sendCalls).toEqual([
      { channel: OMNYO_DESKTOP_FIND_BAR_ACTIVATE_CHANNEL, payload: undefined },
    ]);
  });

  it("offers native edits and dismisses only Find after reopening", () => {
    const host = new FakeHostWindow();

    const manager = createDesktopFindViewManager({
      preloadPath: "/tmp/find.cjs",
    });

    manager.open(host, { topOffset: 48 });
    manager.close(host);
    manager.open(host, { topOffset: 48 });
    const view = electronMock.createdViews[0];
    expect(view?.webContents.on).toHaveBeenCalledExactlyOnceWith(
      "context-menu",
      expect.any(Function),
    );
    const contextMenu = view?.webContents.on.mock.calls[0]?.[1];

    const params = {
      selectionText: "",
      linkURL: "",
      misspelledWord: "",
      editFlags: { canPaste: true, canSelectAll: false },
    };

    contextMenu({}, { ...params, isEditable: true });
    expect(electronMock.menus[0]).toContainEqual({
      role: "paste",
      enabled: true,
    });
    contextMenu({}, { ...params, isEditable: false });
    expect(electronMock.popup).toHaveBeenCalledTimes(2);
    const close = electronMock.menus[1]?.[0];
    expect(close?.label).toBe("Close Find");
    close?.click?.(undefined as never, undefined as never, undefined as never);
    expect(view?.visible).toBe(false);
    expect(host.isDestroyed()).toBe(false);
  });

  it("keeps Find above later browser views and yields to covering renderer panels", () => {
    const host = new FakeHostWindow();
    const onBounds = vi.fn();

    const manager = createDesktopFindViewManager({
      preloadPath: "/tmp/find.cjs",
      onBounds,
    });

    manager.open(host, { topOffset: 48 });
    const view = electronMock.createdViews.at(-1);
    expect(onBounds).toHaveBeenLastCalledWith(7, view?.bounds);
    const browser = {};
    host.contentView.views.push(browser);
    manager.raise(7);
    expect(host.contentView.views).toEqual([browser, view]);
    manager.setOccluded(7, true);
    expect(view?.visible).toBe(false);
    manager.setOccluded(7, false);
    expect(view?.visible).toBe(true);
    expect(view?.focusCount).toBe(1);
    manager.close(host);
    expect(onBounds).toHaveBeenLastCalledWith(7, null);
    manager.setOccluded(7, false);
    expect(view?.visible).toBe(false);
  });

  it("releases a window after Electron has destroyed it", () => {
    const host = new FakeHostWindow();

    const manager = createDesktopFindViewManager({
      preloadPath: "/tmp/find-bar-preload.cjs",
    });

    manager.open(host, { topOffset: 48 });
    const view = electronMock.createdViews.at(-1);

    host.destroy();

    expect(() => manager.releaseWindow(7)).not.toThrow();
    expect(view?.destroyed).toBe(true);

    const nextHost = new FakeHostWindow();
    manager.open(nextHost, { topOffset: 48 });
    expect(electronMock.createdViews).toHaveLength(2);
    expect(nextHost.contentView.views).toEqual([
      electronMock.createdViews.at(-1),
    ]);
  });
});
