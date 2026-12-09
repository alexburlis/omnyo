import { useEffect } from "react";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

export interface OnboardingPermissionsStepProps {
  chrome: OnboardingStepChrome;
  permissions: HostMacosPermissionsResponse | null;
  checking: boolean;
  onRecheck: () => void;
  onBack: () => void;
  onContinue: () => void;
  onSkip: () => void;
}

function fullDiskRowState(
  permissions: HostMacosPermissionsResponse | null,
  checking: boolean,
): { tone: StatusTone; status: string; detail: string } {
  if (permissions === null && checking) {
    return {
      tone: "pending",
      status: "Checking…",
      detail: "Checking Full Disk Access on this Mac.",
    };
  }

  const fdaStatus = permissions?.fullDiskAccess.status ?? "unknown";

  if (fdaStatus === "granted") {
    return {
      tone: "success",
      status: "Granted",
      detail:
        "Omnyo can access protected macOS folders such as Safari and app containers.",
    };
  }

  if (fdaStatus === "denied") {
    return {
      tone: "warning",
      status: "Required",
      detail:
        "Turn on Full Disk Access for Omnyo in System Settings → Privacy & Security → Full Disk Access.",
    };
  }

  return {
    tone: "pending",
    status: "Unverified",
    detail:
      "Confirm Omnyo is enabled under System Settings → Privacy & Security → Full Disk Access.",
  };
}

export function OnboardingPermissionsStep({
  chrome,
  permissions,
  checking,
  onRecheck,
  onBack,
  onContinue,
  onSkip,
}: OnboardingPermissionsStepProps) {
  const desktopBrowser = getDesktopBrowserApi();
  const openFullDiskAccess = desktopBrowser?.openFullDiskAccessSettings;

  useEffect(() => {
    const handleFocus = () => {
      onRecheck();
    };

    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [onRecheck]);

  const fdaRow = fullDiskRowState(permissions, checking);
  const attribution = permissions?.launchAgentAttribution;
  const migrationCommand = attribution?.migrationCommand ?? null;
  const fdaStatus = permissions?.fullDiskAccess.status ?? "unknown";

  const canOpenSettingsDirectly =
    fdaStatus === "denied" && openFullDiskAccess !== undefined;

  return (
    <OnboardingLayout
      step="permissions"
      {...chrome}
      title="Allow macOS folder access"
      description="Let Omnyo and background agents read protected folders like app containers and Safari logins without interruptions."
      primaryLabel={
        canOpenSettingsDirectly ? "Open System Settings" : "Continue"
      }
      primaryVariant={
        permissions?.overall === "ready" || canOpenSettingsDirectly
          ? "default"
          : "outline"
      }
      onPrimary={
        canOpenSettingsDirectly ? () => openFullDiskAccess() : onContinue
      }
      secondaryLabel={
        permissions?.overall === "ready" ? undefined : "Skip for now"
      }
      onSecondary={permissions?.overall === "ready" ? undefined : onSkip}
      onBack={onBack}
      footerNote={
        attribution?.status === "standaloneNode"
          ? "Ongoing checks stay active in Settings → Machines."
          : "macOS may ask you to reopen Omnyo after toggling Full Disk Access."
      }
    >
      <div className="space-y-3">
        <StatusList label="macOS permissions">
          <StatusRow
            tone={fdaRow.tone}
            title="Full Disk Access"
            status={fdaRow.status}
            detail={fdaRow.detail}
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                {openFullDiskAccess && !canOpenSettingsDirectly ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openFullDiskAccess()}
                  >
                    Open System Settings
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={checking}
                  onClick={onRecheck}
                >
                  <Icon
                    name={checking ? "Loading" : "ArrowReloadHorizontal"}
                    aria-hidden
                    className={checking ? "size-3 animate-spin" : "size-3"}
                  />
                  {checking ? "Checking…" : "Check again"}
                </Button>
              </div>
            }
          />
          {attribution?.status === "standaloneNode" ||
          attribution?.status === "appBundle" ? (
            <StatusRow
              tone={attribution.status === "appBundle" ? "success" : "warning"}
              title="Background service identity"
              status={
                attribution.status === "appBundle"
                  ? "Signed app"
                  : attribution.plistUpdatedPendingRestart
                    ? "Restart required"
                    : "Needs switch"
              }
              detail={
                attribution.status === "appBundle"
                  ? "Running under Omnyo.app so agents inherit Full Disk Access."
                  : attribution.plistUpdatedPendingRestart
                    ? "LaunchAgent plist is updated; restart the coordinator when chats are idle to apply."
                    : "Background LaunchAgent runs standalone node directly, so macOS ignores Omnyo's grant for agent commands."
              }
              actions={
                attribution.status === "standaloneNode" &&
                migrationCommand !== null ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      void copyToClipboardWithToast(migrationCommand, {
                        successMessage: "Switch command copied",
                        errorMessage: "Couldn't copy switch command",
                      })
                    }
                  >
                    <Icon name="Copy" aria-hidden className="size-3" />
                    Copy command
                  </Button>
                ) : undefined
              }
            />
          ) : null}
        </StatusList>

        {attribution?.status === "standaloneNode" ? (
          <Notice tone="warning" heading="LaunchAgent switch recommended">
            {migrationCommand !== null ? (
              <>
                Run{" "}
                <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[11px]">
                  {migrationCommand}
                </code>{" "}
                in Terminal without sudo when you finish setup.
              </>
            ) : (
              "Restart the Omnyo LaunchAgent under Omnyo.app so background agents inherit Full Disk Access."
            )}
          </Notice>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}
