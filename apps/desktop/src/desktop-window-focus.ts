import { BrowserWindow, ipcMain } from "electron";
import {
  isTrustedApplicationIpcSender,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";
import { OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL } from "./desktop-window-command-ipc.js";

export function registerDesktopWindowFocusIpc(
  options: TrustedApplicationIpcSenderOptions,
): void {
  ipcMain.on(OMNYO_DESKTOP_FOCUS_WINDOW_CHANNEL, (event) => {
    if (!isTrustedApplicationIpcSender(event, options)) return;
    const browserWindow = BrowserWindow.fromWebContents(event.sender);

    if (browserWindow === null || browserWindow.isDestroyed()) return;

    if (browserWindow.isMinimized()) browserWindow.restore();
    browserWindow.show();
    browserWindow.focus();
  });
}
