import { useEffect, useMemo, useState } from "react";
import type { OmnyoDesktopBrowserTarget } from "@omnyo/desktop-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import type { BrowserFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { sdk } from "@/lib/sdk";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import {
  BrowserTabContent,
  type BrowserAddressFocusRequest,
} from "./BrowserTabContent";
import { BrowserStatePage } from "./BrowserStatePage";
import { createBrowserViewVisibilityCoordinator } from "./browserViewVisibilityCoordinator";
import type { UpdateBrowserTabArgs } from "./useThreadFileTabs";

interface BrowserTabDeckProps {
  browserTabs: readonly BrowserFixedPanelTab[];
  activeBrowserTabId: string | null;
  addressFocusRequest?: BrowserAddressFocusRequest | null;
  onAddressFocusRequestConsumed?: (request: BrowserAddressFocusRequest) => void;
  environmentId: string | null;
  canShowNativeBrowserView: boolean;
  canHandleBrowserCommands?: boolean;
  onNativeFocus?: () => void;
  threadId: string;
  onUpdate: (args: UpdateBrowserTabArgs) => void;
}

export function selectActiveBrowserTab(
  browserTabs: readonly BrowserFixedPanelTab[],
  activeBrowserTabId: string | null,
): BrowserFixedPanelTab | null {
  if (activeBrowserTabId === null) {
    return null;
  }

  return browserTabs.find((tab) => tab.id === activeBrowserTabId) ?? null;
}

const WINDOW_TARGET_PENDING_ATTEMPTS = 4;

const WINDOW_CHECK_MAX_ATTEMPTS = 32;

const WINDOW_TARGET_MAX_RETRY_MS = 2000;

function windowRetryDelay(attempt: number): number {
  return Math.min(250 * 2 ** (attempt - 1), WINDOW_TARGET_MAX_RETRY_MS);
}

type WindowTargetCheck =
  | { status: "pending" }
  | { status: "ready"; target: OmnyoDesktopBrowserTarget | null };

type SavedWindowCheck = {
  key: string;
  status: "live" | "gone" | "unknown";
};

type BrowserTabPlacement =
  | "open"
  | "attach"
  | "check-saved-window"
  | "pending"
  | "unavailable";

function resolveBrowserTabPlacement(
  saved: OmnyoDesktopBrowserTarget | undefined,
  windowTarget: WindowTargetCheck,
): BrowserTabPlacement {
  if (windowTarget.status === "pending") return "pending";

  if (saved === undefined) return "open";
  const actual = windowTarget.target;

  if (actual === null || actual.hostId !== saved.hostId) return "unavailable";

  return actual.instanceId === saved.instanceId
    ? "attach"
    : "check-saved-window";
}

export function BrowserTabDeck({
  browserTabs,
  activeBrowserTabId,
  addressFocusRequest = null,
  onAddressFocusRequestConsumed,
  environmentId,
  canShowNativeBrowserView,
  canHandleBrowserCommands = canShowNativeBrowserView,
  onNativeFocus,
  threadId,
  onUpdate,
}: BrowserTabDeckProps) {
  const desktopBrowser = useMemo(() => getDesktopBrowserApi(), []);

  const visibilityCoordinator = useMemo(
    () =>
      desktopBrowser === null
        ? null
        : createBrowserViewVisibilityCoordinator(desktopBrowser),
    [desktopBrowser],
  );

  const activeBrowserTab = selectActiveBrowserTab(
    browserTabs,
    activeBrowserTabId,
  );

  const target = activeBrowserTab?.desktopTarget;
  const targetHostId = target?.hostId;

  const [windowTarget, setWindowTarget] = useState<WindowTargetCheck>(() =>
    desktopBrowser?.getTarget === undefined
      ? { status: "ready", target: null }
      : { status: "pending" },
  );

  const [checkRound, setCheckRound] = useState(0);

  const checkKey =
    target === undefined
      ? null
      : `${checkRound}:${target.hostId}:${target.instanceId}:${target.generation}`;

  const [stoppedCheckKey, setStoppedCheckKey] = useState<string | null>(null);
  useEffect(() => {
    const getTarget = desktopBrowser?.getTarget?.bind(desktopBrowser);

    if (getTarget === undefined) return;
    let current = true;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const check = () => {
      void getTarget()
        .catch(() => null)
        .then((actual) => {
          if (!current) return;

          if (actual !== null) {
            setWindowTarget({ status: "ready", target: actual });

            return;
          }

          attempt += 1;

          if (attempt >= WINDOW_TARGET_PENDING_ATTEMPTS)
            setWindowTarget({ status: "ready", target: null });

          if (attempt >= WINDOW_CHECK_MAX_ATTEMPTS) {
            setStoppedCheckKey(checkKey);

            return;
          }

          retry = setTimeout(check, windowRetryDelay(attempt));
        });
    };

    check();

    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [
    desktopBrowser,
    targetHostId,
    target?.instanceId,
    target?.generation,
    checkKey,
  ]);

  const placement = resolveBrowserTabPlacement(target, windowTarget);

  const savedWindowKey =
    placement === "check-saved-window" && checkKey !== null
      ? `${activeBrowserTab?.id ?? ""}:${checkKey}`
      : null;

  const [savedWindowCheck, setSavedWindowCheck] =
    useState<SavedWindowCheck | null>(null);

  const savedInstanceId = target?.instanceId;
  useEffect(() => {
    if (
      savedWindowKey === null ||
      targetHostId === undefined ||
      savedInstanceId === undefined
    )
      return;
    let current = true;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const check = () => {
      void sdk.experimental_desktopBrowsers
        .listInstances({ hostId: targetHostId })
        .then(
          ({ instances }) => {
            if (!current) return;

            const live = instances.some(
              (instance) => instance.instanceId === savedInstanceId,
            );

            setSavedWindowCheck({
              key: savedWindowKey,
              status: live ? "live" : "gone",
            });
          },
          () => {
            if (!current) return;
            attempt += 1;

            if (attempt >= WINDOW_TARGET_PENDING_ATTEMPTS)
              setSavedWindowCheck({ key: savedWindowKey, status: "unknown" });

            if (attempt >= WINDOW_CHECK_MAX_ATTEMPTS) {
              setStoppedCheckKey(checkKey);

              return;
            }

            retry = setTimeout(check, windowRetryDelay(attempt));
          },
        );
    };

    check();

    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [savedWindowKey, targetHostId, savedInstanceId, checkKey]);

  if (activeBrowserTab === null) {
    return null;
  }

  const savedWindowStatus =
    savedWindowCheck?.key === savedWindowKey ? savedWindowCheck.status : null;

  const checksStopped = checkKey !== null && stoppedCheckKey === checkKey;

  if (
    placement === "pending" ||
    (placement === "check-saved-window" && savedWindowStatus === null)
  ) {
    return <div className="flex min-h-0 flex-1 bg-sidebar" />;
  }

  if (
    placement === "unavailable" ||
    (placement === "check-saved-window" && savedWindowStatus !== "gone")
  ) {
    return (
      <BrowserTabElsewhere
        url={activeBrowserTab.url}
        onRetry={
          checksStopped || savedWindowStatus === "live"
            ? () => setCheckRound((round) => round + 1)
            : null
        }
        reason={
          desktopBrowser === null
            ? "desktop-required"
            : savedWindowStatus === "live"
              ? "other-window"
              : windowTarget.status === "ready" &&
                  windowTarget.target !== null &&
                  windowTarget.target.hostId !== target?.hostId
                ? "other-computer"
                : checksStopped
                  ? "unreachable"
                  : "reconnecting"
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar">
      <BrowserTabContent
        key={activeBrowserTab.id}
        tabId={activeBrowserTab.id}
        desktopTarget={target}
        existingOnly={placement === "attach" ? true : undefined}
        initialUrl={activeBrowserTab.url}
        addressFocusRequest={
          addressFocusRequest?.tabId === activeBrowserTab.id
            ? addressFocusRequest
            : null
        }
        onAddressFocusRequestConsumed={onAddressFocusRequestConsumed}
        canShowNativeBrowserView={canShowNativeBrowserView}
        canHandleBrowserCommands={canHandleBrowserCommands}
        onNativeFocus={onNativeFocus}
        visibilityCoordinator={visibilityCoordinator}
        environmentId={environmentId}
        threadId={threadId}
        onUpdate={onUpdate}
      />
    </div>
  );
}

const BROWSER_TAB_ELSEWHERE_COPY: Record<
  | "desktop-required"
  | "other-window"
  | "other-computer"
  | "reconnecting"
  | "unreachable",
  { icon: IconName; tone: "neutral" | "error"; title: string; body: string }
> = {
  "desktop-required": {
    icon: "Laptop",
    tone: "neutral",
    title: "Browser tabs need the desktop app",
    body: "This tab is open in the Omnyo desktop app.",
  },
  "other-window": {
    icon: "AppWindow",
    tone: "neutral",
    title: "This tab is open in another Omnyo window",
    body: "Switch to that window to keep browsing.",
  },
  "other-computer": {
    icon: "ComputerCloud",
    tone: "neutral",
    title: "This tab is open on another computer",
    body: "It was opened in Omnyo on a different computer.",
  },
  reconnecting: {
    icon: "ArrowReloadHorizontal",
    tone: "neutral",
    title: "Reconnecting to this tab",
    body: "Omnyo can't reach this computer's browser right now. The tab opens once it reconnects.",
  },
  unreachable: {
    icon: "CloudOff",
    tone: "error",
    title: "Can't reach this tab",
    body: "Omnyo couldn't reach this computer's browser. Try again once Omnyo has reconnected.",
  },
};

function BrowserTabElsewhere({
  url,
  reason,
  onRetry,
}: {
  url: string;
  reason: keyof typeof BROWSER_TAB_ELSEWHERE_COPY;
  onRetry: (() => void) | null;
}) {
  const copy = BROWSER_TAB_ELSEWHERE_COPY[reason];
  const parsedUrl = URL.canParse(url) ? new URL(url) : null;

  const canOpenExternally =
    parsedUrl?.protocol === "https:" || parsedUrl?.protocol === "http:";

  const hasRetry = onRetry !== null;

  return (
    <BrowserStatePage
      icon={copy.icon}
      tone={copy.tone}
      title={copy.title}
      description={copy.body}
      detail={url}
      className="flex-1 bg-sidebar"
      actions={
        hasRetry || url.length > 0 ? (
          <>
            {onRetry !== null ? (
              <Button type="button" size="sm" onClick={onRetry}>
                <Icon name="RotateCcw" aria-hidden />
                Try again
              </Button>
            ) : null}
            {url.length > 0 ? (
              <>
                {canOpenExternally ? (
                  <Button
                    type="button"
                    variant={hasRetry ? "ghost" : "outline"}
                    size="sm"
                    onClick={() => openUrlInExternalBrowser(url)}
                  >
                    <Icon name="ExternalLink" aria-hidden />
                    Open in browser
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void copyToClipboardWithToast(url, {
                      successMessage: "Link copied",
                    });
                  }}
                >
                  <Icon name="Copy" aria-hidden />
                  Copy link
                </Button>
              </>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}
