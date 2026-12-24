import {
  BrowserWindow,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
} from "electron";
import {
  omnyoDesktopContextMenuRequestSchema,
  OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL,
  type OmnyoDesktopContextMenuItem,
} from "@omnyo/desktop-contract";
import { desktopMenuLabel } from "./desktop-menu-label.js";
import {
  assertTrustedApplicationIpcSender,
  type TrustedApplicationIpcSenderOptions,
} from "./desktop-ipc-sender.js";

export function registerDesktopNativeMenuIpc(
  options: TrustedApplicationIpcSenderOptions & {
    logWarning(message: string): void;
  },
): void {
  ipcMain.handle(
    OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL,
    (event, payload: unknown) => {
      assertTrustedApplicationIpcSender(event, {
        ...options,
        frameErrorMessage: "Context menus are limited to Omnyo windows",
        originErrorMessage: "Context menus are limited to Omnyo windows",
      });
      const parsed = omnyoDesktopContextMenuRequestSchema.safeParse(payload);

      if (!parsed.success) {
        options.logWarning("Native context menu request failed validation");
        throw new Error("Invalid native context menu request");
      }

      const window = BrowserWindow.fromWebContents(event.sender);

      if (
        window === null ||
        window.isDestroyed() ||
        event.senderFrame === null
      ) {
        throw new Error("Native context menu window is unavailable");
      }

      const frame = event.senderFrame;

      return new Promise<string | null>((resolve, reject) => {
        let settled = false;
        let closing: NodeJS.Immediate | null = null;

        const finish = (id: string | null) => {
          if (settled) return;
          settled = true;

          if (closing !== null) clearImmediate(closing);
          resolve(id);
        };

        const build = (
          items: readonly OmnyoDesktopContextMenuItem[],
        ): MenuItemConstructorOptions[] =>
          items.map((item) => {
            if (item.type === "separator") return { type: "separator" };

            if (item.type === "label")
              return { ...desktopMenuLabel(item.label), enabled: false };

            return {
              ...desktopMenuLabel(item.label),
              enabled: item.enabled,
              ...(item.checkKind
                ? { type: item.checkKind, checked: item.checked }
                : {}),
              ...(item.submenu?.length ? { submenu: build(item.submenu) } : {}),
              click() {
                if (item.enabled) finish(item.id);
              },
            };
          });

        try {
          Menu.buildFromTemplate(build(parsed.data.items)).popup({
            window,
            frame,
            ...(parsed.data.x !== undefined ? { x: parsed.data.x } : {}),
            ...(parsed.data.y !== undefined ? { y: parsed.data.y } : {}),
            callback() {
              if (settled || closing !== null) return;
              closing = setImmediate(() => finish(null));
            },
          });
        } catch {
          if (closing !== null) clearImmediate(closing);
          settled = true;
          options.logWarning("Native context menu could not open");
          reject(new Error("Native context menu could not open"));
        }
      });
    },
  );
}
