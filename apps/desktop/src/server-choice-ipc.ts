import {
  omnyoDesktopServerChoiceSchema,
  type OmnyoDesktopServerChoice,
} from "@omnyo/desktop-contract";
import { ipcMain } from "electron";
import {
  assertTrustedApplicationIpcSender,
  isTrustedApplicationIpcSender,
} from "./desktop-ipc-sender.js";
import {
  OMNYO_DESKTOP_GET_SERVER_CHOICES_CHANNEL,
  OMNYO_DESKTOP_SELECT_SERVER_CHANNEL,
} from "./desktop-window-command-ipc.js";

export function registerServerChoiceIpc({
  applicationWindowWebContentsIds,
  getAllowedAppOrigin,
  onListRequested,
  list,
  select,
  onError,
}: {
  applicationWindowWebContentsIds: ReadonlySet<number>;
  getAllowedAppOrigin(webContentsId: number): string | null;
  onListRequested(): void;
  list(): OmnyoDesktopServerChoice[];
  select(id: string): Promise<void>;
  onError(error: unknown): void;
}): void {
  const senderOptions = {
    applicationWindowWebContentsIds,
    getAllowedAppOrigin,
    frameErrorMessage: "Server choices are limited to Omnyo windows",
    originErrorMessage: "Server choices are limited to Omnyo windows",
  };

  ipcMain.handle(OMNYO_DESKTOP_GET_SERVER_CHOICES_CHANNEL, (event) => {
    assertTrustedApplicationIpcSender(event, senderOptions);

    onListRequested();

    return list();
  });
  ipcMain.on(OMNYO_DESKTOP_SELECT_SERVER_CHANNEL, (event, payload: unknown) => {
    const parsed = omnyoDesktopServerChoiceSchema.shape.id.safeParse(payload);

    if (
      !isTrustedApplicationIpcSender(event, senderOptions) ||
      !parsed.success
    )
      return;

    if (!list().some((choice) => choice.id === parsed.data && !choice.active))
      return;
    void select(parsed.data).catch(onError);
  });
}
