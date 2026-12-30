import { once } from "node:events";
import type { WebContents } from "electron";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import {
  DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE,
  desktopBrowserRegistrationSchema,
  desktopBrowserChangedSchema,
} from "@omnyo/host-daemon-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDesktopBrowserAppCommand } from "../src/desktop-browser-shortcuts.js";
import { createDesktopBrowserCdpAdapter } from "../src/desktop-browser-cdp-adapter.js";
import { createDesktopBrowserBroker } from "../src/desktop-browser-broker.js";
import { createDesktopBrowserBrokerClient } from "../src/desktop-browser-broker-client.js";
import { captureDesktopBrowserPage } from "../src/desktop-browser-capture.js";
import {
  AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS,
  LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS,
  MAX_HIDDEN_LIVE_AGENT_VIEWS,
  browserPageEvaluationSource,
  createDesktopBrowserViewManager as createProductionDesktopBrowserViewManager,
  type CreateDesktopBrowserViewManagerArgs,
  type DesktopBrowserViewManager,
} from "../src/desktop-browser-view.js";
import {
  OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_PAGE_WORLD_ID,
} from "../src/desktop-browser-ipc.js";
import {
  attachBrowserTab,
  FakeHostWindow,
  findResultPushesOf,
  settlePendingCaptures as settleViewPendingCaptures,
  snapshotPushesOf,
  type BrowserViewElectronMock,
  type FakeWindowOpenDecision,
} from "./helpers/fake-browser-view.js";

function createDesktopBrowserViewManager(
  args: Partial<CreateDesktopBrowserViewManagerArgs> = {},
): DesktopBrowserViewManager {
  return createProductionDesktopBrowserViewManager({
    dispatchAppCommand: () => undefined,
    focusHostWebContents: () => undefined,
    pagePreloadPath: null,
    resolveAppCommand: () => null,
    ...args,
  });
}

const electronState = vi.hoisted(() => ({
  mock: null as unknown as BrowserViewElectronMock,
}));

vi.mock("electron", async () => {
  const { createBrowserViewElectronMock } =
    await import("./helpers/fake-browser-view.js");

  electronState.mock = createBrowserViewElectronMock();

  return {
    BrowserWindow: electronState.mock.FakeBrowserWindow,
    Menu: electronState.mock.Menu,
    WebContentsView: electronState.mock.FakeWebContentsView,
    clipboard: electronState.mock.clipboard,
    session: electronState.mock.session,
    nativeImage: {
      createFromBuffer: () => electronState.mock.fakeCapturedImage,
    },
  };
});

const electronMock = new Proxy({} as BrowserViewElectronMock, {
  get(_target, prop) {
    return Reflect.get(electronState.mock, prop);
  },
});

beforeEach(() => {
  vi.useRealTimers();
  electronMock.fakeSessions.length = 0;
  electronMock.fakeViews.length = 0;
  electronMock.fakeWindows.length = 0;
});

function settlePendingCaptures(
  view: BrowserViewElectronMock["fakeViews"][number],
): Promise<void> {
  return settleViewPendingCaptures(electronState.mock, view);
}

function requireFakeView(
  index: number,
): (typeof electronMock.fakeViews)[number] {
  const view = electronMock.fakeViews[index];
  expect(view).toBeDefined();

  if (view === undefined) {
    throw new Error("Expected the browser view to be created.");
  }

  return view;
}

describe("browser page scripts", () => {
  it("awaits JSON values and binds the isolated bridge to the request channel", async () => {
    const posted: Array<{ channel: string; data: unknown }> = [];

    const isolated = await runInNewContext(
      browserPageEvaluationSource({
        tabId: "browser:a",
        world: "isolated",
        channel: "agent-annotations",
        expression:
          "(omnyo.postMessage({ step: 1 }), Promise.resolve({ title: 'ok', skipped: undefined })) // trailing comment",
      }),
      {
        __omnyoBrowserPage: {
          postMessage: (channel: string, data: unknown) => {
            posted.push({ channel, data });
          },
        },
      },
    );

    expect(isolated).toEqual({ ok: true, value: { title: "ok" } });
    expect(posted).toEqual([
      { channel: "agent-annotations", data: { step: 1 } },
    ]);

    const main = await runInNewContext(
      browserPageEvaluationSource({
        tabId: "browser:a",
        world: "main",
        channel: "agent-annotations",
        expression: "omnyo === null ? missingPageValue.read : 1",
      }),
      {},
    );

    expect(main.ok).toBe(false);
    expect(String(main.error)).toContain("missingPageValue is not defined");
  });

  it("binds only the canonical evaluator helper and keeps main-world null", async () => {
    const request = { tabId: "tab-one", channel: "plugin-owner" };

    const isolated = await runInNewContext(
      browserPageEvaluationSource({
        ...request,
        world: "isolated",
        expression: "typeof omnyo",
      }),
      {},
    );

    expect(isolated).toEqual({ ok: true, value: "object" });

    const main = await runInNewContext(
      browserPageEvaluationSource({
        ...request,
        world: "main",
        expression: "omnyo === null",
      }),
      {},
    );

    expect(main).toEqual({ ok: true, value: true });

    const legacy = await runInNewContext(
      browserPageEvaluationSource({
        ...request,
        world: "isolated",
        expression: "typeof bb",
      }),
      {},
    );

    expect(legacy).toEqual({ ok: true, value: "undefined" });
  });

  it("preserves provided evaluator source bytes without rewriting legacy-looking user data", async () => {
    const expression = String.raw`({ marker: "omnyo.postMessage", nested: { omnyo: "opaque user bytes" }, text: "line-one\nline-two" })`;

    const source = browserPageEvaluationSource({
      tabId: "tab-one",
      channel: "plugin-owner",
      world: "isolated",
      expression,
    });

    expect(source).toContain(expression + "\n");
    const result = await runInNewContext(source, {});
    expect(result).toEqual({
      ok: true,
      value: {
        marker: "omnyo.postMessage",
        nested: { omnyo: "opaque user bytes" },
        text: "line-one\nline-two",
      },
    });
  });

  it("routes evaluation to the requested world and rejects malformed results", async () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      managerArgs: { pagePreloadPath: "/app/dist/browser-page-preload.cjs" },
      webContentsId: 91,
    });

    expect(view.options.webPreferences.preload).toBe(
      "/app/dist/browser-page-preload.cjs",
    );

    view.webContents.executeJavaScriptResult = { ok: true, value: 3 };
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "1 + 2",
          world: "main",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({ ok: true, value: 3 });
    expect(view.webContents.executeJavaScriptCalls).toHaveLength(1);
    expect(view.webContents.isolatedWorldCalls).toEqual([]);

    view.webContents.executeJavaScriptResult = undefined;
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "document.title",
          world: "isolated",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Browser page script returned no result",
    });
    expect(
      view.webContents.isolatedWorldCalls.map((call) => call.worldId),
    ).toEqual([OMNYO_DESKTOP_BROWSER_PAGE_WORLD_ID]);

    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:missing",
          expression: "1",
          world: "main",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({ ok: false, error: "Browser tab is not available" });
  });

  it("forwards only well-formed guest messages to the owning host window", () => {
    const { hostWindow, view } = createAttachedFixture({
      managerArgs: { pagePreloadPath: "/app/dist/browser-page-preload.cjs" },
      webContentsId: 92,
    });

    view.webContents.emitIpc(OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "agent-annotations",
      data: { type: "state", active: true },
    });
    view.webContents.emitIpc(OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "",
      data: 1,
    });
    view.webContents.emitIpc(OMNYO_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "agent-annotations",
      data: { text: "a".repeat(1_000_001) },
    });

    const pushes = hostWindow.webContents.sentChannels.flatMap(
      (channel, index) =>
        channel === OMNYO_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL
          ? [hostWindow.webContents.sentPayloads[index]]
          : [],
    );

    expect(pushes).toEqual([
      {
        tabId: "browser:a",
        channel: "agent-annotations",
        data: { type: "state", active: true },
      },
    ]);
  });

  it("keeps isolated page scripts unavailable without the page preload", async () => {
    const manager = createDesktopBrowserViewManager();

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 93,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    expect(view.options.webPreferences.preload).toBeUndefined();
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "1",
          world: "isolated",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Browser page scripts are not available",
    });
    expect(view.webContents.isolatedWorldCalls).toEqual([]);
  });
});

function createAttachedFixture(
  options: {
    bounds?: { x: number; y: number; width: number; height: number };
    contentBounds?: { width: number; height: number };
    managerArgs?: Partial<CreateDesktopBrowserViewManagerArgs>;
    tabId?: string;
    threadId?: string;
    url?: string;
    visible?: boolean;
    webContentsId?: number;
  } = {},
) {
  const manager = createDesktopBrowserViewManager({
    partition: "persist:test",
    ...options.managerArgs,
  });

  const hostWindow = new FakeHostWindow({
    contentBounds: options.contentBounds ?? { width: 700, height: 450 },
    webContentsId: options.webContentsId ?? 91,
  });

  if (options.visible !== undefined || options.bounds !== undefined) {
    manager.attach({
      hostWindow,
      request: {
        threadId: options.threadId ?? "thread-1",
        tabId: options.tabId ?? "browser:a",
        url: options.url ?? "https://example.com",
        bounds: options.bounds ?? { x: 100, y: 50, width: 500, height: 350 },
        visible: options.visible ?? true,
      },
    });
  } else {
    attachBrowserTab({
      manager,
      hostWindow,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      tabId: options.tabId ?? "browser:a",
      url: options.url ?? "https://example.com/",
    });
  }

  return { manager, hostWindow, view: requireFakeView(0) };
}

function createRendererRecoveryFixture(
  webContentsId: number,
  threadId = "thread-1",
) {
  return createAttachedFixture({
    threadId,
    url: "https://example.com/original",
    webContentsId,
  });
}

function openTabPushesOf(hostWindow: FakeHostWindow): string[] {
  const pushes: string[] = [];

  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("url" in payload && !("tabId" in payload)) {
      pushes.push(payload.url);
    }
  }

  return pushes;
}

function scopedOpenTabPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; url: string }> {
  const pushes: Array<{ tabId: string; url: string }> = [];

  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("url" in payload && "tabId" in payload && !("title" in payload)) {
      pushes.push(payload);
    }
  }

  return pushes;
}

function createCdpAdapterFixture() {
  const fixture = createRendererRecoveryFixture(91);
  const createTab = vi.fn(async () => "browser:a");
  const activateTab = vi.fn(async () => undefined);
  const closeTab = vi.fn(async () => undefined);

  const adapter = createDesktopBrowserCdpAdapter({
    manager: fixture.manager,
    createTab,
    activateTab,
    closeTab,
  });

  const scope = { hostWebContentsId: 91, threadId: "thread-1" };
  const page = adapter.listTabs(scope)[0];

  if (page === undefined) throw new Error("Expected a native CDP page");

  return { ...fixture, adapter, scope, page, createTab, activateTab, closeTab };
}

describe("DesktopBrowserCdpAdapter", () => {
  it.each(["complete", "timeout"])(
    "requests frames only while a native screenshot is pending: %s",
    async (outcome) => {
      vi.useFakeTimers();
      const { page, view } = createCdpAdapterFixture();

      try {
        page.attach();
        await Promise.resolve();

        let complete: (value: { data: string }) => void = () => {
          throw new Error("Screenshot not started");
        };

        const screenshot = new Promise<{ data: string }>((resolve) => {
          complete = resolve;
        });

        view.webContents.debugger.sendCommand.mockReturnValueOnce(screenshot);

        const frames = vi
          .spyOn(view.webContents, "capturePage")
          .mockResolvedValue(electronMock.fakeCapturedImage);

        const params = {
          format: "jpeg",
          quality: 63,
          clip: { x: 2, y: 3, width: 400, height: 200, scale: 0.5 },
          captureBeyondViewport: true,
        };

        const pending = page.send("Page.captureScreenshot", params, "child");

        const assertion =
          outcome === "timeout"
            ? expect(pending).rejects.toThrow(
                "Native browser screenshot timed out",
              )
            : expect(pending).resolves.toEqual({ data: "encoded-image" });

        await vi.advanceTimersByTimeAsync(48);
        expect(frames).toHaveBeenCalledTimes(1);
        expect(frames).toHaveBeenLastCalledWith(undefined, {
          stayHidden: true,
          stayAwake: true,
        });
        await vi.advanceTimersByTimeAsync(152);
        expect(frames).toHaveBeenCalledTimes(2);
        expect(view.webContents.debugger.sendCommand).toHaveBeenLastCalledWith(
          "Page.captureScreenshot",
          params,
          "child",
        );

        if (outcome === "complete") complete({ data: "encoded-image" });
        else {
          await vi.advanceTimersByTimeAsync(5000);
          expect(frames).toHaveBeenCalledTimes(5);
        }

        await assertion;
        const frameCount = frames.mock.calls.length;
        await vi.advanceTimersByTimeAsync(1000);
        expect(frames).toHaveBeenCalledTimes(frameCount);
        expect(view.webContents.focusCalls).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
        complete({ data: "late-image" });
      } finally {
        page.detach();
        vi.useRealTimers();
      }
    },
  );
  it.each(["failure", "cancel", "reattach"])(
    "blocks commands when initialization encounters %s",
    async (mode) => {
      const { page, view } = createCdpAdapterFixture();

      let complete: () => void = () => {
        throw new Error("Expected pending preparation");
      };

      const prepared = new Promise<Record<string, never>>((resolve, reject) => {
        complete = () =>
          mode === "failure"
            ? reject(new Error("Preparation failed"))
            : resolve({});
      });

      const nativeSend = view.webContents.debugger.sendCommand;
      nativeSend.mockReturnValueOnce(prepared);
      page.attach();
      const controller = new AbortController();

      const pending = page.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed" },
        "child",
        controller.signal,
      );

      const rejected = expect(pending).rejects.toThrow(
        mode === "failure"
          ? /Preparation failed/
          : mode === "cancel"
            ? /abort/i
            : /attachment changed/,
      );

      if (mode === "cancel") controller.abort();

      if (mode === "reattach") {
        page.detach();
        page.attach();
      }

      complete();
      await rejected;
      expect(
        nativeSend.mock.calls.every(
          ([method]) => method === "Emulation.setFocusEmulationEnabled",
        ),
      ).toBe(true);

      if (mode === "cancel") {
        await page.send(
          "Runtime.enable",
          {},
          "other",
          new AbortController().signal,
        );
        expect(nativeSend).toHaveBeenLastCalledWith(
          "Runtime.enable",
          {},
          "other",
        );
      }

      page.detach();
    },
  );

  it("retains live wrappers while hidden and stops exposing removed targets", async () => {
    const { manager, hostWindow, view, adapter, scope, page } =
      createCdpAdapterFixture();

    expect(adapter.listTabs({ ...scope, threadId: "other" })).toEqual([]);
    expect(adapter.listTabs({ ...scope, hostWebContentsId: 910 })).toEqual([]);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    view.webContents.emitDidNavigate("https://example.com/next");
    view.webContents.emitPageTitleUpdated("Next");
    expect(adapter.listTabs(scope)[0]).toBe(page);
    expect(page.url).toBe("https://example.com/next");
    expect(page.title).toBe("Next");
    page.attach();
    await Promise.resolve();
    page.attach();
    await Promise.resolve();
    expect(view.webContents.debugger.attachCalls).toEqual(["1.3"]);
    manager.detach({ hostWindow, tabId: "browser:a" });
    expect(adapter.listTabs(scope)).toEqual([]);
    await expect(page.send("Runtime.enable", {})).rejects.toThrow(
      "no longer available",
    );
    expect(
      view.webContents.debugger.sendCommand,
    ).toHaveBeenCalledExactlyOnceWith("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
  });

  it("validates debugger JSON and forwards native child session IDs", async () => {
    const { page, view } = createCdpAdapterFixture();
    const nativeDebugger = view.webContents.debugger;
    page.attach();
    await Promise.resolve();
    nativeDebugger.sendCommand.mockResolvedValueOnce({
      result: { value: [1, null, "ok"] },
    });
    await expect(
      page.send("Runtime.evaluate", { expression: "value" }, "child-1"),
    ).resolves.toEqual({
      result: { value: [1, null, "ok"] },
    });
    expect(nativeDebugger.sendCommand).toHaveBeenCalledWith(
      "Runtime.evaluate",
      { expression: "value" },
      "child-1",
    );
    nativeDebugger.sendCommand.mockResolvedValueOnce({
      value: () => undefined,
    });
    await expect(page.send("Runtime.evaluate", {})).rejects.toThrow();
    nativeDebugger.sendCommand.mockResolvedValueOnce([]);
    await expect(page.send("Runtime.evaluate", {})).rejects.toThrow();

    const listener = vi.fn();
    const unsubscribe = page.onMessage(listener);
    nativeDebugger.emitMessage(
      "Runtime.consoleAPICalled",
      { args: [{ value: "ok" }] },
      "child-1",
    );
    nativeDebugger.emitMessage(
      "Runtime.consoleAPICalled",
      { value: () => undefined },
      "child-1",
    );
    nativeDebugger.emitMessage("Runtime.consoleAPICalled", [], "child-1");
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      "Runtime.consoleAPICalled",
      { args: [{ value: "ok" }] },
      "child-1",
    );
    unsubscribe();
    nativeDebugger.emitMessage("Runtime.consoleAPICalled", {}, "");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("holds page dialogs for the controlling agent instead of showing them natively", () => {
    const { page, view } = createCdpAdapterFixture();
    const webContents = view.webContents;
    const nativeDebugger = webContents.debugger;
    const ownerDialog = vi.fn();
    webContents.emitRunDialog({ dialogType: "alert" }, ownerDialog);
    expect(webContents.nativeDialogs.map(({ callback }) => callback)).toEqual([
      ownerDialog,
    ]);

    page.attach();
    const agentHandled = vi.fn();
    webContents.emitRunDialog({ dialogType: "alert" }, agentHandled);
    nativeDebugger.emitMessage(
      "Page.javascriptDialogClosed",
      { result: false, userInput: "" },
      "",
    );
    page.detach();
    expect(agentHandled).not.toHaveBeenCalled();

    page.attach();
    const pendingAtRelease = vi.fn();
    webContents.emitRunDialog({ dialogType: "confirm" }, pendingAtRelease);
    page.detach();
    expect(pendingAtRelease).toHaveBeenCalledExactlyOnceWith(false, "");

    page.attach();
    const cancelledByNavigation = vi.fn();
    webContents.emitRunDialog({ dialogType: "alert" }, cancelledByNavigation);
    webContents.emitCancelDialogs();
    page.detach();
    expect(cancelledByNavigation).not.toHaveBeenCalled();

    const ownerDialogAfterRelease = vi.fn();
    webContents.emitRunDialog({ dialogType: "alert" }, ownerDialogAfterRelease);
    expect(webContents.nativeDialogs.map(({ callback }) => callback)).toEqual([
      ownerDialog,
      ownerDialogAfterRelease,
    ]);
    expect(ownerDialogAfterRelease).not.toHaveBeenCalled();
  });

  it("rejects another debugger controller and invalidates commands across detach and reattach", async () => {
    const { page, view } = createCdpAdapterFixture();
    const nativeDebugger = view.webContents.debugger;
    nativeDebugger.attach("external");
    expect(() => page.attach()).toThrow("already has a controller");
    page.detach();
    expect(nativeDebugger.isAttached()).toBe(true);
    expect(nativeDebugger.detachCalls).toBe(0);
    nativeDebugger.detach();
    page.attach();
    await Promise.resolve();
    expect(view.webContents.getBackgroundThrottling()).toBe(false);
    const listener = vi.fn();
    const offDetach = page.onDetach(listener);

    let completeResponse: () => void = () => {
      throw new Error("Expected a pending debugger response");
    };

    const response = new Promise<Record<string, never>>((resolve) => {
      completeResponse = () => resolve({});
    });

    nativeDebugger.sendCommand.mockReturnValueOnce(response);
    const pending = page.send("Runtime.enable", {});
    nativeDebugger.detach();
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(page.send("Runtime.enable", {})).rejects.toThrow(
      "not attached",
    );
    page.attach();
    await Promise.resolve();
    completeResponse();
    await expect(pending).rejects.toThrow("attachment changed");
    offDetach();
    page.detach();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(view.webContents.getBackgroundThrottling()).toBe(true);
  });

  function holdCdpCaptures(view: (typeof electronMock.fakeViews)[number]) {
    const captures: Array<() => void> = [];
    view.webContents.debugger.sendCommand.mockImplementation((method) => {
      if (method !== "Page.captureScreenshot") return Promise.resolve({});

      return new Promise((resolve) =>
        captures.push(() => resolve({ data: "png" })),
      );
    });

    return () => {
      const complete = captures.shift();

      if (complete === undefined)
        throw new Error("Expected pending render capture");
      complete();
    };
  }

  it("shares the initial render barrier without reordering pointer commands", async () => {
    const { page, view } = createCdpAdapterFixture();
    const completeCapture = holdCdpCaptures(view);
    page.attach();
    await Promise.resolve();
    const nativeSend = view.webContents.debugger.sendCommand;

    const down = page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 20,
      y: 20,
    });

    const up = page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 20,
      y: 20,
    });

    expect(nativeSend).toHaveBeenNthCalledWith(
      2,
      "Page.captureScreenshot",
      {
        format: "png",
        captureBeyondViewport: false,
        optimizeForSpeed: true,
      },
      undefined,
    );
    completeCapture();
    await Promise.all([down, up]);
    expect(nativeSend.mock.calls.slice(2).map((call) => call[1])).toEqual([
      { type: "mousePressed", x: 20, y: 20 },
      { type: "mouseReleased", x: 20, y: 20 },
    ]);
    await page.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(
      nativeSend.mock.calls.filter(
        (call) => call[0] === "Page.captureScreenshot",
      ),
    ).toHaveLength(1);
    view.webContents.emitDidStartNavigation();

    const next = page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 30,
      y: 30,
    });

    expect(
      nativeSend.mock.calls.filter(
        (call) => call[0] === "Page.captureScreenshot",
      ),
    ).toHaveLength(2);
    completeCapture();
    await next;
    page.detach();
  });

  it.each(["navigation", "reattach"])(
    "rejects buffered input after %s changes the page",
    async (change) => {
      const { page, view } = createCdpAdapterFixture();
      const completeCapture = holdCdpCaptures(view);
      page.attach();
      await Promise.resolve();

      const pending = page.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 20,
        y: 20,
      });

      const rejected = expect(pending).rejects.toThrow("changed before input");

      if (change === "navigation") view.webContents.emitDidStartNavigation();
      else {
        page.detach();
        page.attach();
        await Promise.resolve();
      }

      completeCapture();
      await rejected;
      expect(
        view.webContents.debugger.sendCommand.mock.calls
          .map((call) => call[0])
          .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
      ).toEqual(["Page.captureScreenshot"]);

      const next = page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: 30,
        y: 30,
      });

      completeCapture();
      await next;
      expect(
        view.webContents.debugger.sendCommand.mock.calls
          .map((call) => call[0])
          .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
      ).toEqual([
        "Page.captureScreenshot",
        "Page.captureScreenshot",
        "Input.dispatchMouseEvent",
      ]);
      page.detach();
    },
  );

  it("retries a failed render capture before dispatching later input", async () => {
    const { page, view } = createCdpAdapterFixture();
    page.attach();
    await Promise.resolve();
    const nativeSend = view.webContents.debugger.sendCommand;
    nativeSend.mockRejectedValueOnce(new Error("Temporary capture failure"));
    await expect(
      page.send("Input.dispatchMouseEvent", { type: "mousePressed" }),
    ).rejects.toThrow("Temporary capture failure");
    nativeSend.mockResolvedValueOnce({ data: "png" });
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved" });
    expect(
      nativeSend.mock.calls
        .map((call) => call[0])
        .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
    ).toEqual([
      "Page.captureScreenshot",
      "Page.captureScreenshot",
      "Input.dispatchMouseEvent",
    ]);
    page.detach();
  });

  it("cancels one session's buffered pointer without cancelling another session's input", async () => {
    const { page, view } = createCdpAdapterFixture();
    const completeCapture = holdCdpCaptures(view);
    page.attach();
    await Promise.resolve();
    const controller = new AbortController();

    const cancelled = page.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed" },
      "child",
      controller.signal,
    );

    const rejected = expect(cancelled).rejects.toThrow(/abort/i);

    const surviving = page.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved" },
      "child",
      new AbortController().signal,
    );

    controller.abort();
    completeCapture();
    await rejected;
    await surviving;
    expect(view.webContents.debugger.sendCommand.mock.calls).toEqual([
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      [
        "Page.captureScreenshot",
        { format: "png", captureBeyondViewport: false, optimizeForSpeed: true },
        undefined,
      ],
      ["Input.dispatchMouseEvent", { type: "mouseMoved" }, "child"],
    ]);
    page.detach();
  });

  it("routes lifecycle callbacks only for registered scoped tabs and forwards manager notifications", async () => {
    const { manager, adapter, scope, view, createTab, activateTab, closeTab } =
      createCdpAdapterFixture();

    const { signal } = new AbortController();
    await expect(
      adapter.createTab(scope, "https://example.com", signal),
    ).resolves.toBe("browser:a");
    expect(createTab).toHaveBeenCalledWith(
      scope,
      "https://example.com",
      signal,
    );
    createTab.mockResolvedValueOnce("outside");
    await expect(
      adapter.createTab(scope, "https://example.com", signal),
    ).rejects.toThrow("outside the requested scope");
    await expect(
      adapter.activateTab({ ...scope, threadId: "other" }, "browser:a", signal),
    ).rejects.toThrow("outside the requested scope");
    await expect(adapter.closeTab(scope, "outside", signal)).rejects.toThrow(
      "outside the requested scope",
    );
    expect(activateTab).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    await adapter.activateTab(scope, "browser:a", signal);
    await adapter.closeTab(scope, "browser:a", signal);
    expect(activateTab).toHaveBeenCalledExactlyOnceWith(
      scope,
      "browser:a",
      signal,
    );
    expect(closeTab).toHaveBeenCalledExactlyOnceWith(
      scope,
      "browser:a",
      signal,
    );

    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);
    view.webContents.emitDidNavigate("https://example.com/next");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    manager.destroyAll();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns native focus to the host while a controller owns the tab", async () => {
    vi.useFakeTimers();
    const focusHostWebContents = vi.fn();

    const { manager, hostWindow, view } = createAttachedFixture({
      managerArgs: { focusHostWebContents },
      threadId: "thread-1",
      url: "https://example.com",
      webContentsId: 92,
    });

    const page = createDesktopBrowserCdpAdapter({
      manager,
      createTab: async () => "browser:a",
      activateTab: async () => undefined,
      closeTab: async () => undefined,
    }).listTabs({ hostWebContentsId: 92, threadId: "thread-1" })[0];

    if (page === undefined) throw new Error("Expected a native CDP page");

    const focusedPushes = () =>
      hostWindow.webContents.sentChannels.filter(
        (channel) => channel === "omnyo-desktop:browser:focused",
      ).length;

    try {
      page.attach();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      expect(focusedPushes()).toBe(0);
      expect(focusHostWebContents).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledExactlyOnceWith(92);

      hostWindow.focused = false;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(1);
      hostWindow.emitFocus();
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      view.webContents.nativelyFocused = false;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      manager.focus({ hostWindow, tabId: "browser:a" });
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      page.detach();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);
      expect(focusedPushes()).toBe(1);
    } finally {
      page.detach();
      manager.destroyAll();
      vi.useRealTimers();
    }
  });

  it("returns native focus to the host from a hidden tab", async () => {
    vi.useFakeTimers();
    const focusHostWebContents = vi.fn();

    const { manager, hostWindow, view } = createAttachedFixture({
      managerArgs: { focusHostWebContents },
      url: "https://example.com",
      webContentsId: 92,
    });

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });

    try {
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledExactlyOnceWith(92);
      expect(hostWindow.webContents.sentChannels).not.toContain(
        "omnyo-desktop:browser:focused",
      );
    } finally {
      manager.destroyAll();
      vi.useRealTimers();
    }
  });
});

describe("DesktopBrowserViewManager", () => {
  it("pauses media inside nested open shadow roots when hidden", async () => {
    const {
      manager,
      hostWindow,
      view: { webContents: contents },
    } = createAttachedFixture({
      contentBounds: { width: 1000, height: 800 },
      tabId: "browser:shadow-media",
      url: "https://example.com/video",
      webContentsId: 1,
    });

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:shadow-media", visible: false },
    });

    const code =
      contents.mainFrame.framesInSubtree[0]?.executeJavaScript.mock.calls.at(
        -1,
      )?.[0];

    expect(code).toBeDefined();
    const pause = vi.fn();

    const nestedHost = {
      shadowRoot: { querySelectorAll: () => [{ pause }] },
    };

    const host = {
      shadowRoot: {
        querySelectorAll: (selector: string) =>
          selector === "*" ? [nestedHost] : [],
      },
    };

    await runInNewContext(code ?? "", {
      document: {
        querySelectorAll: (selector: string) =>
          selector === "*" ? [host] : [],
      },
    });
    expect(pause).toHaveBeenCalledOnce();
  });

  it("keeps newly created hidden tabs silent, including autoplay after loading", () => {
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });

    const manager = createDesktopBrowserViewManager();
    manager.createTab({
      hostWindow,
      tabId: "browser:media",
      threadId: "thread-1",
      url: "https://example.com/video",
      viewport: { width: 800, height: 600 },
    });
    const contents = requireFakeView(0).webContents;
    expect(contents.audioMuted).toBe(true);

    for (const frame of contents.mainFrame.framesInSubtree)
      frame.executeJavaScript.mockClear();
    contents.emitDidFinishLoad();
    contents.emitMediaStartedPlaying();

    for (const frame of contents.mainFrame.framesInSubtree) {
      expect(frame.executeJavaScript).toHaveBeenCalled();
    }

    expect(contents.audioMuted).toBe(true);
  });

  it.each(["setVisible", "setVisibleWithoutFocus"] as const)(
    "%s pauses hidden media in every frame without resuming it on reveal",
    async (method) => {
      const hostWindow = new FakeHostWindow({
        webContentsId: 1,
        contentBounds: { width: 1000, height: 800 },
      });

      const manager = createDesktopBrowserViewManager();
      attachBrowserTab({
        hostWindow,
        manager,
        tabId: "browser:media",
        url: "https://example.com/video",
      });
      const contents = requireFakeView(0).webContents;
      expect(contents.audioMuted).toBe(false);

      for (const frame of contents.mainFrame.framesInSubtree)
        frame.executeJavaScript.mockClear();
      manager[method]({
        hostWindow,
        request: { tabId: "browser:media", visible: false },
      });
      expect(contents.audioMuted).toBe(true);

      for (const frame of contents.mainFrame.framesInSubtree) {
        const code = frame.executeJavaScript.mock.calls.at(-1)?.[0];
        expect(code).toBeDefined();
        const pause = vi.fn();
        await runInNewContext(code ?? "", {
          document: { querySelectorAll: () => [{ pause }] },
        });
        expect(pause).toHaveBeenCalledOnce();
        frame.executeJavaScript.mockClear();
      }

      manager[method]({
        hostWindow,
        request: { tabId: "browser:media", visible: true },
      });
      expect(contents.audioMuted).toBe(false);
      contents.emitMediaStartedPlaying();

      for (const frame of contents.mainFrame.framesInSubtree) {
        expect(frame.executeJavaScript).not.toHaveBeenCalled();
      }

      manager.beginWindowResize(hostWindow);
      await settlePendingCaptures(requireFakeView(0));
      expect(contents.audioMuted).toBe(false);

      for (const frame of contents.mainFrame.framesInSubtree) {
        expect(frame.executeJavaScript).not.toHaveBeenCalled();
      }

      manager.endWindowResize(hostWindow);
    },
  );

  it.each(["local", "enrolled"])(
    "preserves same-server reconnect tabs but clears them before a different server registration (%s daemon)",
    async (daemon) => {
      const threadId = "thr_23456789ab";
      const newServerThreadId = "thr_3456789abc";

      const { manager, hostWindow } = createRendererRecoveryFixture(
        91,
        threadId,
      );

      const broker = createDesktopBrowserBroker({
        manager,
        product: "Chrome/test",
      });

      broker.registerWindow(
        Object.assign(hostWindow, {
          focus() {},
          show() {},
          restore() {},
          isMinimized: () => false,
        }),
      );
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      const address = server.address();

      if (typeof address === "string" || address === null)
        throw new Error("Expected TCP address");
      const dataDir = await mkdtemp(join(tmpdir(), "omnyo-native-origin-"));

      const frameSchema = z.union([
        desktopBrowserRegistrationSchema,
        desktopBrowserChangedSchema,
      ]);

      const messages: Array<{
        peer: number;
        frame: z.infer<typeof frameSchema>;
      }> = [];

      let peers = 0;
      server.on("connection", (socket) => {
        const peer = ++peers;
        socket.on("message", (data) =>
          messages.push({
            peer,
            frame: frameSchema.parse(JSON.parse(data.toString())),
          }),
        );
      });
      let serverUrl = "https://first.example";

      if (daemon === "enrolled") {
        await writeFile(
          join(dataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
          JSON.stringify({
            version: 1,
            hostId: "local-host",
            serverUrl: "http://127.0.0.1:38886",
            url: `ws://127.0.0.1:${address.port}/desktop-browser`,
            token: "b".repeat(64),
          }),
          { mode: 0o600 },
        );
      }

      const writeDescriptor = async () => {
        const directory =
          daemon === "local"
            ? dataDir
            : join(dataDir, ".omnyo-machines", new URL(serverUrl).host);

        await mkdir(directory, { recursive: true });
        await writeFile(
          join(directory, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
          JSON.stringify({
            version: 1,
            hostId: "host-1",
            serverUrl,
            url: `ws://127.0.0.1:${address.port}/desktop-browser`,
            token: "a".repeat(64),
          }),
          { mode: 0o600 },
        );
      };

      await writeDescriptor();

      const client = createDesktopBrowserBrokerClient({
        broker,
        dataDir,
        homeDir: dataDir,
        getServerUrl: () => serverUrl,
      });

      const hasOriginalTab = (peer: number) =>
        messages.some(
          (message) =>
            message.peer === peer &&
            message.frame.type === "desktop-browser.changed" &&
            message.frame.tabs.some((tab) => tab.tabId === "browser:a"),
        );

      try {
        await vi.waitFor(() => expect(hasOriginalTab(1)).toBe(true));
        client.reconnect();
        await vi.waitFor(() => expect(hasOriginalTab(2)).toBe(true));
        expect(
          manager.listTabs({ hostWebContentsId: 91, threadId }),
        ).toHaveLength(1);
        const target = broker.getTarget(91);

        if (!target) throw new Error("Expected connected desktop");
        await broker.execute({
          type: "desktop.browser.acquire_control",
          instanceId: target.instanceId,
          generation: target.generation,
          threadId,
          leaseId: "origin-lease",
          tabIds: ["browser:a"],
          controllerLabel: "Test",
          expiresAt: Date.now() + 60_000,
        });
        serverUrl = "https://second.example";
        await writeDescriptor();
        client.reconnect();
        expect(
          manager.listTabs({ hostWebContentsId: 91, threadId: null }),
        ).toEqual([]);
        expect(broker.getControl(91, "browser:a")).toBeNull();
        await vi.waitFor(() =>
          expect(
            messages.some(
              ({ peer, frame }) =>
                peer === 3 &&
                frame.type === "register" &&
                frame.serverUrl === serverUrl,
            ),
          ).toBe(true),
        );
        manager.attach({
          hostWindow,
          request: {
            tabId: "new-server-tab",
            threadId: newServerThreadId,
            url: "about:blank",
            bounds: { x: 0, y: 0, width: 640, height: 400 },
            visible: false,
          },
        });
        await vi.waitFor(() =>
          expect(
            messages.some(
              ({ peer, frame }) =>
                peer === 3 &&
                frame.type === "desktop-browser.changed" &&
                frame.threadId === newServerThreadId,
            ),
          ).toBe(true),
        );
        expect(
          messages
            .filter(({ peer }) => peer === 3)
            .every(
              ({ frame }) =>
                frame.type === "register" ||
                frame.threadId === newServerThreadId,
            ),
        ).toBe(true);
        expect(hasOriginalTab(3)).toBe(false);
      } finally {
        client.stop();
        broker.dispose();
        manager.destroyAll();

        for (const socket of server.clients) socket.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(dataDir, { recursive: true, force: true });
      }
    },
  );

  it("captures an unpainted hidden page without detaching another controller", async () => {
    const { manager, view } = createRendererRecoveryFixture(91);

    const [tab] = manager.getAutomationTabs({
      hostWebContentsId: 91,
      threadId: "thread-1",
    });

    if (!tab) throw new Error("Expected native tab");

    const capture = vi
      .spyOn(view.webContents, "capturePage")
      .mockRejectedValue(
        new Error("Current display surface not available for capture"),
      );

    const debuggerApi = view.webContents.debugger;
    debuggerApi.sendCommand.mockResolvedValue({
      data: Buffer.from("jpeg").toString("base64"),
    });

    try {
      await captureDesktopBrowserPage(tab.webContents);
      expect(debuggerApi.isAttached()).toBe(false);
      expect(debuggerApi.detachCalls).toBe(1);
      expect(view.webContents.getBackgroundThrottling()).toBe(true);
      debuggerApi.attach("1.3");
      await captureDesktopBrowserPage(tab.webContents);
      expect(debuggerApi.isAttached()).toBe(true);
      expect(debuggerApi.detachCalls).toBe(1);
      expect(debuggerApi.sendCommand).toHaveBeenCalledWith(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 80, captureBeyondViewport: false },
        undefined,
      );
    } finally {
      capture.mockRestore();
      manager.destroyAll();
    }
  });

  it("requests reveal without activating the window for pages created through a controlled CDP connection", async () => {
    const { manager, hostWindow } = createRendererRecoveryFixture(91);
    const focus = vi.fn();
    const show = vi.fn();
    const restore = vi.fn();

    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });

    broker.registerWindow(
      Object.assign(hostWindow, {
        focus,
        show,
        restore,
        isMinimized: () => true,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0]!;

    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };

    let socket: WebSocket | null = null;

    try {
      await broker.execute({
        type: "desktop.browser.create_tab",
        ...scope,
        tabId: "automation",
        url: "about:blank",
        presentation: "hidden",
      });
      await broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId: "lease",
        tabIds: ["automation"],
        controllerLabel: "Agent",
        expiresAt: Date.now() + 60000,
      });

      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "lease",
        tabIds: ["automation"],
      });

      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.createTarget",
          params: { url: "https://example.com/new" },
        }),
      );
      await vi.waitFor(() =>
        expect(hostWindow.webContents.sentPayloads).toContainEqual(
          expect.objectContaining({
            threadId: "thread-1",
            desktopTarget: {
              hostId: "host-1",
              instanceId: scope.instanceId,
              generation: scope.generation,
            },
          }),
        ),
      );
      expect(focus).not.toHaveBeenCalled();
      expect(show).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();

      const created = manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.url === "https://example.com/new");

      expect(created).toBeDefined();
      expect(hostWindow.webContents.sentPayloads).toContainEqual({
        tabId: created!.tabId,
        threadId: "thread-1",
        desktopTarget: {
          hostId: "host-1",
          instanceId: scope.instanceId,
          generation: scope.generation,
        },
      });
      expect(broker.getControl(91, created!.tabId)?.control?.leaseId).toBe(
        "lease",
      );
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("resumes throttling after automation ends for an agent-created tab", async () => {
    const manager = createDesktopBrowserViewManager();

    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });

    manager.createTab({
      hostWindow,
      tabId: "agent",
      threadId: "thread-1",
      url: "https://example.com/agent",
      viewport: { width: 800, height: 600 },
    });

    const view = requireFakeView(0);
    expect(view.webContents.getBackgroundThrottling()).toBe(true);

    const adapter = createDesktopBrowserCdpAdapter({
      manager,
      createTab: async () => "agent",
      activateTab: async () => undefined,
      closeTab: async () => undefined,
    });

    const [page] = adapter.listTabs({
      hostWebContentsId: 1,
      threadId: "thread-1",
    });

    if (!page) throw new Error("Expected the agent page");

    try {
      page.attach();
      expect(view.webContents.getBackgroundThrottling()).toBe(false);
      await expect(page.send("Runtime.enable", {})).resolves.toEqual({});
      page.detach();
      expect(view.visible).toBe(false);
      expect(view.webContents.getBackgroundThrottling()).toBe(true);
    } finally {
      page.detach();
      manager.destroyAll();
    }
  });

  it("adds a tab a controlled page opens to its lease and keeps the lease when that tab closes itself", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);

    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });

    broker.registerWindow(
      Object.assign(hostWindow, {
        focus() {},
        show() {},
        restore() {},
        isMinimized: () => false,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0]!;

    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };

    let socket: WebSocket | null = null;

    try {
      await broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId: "lease",
        tabIds: ["browser:a"],
        controllerLabel: "Agent",
        expiresAt: Date.now() + 60_000,
      });

      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "lease",
        tabIds: ["browser:a"],
      });

      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      const events: Array<{ method?: string; params?: unknown }> = [];
      socket.on("message", (data) => events.push(JSON.parse(String(data))));
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.setDiscoverTargets",
          params: { discover: true, filter: [{ type: "page" }] },
        }),
      );

      const created = () =>
        events.filter((event) => event.method === "Target.targetCreated");

      await vi.waitFor(() => expect(created()).toHaveLength(1));
      const childContents = electronMock.createFakeWebContents();
      view.webContents
        .emitWindowOpen("https://example.com/confirm", {
          frameName: "confirm",
        })
        .createWindow?.({ webContents: childContents });

      const child = manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId !== "browser:a");

      if (!child) throw new Error("Missing child");
      expect(broker.getControl(91, child.tabId)?.control?.leaseId).toBe(
        "lease",
      );
      await vi.waitFor(() => expect(created()).toHaveLength(2));

      childContents.close();
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({ method: "Target.targetDestroyed" }),
        ),
      );
      expect(broker.getControl(91, "browser:a")?.control?.leaseId).toBe(
        "lease",
      );
      expect(socket.readyState).toBe(WebSocket.OPEN);

      const closed = once(socket, "close");
      view.webContents.close();
      await closed;
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("revokes native debugger control synchronously on takeover and fences reconnect generations", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);

    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });

    broker.registerWindow(
      Object.assign(hostWindow, {
        focus() {},
        show() {},
        restore() {},
        isMinimized: () => false,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0];

    if (!instance) throw new Error("Expected registered instance");

    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };

    const acquire = (leaseId: string) =>
      broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId,
        tabIds: ["browser:a"],
        controllerLabel: "Test",
        expiresAt: Date.now() + 60_000,
      });

    let socket: WebSocket | null = null;

    try {
      await acquire("first");
      await expect(acquire("conflict")).rejects.toThrow(
        "already has a controller",
      );

      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "first",
        tabIds: ["browser:a"],
      });

      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.setAutoAttach",
          params: {
            autoAttach: true,
            flatten: true,
            waitForDebuggerOnStart: false,
          },
        }),
      );
      await vi.waitFor(() =>
        expect(view.webContents.debugger.isAttached()).toBe(true),
      );
      const closed = once(socket, "close");
      broker.takeOver(91, "browser:a");
      expect(view.webContents.debugger.isAttached()).toBe(false);
      expect(broker.getControl(91, "browser:a")?.control).toBeNull();
      await acquire("replacement");
      expect(broker.getControl(91, "browser:a")?.control?.leaseId).toBe(
        "replacement",
      );
      await closed;
      broker.setHostId(null);
      expect(broker.getControl(91, "browser:a")?.control).toBeNull();
      broker.setHostId("host-1");
      await expect(
        broker.execute({ type: "desktop.browser.list_tabs", ...scope }),
      ).rejects.toThrow("reconnected");
      expect(
        manager.listTabs({ hostWebContentsId: 91, threadId: "thread-1" }),
      ).toHaveLength(1);
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("creates hidden automation tabs in the hardened browser session and preserves them on presentation attach", () => {
    const { manager, hostWindow } = createRendererRecoveryFixture(91);

    const create = (tabId: string) =>
      manager.createTab({
        hostWindow,
        tabId,
        threadId: "thread-1",
        url: "about:blank",
        viewport: { width: 640, height: 400 },
      });

    const first = create("automation:first");
    create("automation:second");
    const userTab = requireFakeView(0);
    const automated = requireFakeView(1);
    expect(automated.visible).toBe(false);
    expect(automated.webContents.focusCalls).toBe(0);

    for (const view of [automated, requireFakeView(2)]) {
      expect(view.options.webPreferences.partition).toBe(
        userTab.options.webPreferences.partition,
      );
      expect(view.options.webPreferences.backgroundThrottling).toBe(true);
    }

    expect(userTab.options.webPreferences.backgroundThrottling).toBe(true);
    expect(electronMock.fakeSessions).toHaveLength(1);
    expect(electronMock.fakeSessions[0]?.permissionCheckHandler).not.toBeNull();
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: first.tabId,
      url: "https://stale.example",
    });
    expect(
      manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId === first.tabId)?.generation,
    ).toBe(first.generation);
    expect(automated.webContents.loadURLCalls).toEqual(["about:blank"]);
    manager.closeTab({
      hostWebContentsId: 91,
      threadId: "thread-1",
      tabId: first.tabId,
      generation: first.generation,
    });
    const replacement = create(first.tabId);
    expect(replacement.generation).not.toBe(first.generation);
    expect(() =>
      manager.closeTab({
        hostWebContentsId: 91,
        threadId: "thread-1",
        tabId: first.tabId,
        generation: first.generation,
      }),
    ).toThrow("replaced");
    manager.closeTab({
      hostWebContentsId: 91,
      threadId: "thread-1",
      tabId: replacement.tabId,
      generation: replacement.generation,
    });
    manager.attach({
      hostWindow,
      request: {
        tabId: first.tabId,
        threadId: "thread-1",
        url: "https://stale.example",
        bounds: { x: 0, y: 0, width: 640, height: 400 },
        visible: true,
        existingOnly: true,
      },
    });
    expect(
      manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .some((tab) => tab.tabId === first.tabId),
    ).toBe(false);
  });

  it("captures bounded hidden pages without focus and rejects a removed target during capture", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });

    const tab = manager.listTabs({
      hostWebContentsId: 91,
      threadId: "thread-1",
    })[0];

    if (tab === undefined) throw new Error("Expected native tab");

    const request = {
      hostWebContentsId: 91,
      threadId: tab.threadId,
      tabId: tab.tabId,
      generation: tab.generation,
      maxWidth: 640,
      maxHeight: 640,
      quality: 70,
    };

    const focusCalls = view.webContents.focusCalls;
    const capture = manager.captureTab(request);
    await settlePendingCaptures(view);
    await expect(capture).resolves.toEqual({
      data: Buffer.from("jpeg-bytes"),
      width: 640,
      height: 360,
    });
    expect(view.visible).toBe(false);
    expect(view.webContents.focusCalls).toBe(focusCalls);
    const staleCapture = manager.captureTab(request);
    const rejected = expect(staleCapture).rejects.toThrow("unavailable");
    manager.closeTab(request);
    await settlePendingCaptures(view);
    await rejected;
  });

  it("initiates a new blank page load before announcing the automation target", () => {
    const manager = createDesktopBrowserViewManager();

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });

    const observedLoads: string[][] = [];
    manager.subscribeAutomationTabs(() => {
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toHaveLength(1);
      observedLoads.push([...requireFakeView(0).webContents.loadURLCalls]);
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:blank",
      url: "about:blank",
    });
    expect(observedLoads).toEqual([["about:blank"]]);
  });

  it("preserves background navigation when revealing a tab with a stale persisted URL", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    view.webContents.emitDidNavigate("https://example.com/agent-navigation");

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/original",
    });

    expect(electronMock.fakeViews).toHaveLength(1);
    expect(view.visible).toBe(true);
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
    ]);
    expect(view.webContents.getURL()).toBe(
      "https://example.com/agent-navigation",
    );
    expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
      tabId: "browser:a",
      url: "https://example.com/agent-navigation",
    });

    manager.navigate({
      hostWindow,
      request: { tabId: "browser:a", url: "https://example.com/explicit" },
    });
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
      "https://example.com/explicit",
    ]);
  });

  it("rejects a different thread reattaching the same native tab without mutating it", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const listener = vi.fn();
    manager.subscribeAutomationTabs(listener);
    const originalBounds = [...view.boundsCalls];
    const originalFocusCalls = view.webContents.focusCalls;

    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:a",
        threadId: "thread-other",
        url: "https://example.com/replaced",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        visible: false,
      },
    });

    expect(view.boundsCalls).toEqual(originalBounds);
    expect(view.visible).toBe(true);
    expect(view.webContents.focusCalls).toBe(originalFocusCalls);
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
    ]);
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-other",
      }),
    ).toEqual([]);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([{ tabId: "browser:a", webContents: view.webContents }]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("discovers hidden live tabs only in the requested window and thread", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:other-thread",
        threadId: "thread-other",
        url: "https://example.com/other",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        visible: true,
      },
    });

    const otherWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 910,
    });

    attachBrowserTab({
      manager,
      hostWindow: otherWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });

    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([{ tabId: "browser:a", webContents: view.webContents }]);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 910,
        threadId: "thread-1",
      }),
    ).toEqual([
      { tabId: "browser:a", webContents: requireFakeView(2).webContents },
    ]);
    view.webContents.destroyed = true;
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([]);
  });

  it("notifies subscribers of native creation and hidden navigation until unsubscribed", () => {
    const manager = createDesktopBrowserViewManager();

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });

    const snapshots: Array<
      Array<{ tabId: string; url: string; title: string }>
    > = [];

    const unsubscribe = manager.subscribeAutomationTabs(() => {
      snapshots.push(
        manager
          .getAutomationTabs({ hostWebContentsId: 91, threadId: "thread-1" })
          .map(({ tabId, webContents }) => ({
            tabId,
            url: webContents.getURL(),
            title: webContents.getTitle(),
          })),
      );
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    expect(snapshots).toEqual([
      [{ tabId: "browser:a", url: "https://example.com", title: "" }],
    ]);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    const view = requireFakeView(0);
    view.webContents.emitDidNavigate("https://example.com/next");
    view.webContents.emitDidNavigateInPage("https://example.com/next#section");
    view.webContents.emitPageTitleUpdated("Next");
    expect(snapshots.slice(1)).toEqual([
      [{ tabId: "browser:a", url: "https://example.com/next", title: "" }],
      [
        {
          tabId: "browser:a",
          url: "https://example.com/next#section",
          title: "",
        },
      ],
      [
        {
          tabId: "browser:a",
          url: "https://example.com/next#section",
          title: "Next",
        },
      ],
    ]);
    unsubscribe();
    view.webContents.emitDidNavigate("https://example.com/ignored");
    expect(snapshots).toHaveLength(4);
  });

  it.each(["visibility", "destroyed", "detach"] as const)(
    "tolerates a missing guest during %s",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(94);
      const guest = view.webContents;

      if (operation !== "destroyed") guest.destroyed = true;
      Object.defineProperty(view, "webContents", { get: () => undefined });
      expect(() => {
        if (operation === "visibility") {
          manager.setVisible({
            hostWindow,
            request: { tabId: "browser:a", visible: false },
          });
        } else if (operation === "destroyed") {
          guest.close();
        } else {
          manager.detach({ hostWindow, tabId: "browser:a" });
        }
      }).not.toThrow();
      manager.destroyAll();
    },
  );

  it.each(["guest", "releaseWindow", "destroyAll"] as const)(
    "cleans up through %s after the host is destroyed",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
      const onTabsChanged = vi.fn();
      manager.subscribeAutomationTabs(onTabsChanged);
      hostWindow.destroyed = true;
      hostWindow.webContents.destroyed = true;
      Object.defineProperty(hostWindow.webContents, "id", {
        get: () => {
          throw new TypeError("Object has been destroyed");
        },
      });

      expect(() => {
        if (operation === "guest") view.webContents.close();

        if (operation === "releaseWindow") manager.releaseWindow(91);

        if (operation === "destroyAll") manager.destroyAll();
      }).not.toThrow();
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toEqual([]);
      expect(view.webContents.isDestroyed()).toBe(true);
      expect(onTabsChanged).toHaveBeenCalledTimes(1);
      expect(hostWindow.contentView.removedViews).toEqual([]);
      manager.destroyAll();
      expect(onTabsChanged).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["detach", "releaseWindow", "destroyAll", "destroyed"] as const)(
    "notifies once after removing a native target through %s",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
      const snapshots: number[] = [];
      manager.subscribeAutomationTabs(() => {
        snapshots.push(
          manager.getAutomationTabs({
            hostWebContentsId: 91,
            threadId: "thread-1",
          }).length,
        );
      });

      if (operation === "detach")
        manager.detach({ hostWindow, tabId: "browser:a" });

      if (operation === "releaseWindow") manager.releaseWindow(91);

      if (operation === "destroyAll") manager.destroyAll();

      if (operation === "destroyed") view.webContents.close();
      expect(snapshots).toEqual([0]);
      expect(view.webContents.isDestroyed()).toBe(true);
      manager.destroyAll();
      expect(snapshots).toEqual([0]);
    },
  );

  it("hard reloads the focused page for its reload shortcuts without reloading the host", () => {
    const dispatchAppCommand = vi.fn();

    const {
      view: { webContents },
    } = createAttachedFixture({
      managerArgs: {
        dispatchAppCommand,
        resolveAppCommand: (input) =>
          input.key === "r" && input.metaKey && !input.shiftKey
            ? "browser.reload"
            : null,
      },
      url: "https://example.com",
      webContentsId: 50,
    });

    expect(webContents.emitBeforeInput({ key: "r", meta: true })).toBe(true);
    expect(
      webContents.emitBeforeInput({ key: "R", meta: true, shift: true }),
    ).toBe(true);
    expect(webContents.hardReloadCalls).toBe(2);
    expect(webContents.reloadCalls).toBe(0);
    expect(dispatchAppCommand).not.toHaveBeenCalled();
  });

  it("hard reloads the visible tab whose host chrome has focus", () => {
    const {
      manager,
      hostWindow,
      view: { webContents },
    } = createAttachedFixture({
      url: "https://example.com",
      webContentsId: 50,
    });

    expect(manager.reloadHostFocusedTab(hostWindow)).toBe(false);

    manager.setHostFocus({ hostWindow, tabId: "browser:a" });
    expect(manager.reloadHostFocusedTab(hostWindow)).toBe(true);
    expect(webContents.hardReloadCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    expect(manager.reloadHostFocusedTab(hostWindow)).toBe(false);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    manager.setHostFocus({ hostWindow, tabId: null });
    expect(manager.reloadHostFocusedTab(hostWindow)).toBe(false);
    expect(webContents.hardReloadCalls).toBe(1);
  });

  it("forwards resolved browser shortcuts and suppresses the untrusted page", () => {
    const dispatchAppCommand = vi.fn();
    const focusHostWebContents = vi.fn();

    const resolveAppCommand = vi.fn(
      (input: { key: string; metaKey: boolean }) =>
        input.key === "l" && input.metaKey
          ? ("browser.focusLocation" as const)
          : null,
    );

    const {
      view: { webContents },
    } = createAttachedFixture({
      managerArgs: {
        dispatchAppCommand,
        focusHostWebContents,
        resolveAppCommand,
      },
      url: "https://example.com",
      webContentsId: 50,
    });

    expect(webContents.emitBeforeInput({ key: "l", meta: true })).toBe(true);
    expect(focusHostWebContents).toHaveBeenCalledWith(50);
    expect(dispatchAppCommand).toHaveBeenCalledWith({
      command: "browser.focusLocation",
      hostWebContentsId: 50,
    });
    expect(
      webContents.emitBeforeInput({
        isAutoRepeat: true,
        key: "l",
        meta: true,
      }),
    ).toBe(false);
    expect(dispatchAppCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    "browser.find",
    "panel.previousTab",
    "panel.nextTab",
    "pane.focus.previous",
    "pane.focus.next",
  ] as const)(
    "takes host focus for %s so the selected target can receive typing",
    (command) => {
      const dispatchAppCommand = vi.fn();
      const focusHostWebContents = vi.fn();

      const {
        view: { webContents },
      } = createAttachedFixture({
        managerArgs: {
          dispatchAppCommand,
          focusHostWebContents,
          resolveAppCommand: (input) =>
            input.key === "f" && input.metaKey ? command : null,
        },
        url: "https://example.com",
        webContentsId: 51,
      });

      expect(webContents.emitBeforeInput({ key: "f", meta: true })).toBe(true);
      expect(focusHostWebContents).toHaveBeenCalledWith(51);
      expect(dispatchAppCommand).toHaveBeenCalledWith({
        command,
        hostWebContentsId: 51,
      });
    },
  );

  it.each(["pane.focus.previous", "pane.focus.next"] as const)(
    "leaves native page focus and input untouched when %s is unavailable",
    (command) => {
      let splitNavigationEnabled = false;
      const dispatchAppCommand = vi.fn();
      const focusHostWebContents = vi.fn();

      const {
        view: { webContents },
      } = createAttachedFixture({
        managerArgs: {
          dispatchAppCommand,
          focusHostWebContents,
          resolveAppCommand: (input, hostWebContentsId) =>
            resolveDesktopBrowserAppCommand({
              input,
              platform: "darwin",
              splitNavigationEnabled:
                splitNavigationEnabled && hostWebContentsId === 51,
              keybindings: [
                {
                  command,
                  desktopOnly: false,
                  shortcut: {
                    key: "ArrowRight",
                    mod: true,
                    control: true,
                    meta: false,
                    alt: false,
                    shift: false,
                  },
                  when: {
                    all: ["mainSurface", "splitActive"],
                    none: ["modalOpen"],
                  },
                },
              ],
            }),
        },
        url: "https://example.com",
        webContentsId: 51,
      });

      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(false);
      expect(focusHostWebContents).not.toHaveBeenCalled();
      expect(dispatchAppCommand).not.toHaveBeenCalled();

      splitNavigationEnabled = true;
      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(true);
      expect(focusHostWebContents).toHaveBeenCalledWith(51);
      expect(dispatchAppCommand).toHaveBeenCalledWith({
        command,
        hostWebContentsId: 51,
      });

      splitNavigationEnabled = false;
      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(false);
      expect(focusHostWebContents).toHaveBeenCalledTimes(1);
      expect(dispatchAppCommand).toHaveBeenCalledTimes(1);
    },
  );

  it("drives webContents find-in-page and relays results to the host renderer", () => {
    const {
      manager,
      hostWindow,
      view: { webContents },
    } = createAttachedFixture({
      url: "https://example.com",
      webContentsId: 52,
    });

    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:a",
        text: "needle",
        forward: true,
        newSession: true,
      },
    });
    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:a",
        text: "needle",
        forward: false,
        newSession: false,
      },
    });
    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:missing",
        text: "needle",
        forward: true,
        newSession: true,
      },
    });
    manager.stopFindInPage({
      hostWindow,
      request: { tabId: "browser:a", action: "clearSelection" },
    });

    expect(webContents.findInPageCalls).toEqual([
      { text: "needle", options: { forward: true, findNext: true } },
      { text: "needle", options: { forward: false, findNext: false } },
    ]);
    expect(webContents.stopFindInPageCalls).toEqual(["clearSelection"]);

    webContents.emitFoundInPage({
      requestId: 7,
      activeMatchOrdinal: 2,
      matches: 9,
      finalUpdate: true,
      selectionArea: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(findResultPushesOf(hostWindow)).toEqual([]);
  });

  it("relays only results of the latest find request and none after stop", () => {
    const {
      manager,
      hostWindow,
      view: { webContents },
    } = createAttachedFixture({
      url: "https://example.com",
      webContentsId: 53,
    });

    const findRequest = {
      tabId: "browser:a",
      text: "needle",
      forward: true,
      newSession: true,
    };

    const resultArea = { x: 0, y: 0, width: 10, height: 10 };

    manager.findInPage({ hostWindow, request: findRequest });
    manager.findInPage({
      hostWindow,
      request: { ...findRequest, text: "nee" },
    });
    webContents.emitFoundInPage({
      requestId: 1,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
      selectionArea: resultArea,
    });
    webContents.emitFoundInPage({
      requestId: 2,
      activeMatchOrdinal: 1,
      matches: 12,
      finalUpdate: false,
      selectionArea: resultArea,
    });
    expect(findResultPushesOf(hostWindow)).toEqual([
      {
        tabId: "browser:a",
        requestId: 2,
        activeMatchOrdinal: 1,
        matches: 12,
        finalUpdate: false,
      },
    ]);

    manager.stopFindInPage({
      hostWindow,
      request: { tabId: "browser:a", action: "clearSelection" },
    });
    webContents.emitFoundInPage({
      requestId: 2,
      activeMatchOrdinal: 1,
      matches: 12,
      finalUpdate: true,
      selectionArea: resultArea,
    });
    expect(findResultPushesOf(hostWindow)).toHaveLength(1);
  });

  it.each([
    {
      name: "a loopback popup",
      tabUrl: "http://localhost:5173/",
      popupUrl: "http://localhost:38886/",
      details: { frameName: "_blank" },
    },
    {
      name: "a public popup",
      tabUrl: "https://example.com/",
      popupUrl: "https://example.com/docs",
      details: { frameName: "_blank" },
    },
    {
      name: "a noopener blank link",
      tabUrl: "https://example.com/",
      popupUrl: "https://example.com/docs",
      details: { features: "noopener,noreferrer", frameName: "_blank" },
    },
  ])(
    "surfaces $name as an in-panel tab with its source tab id, never a native window",
    ({ tabUrl, popupUrl, details }) => {
      const { hostWindow, view } = createAttachedFixture({
        url: tabUrl,
        webContentsId: 58,
      });

      expect(
        view.webContents.emitWindowOpen(popupUrl, {
          disposition: "foreground-tab",
          ...details,
        }),
      ).toEqual({ action: "deny" });
      expect(electronMock.fakeWindows).toEqual([]);
      expect(openTabPushesOf(hostWindow)).toEqual([popupUrl]);
      expect(scopedOpenTabPushesOf(hostWindow)).toEqual([
        { tabId: "browser:a", url: popupUrl },
      ]);
    },
  );

  it("adopts a Chromium child tab of a controlled page without replaying its URL", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const scope = { hostWebContentsId: 91, threadId: "thread-1" };
    const [source] = manager.listTabs(scope);

    if (!source) throw new Error("Missing source");
    manager.setTabLeased(
      { ...scope, tabId: source.tabId, generation: source.generation },
      true,
    );
    const observed = vi.fn();
    manager.subscribeAutomationTabs(observed);

    const decision = view.webContents.emitWindowOpen(
      "https://example.com/confirm",
      { frameName: "confirm" },
    );

    expect(decision.action).toBe("allow");
    const contents = electronMock.createFakeWebContents();
    expect(decision.createWindow?.({ webContents: contents })).toBe(contents);

    const [child] = manager
      .listTabs(scope)
      .filter((tab) => tab.tabId !== source.tabId);

    if (!child) throw new Error("Missing child");
    expect(observed).toHaveBeenCalledWith({
      ...scope,
      tabId: child.tabId,
      generation: child.generation,
      openerTabId: source.tabId,
    });
    expect(contents.loadURLCalls).toEqual([]);
    expect(openTabPushesOf(hostWindow)).toEqual([]);
    expect(scopedOpenTabPushesOf(hostWindow)).toEqual([]);
    expect(manager.listTabs({ ...scope, threadId: "another-thread" })).toEqual(
      [],
    );

    manager.setTabLeased(
      { ...scope, tabId: source.tabId, generation: source.generation },
      false,
    );
    expect(
      view.webContents.emitWindowOpen("https://example.com/after-release", {
        frameName: "_blank",
      }),
    ).toEqual({ action: "deny" });
    expect(openTabPushesOf(hostWindow)).toEqual([
      "https://example.com/after-release",
    ]);
    expect(scopedOpenTabPushesOf(hostWindow)).toEqual([
      { tabId: source.tabId, url: "https://example.com/after-release" },
    ]);
  });

  it("keeps a child of an agent tab agent-owned and adopts the tabs it opens", () => {
    const manager = createDesktopBrowserViewManager();

    const hostWindow = new FakeHostWindow({
      webContentsId: 92,
      contentBounds: { width: 1000, height: 800 },
    });

    manager.createTab({
      hostWindow,
      tabId: "browser:agent",
      threadId: "thread-1",
      url: "https://example.com/start",
      viewport: { width: 800, height: 600 },
    });
    const scope = { hostWebContentsId: 92, threadId: "thread-1" };
    const childContents = electronMock.createFakeWebContents();
    requireFakeView(0)
      .webContents.emitWindowOpen("https://example.com/confirm", {
        frameName: "confirm",
      })
      .createWindow?.({ webContents: childContents });

    const child = manager
      .listTabs(scope)
      .find((tab) => tab.tabId !== "browser:agent");

    if (!child) throw new Error("Missing child");
    manager.setVisible({
      hostWindow,
      request: { tabId: child.tabId, visible: true },
    });
    manager.setVisible({
      hostWindow,
      request: { tabId: child.tabId, visible: false },
    });

    const nested = childContents.emitWindowOpen("https://example.com/nested", {
      frameName: "nested",
    });

    expect(nested.action).toBe("allow");
    expect(openTabPushesOf(hostWindow)).toEqual([]);
    expect(scopedOpenTabPushesOf(hostWindow)).toEqual([]);
    manager.destroyAll();
  });

  it("opens popup dispositions in a hardened native window", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "https://www.notion.so/",
      webContentsId: 62,
    });

    const decision = view.webContents.emitWindowOpen(
      "https://accounts.google.com/o/oauth2/auth",
      {
        disposition: "new-window",
        features: "width=520,height=700",
        frameName: "oauth",
      },
    );

    expect(decision.action).toBe("allow");
    expect(openTabPushesOf(hostWindow)).toEqual([]);
    expect(scopedOpenTabPushesOf(hostWindow)).toEqual([]);

    if (decision.createWindow === undefined) {
      throw new Error("Expected the popup decision to create a window.");
    }

    const childContents = electronMock.createFakeWebContents();

    const popupContents = decision.createWindow({
      alwaysOnTop: true,
      frame: false,
      height: 4_000,
      show: false,
      title: "Omnyo sign in",
      transparent: true,
      width: 10,
      webContents: childContents,
      x: 0,
      y: 0,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: true,
        partition: "persist:untrusted",
        sandbox: false,
        webSecurity: false,
      },
    });

    const popupWindow = electronMock.fakeWindows[0];

    if (popupWindow === undefined) {
      throw new Error("Expected a popup window to be created.");
    }

    expect(popupContents).toBe(childContents);
    expect(popupWindow.loadURLCalls).toEqual([]);
    expect(popupWindow.options).toEqual({
      center: true,
      frame: true,
      height: 900,
      show: true,
      transparent: false,
      width: 320,
      webContents: childContents,
      webPreferences: {
        allowRunningInsecureContent: false,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "persist:test",
        sandbox: true,
        webSecurity: true,
      },
    });
    expect(popupWindow.titleCalls).toEqual(["Omnyo browser popup"]);
    childContents.emitDidNavigate("https://accounts.google.com/oauth2/auth");
    expect(popupWindow.titleCalls.at(-1)).toBe(
      "Omnyo browser — https://accounts.google.com",
    );
    expect(childContents.emitPageTitleUpdated("Google Sign In")).toBe(true);
    expect(popupWindow.titleCalls.at(-1)).toBe(
      "Omnyo browser — https://accounts.google.com",
    );
    expect(popupContents.emitWindowOpen("https://example.com/nested")).toEqual({
      action: "deny",
    });
    manager.destroyAll();
    expect(popupWindow.closeCalls).toBe(0);
    expect(popupWindow.destroyCalls).toBe(1);
  });

  it("loads the URL itself when Electron supplies no child webContents", () => {
    const { view } = createAttachedFixture({ webContentsId: 66 });

    const decision = view.webContents.emitWindowOpen(
      "https://example.com/docs",
      { disposition: "new-window" },
    );

    expect(decision.action).toBe("allow");

    if (decision.createWindow === undefined) {
      throw new Error("Expected the popup decision to create a window.");
    }

    decision.createWindow({});
    expect(electronMock.fakeWindows[0]?.loadURLCalls).toEqual([
      "https://example.com/docs",
    ]);
  });

  it("supports blank-first OAuth navigation with secure remote URLs", () => {
    const { view } = createAttachedFixture({ webContentsId: 64 });

    const decision = view.webContents.emitWindowOpen("about:blank", {
      disposition: "new-window",
      features: "width=520,height=700",
      frameName: "oauth",
    });

    expect(decision.action).toBe("allow");

    if (decision.createWindow === undefined) {
      throw new Error("Expected the blank OAuth popup to create a window.");
    }

    const childContents = electronMock.createFakeWebContents();
    decision.createWindow({ webContents: childContents });

    expect(
      childContents.emitWillFrameNavigate(
        "https://accounts.google.com/o/oauth2/auth",
        true,
      ),
    ).toBe(false);
    expect(
      childContents.emitWillFrameNavigate(
        "http://accounts.google.com/oauth2/auth",
        true,
      ),
    ).toBe(true);
    expect(
      childContents.emitWillRedirect("http://evil.example/steal", true),
    ).toBe(true);
    expect(
      childContents.emitWillFrameNavigate(
        "http://127.0.0.1:38886/callback",
        true,
      ),
    ).toBe(false);
  });

  it("caps live native popups across successive rate windows", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-03T12:00:00Z"));

    const { manager, view } = createAttachedFixture({ webContentsId: 65 });

    const openPopup = (): FakeWindowOpenDecision => {
      const decision = view.webContents.emitWindowOpen(
        "https://accounts.google.com/o/oauth2/auth",
        {
          disposition: "new-window",
          features: "width=520,height=700",
          frameName: "oauth",
        },
      );

      if (decision.createWindow !== undefined) {
        decision.createWindow({
          webContents: electronMock.createFakeWebContents(),
        });
      }

      return decision;
    };

    expect(openPopup().action).toBe("allow");
    expect(openPopup().action).toBe("allow");
    expect(openPopup().action).toBe("allow");
    vi.advanceTimersByTime(10_001);
    expect(openPopup()).toEqual({ action: "deny" });

    electronMock.fakeWindows[0]?.destroy();
    expect(openPopup().action).toBe("allow");
    manager.destroyAll();
  });

  it("keeps visible views live and syncs edge-anchored bounds synchronously on resize without snapshots", async () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      bounds: { x: 200, y: 50, width: 500, height: 400 },
      contentBounds: { width: 700, height: 450 },
      managerArgs: { shouldUseDarkColors: () => false },
      url: "",
      visible: true,
      webContentsId: 41,
    });

    expect(view.boundsCalls[0]).toEqual({
      x: 200,
      y: 50,
      width: 500,
      height: 400,
    });
    expect(view.backgroundColorCalls).toEqual(["#ffffff"]);
    expect(view.visible).toBe(true);

    hostWindow.contentBounds = { width: 400, height: 300 };
    manager.beginWindowResize(hostWindow);
    await settlePendingCaptures(view);
    expect(view.visible).toBe(true);
    expect(snapshotPushesOf(hostWindow)).toEqual([]);
    expect(view.boundsCalls[1]).toEqual({
      x: 200,
      y: 50,
      width: 200,
      height: 250,
    });

    manager.beginWindowResize(hostWindow);
    expect(view.boundsCalls).toHaveLength(2);

    hostWindow.contentBounds = { width: 900, height: 600 };
    manager.beginWindowResize(hostWindow);
    expect(view.boundsCalls[2]).toEqual({
      x: 200,
      y: 50,
      width: 700,
      height: 550,
    });

    hostWindow.contentBounds = { width: 150, height: 30 };
    manager.endWindowResize(hostWindow);
    expect(view.boundsCalls[3]).toEqual({
      x: 150,
      y: 30,
      width: 0,
      height: 0,
    });

    hostWindow.contentBounds = { width: 700, height: 450 };
    manager.endWindowResize(hostWindow);
    expect(view.boundsCalls[4]).toEqual({
      x: 200,
      y: 50,
      width: 500,
      height: 400,
    });
    expect(view.visible).toBe(true);
    expect(snapshotPushesOf(hostWindow)).toEqual([]);
  });

  it("updates view background colors from the window palette as opaque hex and skips redundant calls", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      managerArgs: { shouldUseDarkColors: () => true },
      url: "",
      visible: true,
      webContentsId: 46,
    });

    expect(view.backgroundColorCalls).toEqual(["#0e0e10"]);

    const paletteColors = {
      background: "#1a1b1eff",
      popover: "#222327ff",
      foreground: "#f4f4f5ff",
      "muted-foreground": "#a1a1aaff",
      border: "#27272aff",
      "state-hover": "#27272aff",
      "state-active": "#3f3f46ff",
      ring: "#52525bff",
      "destructive-text": "#f87171ff",
      primary: "#3b82f6ff",
      "primary-foreground": "#ffffffff",
      success: "#22c55eff",
    };

    manager.setWindowPalette(46, { scheme: "dark", colors: paletteColors });
    manager.setWindowPalette(46, { scheme: "dark", colors: paletteColors });
    expect(view.backgroundColorCalls).toEqual(["#0e0e10", "#1a1b1e"]);

    manager.setWindowPalette(46, {
      scheme: "light",
      colors: { ...paletteColors, background: "#FAFAFAcc" },
    });
    expect(view.backgroundColorCalls).toEqual([
      "#0e0e10",
      "#1a1b1e",
      "#fafafa",
    ]);

    manager.releaseWindow(46);
    expect(hostWindow.isDestroyed()).toBe(false);
  });

  it("applies renderer pushes that land mid-resize immediately, updates the anchor, and skips equal rects", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "",
      visible: true,
      webContentsId: 44,
    });

    manager.beginWindowResize(hostWindow);
    hostWindow.contentBounds = { width: 500, height: 300 };
    manager.setBounds({
      hostWindow,
      request: {
        tabId: "browser:a",
        bounds: { x: 200, y: 90, width: 400, height: 300 },
      },
    });
    expect(view.boundsCalls.at(-1)).toEqual({
      x: 200,
      y: 90,
      width: 300,
      height: 210,
    });
    const countAfterPush = view.boundsCalls.length;

    manager.setBounds({
      hostWindow,
      request: {
        tabId: "browser:a",
        bounds: { x: 200, y: 90, width: 400, height: 300 },
      },
    });
    manager.endWindowResize(hostWindow);
    expect(view.boundsCalls).toHaveLength(countAfterPush);

    hostWindow.contentBounds = { width: 650, height: 400 };
    manager.beginWindowResize(hostWindow);
    expect(view.boundsCalls.at(-1)).toEqual({
      x: 200,
      y: 90,
      width: 450,
      height: 310,
    });
    expect(view.visible).toBe(true);
  });

  it("applies renderer visibility changes immediately during resize", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "",
      visible: false,
      webContentsId: 45,
    });

    manager.beginWindowResize(hostWindow);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.visible).toBe(true);

    manager.endWindowResize(hostWindow);
    expect(view.visible).toBe(true);
  });

  it("keeps hidden views hidden and untouched across a resize burst", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "",
      visible: false,
      webContentsId: 42,
    });

    manager.beginWindowResize(hostWindow);
    hostWindow.contentBounds = { width: 400, height: 300 };
    manager.endWindowResize(hostWindow);

    expect(view.boundsCalls).toHaveLength(1);
    expect(view.visible).toBe(false);
  });

  it("reports user focus but suppresses programmatic focus used for restoration", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 79,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "https://example.com",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });
    const view = requireFakeView(0);
    expect(hostWindow.webContents.sentChannels).not.toContain(
      "omnyo-desktop:browser:focused",
    );

    manager.focus({ hostWindow, tabId: "browser:a" });
    expect(hostWindow.webContents.sentChannels).not.toContain(
      "omnyo-desktop:browser:focused",
    );

    view.webContents.emitFocus();
    expect(hostWindow.webContents.sentChannels).toContain(
      "omnyo-desktop:browser:focused",
    );
    expect(hostWindow.webContents.sentPayloads.at(-1)).toEqual({
      tabId: "browser:a",
    });
  });

  it("defers hidden memory-eviction recovery until the panel shows the current page", () => {
    vi.useFakeTimers();
    const { hostWindow, manager, view } = createRendererRecoveryFixture(75);
    view.webContents.emitDidNavigate("https://example.com/current");
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });

    view.webContents.emitRenderProcessGone({
      exitCode: 0,
      reason: "memory-eviction",
    });

    expect(view.webContents.reloadCalls).toBe(0);
    expect(view.visible).toBe(false);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.visible).toBe(false);
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(1);
    expect(view.webContents.getURL()).toBe("https://example.com/current");
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(view.visible).toBe(true);
  });

  it("stops automatic recovery after two repeated renderer crashes", () => {
    vi.useFakeTimers();
    const { hostWindow, view } = createRendererRecoveryFixture(76);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      view.webContents.emitRenderProcessGone({
        exitCode: 1,
        reason: "crashed",
      });
      expect(view.visible).toBe(false);
      vi.runOnlyPendingTimers();
      expect(view.webContents.reloadCalls).toBe(attempt);
      expect(view.visible).toBe(true);
    }

    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(2);
    expect(view.visible).toBe(false);
    expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
      tabId: "browser:a",
      errorText: "The page renderer stopped repeatedly",
    });
  });

  it.each(["launch-failed", "integrity-failure"] as const)(
    "does not automatically retry a %s renderer failure",
    (reason) => {
      vi.useFakeTimers();
      const { hostWindow, view } = createRendererRecoveryFixture(77);

      view.webContents.emitRenderProcessGone({ exitCode: 1, reason });
      vi.runOnlyPendingTimers();

      expect(view.webContents.reloadCalls).toBe(0);
      expect(view.visible).toBe(false);
      expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
        tabId: "browser:a",
        errorText: "The page renderer could not start",
      });
    },
  );

  it("resets the renderer recovery limit after a page finishes loading", () => {
    vi.useFakeTimers();
    const { view } = createRendererRecoveryFixture(78);

    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();
    view.webContents.emitDidFinishLoad();
    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(2);
    expect(view.visible).toBe(true);
  });

  it("focuses on a real hidden → visible setVisible transition only once", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "",
      visible: false,
      webContentsId: 72,
    });

    expect(view.webContents.focusCalls).toBe(0);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(1);
  });

  it("re-focuses after a hide → show cycle", () => {
    const { manager, hostWindow, view } = createAttachedFixture({
      url: "",
      visible: true,
      webContentsId: 73,
    });

    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(2);
  });

  it("does not let an unfocused split view steal focus on mount or restore", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 80,
    });

    for (const [tabId, x] of [
      ["browser:focused", 0],
      ["browser:sibling", 450],
    ] as const) {
      manager.attach({
        hostWindow,
        request: {
          threadId: "thread-1",
          tabId,
          url: `https://example.com/${tabId}`,
          bounds: { x, y: 0, width: 450, height: 600 },
          visible: true,
        },
      });
    }

    const focusedView = requireFakeView(0);
    const siblingView = requireFakeView(1);
    expect(focusedView.webContents.focusCalls).toBe(1);
    expect(siblingView.webContents.focusCalls).toBe(0);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:sibling", visible: false },
    });
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });

    expect(focusedView.webContents.focusCalls).toBe(1);
    expect(siblingView.webContents.focusCalls).toBe(0);
  });

  it("shows a browser beside a focused non-browser pane without stealing focus", () => {
    const {
      manager,
      hostWindow,
      view: browserView,
    } = createAttachedFixture({
      bounds: { x: 450, y: 0, width: 450, height: 600 },
      contentBounds: { width: 900, height: 600 },
      tabId: "browser:sibling",
      url: "https://example.com/browser",
      visible: false,
      webContentsId: 82,
    });

    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });
    expect(browserView.visible).toBe(true);
    expect(browserView.webContents.focusCalls).toBe(0);

    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: false },
    });
    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });
    expect(browserView.visible).toBe(true);
    expect(browserView.webContents.focusCalls).toBe(0);
  });

  it("lets logical focus override first-visible mount order", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 81,
    });

    for (const [tabId, x] of [
      ["browser:sibling", 0],
      ["browser:focused", 450],
    ] as const) {
      manager.attach({
        hostWindow,
        request: {
          threadId: "thread-1",
          tabId,
          url: `https://example.com/${tabId}`,
          bounds: { x, y: 0, width: 450, height: 600 },
          visible: true,
        },
      });
    }

    const siblingView = requireFakeView(0);
    const focusedView = requireFakeView(1);
    expect(siblingView.webContents.focusCalls).toBe(1);
    expect(focusedView.webContents.focusCalls).toBe(0);

    manager.focus({ hostWindow, tabId: "browser:focused" });

    expect(focusedView.webContents.focusCalls).toBe(1);
  });

  it("hides only the reloading window's browser views until they reattach", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });

    const reloadingWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 83,
    });

    const otherWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 84,
    });

    attachBrowserTab({
      manager,
      hostWindow: reloadingWindow,
      tabId: "browser:reloading",
      url: "https://example.com/reloading",
    });
    attachBrowserTab({
      manager,
      hostWindow: otherWindow,
      tabId: "browser:other",
      url: "https://example.com/other",
    });
    const reloadingView = requireFakeView(0);
    const otherView = requireFakeView(1);

    manager.prepareWindowReload(reloadingWindow);

    expect(reloadingView.visible).toBe(false);
    expect(otherView.visible).toBe(true);
    manager.attach({
      hostWindow: reloadingWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:reloading",
        url: "https://example.com/reloading",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });
    expect(electronMock.fakeViews).toHaveLength(2);
    expect(reloadingView.visible).toBe(true);
  });

  it("allows clipboard-sanitized-write but denies clipboard-read and device permissions", () => {
    createAttachedFixture({ webContentsId: 74 });

    const fakeSession = electronMock.fakeSessions.at(-1);
    expect(fakeSession).toBeDefined();

    if (fakeSession === undefined) {
      throw new Error("Expected a browser session to be created.");
    }

    const checkHandler = fakeSession.permissionCheckHandler;
    const requestHandler = fakeSession.permissionRequestHandler;
    expect(checkHandler).not.toBeNull();
    expect(requestHandler).not.toBeNull();

    if (checkHandler === null || requestHandler === null) {
      throw new Error("Expected permission handlers to be registered.");
    }

    const permissions = [
      "clipboard-sanitized-write",
      "clipboard-read",
      "media",
      "notifications",
      "geolocation",
    ];

    expect(
      permissions.map((permission) => checkHandler(null, permission)),
    ).toEqual([true, false, false, false, false]);

    const requestGrants: boolean[] = [];

    for (const permission of permissions) {
      requestHandler(null, permission, (granted) => {
        requestGrants.push(granted);
      });
    }

    expect(requestGrants).toEqual([true, false, false, false, false]);
  });

  it("shows unified link, navigation, and external browser actions in embedded browser view context menus and popups", () => {
    const openExternalUrl = vi.fn();

    const manager = createDesktopBrowserViewManager({ openExternalUrl });

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 91,
    });

    manager.createTab({
      hostWindow,
      tabId: "tab-ctx",
      threadId: "thread-1",
      url: "https://example.com/page",
      viewport: { width: 800, height: 600 },
    });
    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "tab-ctx",
        url: "https://example.com/page",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        visible: true,
      },
    });

    const view = electronMock.fakeViews[0];

    if (view === undefined) {
      throw new Error("Expected embedded browser view");
    }

    view.webContents.canGoBackResult = true;
    view.webContents.canGoForwardResult = false;
    view.webContents.emitContextMenu({
      linkURL: "https://example.com/article",
      pageURL: "https://example.com/page",
    });

    const linkMenu = electronMock.builtMenuTemplates.at(-1);
    expect(linkMenu?.map((item) => item.label)).toEqual([
      "Open Link in New Tab",
      "Open Link in External Browser",
      "Copy Link",
      "Save Link As…",
    ]);

    linkMenu?.[0]?.click?.(
      undefined as never,
      undefined as never,
      undefined as never,
    );
    linkMenu?.[1]?.click?.(
      undefined as never,
      undefined as never,
      undefined as never,
    );
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/article");
    expect(hostWindow.webContents.sentPayloads).toContainEqual({
      url: "https://example.com/article",
    });

    view.webContents.emitContextMenu({
      pageURL: "https://example.com/page",
    });
    const pageMenu = electronMock.builtMenuTemplates.at(-1);
    expect(pageMenu?.map((item) => item.label)).toEqual([
      "Back",
      "Forward",
      "Reload",
      undefined,
      "Open Page in External Browser",
      "Copy Page URL",
    ]);

    pageMenu?.[0]?.click?.(
      undefined as never,
      undefined as never,
      undefined as never,
    );
    pageMenu?.[2]?.click?.(
      undefined as never,
      undefined as never,
      undefined as never,
    );
    expect(view.webContents.goBackCalls).toEqual(["goBack"]);
    expect(view.webContents.hardReloadCalls).toBe(1);

    const popupDecision = view.webContents.emitWindowOpen(
      "https://example.com/oauth",
      { disposition: "new-window" },
    );

    expect(popupDecision.action).toBe("allow");

    const popupContents = popupDecision.createWindow?.({});
    const popupWindow = electronMock.fakeWindows.at(-1);
    expect(popupContents).toBeDefined();
    expect(popupWindow).toBeDefined();

    const beforePopup = electronMock.menuPopupCalls.length;
    popupContents?.emitContextMenu({
      pageURL: "https://example.com/oauth",
      mediaType: "image",
      hasImageContents: false,
    });
    expect(electronMock.menuPopupCalls).toHaveLength(beforePopup + 1);
    const popupMenu = electronMock.builtMenuTemplates.at(-1);
    expect(popupMenu?.map((item) => item.label)).toContain(
      "Open Page in External Browser",
    );
  });

  it("forwards main-frame omnyo:// import navigations and blank opens without triggering on redirects or subframes", () => {
    const openImportLink = vi.fn(() => true);
    const manager = createDesktopBrowserViewManager({ openImportLink });

    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 99,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:import",
        url: "https://omnyohq.com/explore/skills/seo-skills",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        visible: true,
      },
    });

    const view = requireFakeView(0);
    const importUrl = `omnyo://skills/import/seo-skills/${"b".repeat(64)}`;

    expect(view.webContents.emitWillFrameNavigate(importUrl, true)).toBe(true);
    expect(openImportLink).toHaveBeenCalledTimes(1);
    expect(openImportLink).toHaveBeenLastCalledWith({
      hostWebContentsId: 99,
      url: importUrl,
    });

    expect(
      view.webContents.emitWindowOpen(importUrl, {
        disposition: "foreground-tab",
      }),
    ).toEqual({ action: "deny" });
    expect(openImportLink).toHaveBeenCalledTimes(2);
    expect(openImportLink).toHaveBeenLastCalledWith({
      hostWebContentsId: 99,
      url: importUrl,
    });

    expect(view.webContents.emitWillRedirect(importUrl, true)).toBe(true);
    expect(openImportLink).toHaveBeenCalledTimes(2);

    expect(view.webContents.emitWillFrameNavigate(importUrl, false)).toBe(
      false,
    );
    expect(openImportLink).toHaveBeenCalledTimes(2);
  });

  it("suspends hidden eligible views past the LRU limit and restores them on existingOnly attach preserving generation", () => {
    const hostWindow = new FakeHostWindow({
      webContentsId: 99,
      contentBounds: { width: 800, height: 600 },
    });

    const manager = createDesktopBrowserViewManager();

    const agentTab = manager.createTab({
      hostWindow,
      tabId: "browser:agent-owned",
      threadId: "thread-lru",
      url: "https://example.com/agent",
      viewport: { width: 800, height: 600 },
    });

    const agentView = requireFakeView(0);
    let initialGeneration: string | undefined;

    for (let index = 0; index < 4; index += 1) {
      manager.attach({
        hostWindow,
        request: {
          threadId: "thread-lru",
          tabId: `browser:tab-${index}`,
          url: `https://example.com/page-${index}`,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          visible: false,
        },
      });

      if (index === 0) {
        initialGeneration = manager
          .listTabs({ hostWebContentsId: 99, threadId: "thread-lru" })
          .find((tab) => tab.tabId === "browser:tab-0")?.generation;
      }
    }

    expect(initialGeneration).toBeDefined();
    expect(agentView.webContents.isDestroyed()).toBe(false);
    expect(
      manager
        .listTabs({ hostWebContentsId: 99, threadId: "thread-lru" })
        .find((tab) => tab.tabId === "browser:agent-owned")?.generation,
    ).toBe(agentTab.generation);

    const firstView = requireFakeView(1);
    expect(firstView.webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(2).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(3).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(4).webContents.isDestroyed()).toBe(false);

    expect(
      manager
        .listTabs({ hostWebContentsId: 99, threadId: "thread-lru" })
        .find((tab) => tab.tabId === "browser:tab-0"),
    ).toMatchObject({
      generation: initialGeneration,
      url: "https://example.com/page-0",
      presentation: "hidden",
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-lru",
        tabId: "browser:tab-0",
        url: "https://example.com/ignored-on-existing-only",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        visible: true,
        existingOnly: true,
      },
    });

    const restoredView = requireFakeView(5);
    expect(restoredView.webContents.getURL()).toBe(
      "https://example.com/page-0",
    );
    expect(
      manager
        .listTabs({ hostWebContentsId: 99, threadId: "thread-lru" })
        .find((tab) => tab.tabId === "browser:tab-0")?.generation,
    ).toBe(initialGeneration);
    expect(requireFakeView(4).webContents.isDestroyed()).toBe(false);
  });

  it("suspends a single hidden view after the idle delay without a second hide call", () => {
    vi.useFakeTimers();

    try {
      const { manager, hostWindow, view } = createAttachedFixture({
        threadId: "thread-timer-suspend",
        tabId: "browser:tab-timer",
        url: "https://example.com/idle-page",
      });

      manager.setVisible({
        hostWindow,
        request: { tabId: "browser:tab-timer", visible: false },
      });

      expect(view.webContents.isDestroyed()).toBe(false);
      vi.advanceTimersByTime(60_000 + 1_000);
      expect(view.webContents.isDestroyed()).toBe(true);
      expect(
        manager.listTabs({
          hostWebContentsId: hostWindow.webContents.id,
          threadId: "thread-timer-suspend",
        }),
      ).toMatchObject([
        {
          tabId: "browser:tab-timer",
          url: "https://example.com/idle-page",
          presentation: "hidden",
        },
      ]);
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sweeps hidden agent-owned tabs created via createTab after the idle delay", () => {
    vi.useFakeTimers();

    try {
      const hostWindow = new FakeHostWindow({
        webContentsId: 101,
        contentBounds: { width: 800, height: 600 },
      });

      const manager = createDesktopBrowserViewManager();

      const tab = manager.createTab({
        hostWindow,
        tabId: "browser:agent-sweep",
        threadId: "thread-agent-sweep",
        url: "https://example.com/agent-idle",
        viewport: { width: 800, height: 600 },
      });

      const view = requireFakeView(0);
      expect(view.webContents.isDestroyed()).toBe(false);
      vi.advanceTimersByTime(AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS + 1_000);
      expect(view.webContents.isDestroyed()).toBe(true);
      expect(
        manager.listTabs({
          hostWebContentsId: hostWindow.webContents.id,
          threadId: "thread-agent-sweep",
        }),
      ).toMatchObject([
        {
          tabId: tab.tabId,
          generation: tab.generation,
          url: "https://example.com/agent-idle",
          presentation: "hidden",
        },
      ]);
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suspends leased hidden agent tabs only after idle activity timeout and restores them seamlessly", async () => {
    vi.useFakeTimers();

    try {
      const hostWindow = new FakeHostWindow({
        webContentsId: 102,
        contentBounds: { width: 800, height: 600 },
      });

      const manager = createDesktopBrowserViewManager();

      const tab = manager.createTab({
        hostWindow,
        tabId: "browser:agent-leased",
        threadId: "thread-agent-leased",
        url: "https://example.com/leased-agent",
        viewport: { width: 800, height: 600 },
      });

      const view = requireFakeView(0);
      manager.setTabLeased(
        {
          hostWebContentsId: hostWindow.webContents.id,
          threadId: "thread-agent-leased",
          tabId: tab.tabId,
          generation: tab.generation,
        },
        true,
      );

      vi.advanceTimersByTime(AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS + 1_000);
      expect(view.webContents.isDestroyed()).toBe(false);

      vi.advanceTimersByTime(
        LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS -
          AGENT_HIDDEN_VIEW_SUSPEND_DELAY_MS -
          11_000,
      );
      expect(view.webContents.isDestroyed()).toBe(false);

      manager.recordAutomationActivity?.(
        view.webContents as unknown as WebContents,
      );
      vi.advanceTimersByTime(LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS - 10_000);
      expect(view.webContents.isDestroyed()).toBe(false);

      vi.advanceTimersByTime(11_000);
      expect(view.webContents.isDestroyed()).toBe(true);

      const capturePromise = manager.captureTab({
        hostWebContentsId: hostWindow.webContents.id,
        threadId: "thread-agent-leased",
        tabId: tab.tabId,
        generation: tab.generation,
        maxWidth: 800,
        maxHeight: 600,
        quality: 80,
      });

      const restored = requireFakeView(1);

      for (const resolve of restored.webContents.pendingCaptureResolvers.splice(
        0,
      )) {
        resolve(electronState.mock.fakeCapturedImage);
      }

      const captured = await capturePromise;

      expect(captured.data.byteLength).toBeGreaterThan(0);
      expect(restored.webContents.getURL()).toBe(
        "https://example.com/leased-agent",
      );
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not suspend a leased hidden user-owned tab after the agent idle timeout", () => {
    vi.useFakeTimers();

    try {
      const { manager, hostWindow, view } = createAttachedFixture({
        threadId: "thread-user-leased",
        tabId: "browser:user-leased",
        url: "https://example.com/user-leased",
        visible: false,
      });

      const [tab] = manager.listTabs({
        hostWebContentsId: hostWindow.webContents.id,
        threadId: "thread-user-leased",
      });

      if (!tab) throw new Error("Expected tab");
      manager.setTabLeased(
        {
          hostWebContentsId: hostWindow.webContents.id,
          threadId: "thread-user-leased",
          tabId: tab.tabId,
          generation: tab.generation,
        },
        true,
      );

      vi.advanceTimersByTime(LEASED_HIDDEN_VIEW_SUSPEND_DELAY_MS + 60_000);
      expect(view.webContents.isDestroyed()).toBe(false);
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps simultaneous hidden agent-owned live views at MAX_HIDDEN_LIVE_AGENT_VIEWS", () => {
    vi.useFakeTimers();

    try {
      const hostWindow = new FakeHostWindow({
        webContentsId: 102,
        contentBounds: { width: 800, height: 600 },
      });

      const manager = createDesktopBrowserViewManager();
      const created: Array<(typeof electronMock.fakeViews)[number]> = [];

      for (let index = 0; index < MAX_HIDDEN_LIVE_AGENT_VIEWS + 1; index += 1) {
        manager.createTab({
          hostWindow,
          threadId: "thread-agent-cap",
          tabId: `browser:agent-${index}`,
          url: `https://example.com/agent-${index}`,
          viewport: { width: 800, height: 600 },
        });
        created.push(requireFakeView(index));
        vi.advanceTimersByTime(1_000);
      }

      expect(created[0]?.webContents.isDestroyed()).toBe(true);
      expect(created[1]?.webContents.isDestroyed()).toBe(false);
      expect(created[2]?.webContents.isDestroyed()).toBe(false);
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });
});
