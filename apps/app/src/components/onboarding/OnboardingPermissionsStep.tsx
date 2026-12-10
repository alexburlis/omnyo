import { useEffect } from "react";
import type {
  HostMacosPermissionsResponse,
  HostMacosSpotlightResponse,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import {
  type MacosPermissionsActionClient,
  useMacosPermissionsActions,
} from "@/hooks/queries/macos-permissions-queries";
import type { MacosSpotlightActionClient } from "@/hooks/queries/macos-spotlight-queries";
import { MacosAppDragTile } from "@/components/permissions/MacosAppDragTile";
import { MacosSpotlightControl } from "@/components/settings/MacosSpotlightSection";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

export interface OnboardingPermissionsStepProps {
  chrome: OnboardingStepChrome;
  hostId?: string | null;
  permissions: HostMacosPermissionsResponse | null;
  checking: boolean;
  onRecheck: () => void;
  spotlight?: HostMacosSpotlightResponse | null;
  spotlightChecking?: boolean;
  onRecheckSpotlight?: () => void;
  onBack: () => void;
  onContinue: () => void;
  onSkip: () => void;
  hostsApi?: MacosPermissionsActionClient;
  spotlightApi?: MacosSpotlightActionClient;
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
  hostId = null,
  permissions,
  checking,
  onRecheck,
  spotlight,
  spotlightChecking = false,
  onRecheckSpotlight,
  onBack,
  onContinue,
  onSkip,
  hostsApi,
  spotlightApi,
}: OnboardingPermissionsStepProps) {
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
  const fdaStatus = permissions?.fullDiskAccess.status ?? "unknown";

  const {
    actionError,
    canDragMacosAppBundle,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    canRevealMacosAppBundle,
    dismissMacosPermissionHelper,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    revealMacosAppBundle,
    startMacosAppBundleDrag,
  } = useMacosPermissionsActions({
    hostId,
    isThisMachine: true,
    fullDiskAccessStatus: permissions?.fullDiskAccess.status ?? null,
    attributionStatus: attribution?.status ?? null,
    pendingWhenIdle: permissions?.launchAgentRepair.pendingWhenIdle ?? false,
    onRecheck,
    hostsApi,
  });

  useEffect(() => {
    if (fdaStatus === "granted") {
      dismissMacosPermissionHelper();
    }
  }, [dismissMacosPermissionHelper, fdaStatus]);

  const canOpenSettingsDirectly =
    fdaStatus === "denied" && canOpenSettingsForPermission("fullDiskAccess");

  const isRepairBusy =
    repairPhase === "submitting" || repairPhase === "restarting";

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
        canOpenSettingsDirectly
          ? () => openPrivacySettings("fullDiskAccess")
          : onContinue
      }
      secondaryLabel={
        permissions?.overall === "ready" ? undefined : "Skip for now"
      }
      onSecondary={permissions?.overall === "ready" ? undefined : onSkip}
      onBack={onBack}
      footerNote={
        attribution?.status === "standaloneNode"
          ? "Checks stay active in Settings → Machines."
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
                {canOpenSettingsForPermission("fullDiskAccess") &&
                !canOpenSettingsDirectly ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openPrivacySettings("fullDiskAccess")}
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
                  : repairPhase === "scheduled_when_idle"
                    ? "Queued for idle"
                    : repairPhase === "restarting"
                      ? "Restarting…"
                      : attribution.plistUpdatedPendingRestart
                        ? "Restart required"
                        : "Needs switch"
              }
              detail={
                attribution.status === "appBundle"
                  ? "Running under Omnyo.app so agents inherit Full Disk Access."
                  : repairPhase === "scheduled_when_idle"
                    ? "Background service restart is queued and will run automatically once active chats finish."
                    : attribution.plistUpdatedPendingRestart
                      ? "Background service configuration is updated; restart it to apply Omnyo.app permissions."
                      : attribution.appBundleInstalled
                        ? "The background service runs standalone Node directly, so macOS ignores Omnyo's grant for agent commands."
                        : "Install Omnyo in /Applications/Omnyo.app so background agents inherit Full Disk Access."
              }
              actions={
                attribution.status === "standaloneNode" &&
                attribution.canRepairInApp &&
                canRepairLaunchAgent ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isRepairBusy}
                    onClick={() =>
                      void repairLaunchAgent(
                        repairPhase === "scheduled_when_idle" ? "now" : "auto",
                      )
                    }
                  >
                    {isRepairBusy ? (
                      <Icon
                        name="Loading"
                        aria-hidden
                        className="size-3 animate-spin"
                      />
                    ) : null}
                    {isRepairBusy
                      ? "Restarting…"
                      : repairPhase === "scheduled_when_idle"
                        ? "Restart now"
                        : attribution.plistUpdatedPendingRestart
                          ? "Restart service"
                          : "Fix background service"}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
        </StatusList>

        {spotlight !== undefined &&
        (spotlight === null
          ? spotlightChecking
          : spotlight.platform === "darwin") ? (
          <MacosSpotlightControl
            hostId={hostId}
            spotlight={spotlight}
            checking={spotlightChecking}
            onRefresh={onRecheckSpotlight}
            hostsApi={spotlightApi}
          />
        ) : null}

        {fdaStatus !== "granted" && canDragMacosAppBundle ? (
          <MacosAppDragTile
            targetLabel="Full Disk Access"
            onStartDrag={startMacosAppBundleDrag}
            onRevealInFinder={
              canRevealMacosAppBundle ? revealMacosAppBundle : undefined
            }
          />
        ) : null}

        {attribution?.status === "standaloneNode" ? (
          <Notice
            tone="warning"
            heading="Background service switch recommended."
            actions={
              attribution.canRepairInApp && canRepairLaunchAgent ? (
                <Button
                  type="button"
                  size="xs"
                  variant="soft"
                  disabled={isRepairBusy}
                  onClick={() =>
                    void repairLaunchAgent(
                      repairPhase === "scheduled_when_idle" ? "now" : "auto",
                    )
                  }
                >
                  {isRepairBusy
                    ? "Restarting…"
                    : repairPhase === "scheduled_when_idle"
                      ? "Restart now"
                      : "Fix now"}
                </Button>
              ) : undefined
            }
          >
            {attribution.canRepairInApp
              ? "Switch the Omnyo background service under Omnyo.app right here — no Terminal commands required."
              : "Install Omnyo in /Applications/Omnyo.app, then switch the background service here."}
          </Notice>
        ) : null}

        {actionError !== null ? (
          <p role="alert" className="text-xs text-destructive-text">
            {actionError}
          </p>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}
