import { useEffect, useRef } from "react";
import type { OmnyoDesktopApi } from "@omnyo/desktop-contract";
import { appToast, type AppToastOptions } from "@/components/ui/app-toast";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { withLocalStorage } from "@/lib/browser-storage";

const PROMPT_TOAST_ID = "desktop-update-ready";

const LATER_VERSION_STORAGE_KEY = "omnyo.desktopUpdateLaterVersion";

export const DESKTOP_UPDATE_READY_TITLE = "Desktop update ready";

export const DESKTOP_RELAUNCH_FAILED_TITLE = "Desktop relaunch failed";

const DESKTOP_BUSY_PREFIX = /^\[desktop_update_busy:(\d+)\]\s*/u;

export function parseDesktopUpdateBusyError(
  error: unknown,
): { runningThreads: number; cleanMessage: string } | null {
  if (!(error instanceof Error)) return null;
  const match = DESKTOP_BUSY_PREFIX.exec(error.message);

  if (match === null) return null;

  return {
    runningThreads: Number(match[1] ?? "0"),
    cleanMessage:
      error.message.slice(match[0].length) ||
      "Chats are running on your built-in server.",
  };
}

function readLaterVersion(): string | null {
  return withLocalStorage(
    (storage) => storage.getItem(LATER_VERSION_STORAGE_KEY),
    null,
  );
}

function rememberLater(version: string): void {
  withLocalStorage(
    (storage) => storage.setItem(LATER_VERSION_STORAGE_KEY, version),
    undefined,
  );
}

export function relaunchIntoDesktopUpdate(
  api: OmnyoDesktopApi,
  options?: {
    force?: boolean;
    onBusy?: (info: { runningThreads: number; cleanMessage: string }) => void;
    onError?: (message: string) => void;
  },
): void {
  const call = options?.force
    ? api.installUpdate({ force: true })
    : api.installUpdate();

  void call.catch((error: unknown) => {
    const busy = parseDesktopUpdateBusyError(error);

    if (busy !== null) {
      if (options?.onBusy !== undefined) {
        options.onBusy(busy);

        return;
      }

      appToast.error("Desktop relaunch paused", {
        description: busy.cleanMessage,
        action: {
          label: "Force relaunch",
          onClick: () => {
            appToast.error("Confirm force relaunch?", {
              description: `${busy.cleanMessage} Force relaunch will pause them while Desktop restarts.`,
              action: {
                label: "Confirm force relaunch",
                onClick: () => relaunchIntoDesktopUpdate(api, { force: true }),
              },
            });
          },
        },
      });

      return;
    }

    const message =
      error instanceof Error && error.message.length > 0
        ? error.message
        : "The desktop update did not install.";

    options?.onError?.(message);

    appToast.error(DESKTOP_RELAUNCH_FAILED_TITLE, {
      description: message,
    });
  });
}

export function desktopUpdatePromptOptions(
  version: string,
  actions: { onLater: () => void; onRelaunch: () => void },
): AppToastOptions {
  return {
    action: { label: "Relaunch Desktop", onClick: actions.onRelaunch },
    cancel: { label: "Later", onClick: actions.onLater },
    description: `Omnyo Desktop ${version} is downloaded. Relaunch Desktop to finish installing it, or choose Later and relaunch from Settings → Updates when you’re ready.`,
  };
}

export function DesktopUpdatePromptHost() {
  const { desktopApi, desktopInfo } = useDesktopUpdateInfo();
  const promptedVersion = useRef<string | null>(null);

  const readyVersion =
    desktopInfo?.updateDownloaded === true
      ? (desktopInfo.pendingVersion ?? desktopInfo.latestVersion)
      : null;

  useEffect(() => {
    if (desktopApi === null) return;

    if (readyVersion === null) {
      if (promptedVersion.current === null) return;
      promptedVersion.current = null;
      appToast.dismiss(PROMPT_TOAST_ID);

      return;
    }

    if (
      promptedVersion.current === readyVersion ||
      readLaterVersion() === readyVersion
    )
      return;
    promptedVersion.current = readyVersion;
    appToast.message(DESKTOP_UPDATE_READY_TITLE, {
      ...desktopUpdatePromptOptions(readyVersion, {
        onLater: () => rememberLater(readyVersion),
        onRelaunch: () => relaunchIntoDesktopUpdate(desktopApi),
      }),
      duration: Infinity,
      id: PROMPT_TOAST_ID,
    });
  }, [desktopApi, readyVersion]);

  return null;
}
