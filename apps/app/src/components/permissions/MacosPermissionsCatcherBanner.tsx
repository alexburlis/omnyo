import { useLayoutEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Host } from "@omnyo/domain";
import type {
  HostMacosPermissionsResponse,
  MacosPermissionCaughtIssue,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  macosPermissionDisplayLabel,
  type MacosPermissionsActionClient,
  useHostMacosPermissions,
  useMacosPermissionsActions,
} from "@/hooks/queries/macos-permissions-queries";
import { useIsSidebarFramed } from "@/components/ui/sidebar.js";
import { useHosts } from "@/hooks/queries/host-queries";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { getMacosPermissionsRoutePath } from "@/lib/route-paths";
import { useTeamMe } from "@/lib/team";

/**
 * Height of the visible permissions banner, published on the document root so
 * floating top-row controls (the root view's right-panel toggle) sit below the
 * banner instead of on top of it.
 */
const TOP_BANNER_HEIGHT_CSS_VAR = "--omnyo-top-banner-height";

function usePublishTopBannerHeight(element: HTMLElement | null) {
  useLayoutEffect(() => {
    if (element === null) return;

    const root = document.documentElement;

    const publish = () =>
      root.style.setProperty(
        TOP_BANNER_HEIGHT_CSS_VAR,
        `${element.getBoundingClientRect().height}px`,
      );

    publish();

    const observer = new ResizeObserver(publish);
    observer.observe(element);

    return () => {
      observer.disconnect();
      root.style.removeProperty(TOP_BANNER_HEIGHT_CSS_VAR);
    };
  }, [element]);
}

export interface ActiveMacosPermissionAlert {
  host: Host;
  permissions: HostMacosPermissionsResponse;
  issue: MacosPermissionCaughtIssue;
}

export function selectActiveMacosPermissionsAlert(
  host: Host | undefined,
  permissions: HostMacosPermissionsResponse | null | undefined,
  threadId: string,
): ActiveMacosPermissionAlert | null {
  if (
    !host ||
    host.type === "ephemeral" ||
    host.lifecycle.phase !== "active" ||
    host.status !== "connected" ||
    permissions?.platform !== "darwin"
  )
    return null;

  const issue = permissions.caughtIssues.find(
    (entry) => entry.threadId === threadId,
  );

  return issue ? { host, permissions, issue } : null;
}

export interface MacosPermissionsCatcherBannerViewProps {
  alert: ActiveMacosPermissionAlert;
  isThisMachine: boolean;
  padForTrafficLights?: boolean;
  checking?: boolean;
  onRecheck: () => void;
  hostsApi?: MacosPermissionsActionClient;
}

export function MacosPermissionsCatcherBannerView({
  alert,
  isThisMachine,
  padForTrafficLights = false,
  checking = false,
  onRecheck,
  hostsApi,
}: MacosPermissionsCatcherBannerViewProps) {
  const [bannerElement, setBannerElement] = useState<HTMLElement | null>(null);

  usePublishTopBannerHeight(bannerElement);
  const { host, permissions } = alert;
  const attribution = permissions.launchAgentAttribution;

  const {
    actionError,
    canRepairLaunchAgent,
    canOpenSettingsForPermission,
    dismissCaughtIssue,
    isIssueDismissed,
    missingApp,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
    replacedApp,
  } = useMacosPermissionsActions({
    hostId: host.id,
    settingsTarget: "machine",
    fullDiskAccessStatus: permissions.fullDiskAccess.status,
    screenRecordingStatus: permissions.screenRecording?.status ?? null,
    attribution,
    pendingWhenIdle: permissions.launchAgentRepair.pendingWhenIdle,
    onRecheck,
    hostsApi,
  });

  const issue = isIssueDismissed(alert.issue)
    ? permissions.caughtIssues.find(
        (candidate) =>
          alert.issue.threadId !== null &&
          candidate.threadId === alert.issue.threadId &&
          !isIssueDismissed(candidate),
      )
    : alert.issue;

  if (!issue) return null;

  const needsSetup =
    permissions.workerSetup &&
    (attribution.status === "standaloneNode" || replacedApp);

  const showOpenSettings =
    !needsSetup && canOpenSettingsForPermission(issue.permission);

  const isRepairBusy =
    repairPhase === "submitting" || repairPhase === "restarting";

  return (
    <aside
      ref={setBannerElement}
      aria-label="macOS permissions alert"
      data-testid="macos-permissions-catcher-banner"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-warning/30 bg-warning/10 px-3 py-2 text-xs leading-5",
        padForTrafficLights && "pl-20",
      )}
    >
      <div className="flex min-w-[min(100%,18rem)] flex-1 items-start gap-2">
        <Icon
          name="Alert02"
          aria-hidden
          className="mt-[3px] size-3.5 shrink-0 text-warning-text"
        />
        <div className="min-w-0 flex-1">
          <span className="font-medium text-foreground">
            {macosPermissionDisplayLabel(issue.permission)} blocked on{" "}
            {host.name}.
          </span>{" "}
          <span className="text-muted-foreground">
            {issue.detail}
            {issue.occurrenceCount > 1 ? ` (${issue.occurrenceCount}×)` : null}
            {needsSetup
              ? ` Review setup on ${host.name} to check the background service.`
              : missingApp
                ? ` Install Omnyo in Applications on ${host.name} to use its permissions.`
                : null}
            {repairPhase === "scheduled_when_idle"
              ? " The background service will restart when chats finish."
              : replacedApp
                ? " The background service is using an older copy of Omnyo."
                : null}
          </span>
        </div>
      </div>

      <div className="ml-auto flex max-w-full flex-wrap items-center gap-1.5">
        {showOpenSettings ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={() => openPrivacySettings(issue.permission)}
          >
            {isThisMachine
              ? "Open System Settings"
              : `Open settings on ${host.name}`}
          </Button>
        ) : (
          <Button asChild size="xs" variant="outline">
            <Link to={getMacosPermissionsRoutePath(host.id)}>
              Review permissions
            </Link>
          </Button>
        )}

        {!permissions.workerSetup && canRepairLaunchAgent ? (
          <Button
            type="button"
            size="xs"
            variant={showOpenSettings ? "outline" : "default"}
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
            {repairPhase === "submitting" || repairPhase === "restarting"
              ? "Restarting…"
              : repairPhase === "scheduled_when_idle"
                ? "Restart now"
                : attribution.plistUpdatedPendingRestart
                  ? "Restart background service"
                  : "Fix background service"}
          </Button>
        ) : null}

        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={checking}
          onClick={onRecheck}
        >
          {checking ? "Checking…" : "Check again"}
        </Button>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => void dismissCaughtIssue(issue)}
        >
          Dismiss
        </Button>
      </div>

      {actionError !== null ? (
        <p role="alert" className="basis-full text-destructive-text">
          {actionError}
        </p>
      ) : null}
    </aside>
  );
}

export function MacosPermissionsCatcherBanner({
  threadId,
  environmentId,
  padForTrafficLights = false,
}: {
  threadId: string;
  environmentId: string;
  padForTrafficLights?: boolean;
}) {
  const isFramed = useIsSidebarFramed();
  const { data: teamMe, isLoading } = useTeamMe();
  const isOwner = teamMe?.role === "owner" || (!teamMe && !isLoading);

  const { data: environment } = useEnvironment(environmentId, {
    enabled: isOwner,
  });

  const { data: hosts } = useHosts({ enabled: isOwner });
  const host = hosts?.find((candidate) => candidate.id === environment?.hostId);

  const query = useHostMacosPermissions(host?.id ?? null, {
    enabled:
      isOwner && host?.status === "connected" && host.type !== "ephemeral",
  });

  const { localDaemonHostId } = useHostDaemon();
  const alert = selectActiveMacosPermissionsAlert(host, query.data, threadId);

  if (!isOwner || !alert) return null;

  return (
    <MacosPermissionsCatcherBannerView
      key={alert.host.id}
      alert={alert}
      isThisMachine={alert.host.id === localDaemonHostId}
      padForTrafficLights={padForTrafficLights && !isFramed}
      checking={query.isFetching}
      onRecheck={() => void query.refetch()}
    />
  );
}
