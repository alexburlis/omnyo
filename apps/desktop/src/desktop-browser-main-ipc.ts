import { BrowserWindow, ipcMain, type IpcMainEvent } from "electron";
import type { z } from "zod";
import {
  omnyoDesktopBrowserAttachRequestSchema,
  omnyoDesktopBrowserEvaluateRequestSchema,
  omnyoDesktopBrowserFindInPageRequestSchema,
  omnyoDesktopBrowserHostFocusRequestSchema,
  omnyoDesktopBrowserNavigateRequestSchema,
  omnyoDesktopBrowserSetVisibleRequestSchema,
  omnyoDesktopBrowserStopFindInPageRequestSchema,
  omnyoDesktopBrowserTabRefSchema,
  type OmnyoDesktopBrowserEvaluateResult,
  type OmnyoDesktopBrowserSetBoundsRequest,
} from "@omnyo/desktop-contract";
import {
  OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
  OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
  OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
  OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
  OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
} from "./desktop-browser-ipc.js";
import type { DesktopBrowserViewManager } from "./desktop-browser-view.js";
import {
  isTrustedApplicationIpcSender,
  type DesktopIpcEventLike,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";

function hostWindowFromBrowserIpcEvent(
  event: IpcMainEvent | DesktopIpcEventLike,
  senderOptions: TrustedApplicationIpcSenderOptions,
): BrowserWindow | null {
  if (!isTrustedApplicationIpcSender(event, senderOptions)) {
    return null;
  }

  return BrowserWindow.fromWebContents(event.sender as IpcMainEvent["sender"]);
}

function registerRequestCommand<T>(
  channel: string,
  schema: z.ZodType<T>,
  senderOptions: TrustedApplicationIpcSenderOptions,
  run: (args: { hostWindow: BrowserWindow; request: T }) => void,
): void {
  ipcMain.on(channel, (event, payload: unknown) => {
    const hostWindow = hostWindowFromBrowserIpcEvent(event, senderOptions);

    if (hostWindow === null) {
      return;
    }

    const parsed = schema.safeParse(payload);

    if (!parsed.success) {
      return;
    }

    run({ hostWindow, request: parsed.data });
  });
}

function parseSetBoundsRequest(
  payload: unknown,
): OmnyoDesktopBrowserSetBoundsRequest | null {
  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return null;
  }

  if (
    Object.keys(payload).length !== 2 ||
    !Object.hasOwn(payload, "tabId") ||
    !Object.hasOwn(payload, "bounds")
  ) {
    return null;
  }

  const record = payload as { tabId: unknown; bounds: unknown };
  const tabId = record.tabId;

  if (typeof tabId !== "string" || tabId.length === 0) {
    return null;
  }

  const rawBounds = record.bounds;

  if (
    rawBounds === null ||
    typeof rawBounds !== "object" ||
    Array.isArray(rawBounds)
  ) {
    return null;
  }

  if (
    Object.keys(rawBounds).length !== 4 ||
    !Object.hasOwn(rawBounds, "x") ||
    !Object.hasOwn(rawBounds, "y") ||
    !Object.hasOwn(rawBounds, "width") ||
    !Object.hasOwn(rawBounds, "height")
  ) {
    return null;
  }

  const bounds = rawBounds as {
    x: unknown;
    y: unknown;
    width: unknown;
    height: unknown;
  };

  const { x, y, width, height } = bounds;

  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    (width as number) < 0 ||
    (height as number) < 0
  ) {
    return null;
  }

  return {
    tabId,
    bounds: {
      x: x as number,
      y: y as number,
      width: width as number,
      height: height as number,
    },
  };
}

export function registerDesktopBrowserIpc(
  manager: DesktopBrowserViewManager,
  senderOptions: TrustedApplicationIpcSenderOptions,
): void {
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_ATTACH_CHANNEL,
    omnyoDesktopBrowserAttachRequestSchema,
    senderOptions,
    (args) => manager.attach(args),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_NAVIGATE_CHANNEL,
    omnyoDesktopBrowserNavigateRequestSchema,
    senderOptions,
    (args) => manager.navigate(args),
  );
  ipcMain.on(OMNYO_DESKTOP_BROWSER_SET_BOUNDS_CHANNEL, (event, payload) => {
    const hostWindow = hostWindowFromBrowserIpcEvent(event, senderOptions);

    if (hostWindow === null) {
      return;
    }

    const request = parseSetBoundsRequest(payload);

    if (request === null) {
      return;
    }

    manager.setBounds({ hostWindow, request });
  });
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_SET_VISIBLE_CHANNEL,
    omnyoDesktopBrowserSetVisibleRequestSchema,
    senderOptions,
    (args) => manager.setVisible(args),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
    omnyoDesktopBrowserSetVisibleRequestSchema,
    senderOptions,
    (args) => manager.setVisibleWithoutFocus(args),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_FIND_IN_PAGE_CHANNEL,
    omnyoDesktopBrowserFindInPageRequestSchema,
    senderOptions,
    (args) => manager.findInPage(args),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_STOP_FIND_IN_PAGE_CHANNEL,
    omnyoDesktopBrowserStopFindInPageRequestSchema,
    senderOptions,
    (args) => manager.stopFindInPage(args),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_DETACH_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.detach({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_FOCUS_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.focus({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_HOST_FOCUS_CHANNEL,
    omnyoDesktopBrowserHostFocusRequestSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.setHostFocus({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_GO_BACK_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.goBack({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_GO_FORWARD_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.goForward({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_RELOAD_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.reload({ hostWindow, tabId: request.tabId }),
  );
  registerRequestCommand(
    OMNYO_DESKTOP_BROWSER_STOP_CHANNEL,
    omnyoDesktopBrowserTabRefSchema,
    senderOptions,
    ({ hostWindow, request }) =>
      manager.stop({ hostWindow, tabId: request.tabId }),
  );
  ipcMain.handle(
    OMNYO_DESKTOP_BROWSER_EVALUATE_CHANNEL,
    async (
      event,
      payload: unknown,
    ): Promise<OmnyoDesktopBrowserEvaluateResult> => {
      const hostWindow = hostWindowFromBrowserIpcEvent(event, senderOptions);

      if (hostWindow === null) {
        return { ok: false, error: "Browser host window is not available" };
      }

      const parsed =
        omnyoDesktopBrowserEvaluateRequestSchema.safeParse(payload);

      if (!parsed.success) {
        return { ok: false, error: "Invalid browser page evaluation request" };
      }

      return manager.evaluate({ hostWindow, request: parsed.data });
    },
  );
}
