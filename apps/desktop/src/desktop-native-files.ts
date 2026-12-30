import { stat } from "node:fs/promises";
import path from "node:path";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  omnyoDesktopNativeFileRequestSchema,
  type OmnyoDesktopNativeFileClassification,
} from "@omnyo/desktop-contract";
import { assertTrustedApplicationIpcSender } from "./desktop-ipc-sender.js";
import { selection, uploadDesktopSelection } from "./managed-upload.js";
import {
  OMNYO_DESKTOP_UPLOAD_MANAGED_CHANNEL,
  OMNYO_DESKTOP_CANCEL_MANAGED_CHANNEL,
  OMNYO_DESKTOP_MANAGED_PROGRESS_CHANNEL,
  OMNYO_DESKTOP_RESOLVE_NATIVE_FILES_CHANNEL,
} from "./desktop-window-command-ipc.js";

interface ApplicationNavigation {
  url: string;
  serverGeneration: number;
  navigationGeneration: number;
}

export function registerDesktopNativeFilesIpc(args: {
  applicationWindowWebContentsIds: ReadonlySet<number>;
  getApplicationNavigation(webContentsId: number): ApplicationNavigation | null;
}): void {
  function requireSender(event: IpcMainInvokeEvent) {
    const navigation = args.getApplicationNavigation(event.sender.id);

    if (navigation === null) {
      throw new Error(
        "Native files are limited to the current Omnyo app frame",
      );
    }

    const verified = assertTrustedApplicationIpcSender(event, {
      applicationWindowWebContentsIds: args.applicationWindowWebContentsIds,
      getAllowedAppOrigin: () => navigation.url,
      frameErrorMessage:
        "Native files are limited to the current Omnyo app frame",
      originErrorMessage:
        "Native files are limited to the selected Omnyo app origin",
    });

    return {
      ...navigation,
      frame: verified.frame,
      frameUrl: verified.frameUrl,
    };
  }

  const active = new Map<string, AbortController>();
  ipcMain.handle(OMNYO_DESKTOP_CANCEL_MANAGED_CHANNEL, (event, id: unknown) => {
    requireSender(event);

    if (typeof id === "string") active.get(event.sender.id + ":" + id)?.abort();
  });
  ipcMain.handle(
    OMNYO_DESKTOP_UPLOAD_MANAGED_CHANNEL,
    async (event, payload: unknown) => {
      const admitted = requireSender(event);
      const input = selection.parse(payload);

      if (!path.isAbsolute(input.path))
        throw new Error("Missing native file selection.");
      const key = event.sender.id + ":" + input.id;

      if (active.has(key))
        throw new Error("File transfer already in progress.");
      const controller = new AbortController();
      active.set(key, controller);
      const cancel = () => controller.abort();

      const current = () => {
        const now = requireSender(event);

        if (
          now.frame !== admitted.frame ||
          now.frameUrl !== admitted.frameUrl ||
          now.serverGeneration !== admitted.serverGeneration ||
          now.navigationGeneration !== admitted.navigationGeneration
        ) {
          cancel();
          throw new Error("The selected server changed.");
        }
      };

      event.sender.once("destroyed", cancel);
      event.sender.once("did-start-navigation", cancel);

      try {
        const attachment = await uploadDesktopSelection(input, {
          origin: admitted.url,
          signal: controller.signal,
          current,
          request: (url, init) => event.sender.session.fetch(url, init),
          progress: (message) => {
            current();
            event.sender.send(OMNYO_DESKTOP_MANAGED_PROGRESS_CHANNEL, {
              id: input.id,
              message,
            });
          },
        });

        current();

        return attachment;
      } catch {
        throw new Error(
          "Transfer stopped. Check the original file, LAN connection and destination space, then retry.",
        );
      } finally {
        active.delete(key);
        event.sender.removeListener("destroyed", cancel);
        event.sender.removeListener("did-start-navigation", cancel);
      }
    },
  );
  ipcMain.handle(
    OMNYO_DESKTOP_RESOLVE_NATIVE_FILES_CHANNEL,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    async (event, payload: unknown) => {
      const admitted = requireSender(event);
      const request = omnyoDesktopNativeFileRequestSchema.parse(payload);

      if (request.paths.some((item) => !path.isAbsolute(item.path)))
        throw new Error("Native file paths must be absolute");

      const result: OmnyoDesktopNativeFileClassification[] = Array.from(
        { length: request.count },
        () => null,
      );

      await Promise.all(
        request.paths.map(async (item) => {
          const info = await stat(item.path).catch(() => {
            throw new Error("The selected native file could not be classified");
          });

          result[item.index] = info.isDirectory()
            ? { kind: "directory", path: item.path }
            : info.isFile()
              ? { kind: "file", path: item.path }
              : null;
        }),
      );
      const current = requireSender(event);

      if (
        current.frame !== admitted.frame ||
        current.frameUrl !== admitted.frameUrl ||
        current.url !== admitted.url ||
        current.serverGeneration !== admitted.serverGeneration ||
        current.navigationGeneration !== admitted.navigationGeneration
      ) {
        throw new Error("The Omnyo app changed while resolving native files");
      }

      return result;
    },
  );
}
