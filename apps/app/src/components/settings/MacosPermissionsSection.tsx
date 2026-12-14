import { useEffect } from "react";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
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
  workerSetupProgress,
} from "@/hooks/queries/macos-permissions-queries";

export interface MacosPermissionsSectionProps {
  hostId?: string | null;
  hostName: string;
  isThisMachine: boolean;
  permissions: HostMacosPermissionsResponse;
  checking?: boolean;
  onRecheck?: () => void;
  hostsApi?: MacosPermissionsActionClient;
}

function usesWorker(
  attribution: HostMacosPermissionsResponse["launchAgentAttribution"],
) {
  return (
    attribution.appBundlePath ===
    "/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo"
  );
}

function fullDiskAccessPresentation(
  status: HostMacosPermissionsResponse["fullDiskAccess"]["status"],
  attribution: HostMacosPermissionsResponse["launchAgentAttribution"],
): { tone: StatusTone; statusLabel: string; detail: string } {
  switch (status) {
    case "granted":
      return {
        tone: "success",
        statusLabel: "Granted",
        detail:
          attribution.status === "standaloneNode"
            ? "Granted to this process, though child agent processes still need the LaunchAgent switch."
            : "Omnyo can access protected macOS folders without extra prompts.",
      };
    case "denied":
      return {
        tone: "warning",
        statusLabel: "Unavailable",
        detail:
          attribution.status === "standaloneNode"
            ? "The background service runs separately from Omnyo. It cannot use the app’s permissions."
            : usesWorker(attribution)
              ? "In Privacy & Security → Full Disk Access, turn on Omnyo Worker. If it’s missing, click + and choose /Applications/OmnyoWorker.app."
              : "For protected folders, turn on Omnyo under Privacy & Security → Full Disk Access. If it’s missing, use + to add Omnyo.app.",
      };
    case "unknown":
    case "notApplicable":
      return {
        tone: "pending",
        statusLabel: "Unverified",
        detail: "Omnyo could not verify access to protected folders.",
      };
  }
}

function attributionPresentation(
  attribution: HostMacosPermissionsResponse["launchAgentAttribution"],
  hostName: string,
  repairPhase: "idle" | "submitting" | "restarting" | "scheduled_when_idle",
  activeThreadCount: number,
): { tone: StatusTone; statusLabel: string; detail: string } {
  const app = usesWorker(attribution) ? "Omnyo Worker" : "Omnyo.app";

  switch (attribution.status) {
    case "appBundle":
    case "standaloneNode":
      if (
        attribution.status === "appBundle" &&
        !attribution.plistUpdatedPendingRestart
      ) {
        return {
          tone: "success",
          statusLabel: "Signed app",
          detail: `The background service runs through ${app}. Each Mac has its own permissions.`,
        };
      }

      if (!attribution.appBundleInstalled) {
        return {
          tone: "warning",
          statusLabel: "App missing",
          detail: `Install Omnyo in Applications on ${hostName}, then check again to switch the service.`,
        };
      }

      if (repairPhase === "scheduled_when_idle") {
        return {
          tone: "pending",
          statusLabel: "Queued for idle",
          detail:
            activeThreadCount > 0
              ? `Restart is queued and will run automatically once ${activeThreadCount} active chat${activeThreadCount === 1 ? "" : "s"} finish.`
              : `Waiting to reload the ${hostName} background service under ${app}.`,
        };
      }

      if (repairPhase === "restarting" || repairPhase === "submitting") {
        return {
          tone: "pending",
          statusLabel: "Restarting…",
          detail: `Reloading the background service under ${app} and waiting for reconnection.`,
        };
      }

      return {
        tone: "warning",
        statusLabel: attribution.plistUpdatedPendingRestart
          ? "Restart required"
          : "Needs switch",
        detail: attribution.plistUpdatedPendingRestart
          ? `Restart the service on ${hostName} to use the installed ${app}.`
          : `Run the background service through ${app} on ${hostName} to use its permissions.`,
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

  const settingsLabel = isThisMachine
    ? "Open System Settings"
    : `Open settings on ${hostName}`;

  const guide = permissions.workerSetup
    ? workerSetupProgress(permissions.workerSetup, hostName)
    : null;

  const fda =
    guide && fdaStatus === "denied"
      ? {
          tone: "neutral" as const,
          statusLabel: "Optional",
          detail:
            "Full Disk Access lets agents read and change protected folders. Ordinary projects can work without it.",
        }
      : fullDiskAccessPresentation(fdaStatus, attribution);

  const {
    actionError,
    canDismissCaughtIssue,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    finishWorkerSetup,
    dismissCaughtIssue,
    dismissing,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    replacedApp,
  } = useMacosPermissionsActions({
    hostId,
    settingsTarget: "machine",
    fullDiskAccessStatus: fdaStatus,
    screenRecordingStatus: permissions.screenRecording?.status ?? null,
    attribution,
    pendingWhenIdle: permissions.launchAgentRepair.pendingWhenIdle,
    onRecheck,
    hostsApi,
  });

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
      description={`These settings apply to ${hostName}. Chats can run without Full Disk Access unless they need protected files.`}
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
        {guide && (
          <StatusRow
            title="Mac setup"
            tone={
              guide.busy
                ? "pending"
                : permissions.workerSetup === "repairNeeded"
                  ? "warning"
                  : "neutral"
            }
            status={guide.label}
            detail={guide.detail}
            actions={
              <Button
                type="button"
                size="xs"
                variant={
                  permissions.workerSetup === "complete" ? "outline" : "default"
                }
                disabled={guide.busy}
                onClick={() => void finishWorkerSetup()}
              >
                {guide.busy
                  ? "In progress…"
                  : permissions.workerSetup === "complete"
                    ? "Review setup"
                    : "Finish setup"}
              </Button>
            }
          />
        )}
        <StatusRow
          tone={fda.tone}
          title="Full Disk Access"
          status={fda.statusLabel}
          detail={
            replacedApp
              ? "The service is using an older copy of Omnyo. Restart it before changing permissions."
              : fda.detail
          }
          actions={
            !(guide && attribution.status === "standaloneNode") &&
            canOpenSettingsForPermission("fullDiskAccess") ? (
              <Button
                type="button"
                size="xs"
                variant={fdaStatus === "denied" ? "default" : "outline"}
                onClick={() => openPrivacySettings("fullDiskAccess")}
              >
                {settingsLabel}
              </Button>
            ) : undefined
          }
        />
        <StatusRow
          tone={attributionView.tone}
          title="Background service identity"
          status={attributionView.statusLabel}
          detail={
            guide && (attribution.status === "standaloneNode" || replacedApp)
              ? usesWorker(attribution)
                ? "Choose Finish setup to switch this service to Omnyo Worker when the Mac is idle."
                : "Use Mac setup to switch this service to the signed Omnyo app when the Mac is idle."
              : attributionView.detail
          }
          actions={
            !guide && canRepairLaunchAgent ? (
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
                        {settingsLabel}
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

      {actionError !== null ? (
        <p role="alert" className="text-xs text-destructive-text">
          {actionError}
        </p>
      ) : null}
    </SettingsSection>
  );
}
