import { useEffect, useRef } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import { appToast, type AppToastOptions } from "@/components/ui/app-toast";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { withLocalStorage } from "@/lib/browser-storage";

const PROMPT_TOAST_ID = "desktop-update-ready";

const LATER_VERSION_STORAGE_KEY = "omnyo.desktopUpdateLaterVersion";

export function desktopUpdateTitle(version: string) {
  return `Desktop ${version} ready`;
}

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
  impact: OmnyoDesktopInfo["updateImpact"],
  actions: { onLater: () => void; onRelaunch: () => void },
): AppToastOptions {
  return {
    action: { label: "Install now", onClick: actions.onRelaunch },
    cancel: { label: "Later", onClick: actions.onLater },
    onCloseClick: actions.onLater,
    onDismiss: actions.onLater,
    description:
      impact === "desktop-only"
        ? "Chats keep running."
        : impact === "server-restart"
          ? "Chats may pause during restart."
          : "Desktop will restart.",
  };
}

function useReadyDesktopUpdate() {
  const { desktopApi, desktopInfo } = useDesktopUpdateInfo();

  return {
    desktopApi,
    impact: desktopInfo?.updateImpact,
    readyVersion: desktopInfo?.updateDownloaded
      ? (desktopInfo.pendingVersion ?? desktopInfo.latestVersion)
      : null,
  };
}

export function SidebarDesktopUpdate() {
  const { desktopApi, readyVersion } = useReadyDesktopUpdate();

  if (!desktopApi || !readyVersion) return null;

  return (
    <button
      type="button"
      aria-label={`Install now — Desktop ${readyVersion}`}
      className="mx-2 my-1 flex min-w-0 shrink-0 items-center gap-2 rounded-md bg-muted px-2 py-2 text-xs text-foreground hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => relaunchIntoDesktopUpdate(desktopApi)}
    >
      <Icon
        name="ArrowReloadHorizontal"
        className="size-3.5 shrink-0 text-primary"
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-left">
        Desktop {readyVersion}
      </span>
      <span className="shrink-0 font-medium">Install now</span>
    </button>
  );
}

export function DesktopUpdatePromptHost() {
  const { desktopApi, readyVersion, impact } = useReadyDesktopUpdate();
  const prompted = useRef<string | null>(null);

  useEffect(() => {
    if (desktopApi === null) return;

    if (readyVersion === null) {
      if (prompted.current === null) return;
      prompted.current = null;
      appToast.dismiss(PROMPT_TOAST_ID);

      return;
    }

    const key = `${readyVersion}/${impact ?? "unknown"}`;

    if (prompted.current === key || readLaterVersion() === readyVersion) return;
    prompted.current = key;
    appToast.message(desktopUpdateTitle(readyVersion), {
      ...desktopUpdatePromptOptions(impact, {
        onLater: () => rememberLater(readyVersion),
        onRelaunch: () => relaunchIntoDesktopUpdate(desktopApi),
      }),
      duration: Infinity,
      id: PROMPT_TOAST_ID,
    });
  }, [desktopApi, readyVersion, impact]);

  return null;
}
