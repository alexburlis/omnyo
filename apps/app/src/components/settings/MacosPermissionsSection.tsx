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
import { SettingsSection } from "@/components/ui/settings-section";
import {
  macosPermissionDisplayLabel,
  type MacosPermissionsActionClient,
  useMacosPermissionsActions,
} from "@/hooks/queries/macos-permissions-queries";
import { MacosAppDragTile } from "@/components/permissions/MacosAppDragTile";

export interface MacosPermissionsSectionProps {
  hostId?: string | null;
  hostName: string;
  isThisMachine: boolean;
  permissions: HostMacosPermissionsResponse;
  checking?: boolean;
  onRecheck?: () => void;
  hostsApi?: MacosPermissionsActionClient;
}

function fullDiskAccessPresentation(
  status: HostMacosPermissionsResponse["fullDiskAccess"]["status"],
  attributionStatus: HostMacosPermissionsResponse["launchAgentAttribution"]["status"],
): { tone: StatusTone; statusLabel: string; detail: string } {
  switch (status) {
    case "granted":
      return {
        tone: "success",
        statusLabel: "Granted",
        detail:
          attributionStatus === "standaloneNode"
            ? "Granted to this process, though child agent processes still need the LaunchAgent switch."
            : "Omnyo can access protected macOS folders without extra prompts.",
      };
    case "denied":
      return {
        tone: "warning",
        statusLabel: "Required",
        detail:
          "Turn on Full Disk Access for Omnyo in System Settings → Privacy & Security so agents can read protected folders.",
      };
    case "unknown":
    case "notApplicable":
      return {
        tone: "pending",
        statusLabel: "Unverified",
        detail:
          "No protected macOS folder existed locally to verify Full Disk Access automatically.",
      };
  }
}

function attributionPresentation(
  attribution: HostMacosPermissionsResponse["launchAgentAttribution"],
  hostName: string,
  repairPhase: "idle" | "submitting" | "restarting" | "scheduled_when_idle",
  activeThreadCount: number,
): { tone: StatusTone; statusLabel: string; detail: string } {
  switch (attribution.status) {
    case "appBundle":
      return {
        tone: "success",
        statusLabel: "Signed app",
        detail:
          "Background service launches under Omnyo.app so macOS privacy permissions inherit properly.",
      };
    case "standaloneNode":
      if (repairPhase === "scheduled_when_idle") {
        return {
          tone: "pending",
          statusLabel: "Queued for idle",
          detail:
            activeThreadCount > 0
              ? `Restart is queued and will run automatically once ${activeThreadCount} active chat${activeThreadCount === 1 ? "" : "s"} finish.`
              : `Waiting to reload the ${hostName} background service under Omnyo.app.`,
        };
      }

      if (repairPhase === "restarting" || repairPhase === "submitting") {
        return {
          tone: "pending",
          statusLabel: "Restarting…",
          detail:
            "Reloading the background service under Omnyo.app and waiting for reconnection.",
        };
      }

      return {
        tone: "warning",
        statusLabel: attribution.plistUpdatedPendingRestart
          ? "Restart required"
          : "Needs switch",
        detail: attribution.plistUpdatedPendingRestart
          ? `The background service configuration for ${hostName} is updated; restart it to apply Omnyo.app permissions.`
          : attribution.appBundleInstalled
            ? "The background service runs standalone Node directly, so macOS ignores Omnyo's Full Disk Access for spawned commands."
            : "Install Omnyo in /Applications/Omnyo.app so the background service can inherit macOS permissions.",
      };
    case "directProcess":
    case "notApplicable":
      return {
        tone: "neutral",
        statusLabel: "Direct process",
        detail:
          "Running without a background service configuration; child commands inherit permissions from the launching app.",
      };
  }
}

export function MacosPermissionsSection({
  hostId = null,
  hostName,
  isThisMachine,
  permissions,
  checking = false,
  onRecheck,
  hostsApi,
}: MacosPermissionsSectionProps) {
  const fdaStatus = permissions.fullDiskAccess.status;
  const attribution = permissions.launchAgentAttribution;
  const caughtIssues = permissions.caughtIssues ?? [];
  const fda = fullDiskAccessPresentation(fdaStatus, attribution.status);

  const {
    actionError,
    canDismissCaughtIssue,
    canDragMacosAppBundle,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    canRevealMacosAppBundle,
    dismissCaughtIssue,
    dismissMacosPermissionHelper,
    dismissing,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    revealMacosAppBundle,
    startMacosAppBundleDrag,
  } = useMacosPermissionsActions({
    hostId,
    isThisMachine,
    fullDiskAccessStatus: fdaStatus,
    screenRecordingStatus: permissions.screenRecording?.status ?? null,
    attributionStatus: attribution.status,
    pendingWhenIdle: permissions.launchAgentRepair.pendingWhenIdle,
    onRecheck,
    hostsApi,
  });

  useEffect(() => {
    if (isThisMachine && permissions.overall === "ready") {
      dismissMacosPermissionHelper();
    }
  }, [dismissMacosPermissionHelper, isThisMachine, permissions.overall]);

  useEffect(() => {
    if (!isThisMachine || !onRecheck) {
      return;
    }

    const handleFocus = () => {
      onRecheck();
    };

    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [isThisMachine, onRecheck]);

  const attributionView = attributionPresentation(
    attribution,
    hostName,
    repairPhase,
    permissions.launchAgentRepair.activeThreadCount,
  );

  const isRepairBusy =
    repairPhase === "submitting" || repairPhase === "restarting";

  return (
    <SettingsSection
      title="macOS permissions"
      description="Ongoing Full Disk Access, runtime permission catcher, and LaunchAgent identity check for protected macOS folders."
      bodyClassName="space-y-3 border-0 bg-transparent p-0"
      action={
        onRecheck ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={onRecheck}
          >
            <Icon
              name={checking ? "Loading" : "ArrowReloadHorizontal"}
              aria-hidden
              className={checking ? "size-3.5 animate-spin" : "size-3.5"}
            />
            {checking ? "Checking…" : "Check again"}
          </Button>
        ) : undefined
      }
    >
      <StatusList label={`macOS permissions for ${hostName}`}>
        <StatusRow
          tone={fda.tone}
          title="Full Disk Access"
          status={fda.statusLabel}
          detail={fda.detail}
          actions={
            canOpenSettingsForPermission("fullDiskAccess") ? (
              <Button
                type="button"
                size="xs"
                variant={fdaStatus === "denied" ? "default" : "outline"}
                onClick={() => openPrivacySettings("fullDiskAccess")}
              >
                Open System Settings
              </Button>
            ) : undefined
          }
        />
        <StatusRow
          tone={attributionView.tone}
          title="Background service identity"
          status={attributionView.statusLabel}
          detail={attributionView.detail}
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
                      ? "Restart background service"
                      : "Fix background service"}
              </Button>
            ) : undefined
          }
        />
      </StatusList>

      {caughtIssues.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            Recent blocked permissions
          </p>
          <StatusList label={`Recent blocked permissions on ${hostName}`}>
            {caughtIssues.map((issue) => (
              <StatusRow
                key={issue.permission}
                tone="warning"
                title={macosPermissionDisplayLabel(issue.permission)}
                status={
                  issue.occurrenceCount > 1
                    ? `${issue.occurrenceCount}×`
                    : "Blocked"
                }
                detail={issue.detail}
                actions={
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canOpenSettingsForPermission(issue.permission) ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => openPrivacySettings(issue.permission)}
                      >
                        Open System Settings
                      </Button>
                    ) : null}
                    {canDismissCaughtIssue ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={dismissing}
                        onClick={() =>
                          void dismissCaughtIssue(issue.permission)
                        }
                      >
                        Dismiss
                      </Button>
                    ) : null}
                  </div>
                }
              />
            ))}
          </StatusList>
        </div>
      ) : null}

      {isThisMachine &&
      canDragMacosAppBundle &&
      (fdaStatus === "denied" || caughtIssues.length > 0) ? (
        <MacosAppDragTile
          targetLabel={
            caughtIssues[0] !== undefined
              ? macosPermissionDisplayLabel(caughtIssues[0].permission)
              : "Full Disk Access"
          }
          onStartDrag={startMacosAppBundleDrag}
          onRevealInFinder={
            canRevealMacosAppBundle ? revealMacosAppBundle : undefined
          }
        />
      ) : null}

      {attribution.status === "standaloneNode" ? (
        <Notice
          tone="warning"
          heading={
            repairPhase === "scheduled_when_idle"
              ? "Server restart queued."
              : attribution.plistUpdatedPendingRestart
                ? "Server restart needed."
                : "Background service switch needed."
          }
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
                    : attribution.plistUpdatedPendingRestart
                      ? "Restart now"
                      : "Fix background service"}
              </Button>
            ) : undefined
          }
        >
          {attribution.canRepairInApp
            ? repairPhase === "scheduled_when_idle"
              ? "Will automatically restart under Omnyo.app as soon as active chats go idle, or click Restart now."
              : "Switch this macOS LaunchAgent under Omnyo.app directly from Omnyo so agents inherit Full Disk Access."
            : "Install Omnyo in /Applications/Omnyo.app, then click Fix background service here."}
        </Notice>
      ) : null}

      {actionError !== null ? (
        <p role="alert" className="text-xs text-destructive-text">
          {actionError}
        </p>
      ) : null}
    </SettingsSection>
  );
}
