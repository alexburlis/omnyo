import { omnyoDesktopClipboardContentSchema } from "@omnyo/desktop-contract";
import { clipboard, ClipboardItem, ipcMain } from "electron";
import {
  assertTrustedApplicationIpcSender,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";
import { OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL } from "./desktop-window-command-ipc.js";

export function registerDesktopClipboardIpc(
  options: TrustedApplicationIpcSenderOptions,
): void {
  ipcMain.handle(
    OMNYO_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
    async (event, payload: unknown) => {
      assertTrustedApplicationIpcSender(event, {
        ...options,
        frameErrorMessage: "Clipboard writes are limited to Omnyo windows",
        originErrorMessage: "Clipboard writes are limited to Omnyo windows",
      });

      const { text, html } = omnyoDesktopClipboardContentSchema.parse(payload);

      if (html === undefined) {
        await clipboard.writeText(text);

        return;
      }

      await clipboard.write([
        new ClipboardItem({ "text/plain": text, "text/html": html }),
      ]);
    },
  );
}
