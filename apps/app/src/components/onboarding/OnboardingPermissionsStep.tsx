import { useEffect, useRef } from "react";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  type MacosPermissionsActionClient,
  useMacosPermissionsActions,
} from "@/hooks/queries/macos-permissions-queries";
import {
  isLaunchAgentRepairBusy,
  launchAgentRepairMode,
} from "@/components/permissions/macos-permissions-presentation";
import { MacosAppDragTile } from "@/components/permissions/MacosAppDragTile";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";
import { SuccessCheck } from "./SuccessCheck";

export interface OnboardingPermissionsStepProps {
  chrome: OnboardingStepChrome;
  hostId?: string | null;
  permissions: HostMacosPermissionsResponse | null;
  checking: boolean;
  onRecheck: () => void;
  onBack?: () => void;
  onContinue: () => void;
  onSkip: () => void;
  hostsApi?: MacosPermissionsActionClient;
}

export function OnboardingPermissionsStep({
  chrome,
  hostId = null,
  permissions,
  checking,
  onRecheck,
  onBack,
  onContinue,
  onSkip,
  hostsApi,
}: OnboardingPermissionsStepProps) {
  const dragTileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleFocus = () => {
      onRecheck();
    };

    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [onRecheck]);

  const attribution = permissions?.launchAgentAttribution;
  const fdaStatus = permissions?.fullDiskAccess.status ?? "unknown";
  const granted = fdaStatus === "granted";

  const {
    actionError,
    canDragMacosAppBundle,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    canRevealMacosAppBundle,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    serviceCurrent,
    revealMacosAppBundle,
    startMacosAppBundleDrag,
  } = useMacosPermissionsActions({
    hostId,
    settingsTarget: "localSetup",
    fullDiskAccessStatus: permissions?.fullDiskAccess.status ?? null,
    attribution: attribution ?? null,
    pendingWhenIdle: permissions?.launchAgentRepair?.pendingWhenIdle ?? false,
    onRecheck,
    hostsApi,
  });

  const handleOpenSettings = () => {
    const rect = dragTileRef.current?.getBoundingClientRect();

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

    const originRect = rect
      ? {
          x: Math.round(window.screenX + rect.left),
          y: Math.round(window.screenY + rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      : undefined;

    openPrivacySettings("fullDiskAccess", { originRect, reduceMotion });
  };

  const isRepairBusy = isLaunchAgentRepairBusy(repairPhase);

  const showUnhealthyIdentity =
    !serviceCurrent &&
    (attribution?.status === "standaloneNode" ||
      (attribution?.status === "appBundle" &&
        attribution.plistUpdatedPendingRestart));

  return (
    <OnboardingLayout
      step="permissions"
      {...chrome}
      title="Allow Full Disk Access"
      description="Lets Omnyo read project folders and agent files without macOS prompts."
      actionComplete={granted}
      actionCompleteLabel="Full Disk Access granted"
      primaryLabel={granted ? "Continue" : "Skip"}
      primaryVariant={granted ? "default" : "outline"}
      onPrimary={granted ? onContinue : onSkip}
      onBack={onBack}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed text-foreground"
              >
                <Icon name="ShieldCheck" aria-hidden className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  Full Disk Access
                </p>
                <p className="text-xs text-muted-foreground">
                  {granted
                    ? "Enabled for Omnyo. Ready to continue."
                    : "Open System Settings, drag Omnyo in, and toggle it on."}
                </p>
              </div>
            </div>
            {granted ? (
              <SuccessCheck label="Granted" />
            ) : (
              <div className="flex shrink-0 items-center gap-1.5">
                {canOpenSettingsForPermission("fullDiskAccess") ? (
                  <Button type="button" size="sm" onClick={handleOpenSettings}>
                    Open System Settings
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={checking}
                  onClick={onRecheck}
                >
                  {checking ? "Checking…" : "Check"}
                </Button>
              </div>
            )}
          </div>

          {!granted && canDragMacosAppBundle ? (
            <div ref={dragTileRef}>
              <MacosAppDragTile
                targetLabel="Full Disk Access"
                onStartDrag={startMacosAppBundleDrag}
                onRevealInFinder={
                  canRevealMacosAppBundle ? revealMacosAppBundle : undefined
                }
              />
            </div>
          ) : null}
        </div>

        {showUnhealthyIdentity ? (
          <Notice
            tone="warning"
            heading="Background service needs a quick switch."
            actions={
              canRepairLaunchAgent ? (
                <Button
                  type="button"
                  size="xs"
                  variant="soft"
                  disabled={isRepairBusy}
                  onClick={() =>
                    void repairLaunchAgent(launchAgentRepairMode(repairPhase))
                  }
                >
                  {isRepairBusy
                    ? "Restarting…"
                    : repairPhase === "scheduled_when_idle"
                      ? "Restart now"
                      : "Fix service"}
                </Button>
              ) : undefined
            }
          >
            {attribution?.status === "appBundle"
              ? "Restart the background service to finish switching to Omnyo.app."
              : "Switch the background service to run through Omnyo.app so it shares Full Disk Access."}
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
