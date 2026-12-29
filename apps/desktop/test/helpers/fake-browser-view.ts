import type {
  ContextMenuParams,
  MenuItemConstructorOptions,
  RenderProcessGoneDetails,
  WebContentsView,
} from "electron";
import type { OmnyoDesktopBrowserViewBounds } from "@omnyo/desktop-contract";
import { vi } from "vitest";
import type { DesktopBrowserCdpPage } from "../../src/desktop-browser-cdp.js";
import type {
  DesktopBrowserHostContentBounds,
  DesktopBrowserHostContentView,
  DesktopBrowserHostWebContents,
  DesktopBrowserHostWebContentsPayload,
  DesktopBrowserHostWindow,
  DesktopBrowserViewManager,
} from "../../src/desktop-browser-view.js";

export interface FakePreventableEvent {
  defaultPrevented: boolean;
  preventDefault(): void;
}

export interface FakeWebContentsEvent {}

export interface FakeNavigationEvent extends FakePreventableEvent {
  isMainFrame: boolean;
  url: string;
}

export type FakeVoidWebContentsListener = () => void;

export type FakeWillFrameNavigateListener = (
  event: FakeNavigationEvent,
) => void;

export type FakeWillRedirectListener = (
  event: FakeNavigationEvent,
  url: string,
  isInPlace: boolean,
  isMainFrame: boolean,
) => void;

export type FakeDidNavigateListener = (
  event: FakeWebContentsEvent,
  url: string,
) => void;

export type FakeDidNavigateInPageListener = (
  event: FakeWebContentsEvent,
  url: string,
  isMainFrame: boolean,
) => void;

export type FakePageTitleUpdatedListener = (
  event: FakePreventableEvent,
  title: string,
) => void;

export type FakeDidFailLoadListener = (
  event: FakeWebContentsEvent,
  errorCode: number,
  errorDescription: string,
  validatedURL: string,
  isMainFrame: boolean,
) => void;

export type FakeContextMenuListener = (
  event: FakeWebContentsEvent,
  params: ContextMenuParams,
) => void;

export interface FakeInput {
  alt: boolean;
  control: boolean;
  isAutoRepeat: boolean;
  isComposing: boolean;
  key: string;
  meta: boolean;
  shift: boolean;
  type: string;
}

export type FakeBeforeInputListener = (
  event: FakePreventableEvent,
  input: FakeInput,
) => void;

export type FakeRenderProcessGoneDetails = Pick<
  RenderProcessGoneDetails,
  "exitCode" | "reason"
>;

export type FakeRenderProcessGoneListener = (
  event: FakeWebContentsEvent,
  details: FakeRenderProcessGoneDetails,
) => void;

export interface FakeFoundInPageResult {
  activeMatchOrdinal: number;
  finalUpdate: boolean;
  matches: number;
  requestId: number;
  selectionArea: { height: number; width: number; x: number; y: number };
}

export type FakeFoundInPageListener = (
  event: FakeWebContentsEvent,
  result: FakeFoundInPageResult,
) => void;

export interface FakeFindInPageCall {
  options: { findNext: boolean; forward: boolean };
  text: string;
}

export interface FakeWebContentsEventMap {
  destroyed: FakeVoidWebContentsListener;
  focus: FakeVoidWebContentsListener;
  "before-input-event": FakeBeforeInputListener;
  "will-frame-navigate": FakeWillFrameNavigateListener;
  "will-redirect": FakeWillRedirectListener;
  "did-start-loading": FakeVoidWebContentsListener;
  "did-stop-loading": FakeVoidWebContentsListener;
  "did-finish-load": FakeVoidWebContentsListener;
  "media-started-playing": FakeVoidWebContentsListener;
  "did-navigate": FakeDidNavigateListener;
  "did-navigate-in-page": FakeDidNavigateInPageListener;
  "did-start-navigation": FakeVoidWebContentsListener;
  "page-title-updated": FakePageTitleUpdatedListener;
  "did-fail-load": FakeDidFailLoadListener;
  "context-menu": FakeContextMenuListener;
  "render-process-gone": FakeRenderProcessGoneListener;
  "found-in-page": FakeFoundInPageListener;
}

export interface FakeDebuggerEventMap {
  detach: () => void;
  message: (
    event: FakeWebContentsEvent,
    method: string,
    params: unknown,
    sessionId: string,
  ) => void;
}

export interface FakeSessionEvent {
  preventDefault(): void;
}

export type FakeSessionListener = (event: FakeSessionEvent) => void;

export type FakePermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
) => void;

export type FakePermissionCheckHandler = (
  webContents: unknown,
  permission: string,
) => boolean;

export interface FakeWindowOpenDetails {
  disposition: "foreground-tab" | "new-window";
  features: string;
  frameName: string;
  url: string;
}

export interface FakeBrowserWindowOptions {
  alwaysOnTop?: boolean;
  center?: boolean;
  frame?: boolean;
  height?: number;
  show?: boolean;
  title?: string;
  transparent?: boolean;
  width?: number;
  webContents?: FakePopupWebContents;
  x?: number;
  y?: number;
  webPreferences?: {
    allowRunningInsecureContent?: boolean;
    contextIsolation?: boolean;
    nodeIntegration?: boolean;
    partition?: string;
    sandbox?: boolean;
    webSecurity?: boolean;
  };
}

export interface FakePopupWebContents {
  emitContextMenu(params?: Partial<ContextMenuParams>): void;
  emitWindowOpen(
    url: string,
    details?: Partial<Omit<FakeWindowOpenDetails, "url">>,
  ): FakeWindowOpenDecision;
}

export interface FakeWindowOpenDecision {
  action: "allow" | "deny";
  createWindow?: (options: FakeBrowserWindowOptions) => FakePopupWebContents;
}

export type FakeWindowOpenHandler = (
  details: FakeWindowOpenDetails,
) => FakeWindowOpenDecision;

export interface FakeNativeImage {
  isEmpty(): boolean;
  toJPEG(quality: number): Buffer;
  getSize(): { width: number; height: number };
  resize(size: { width: number; height: number }): FakeNativeImage;
}

export interface FakeDidFailLoadArgs {
  errorCode: number;
  errorDescription: string;
  isMainFrame: boolean;
  validatedURL: string;
}

export function createBrowserViewElectronMock() {
  type FakeWebContentsListeners = {
    [TEventName in keyof FakeWebContentsEventMap]: Array<
      FakeWebContentsEventMap[TEventName]
    >;
  };

  class FakePreventableEventImpl implements FakePreventableEvent {
    public defaultPrevented = false;

    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  class FakeNavigationEventImpl
    extends FakePreventableEventImpl
    implements FakeNavigationEvent
  {
    public readonly isMainFrame: boolean;
    public readonly url: string;

    constructor(args: { isMainFrame: boolean; url: string }) {
      super();
      this.isMainFrame = args.isMainFrame;
      this.url = args.url;
    }
  }

  const fakeWebContentsEvent: FakeWebContentsEvent = {};

  const fakeCapturedImage: FakeNativeImage = {
    isEmpty: () => false,
    toJPEG: () => Buffer.from("jpeg-bytes"),
    getSize: () => ({ width: 1280, height: 720 }),
    resize: (size) => ({ ...fakeCapturedImage, getSize: () => size }),
  };

  class FakeDebugger {
    private attached = false;
    private readonly listeners: {
      [TEventName in keyof FakeDebuggerEventMap]: Array<
        FakeDebuggerEventMap[TEventName]
      >;
    } = { detach: [], message: [] };
    public readonly attachCalls: string[] = [];
    public detachCalls = 0;
    public sendCommand = vi
      .fn<
        (
          method: string,
          params: Parameters<DesktopBrowserCdpPage["send"]>[1],
          sessionId?: string,
        ) => Promise<unknown>
      >()
      .mockResolvedValue({});

    isAttached(): boolean {
      return this.attached;
    }

    attach(protocolVersion: string): void {
      this.attachCalls.push(protocolVersion);
      this.attached = true;
    }

    detach(): void {
      this.detachCalls += 1;
      this.attached = false;

      for (const listener of [...this.listeners.detach]) listener();
    }

    on<TEventName extends keyof FakeDebuggerEventMap>(
      event: TEventName,
      listener: FakeDebuggerEventMap[TEventName],
    ): void {
      this.listeners[event].push(listener);
    }

    off<TEventName extends keyof FakeDebuggerEventMap>(
      event: TEventName,
      listener: FakeDebuggerEventMap[TEventName],
    ): void {
      const index = this.listeners[event].indexOf(listener);

      if (index !== -1) this.listeners[event].splice(index, 1);
    }

    emitMessage(method: string, params: unknown, sessionId: string): void {
      for (const listener of [...this.listeners.message]) {
        listener(fakeWebContentsEvent, method, params, sessionId);
      }
    }
  }

  class FakeWebContents {
    public readonly debugger = new FakeDebugger();
    public audioMuted = false;
    public readonly mainFrame = {
      framesInSubtree: [
        {
          detached: false,
          executeJavaScript: vi
            .fn<(code: string) => Promise<unknown>>()
            .mockResolvedValue(null),
        },
        {
          detached: false,
          executeJavaScript: vi
            .fn<(code: string) => Promise<unknown>>()
            .mockResolvedValue(null),
        },
      ],
    };

    setAudioMuted(muted: boolean): void {
      this.audioMuted = muted;
    }

    emitMediaStartedPlaying(): void {
      for (const listener of this.eventListeners["media-started-playing"])
        listener();
    }
    private backgroundThrottling = true;
    getBackgroundThrottling(): boolean {
      return this.backgroundThrottling;
    }
    setBackgroundThrottling(value: boolean): void {
      this.backgroundThrottling = value;
    }
    public canGoBackResult = false;
    public canGoForwardResult = false;
    public destroyed = false;
    public focusCalls = 0;
    public nativelyFocused = false;
    public readonly goBackCalls: string[] = [];
    public readonly goForwardCalls: string[] = [];
    public readonly downloadedUrls: string[] = [];
    public readonly copiedImagePositions: Array<{ x: number; y: number }> = [];
    public readonly replacedMisspellings: string[] = [];
    public readonly addedDictionaryWords: string[] = [];
    public readonly spellCheckerEnabledValues: boolean[] = [];
    public readonly session = {
      addWordToSpellCheckerDictionary: (word: string) => {
        this.addedDictionaryWords.push(word);
      },
      setSpellCheckerEnabled: (enabled: boolean) => {
        this.spellCheckerEnabledValues.push(enabled);
      },
    };
    public readonly id: number;
    public readonly loadURLCalls: string[] = [];
    public readonly findInPageCalls: FakeFindInPageCall[] = [];
    public readonly stopFindInPageCalls: string[] = [];
    public reloadCalls = 0;
    public hardReloadCalls = 0;
    public readonly pendingCaptureResolvers: Array<
      (image: FakeNativeImage) => void
    > = [];
    private readonly eventListeners: FakeWebContentsListeners = {
      destroyed: [],
      focus: [],
      "before-input-event": [],
      "will-frame-navigate": [],
      "will-redirect": [],
      "did-start-loading": [],
      "did-stop-loading": [],
      "did-finish-load": [],
      "media-started-playing": [],
      "did-navigate": [],
      "did-navigate-in-page": [],
      "did-start-navigation": [],
      "page-title-updated": [],
      "did-fail-load": [],
      "context-menu": [],
      "render-process-gone": [],
      "found-in-page": [],
    };
    private title = "";
    private url = "";
    private windowOpenHandler: FakeWindowOpenHandler | null = null;

    private readonly dialogListeners = new Map<string, unknown[]>();
    public readonly nativeDialogs: Array<{
      info: unknown;
      callback: unknown;
    }> = [];

    constructor(id: number) {
      this.id = id;
      this.dialogListeners.set("-run-dialog", [
        (info: unknown, callback: unknown) => {
          this.nativeDialogs.push({ info, callback });
        },
      ]);
    }

    listeners(eventName: string): unknown[] {
      return [...(this.dialogListeners.get(eventName) ?? [])];
    }

    private emitDialogEvent(eventName: string, args: unknown[]): void {
      for (const listener of this.listeners(eventName)) {
        if (typeof listener !== "function")
          throw new Error("Expected a dialog listener");
        Reflect.apply(listener, this, args);
      }
    }

    removeAllListeners(eventName: string): this {
      this.dialogListeners.delete(eventName);

      return this;
    }

    emitRunDialog(
      info: unknown,
      callback: (accepted: boolean, promptText: string) => void,
    ): void {
      this.emitDialogEvent("-run-dialog", [info, callback]);
    }

    emitCancelDialogs(): void {
      this.emitDialogEvent("-cancel-dialogs", [{ resetState: false }]);
    }

    public readonly navigationHistory = {
      canGoBack: (): boolean => this.canGoBackResult,
      canGoForward: (): boolean => this.canGoForwardResult,
      goBack: (): void => {
        this.goBackCalls.push("goBack");
      },
      goForward: (): void => {
        this.goForwardCalls.push("goForward");
      },
    };

    capturePage(): Promise<FakeNativeImage> {
      return new Promise((resolve) => {
        this.pendingCaptureResolvers.push(resolve);
      });
    }

    close(): void {
      if (this.destroyed) return;
      this.destroyed = true;

      for (const listener of this.eventListeners.destroyed) listener();
    }

    focus(): void {
      this.focusCalls += 1;
      this.emitFocus();
    }

    isFocused(): boolean {
      return this.nativelyFocused;
    }

    findInPage(
      text: string,
      options: { findNext: boolean; forward: boolean },
    ): number {
      this.findInPageCalls.push({ text, options });

      return this.findInPageCalls.length;
    }

    stopFindInPage(action: string): void {
      this.stopFindInPageCalls.push(action);
    }

    emitFoundInPage(result: FakeFoundInPageResult): void {
      for (const listener of this.eventListeners["found-in-page"]) {
        listener(fakeWebContentsEvent, result);
      }
    }

    getTitle(): string {
      return this.title;
    }

    getURL(): string {
      return this.url;
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    isLoadingMainFrame(): boolean {
      return false;
    }

    loadURL(url: string): Promise<void> {
      this.url = url;
      this.loadURLCalls.push(url);

      return Promise.resolve();
    }

    on<TEventName extends keyof FakeWebContentsEventMap>(
      eventName: TEventName,
      listener: FakeWebContentsEventMap[TEventName],
    ): void {
      const name: string = eventName;

      if (name === "-run-dialog" || name === "-cancel-dialogs") {
        this.dialogListeners.set(name, [...this.listeners(name), listener]);

        return;
      }

      this.eventListeners[eventName].push(listener);
    }

    off<TEventName extends keyof FakeWebContentsEventMap>(
      eventName: TEventName,
      listener: FakeWebContentsEventMap[TEventName],
    ): void {
      const index = this.eventListeners[eventName].indexOf(listener);

      if (index !== -1) this.eventListeners[eventName].splice(index, 1);
    }

    emitDidStartNavigation(): void {
      for (const listener of this.eventListeners["did-start-navigation"])
        listener();
    }

    reload(): void {
      this.reloadCalls += 1;
    }

    reloadIgnoringCache(): void {
      this.hardReloadCalls += 1;
    }

    setWindowOpenHandler(handler: FakeWindowOpenHandler): void {
      this.windowOpenHandler = handler;
    }

    stop(): void {}

    downloadURL(url: string): void {
      this.downloadedUrls.push(url);
    }

    copyImageAt(x: number, y: number): void {
      this.copiedImagePositions.push({ x, y });
    }

    replaceMisspelling(text: string): void {
      this.replacedMisspellings.push(text);
    }

    emitContextMenu(params: Partial<ContextMenuParams> = {}): void {
      const resolvedParams = {
        x: 0,
        y: 0,
        linkURL: "",
        srcURL: "",
        pageURL: this.url,
        selectionText: "",
        misspelledWord: "",
        dictionarySuggestions: [],
        mediaType: "none",
        hasImageContents: false,
        isEditable: false,
        editFlags: {
          canUndo: false,
          canRedo: false,
          canCut: false,
          canCopy: false,
          canPaste: false,
          canDelete: false,
          canSelectAll: false,
          canEditRichly: false,
        },
        ...params,
      } as ContextMenuParams;

      for (const listener of this.eventListeners["context-menu"]) {
        listener(fakeWebContentsEvent, resolvedParams);
      }
    }

    public readonly executeJavaScriptCalls: string[] = [];
    public readonly isolatedWorldCalls: Array<{
      code: string;
      worldId: number;
    }> = [];
    public executeJavaScriptResult: unknown = { ok: true, value: null };
    private readonly ipcListeners = new Map<
      string,
      Array<(event: FakeWebContentsEvent, payload: unknown) => void>
    >();
    public readonly ipc = {
      on: (
        channel: string,
        listener: (event: FakeWebContentsEvent, payload: unknown) => void,
      ): void => {
        this.ipcListeners.set(channel, [
          ...(this.ipcListeners.get(channel) ?? []),
          listener,
        ]);
      },
    };

    emitIpc(channel: string, payload: unknown): void {
      for (const listener of this.ipcListeners.get(channel) ?? []) {
        listener(fakeWebContentsEvent, payload);
      }
    }

    executeJavaScript(code: string): Promise<unknown> {
      this.executeJavaScriptCalls.push(code);

      return Promise.resolve(this.executeJavaScriptResult);
    }

    executeJavaScriptInIsolatedWorld(
      worldId: number,
      scripts: Array<{ code: string }>,
    ): Promise<unknown> {
      for (const script of scripts) {
        this.isolatedWorldCalls.push({ code: script.code, worldId });
      }

      return Promise.resolve(this.executeJavaScriptResult);
    }

    emitDidFailLoad(args: FakeDidFailLoadArgs): void {
      for (const listener of this.eventListeners["did-fail-load"]) {
        listener(
          fakeWebContentsEvent,
          args.errorCode,
          args.errorDescription,
          args.validatedURL,
          args.isMainFrame,
        );
      }
    }

    emitFocus(): void {
      for (const listener of this.eventListeners.focus) listener();
    }

    emitRenderProcessGone(details: FakeRenderProcessGoneDetails): void {
      for (const listener of this.eventListeners["render-process-gone"]) {
        listener(fakeWebContentsEvent, details);
      }
    }

    emitDidFinishLoad(): void {
      for (const listener of this.eventListeners["did-finish-load"]) {
        listener();
      }
    }

    emitBeforeInput(
      input: Partial<FakeInput> & Pick<FakeInput, "key">,
    ): boolean {
      const event = new FakePreventableEventImpl();

      const resolvedInput: FakeInput = {
        alt: false,
        control: false,
        isAutoRepeat: false,
        isComposing: false,
        meta: false,
        shift: false,
        type: "keyDown",
        ...input,
      };

      for (const listener of this.eventListeners["before-input-event"]) {
        listener(event, resolvedInput);
      }

      return event.defaultPrevented;
    }

    emitDidNavigate(url: string): void {
      this.url = url;

      for (const listener of this.eventListeners["did-navigate"]) {
        listener(fakeWebContentsEvent, url);
      }
    }

    emitDidNavigateInPage(url: string): void {
      this.url = url;

      for (const listener of this.eventListeners["did-navigate-in-page"]) {
        listener(fakeWebContentsEvent, url, true);
      }
    }

    emitPageTitleUpdated(title: string): boolean {
      this.title = title;
      const event = new FakePreventableEventImpl();

      for (const listener of this.eventListeners["page-title-updated"]) {
        listener(event, title);
      }

      return event.defaultPrevented;
    }

    emitWillFrameNavigate(url: string, isMainFrame: boolean): boolean {
      const event = new FakeNavigationEventImpl({ isMainFrame, url });

      for (const listener of this.eventListeners["will-frame-navigate"]) {
        listener(event);
      }

      return event.defaultPrevented;
    }

    emitWillRedirect(url: string, isMainFrame: boolean): boolean {
      const event = new FakeNavigationEventImpl({ isMainFrame, url });

      for (const listener of this.eventListeners["will-redirect"]) {
        listener(event, url, false, isMainFrame);
      }

      return event.defaultPrevented;
    }

    emitWindowOpen(
      url: string,
      details: Partial<Omit<FakeWindowOpenDetails, "url">> = {},
    ): FakeWindowOpenDecision {
      if (this.windowOpenHandler === null) {
        throw new Error("Expected a window open handler to be registered.");
      }

      return this.windowOpenHandler({
        disposition: "foreground-tab",
        features: "",
        frameName: "",
        ...details,
        url,
      });
    }
  }

  let nextWebContentsId = 1;

  class FakeWebContentsView {
    public readonly backgroundColorCalls: string[] = [];
    public readonly boundsCalls: OmnyoDesktopBrowserViewBounds[] = [];
    public readonly webContents: FakeWebContents;
    public visible = false;

    constructor(
      public readonly options: {
        webContents?: FakeWebContents;
        webPreferences: {
          partition: string;
          preload?: string;
          backgroundThrottling?: boolean;
        };
      },
    ) {
      if (options.webContents !== undefined) {
        this.webContents = options.webContents;
      } else {
        this.webContents = new FakeWebContents(nextWebContentsId);
        nextWebContentsId += 1;
      }

      this.webContents.setBackgroundThrottling(
        options.webPreferences.backgroundThrottling ?? true,
      );
    }

    setBackgroundColor(color: string): void {
      this.backgroundColorCalls.push(color);
    }

    setBounds(bounds: OmnyoDesktopBrowserViewBounds): void {
      this.boundsCalls.push(bounds);
    }

    setVisible(visible: boolean): void {
      this.visible = visible;
    }
  }

  class FakeBrowserWindow {
    public readonly options: FakeBrowserWindowOptions;
    public readonly webContents: FakePopupWebContents;
    public closeCalls = 0;
    public destroyCalls = 0;
    public readonly loadURLCalls: string[] = [];
    public readonly titleCalls: string[] = [];
    private closedListener: (() => void) | null = null;
    private destroyed = false;

    constructor(options: FakeBrowserWindowOptions) {
      this.options = options;

      if (options.webContents === undefined) {
        this.webContents = new FakeWebContents(nextWebContentsId);
        nextWebContentsId += 1;
      } else {
        this.webContents = options.webContents;
      }
    }

    close(): void {
      this.closeCalls += 1;
    }

    destroy(): void {
      this.destroyCalls += 1;
      this.destroyed = true;
      this.closedListener?.();
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    loadURL(url: string): Promise<void> {
      this.loadURLCalls.push(url);

      return Promise.resolve();
    }

    once(_eventName: "closed", listener: () => void): void {
      this.closedListener = listener;
    }

    setTitle(title: string): void {
      this.titleCalls.push(title);
    }
  }

  class FakeSession {
    public readonly willDownloadListeners: FakeSessionListener[] = [];
    public permissionCheckHandler: FakePermissionCheckHandler | null = null;
    public permissionRequestHandler: FakePermissionRequestHandler | null = null;
    on(eventName: "will-download", listener: FakeSessionListener): void {
      this.willDownloadListeners.push(listener);
    }

    setPermissionCheckHandler(handler: FakePermissionCheckHandler): void {
      this.permissionCheckHandler = handler;
    }

    setPermissionRequestHandler(handler: FakePermissionRequestHandler): void {
      this.permissionRequestHandler = handler;
    }
  }

  const fakeSessions: FakeSession[] = [];
  const fakeViews: FakeWebContentsView[] = [];
  const fakeWindows: FakeBrowserWindow[] = [];
  const builtMenuTemplates: MenuItemConstructorOptions[][] = [];
  const menuPopupCalls: number[] = [];
  const copiedClipboardTexts: string[] = [];

  return {
    builtMenuTemplates,
    copiedClipboardTexts,
    fakeCapturedImage,
    fakeSessions,
    fakeViews,
    fakeWindows,
    menuPopupCalls,
    clipboard: {
      writeText(text: string) {
        copiedClipboardTexts.push(text);
      },
    },
    Menu: {
      buildFromTemplate(template: MenuItemConstructorOptions[]) {
        builtMenuTemplates.push(template);

        return {
          popup() {
            menuPopupCalls.push(builtMenuTemplates.length);
          },
        };
      },
    },
    createFakeWebContents() {
      const contents = new FakeWebContents(nextWebContentsId);
      nextWebContentsId += 1;

      return contents;
    },
    FakeBrowserWindow: class extends FakeBrowserWindow {
      constructor(options: FakeBrowserWindowOptions) {
        super(options);
        fakeWindows.push(this);
      }
    },
    FakeWebContentsView: class extends FakeWebContentsView {
      constructor(
        options: ConstructorParameters<typeof FakeWebContentsView>[0],
      ) {
        super(options);
        fakeViews.push(this);
      }
    },
    session: {
      fromPartition() {
        const fakeSession = new FakeSession();
        fakeSessions.push(fakeSession);

        return fakeSession;
      },
    },
  };
}

export type BrowserViewElectronMock = ReturnType<
  typeof createBrowserViewElectronMock
>;

export class FakeHostWebContents implements DesktopBrowserHostWebContents {
  public destroyed = false;
  public readonly sentPayloads: DesktopBrowserHostWebContentsPayload[] = [];
  public readonly sentChannels: string[] = [];
  public readonly id: number;

  constructor(id: number) {
    this.id = id;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  send(channel: string, payload: DesktopBrowserHostWebContentsPayload): void {
    this.sentChannels.push(channel);
    this.sentPayloads.push(payload);
  }
}

export class FakeContentView implements DesktopBrowserHostContentView {
  public readonly addedViews: WebContentsView[] = [];
  public readonly removedViews: WebContentsView[] = [];

  addChildView(view: WebContentsView): void {
    this.addedViews.push(view);
  }

  removeChildView(view: WebContentsView): void {
    this.removedViews.push(view);
  }
}

export class FakeHostWindow implements DesktopBrowserHostWindow {
  public contentBounds: DesktopBrowserHostContentBounds;
  public destroyed = false;
  public readonly contentView = new FakeContentView();
  public readonly webContents: FakeHostWebContents;
  public focused = true;
  private readonly focusListeners: Array<() => void> = [];

  constructor(args: {
    contentBounds: DesktopBrowserHostContentBounds;
    webContentsId: number;
  }) {
    this.contentBounds = args.contentBounds;
    this.webContents = new FakeHostWebContents(args.webContentsId);
  }

  getContentBounds(): DesktopBrowserHostContentBounds {
    return this.contentBounds;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFocused(): boolean {
    return this.focused;
  }

  once(_event: "focus", listener: () => void): void {
    this.focusListeners.push(listener);
  }

  emitFocus(): void {
    this.focused = true;

    for (const listener of this.focusListeners.splice(0)) listener();
  }
}

export async function settlePendingCaptures(
  electronMock: BrowserViewElectronMock,
  view: BrowserViewElectronMock["fakeViews"][number],
): Promise<void> {
  for (const resolve of view.webContents.pendingCaptureResolvers.splice(0)) {
    resolve(electronMock.fakeCapturedImage);
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
}

export function snapshotPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; dataUrl: string | null }> {
  const pushes: Array<{ tabId: string; dataUrl: string | null }> = [];

  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("dataUrl" in payload) {
      pushes.push(payload);
    }
  }

  return pushes;
}

export function findResultPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; requestId: number }> {
  const pushes: Array<{ tabId: string; requestId: number }> = [];

  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("requestId" in payload) {
      pushes.push(payload);
    }
  }

  return pushes;
}

export function attachBrowserTab(args: {
  hostWindow: FakeHostWindow;
  manager: DesktopBrowserViewManager;
  tabId: string;
  threadId?: string;
  url: string;
}): void {
  args.manager.attach({
    hostWindow: args.hostWindow,
    request: {
      threadId: args.threadId ?? "thread-1",
      tabId: args.tabId,
      url: args.url,
      bounds: { x: 100, y: 50, width: 500, height: 350 },
      visible: true,
    },
  });
}
