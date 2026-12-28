import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import { BlockingOverlay } from "@/components/layout/BlockingOverlay";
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

type InstallPhase = "installing" | "restarting";

type InstallState = { phase: InstallPhase; hidden: boolean };

const installs = new WeakMap<OmnyoDesktopApi, InstallState>();

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function setInstallState(api: OmnyoDesktopApi, state: InstallState | null) {
  if (state === null) installs.delete(api);
  else installs.set(api, state);

  for (const listener of listeners) listener();
}

export function relaunchIntoDesktopUpdate(
  api: OmnyoDesktopApi,
  options?: {
    force?: boolean;
    onBusy?: (info: { runningThreads: number; cleanMessage: string }) => void;
    onError?: (message: string) => void;
  },
): void {
  const active = installs.get(api);

  if (active) {
    if (active.hidden) setInstallState(api, { ...active, hidden: false });

    return;
  }

  setInstallState(api, { phase: "installing", hidden: false });
  void install();

  async function install() {
    try {
      if (options?.force) await api.installUpdate({ force: true });
      else await api.installUpdate();
      setInstallState(api, { phase: "restarting", hidden: false });
    } catch (error) {
      setInstallState(api, null);
      reportFailure(error);
    }
  }

  function reportFailure(error: unknown) {
    const busy = options?.force ? null : parseDesktopUpdateBusyError(error);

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

    appToast.error(
      options?.force
        ? "Desktop force relaunch failed"
        : DESKTOP_RELAUNCH_FAILED_TITLE,
      { description: message },
    );
  }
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

function DesktopInstallOverlay({
  phase,
  onHide,
}: {
  phase: InstallPhase;
  onHide: () => void;
}) {
  const [delayed, setDelayed] = useState(false);
  const title = phase === "installing" ? "Updating Omnyo" : "Restarting Omnyo";

  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(true), 30_000);

    return () => window.clearTimeout(timer);
  }, []);

  return (
    <BlockingOverlay
      open
      aria-label={title}
      className="bg-background/50 backdrop-blur-md"
    >
      <div className="mx-auto flex w-fit max-w-full flex-col items-center gap-3 rounded-xl border border-border bg-background px-6 py-5 text-center shadow-lg">
        <Icon
          name="Loading"
          aria-hidden
          className="size-5 motion-safe:animate-spin text-primary"
        />
        <span role="status" className="text-sm font-medium text-foreground">
          {title}
        </span>
        {delayed ? (
          <>
            <p className="text-sm text-muted-foreground">
              This is taking longer than usual. Omnyo may still restart.
            </p>
            <Button variant="ghost" size="sm" onClick={onHide}>
              Hide
            </Button>
          </>
        ) : null}
      </div>
    </BlockingOverlay>
  );
}

function desktopReadyVersion(
  desktopInfo: OmnyoDesktopInfo | null,
): string | null {
  return desktopInfo?.updateDownloaded
    ? (desktopInfo.pendingVersion ?? desktopInfo.latestVersion)
    : null;
}

export function hasActiveDesktopUpdatePrompt(
  desktopInfo: OmnyoDesktopInfo | null,
  desktopApi: OmnyoDesktopApi | null = null,
): boolean {
  if (desktopApi !== null && installs.has(desktopApi)) return true;

  const readyVersion = desktopReadyVersion(desktopInfo);

  return readyVersion !== null && readLaterVersion() !== readyVersion;
}

export function DesktopUpdatePromptHost() {
  const { desktopApi, desktopInfo } = useDesktopUpdateInfo();

  const readyVersion = desktopReadyVersion(desktopInfo);

  const impact = desktopInfo?.updateImpact;

  const install = useSyncExternalStore(subscribe, () =>
    desktopApi === null ? null : (installs.get(desktopApi) ?? null),
  );

  const prompted = useRef<string | null>(null);

  useEffect(() => {
    if (desktopApi === null) return;

    if (readyVersion === null || install !== null) {
      if (prompted.current === null) return;

      if (readyVersion === null) prompted.current = null;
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
  }, [desktopApi, readyVersion, impact, install]);

  if (!desktopApi || !install || install.hidden) return null;

  return (
    <DesktopInstallOverlay
      phase={install.phase}
      onHide={() => setInstallState(desktopApi, { ...install, hidden: true })}
    />
  );
}
