import { ipcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OMNYO_DESKTOP_BROWSER_MAX_URL_LENGTH,
  type OmnyoDesktopBrowserAttachRequest,
  type OmnyoDesktopBrowserFindInPageRequest,
  type OmnyoDesktopBrowserNavigateRequest,
  type OmnyoDesktopBrowserSetBoundsRequest,
  type OmnyoDesktopBrowserSetVisibleRequest,
  type OmnyoDesktopBrowserStopFindInPageRequest,
  type OmnyoDesktopBrowserEvaluateRequest,
  type OmnyoDesktopBrowserEvaluateResult,
} from "@omnyo/desktop-contract";
import {
  OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
} from "../src/desktop-browser-ipc.js";
import { registerDesktopBrowserIpc } from "../src/desktop-browser-main-ipc.js";
import type { DesktopBrowserViewManager } from "../src/desktop-browser-view.js";
import { asFakeIpcMain } from "./helpers/fake-electron.js";

const hoisted = vi.hoisted(() => ({
  windowsBySender: new Map<object, { label: string }>(),
}));

vi.mock("electron", async () => {
  const { createFakeIpcMain } = await import("./helpers/fake-electron.js");

  return {
    BrowserWindow: {
      fromWebContents(sender: object) {
        return hoisted.windowsBySender.get(sender) ?? null;
      },
    },
    ipcMain: createFakeIpcMain(),
  };
});

const fakeIpc = asFakeIpcMain(ipcMain);

const electronMock = {
  handlers: fakeIpc.handlers,
  listeners: fakeIpc.listeners,
  windowsBySender: hoisted.windowsBySender,
};

type AttachCall = Parameters<DesktopBrowserViewManager["attach"]>[0];

type DetachCall = Parameters<DesktopBrowserViewManager["detach"]>[0];

type FindInPageCall = Parameters<DesktopBrowserViewManager["findInPage"]>[0];

type StopFindInPageCall = Parameters<
  DesktopBrowserViewManager["stopFindInPage"]
>[0];

type NavigateCall = Parameters<DesktopBrowserViewManager["navigate"]>[0];

type SetBoundsCall = Parameters<DesktopBrowserViewManager["setBounds"]>[0];

type SetVisibleCall = Parameters<DesktopBrowserViewManager["setVisible"]>[0];

type TabCommandCall = Parameters<DesktopBrowserViewManager["reload"]>[0];

type HostFocusCall = Parameters<DesktopBrowserViewManager["setHostFocus"]>[0];

type EvaluateCall = Parameters<DesktopBrowserViewManager["evaluate"]>[0];

interface FakeFrame {
  url: string;
}

interface FakeWebContents {
  id: number;
  mainFrame: FakeFrame;
  isDestroyed(): boolean;
}

interface FakeBrowserWindow {
  label: string;
}

interface FakeRenderer {
  hostWindow: FakeBrowserWindow;
  sender: FakeWebContents;
}

interface SendBrowserIpcArgs {
  channel: string;
  payload: unknown;
  sender: FakeWebContents;
  senderFrame?: FakeFrame | null;
}

class RecordingDesktopBrowserViewManager implements DesktopBrowserViewManager {
  createTab(): never {
    throw new Error("Not used by renderer IPC");
  }

  listTabs(): [] {
    return [];
  }

  closeTab(): void {}

  async captureTab(): Promise<never> {
    throw new Error("Not used by renderer IPC");
  }

  getAutomationTabs(): ReturnType<
    DesktopBrowserViewManager["getAutomationTabs"]
  > {
    return [];
  }

  subscribeAutomationTabs(): () => void {
    return () => undefined;
  }

  setAutomationControlled(): void {}

  setTabLeased(): void {}

  session(): never {
    throw new Error("session is not used by IPC tests");
  }

  public readonly attachCalls: AttachCall[] = [];
  public readonly detachCalls: DetachCall[] = [];
  public readonly focusCalls: TabCommandCall[] = [];
  public readonly hostFocusCalls: HostFocusCall[] = [];
  public readonly findInPageCalls: FindInPageCall[] = [];
  public readonly stopFindInPageCalls: StopFindInPageCall[] = [];
  public readonly goBackCalls: TabCommandCall[] = [];
  public readonly goForwardCalls: TabCommandCall[] = [];
  public readonly navigateCalls: NavigateCall[] = [];
  public readonly reloadCalls: TabCommandCall[] = [];
  public readonly setBoundsCalls: SetBoundsCall[] = [];
  public readonly setVisibleCalls: SetVisibleCall[] = [];
  public readonly evaluateCalls: EvaluateCall[] = [];

  async evaluate(
    call: EvaluateCall,
  ): Promise<OmnyoDesktopBrowserEvaluateResult> {
    this.evaluateCalls.push(call);

    return { ok: true, value: "evaluated" };
  }
  public readonly setVisibleWithoutFocusCalls: SetVisibleCall[] = [];
  public readonly stopCalls: TabCommandCall[] = [];

  attach(args: AttachCall): void {
    this.attachCalls.push(args);
  }

  beginWindowResize(): void {}

  prepareWindowReload(): void {}

  destroyAll(): void {}

  detach(args: DetachCall): void {
    this.detachCalls.push(args);
  }

  endWindowResize(): void {}

  focus(args: TabCommandCall): void {
    this.focusCalls.push(args);
  }

  setHostFocus(args: HostFocusCall): void {
    this.hostFocusCalls.push(args);
  }

  reloadHostFocusedTab(): boolean {
    return false;
  }

  findInPage(args: FindInPageCall): void {
    this.findInPageCalls.push(args);
  }

  stopFindInPage(args: StopFindInPageCall): void {
    this.stopFindInPageCalls.push(args);
  }

  goBack(args: TabCommandCall): void {
    this.goBackCalls.push(args);
  }

  goForward(args: TabCommandCall): void {
    this.goForwardCalls.push(args);
  }

  navigate(args: NavigateCall): void {
    this.navigateCalls.push(args);
  }

  releaseWindow(): void {}

  reload(args: TabCommandCall): void {
    this.reloadCalls.push(args);
  }

  setBounds(args: SetBoundsCall): void {
    this.setBoundsCalls.push(args);
  }

  setVisible(args: SetVisibleCall): void {
    this.setVisibleCalls.push(args);
  }

  setVisibleWithoutFocus(args: SetVisibleCall): void {
    this.setVisibleWithoutFocusCalls.push(args);
  }

  setWindowPalette(): void {}

  stop(args: TabCommandCall): void {
    this.stopCalls.push(args);
  }
}

const APP_ORIGIN = "http://127.0.0.1:38886";

const registeredWebContentsIds = new Set<number>();

let nextWebContentsId = 1;

beforeEach(() => {
  electronMock.handlers.clear();
  electronMock.listeners.clear();
  electronMock.windowsBySender.clear();
  registeredWebContentsIds.clear();
  nextWebContentsId = 1;
});

function createSenderOptions() {
  return {
    applicationWindowWebContentsIds: registeredWebContentsIds,
    getAllowedAppOrigin: () => APP_ORIGIN,
  };
}

function createTrustedRenderer(
  label: string,
  url = `${APP_ORIGIN}/threads/1`,
): FakeRenderer {
  const mainFrame = { url };

  const sender: FakeWebContents = {
    id: nextWebContentsId,
    mainFrame,
    isDestroyed: () => false,
  };

  nextWebContentsId += 1;
  registeredWebContentsIds.add(sender.id);
  const hostWindow = { label };
  electronMock.windowsBySender.set(sender, hostWindow);

  return { hostWindow, sender };
}

function createUntrustedSender(
  url = `${APP_ORIGIN}/threads/1`,
): FakeWebContents {
  const sender: FakeWebContents = {
    id: nextWebContentsId,
    mainFrame: { url },
    isDestroyed: () => false,
  };

  nextWebContentsId += 1;

  return sender;
}

function sendBrowserIpc(args: SendBrowserIpcArgs): void {
  const listener = electronMock.listeners.get(args.channel);
  expect(listener).toBeDefined();

  if (listener === undefined) {
    throw new Error(`Expected listener for ${args.channel}.`);
  }

  listener(
    {
      sender: args.sender,
      senderFrame:
        args.senderFrame === undefined
          ? args.sender.mainFrame
          : args.senderFrame,
    },
    args.payload,
  );
}

function oversizedBrowserUrl(): string {
  return `https://example.com/${"a".repeat(OMNYO_DESKTOP_BROWSER_MAX_URL_LENGTH)}`;
}

describe("registerDesktopBrowserIpc", () => {
  it("evaluates page expressions only for valid requests from trusted main-frame Omnyo senders", async () => {
    const manager = new RecordingDesktopBrowserViewManager();
    registerDesktopBrowserIpc(manager, createSenderOptions());
    const renderer = createTrustedRenderer("main-window");

    const handler = electronMock.handlers.get(
      OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
    );

    if (handler === undefined) {
      throw new Error("Expected an evaluate handler.");
    }

    const request: OmnyoDesktopBrowserEvaluateRequest = {
      tabId: "browser:a",
      expression: "document.title",
      world: "isolated",
      channel: "agent-annotations",
    };

    const untrusted = createUntrustedSender();
    await expect(
      handler({ sender: untrusted, senderFrame: untrusted.mainFrame }, request),
    ).resolves.toEqual({
      ok: false,
      error: "Browser host window is not available",
    });

    await expect(
      handler(
        {
          sender: renderer.sender,
          senderFrame: { url: renderer.sender.mainFrame.url },
        },
        request,
      ),
    ).resolves.toEqual({
      ok: false,
      error: "Browser host window is not available",
    });

    const foreignOriginRenderer = createTrustedRenderer(
      "foreign-origin-window",
      "https://evil.example/page",
    );

    await expect(
      handler(
        {
          sender: foreignOriginRenderer.sender,
          senderFrame: foreignOriginRenderer.sender.mainFrame,
        },
        request,
      ),
    ).resolves.toEqual({
      ok: false,
      error: "Browser host window is not available",
    });

    await expect(
      handler(
        { sender: renderer.sender, senderFrame: renderer.sender.mainFrame },
        { ...request, world: "worker" },
      ),
    ).resolves.toEqual({
      ok: false,
      error: "Invalid browser page evaluation request",
    });
    await expect(
      handler(
        { sender: renderer.sender, senderFrame: renderer.sender.mainFrame },
        request,
      ),
    ).resolves.toEqual({ ok: true, value: "evaluated" });
    expect(manager.evaluateCalls).toEqual([
      { hostWindow: renderer.hostWindow, request },
    ]);
  });

  it("dispatches valid browser commands only from trusted main-frame Omnyo senders", () => {
    const manager = new RecordingDesktopBrowserViewManager();
    registerDesktopBrowserIpc(manager, createSenderOptions());
    const renderer = createTrustedRenderer("main-window");
    const untrustedSender = createUntrustedSender();

    const wrongOriginRenderer = createTrustedRenderer(
      "wrong-origin",
      "https://evil.example/",
    );

    const attachRequest: OmnyoDesktopBrowserAttachRequest = {
      threadId: "thread-1",
      tabId: "browser:a",
      url: "http://localhost:5173/",
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      visible: true,
    };

    const navigateRequest: OmnyoDesktopBrowserNavigateRequest = {
      tabId: "browser:a",
      url: "https://example.com/",
    };

    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
      payload: attachRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
      payload: attachRequest,
      sender: untrustedSender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
      payload: attachRequest,
      sender: renderer.sender,
      senderFrame: { url: renderer.sender.mainFrame.url },
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
      payload: attachRequest,
      sender: wrongOriginRenderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
      payload: navigateRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
      payload: { tabId: null },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
      payload: { tabId: "" },
      sender: renderer.sender,
    });

    expect(manager.attachCalls).toHaveLength(1);
    expect(manager.attachCalls[0]?.hostWindow).toBe(renderer.hostWindow);
    expect(manager.attachCalls[0]?.request).toEqual(attachRequest);
    expect(manager.navigateCalls).toHaveLength(1);
    expect(manager.navigateCalls[0]?.hostWindow).toBe(renderer.hostWindow);
    expect(manager.navigateCalls[0]?.request).toEqual(navigateRequest);
    expect(manager.reloadCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
    expect(manager.focusCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
    expect(manager.hostFocusCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
      { hostWindow: renderer.hostWindow, tabId: null },
    ]);
  });

  it("dispatches validated find-in-page requests and rejects malformed ones", () => {
    const manager = new RecordingDesktopBrowserViewManager();
    registerDesktopBrowserIpc(manager, createSenderOptions());
    const renderer = createTrustedRenderer("main-window");
    const untrustedSender = createUntrustedSender();

    const findRequest: OmnyoDesktopBrowserFindInPageRequest = {
      tabId: "browser:a",
      text: "WebContents",
      forward: true,
      newSession: true,
    };

    const stopRequest: OmnyoDesktopBrowserStopFindInPageRequest = {
      tabId: "browser:a",
      action: "clearSelection",
    };

    for (const payload of [
      { ...findRequest, text: "" },
      { ...findRequest, text: "a".repeat(1025) },
      { ...findRequest, forward: "yes" },
      { ...findRequest, extra: true },
      { tabId: "browser:a", text: "x" },
    ]) {
      sendBrowserIpc({
        channel: OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
        payload,
        sender: renderer.sender,
      });
    }

    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
      payload: findRequest,
      sender: untrustedSender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
      payload: findRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
      payload: { tabId: "browser:a", action: "explode" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
      payload: stopRequest,
      sender: renderer.sender,
    });

    expect(manager.findInPageCalls).toEqual([
      { hostWindow: renderer.hostWindow, request: findRequest },
    ]);
    expect(manager.stopFindInPageCalls).toEqual([
      { hostWindow: renderer.hostWindow, request: stopRequest },
    ]);
  });

  it("rejects malformed attach and navigate payloads before manager dispatch", () => {
    const manager = new RecordingDesktopBrowserViewManager();
    registerDesktopBrowserIpc(manager, createSenderOptions());
    const renderer = createTrustedRenderer("main-window");

    const validAttachRequest: OmnyoDesktopBrowserAttachRequest = {
      threadId: "thread-1",
      tabId: "browser:a",
      url: "",
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      visible: false,
    };

    for (const payload of [
      { ...validAttachRequest, extra: true },
      { ...validAttachRequest, tabId: "" },
      { ...validAttachRequest, url: oversizedBrowserUrl() },
      { ...validAttachRequest, bounds: { x: 0, y: 0, width: -1, height: 600 } },
    ]) {
      sendBrowserIpc({
        channel: OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
        payload,
        sender: renderer.sender,
      });
    }

    for (const payload of [
      { tabId: "browser:a", url: "" },
      { tabId: "browser:a", url: oversizedBrowserUrl() },
      { tabId: "browser:a", url: "https://example.com/", extra: true },
    ]) {
      sendBrowserIpc({
        channel: OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
        payload,
        sender: renderer.sender,
      });
    }

    expect(manager.attachCalls).toEqual([]);
    expect(manager.navigateCalls).toEqual([]);
  });

  it("rejects malformed bounds, visibility, and tab-command payloads", () => {
    const manager = new RecordingDesktopBrowserViewManager();
    registerDesktopBrowserIpc(manager, createSenderOptions());
    const renderer = createTrustedRenderer("main-window");

    const boundsRequest: OmnyoDesktopBrowserSetBoundsRequest = {
      tabId: "browser:a",
      bounds: { x: 0, y: 0, width: 800, height: 600 },
    };

    const visibleRequest: OmnyoDesktopBrowserSetVisibleRequest = {
      tabId: "browser:a",
      visible: true,
    };

    for (const invalidBoundsPayload of [
      null,
      [],
      { ...boundsRequest, extra: true },
      { tabId: "", bounds: boundsRequest.bounds },
      { tabId: "browser:a" },
      { tabId: "browser:a", bounds: null },
      { tabId: "browser:a", bounds: [] },
      { ...boundsRequest, bounds: { x: 0.5, y: 0, width: 1, height: 1 } },
      {
        ...boundsRequest,
        bounds: { x: Number.NaN, y: 0, width: 1, height: 1 },
      },
      {
        ...boundsRequest,
        bounds: { x: Number.POSITIVE_INFINITY, y: 0, width: 1, height: 1 },
      },
      {
        ...boundsRequest,
        bounds: { x: Number.MAX_SAFE_INTEGER + 1, y: 0, width: 1, height: 1 },
      },
      { ...boundsRequest, bounds: { x: 0, y: 0, width: -1, height: 1 } },
      { ...boundsRequest, bounds: { x: 0, y: 0, width: 1, height: -1 } },
      {
        ...boundsRequest,
        bounds: { x: 0, y: 0, width: 1, height: 1, extra: 0 },
      },
    ]) {
      sendBrowserIpc({
        channel: OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
        payload: invalidBoundsPayload,
        sender: renderer.sender,
      });
    }

    const negativeOriginBoundsRequest: OmnyoDesktopBrowserSetBoundsRequest = {
      tabId: "browser:a",
      bounds: { x: -12, y: -4, width: 0, height: 0 },
    };

    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
      payload: boundsRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
      payload: negativeOriginBoundsRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
      payload: { tabId: "browser:a", visible: "yes" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
      payload: visibleRequest,
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
      payload: visibleRequest,
      sender: renderer.sender,
    });

    for (const channel of [
      OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
      OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
      OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
      OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
      OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
      OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
    ]) {
      sendBrowserIpc({
        channel,
        payload: { tabId: "", extra: true },
        sender: renderer.sender,
      });
    }

    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });
    sendBrowserIpc({
      channel: OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
      payload: { tabId: "browser:a" },
      sender: renderer.sender,
    });

    expect(manager.setBoundsCalls).toEqual([
      { hostWindow: renderer.hostWindow, request: boundsRequest },
      { hostWindow: renderer.hostWindow, request: negativeOriginBoundsRequest },
    ]);
    expect(manager.setVisibleCalls).toEqual([
      { hostWindow: renderer.hostWindow, request: visibleRequest },
    ]);
    expect(manager.setVisibleWithoutFocusCalls).toEqual([
      { hostWindow: renderer.hostWindow, request: visibleRequest },
    ]);
    expect(manager.detachCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
    expect(manager.goBackCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
    expect(manager.goForwardCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
    expect(manager.stopCalls).toEqual([
      { hostWindow: renderer.hostWindow, tabId: "browser:a" },
    ]);
  });
});
