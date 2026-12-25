import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import {
  attributionPresentation,
  isLaunchAgentRepairBusy,
  launchAgentRepairLabel,
  launchAgentRepairMode,
  usesWorkerBundle,
} from "@/components/permissions/macos-permissions-presentation";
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
  permissions: HostMacosPermissionsResponse | null;
  checking?: boolean;
  onRecheck?: () => void;
  hostsApi?: MacosPermissionsActionClient;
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
            : usesWorkerBundle(attribution)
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

export function MacosPermissionsSection({
  hostId = null,
  hostName,
  isThisMachine,
  permissions,
  checking = false,
  onRecheck,
  hostsApi,
}: MacosPermissionsSectionProps) {
  const {
    actionError,
    canDismissCaughtIssue,
    canOpenSettingsForPermission,
    canRepairLaunchAgent,
    finishWorkerSetup,
    dismissCaughtIssue,
    isIssueDismissed,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    repairConfirmed,
    replacedApp,
  } = useMacosPermissionsActions({
    hostId,
    settingsTarget: "machine",
    fullDiskAccessStatus: permissions?.fullDiskAccess.status ?? null,
    screenRecordingStatus: permissions?.screenRecording?.status ?? null,
    attribution: permissions?.launchAgentAttribution ?? null,
    pendingWhenIdle: permissions?.launchAgentRepair.pendingWhenIdle ?? false,
    onRecheck,
    hostsApi,
  });

  const isRepairBusy = isLaunchAgentRepairBusy(repairPhase);

  if (!permissions) {
    return (
      <SettingsSection title="macOS permissions">
        <p
          role={isRepairBusy ? "status" : "alert"}
          className="text-sm text-muted-foreground"
        >
          {isRepairBusy
            ? `Waiting for ${hostName} to reconnect…`
            : (actionError ??
              (onRecheck
                ? `Couldn’t check permissions on ${hostName}.`
                : `Reconnect ${hostName} to check its permissions.`))}
        </p>
        {!isRepairBusy && onRecheck ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checking}
            onClick={onRecheck}
          >
            Try again
          </Button>
        ) : null}
      </SettingsSection>
    );
  }

  const fdaStatus = permissions.fullDiskAccess.status;
  const attribution = permissions.launchAgentAttribution;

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

  const caughtIssues = (permissions.caughtIssues ?? []).filter(
    (issue) => !isIssueDismissed(issue),
  );

  const attributionView = attributionPresentation(
    attribution,
    hostName,
    repairPhase,
    permissions.launchAgentRepair.activeThreadCount,
  );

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
              ? "Choose Worker only or Full Desktop in Mac setup. The service switches when this Mac is idle."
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
                  void repairLaunchAgent(launchAgentRepairMode(repairPhase))
                }
              >
                {isRepairBusy ? (
                  <Icon
                    name="Loading"
                    aria-hidden
                    className="size-3 animate-spin"
                  />
                ) : null}
                {launchAgentRepairLabel({
                  repairPhase,
                  plistUpdatedPendingRestart:
                    attribution.plistUpdatedPendingRestart,
                })}
              </Button>
            ) : undefined
          }
        />
      </StatusList>

      {repairConfirmed ? (
        <p role="status" className="text-sm text-muted-foreground">
          The background service is using the installed app.
        </p>
      ) : null}
      {actionError !== null ? (
        <p role="alert" className="text-xs text-destructive-text">
          {actionError}
        </p>
      ) : null}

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
                        onClick={() => void dismissCaughtIssue(issue)}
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
    </SettingsSection>
  );
}
