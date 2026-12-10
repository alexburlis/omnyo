import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { Link, useLocation } from "react-router-dom";
import type { Host } from "@omnyo/domain";
import type {
  HostMacosPermissionsResponse,
  MacosPermissionCaughtIssue,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  isThisMacosMachineHost,
  macosPermissionDisplayLabel,
  type MacosPermissionsActionClient,
  useHostsMacosPermissions,
  useMacosPermissionsActions,
} from "@/hooks/queries/macos-permissions-queries";
import { useIsSidebarFramed } from "@/components/ui/sidebar.js";
import { useHosts } from "@/hooks/queries/host-queries";
import { hostMacosPermissionsQueryKey } from "@/hooks/queries/query-keys";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { createJsonLocalStorage } from "@/lib/browser-storage";
import { getDesktopBrowserApi } from "@/lib/omnyo-desktop";
import { getSettingsMachineRoutePath } from "@/lib/route-paths";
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

const dismissedStaticBannerKeysAtom = atomWithStorage<string[]>(
  "omnyo.macosPermissions.bannerDismissed",
  [],
  createJsonLocalStorage<string[]>(
    (value): value is string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string"),
  ),
  { getOnInit: true },
);

export type ActiveMacosPermissionAlert =
  | {
      kind: "caught";
      host: Host;
      permissions: HostMacosPermissionsResponse;
      issue: MacosPermissionCaughtIssue;
    }
  | {
      kind: "static";
      host: Host;
      permissions: HostMacosPermissionsResponse;
      staticKey: string;
    };

export function staticMacosPermissionBannerKey(
  hostId: string,
  permissions: HostMacosPermissionsResponse,
): string {
  return JSON.stringify([
    hostId,
    permissions.fullDiskAccess.status,
    permissions.launchAgentAttribution.status,
    permissions.launchAgentAttribution.plistUpdatedPendingRestart,
    permissions.launchAgentRepair.pendingWhenIdle,
  ]);
}

export function selectActiveMacosPermissionsAlert({
  hosts,
  permissionsByHost,
  dismissedStaticKeys,
  currentPathname,
}: {
  hosts: readonly Host[];
  permissionsByHost: ReadonlyMap<string, HostMacosPermissionsResponse>;
  dismissedStaticKeys: readonly string[];
  currentPathname?: string;
}): ActiveMacosPermissionAlert | null {
  for (const host of hosts) {
    if (
      host.type === "ephemeral" ||
      host.lifecycle.phase !== "active" ||
      host.status !== "connected"
    ) {
      continue;
    }

    if (currentPathname === getSettingsMachineRoutePath(host.id)) {
      continue;
    }

    const permissions = permissionsByHost.get(host.id);

    if (permissions === undefined || permissions.platform !== "darwin") {
      continue;
    }

    const topCaught = permissions.caughtIssues[0];

    if (topCaught !== undefined) {
      return {
        kind: "caught",
        host,
        permissions,
        issue: topCaught,
      };
    }
  }

  for (const host of hosts) {
    if (
      host.type === "ephemeral" ||
      host.lifecycle.phase !== "active" ||
      host.status !== "connected"
    ) {
      continue;
    }

    if (currentPathname === getSettingsMachineRoutePath(host.id)) {
      continue;
    }

    const permissions = permissionsByHost.get(host.id);

    if (
      permissions === undefined ||
      permissions.platform !== "darwin" ||
      permissions.overall !== "needsAttention"
    ) {
      continue;
    }

    const staticKey = staticMacosPermissionBannerKey(host.id, permissions);

    if (!dismissedStaticKeys.includes(staticKey)) {
      return {
        kind: "static",
        host,
        permissions,
        staticKey,
      };
    }
  }

  return null;
}

export interface MacosPermissionsCatcherBannerViewProps {
  alert: ActiveMacosPermissionAlert;
  isThisMachine: boolean;
  padForTrafficLights?: boolean;
  checking?: boolean;
  onRecheck: () => void;
  onDismissStatic: (staticKey: string) => void;
  hostsApi?: MacosPermissionsActionClient;
}

function describeStaticAlert(
  hostName: string,
  permissions: HostMacosPermissionsResponse,
  repairPhase: "idle" | "submitting" | "restarting" | "scheduled_when_idle",
): { heading: string; message: string } {
  const fdaDenied = permissions.fullDiskAccess.status === "denied";
  const attribution = permissions.launchAgentAttribution;
  const activeCount = permissions.launchAgentRepair.activeThreadCount;

  if (attribution.status === "standaloneNode" && fdaDenied) {
    if (repairPhase === "scheduled_when_idle") {
      return {
        heading: `macOS permissions blocked on ${hostName}`,
        message:
          activeCount > 0
            ? `Allow Full Disk Access in System Settings. Background service switch is queued for idle (${activeCount} active chat${activeCount === 1 ? "" : "s"}).`
            : "Allow Full Disk Access in System Settings. Background service switch is queued for idle.",
      };
    }

    if (repairPhase === "restarting") {
      return {
        heading: `macOS permissions blocked on ${hostName}`,
        message:
          "Allow Full Disk Access in System Settings. Reloading background service under Omnyo.app…",
      };
    }

    return {
      heading: `macOS permissions blocked on ${hostName}`,
      message:
        "Allow Full Disk Access in System Settings and switch the background service to Omnyo.app.",
    };
  }

  if (attribution.status === "standaloneNode") {
    if (repairPhase === "scheduled_when_idle") {
      return {
        heading: `Background service restart queued on ${hostName}`,
        message:
          activeCount > 0
            ? `Restart will run automatically once ${activeCount} active chat${activeCount === 1 ? "" : "s"} finish.`
            : "Waiting to restart the background service under Omnyo.app.",
      };
    }

    if (repairPhase === "restarting") {
      return {
        heading: `Switching background service on ${hostName}`,
        message:
          "Reloading background service under Omnyo.app so agents inherit macOS permissions.",
      };
    }

    return {
      heading: attribution.plistUpdatedPendingRestart
        ? `Server restart needed on ${hostName}`
        : `Background service needs Omnyo.app on ${hostName}`,
      message: attribution.plistUpdatedPendingRestart
        ? "Reload the updated background service so spawned commands inherit Full Disk Access."
        : "The background service runs standalone Node directly, so macOS ignores Omnyo's grant for agent commands.",
    };
  }

  return {
    heading: `Full Disk Access required on ${hostName}`,
    message:
      "Turn on Full Disk Access for Omnyo in System Settings → Privacy & Security so agents can read protected folders.",
  };
}

export function MacosPermissionsCatcherBannerView({
  alert,
  isThisMachine,
  padForTrafficLights = false,
  checking = false,
  onRecheck,
  onDismissStatic,
  hostsApi,
}: MacosPermissionsCatcherBannerViewProps) {
  const [bannerElement, setBannerElement] = useState<HTMLElement | null>(null);

  usePublishTopBannerHeight(bannerElement);
  const { host, permissions } = alert;
  const attribution = permissions.launchAgentAttribution;
  const fdaDenied = permissions.fullDiskAccess.status === "denied";

  const {
    actionError,
    canOpenSettingsForPermission,
    dismissCaughtIssue,
    dismissing,
    openPrivacySettings,
    repairLaunchAgent,
    repairPhase,
  } = useMacosPermissionsActions({
    hostId: host.id,
    isThisMachine,
    fullDiskAccessStatus: permissions.fullDiskAccess.status,
    screenRecordingStatus: permissions.screenRecording?.status ?? null,
    attributionStatus: attribution.status,
    pendingWhenIdle: permissions.launchAgentRepair.pendingWhenIdle,
    onRecheck,
    hostsApi,
  });

  const targetPermission =
    alert.kind === "caught" ? alert.issue.permission : "fullDiskAccess";

  const showOpenSettings =
    (alert.kind === "caught" || fdaDenied) &&
    canOpenSettingsForPermission(targetPermission);

  const showRepairButton =
    attribution.status === "standaloneNode" && attribution.canRepairInApp;

  const isRepairBusy =
    repairPhase === "submitting" || repairPhase === "restarting";

  const copy =
    alert.kind === "caught"
      ? {
          heading: `${macosPermissionDisplayLabel(alert.issue.permission)} blocked on ${host.name}`,
          message: `${alert.issue.detail}${alert.issue.occurrenceCount > 1 ? ` (${alert.issue.occurrenceCount}×)` : ""}${
            attribution.status === "standaloneNode"
              ? " Switch the background service too so agents inherit permissions."
              : ""
          }`,
        }
      : describeStaticAlert(host.name, permissions, repairPhase);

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
          <span className="font-medium text-foreground">{copy.heading}.</span>{" "}
          <span className="text-muted-foreground">{copy.message}</span>
        </div>
      </div>

      <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
        {showOpenSettings ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            onClick={() => openPrivacySettings(targetPermission)}
          >
            Open System Settings
          </Button>
        ) : (
          <Button asChild size="xs" variant="outline">
            <Link to={getSettingsMachineRoutePath(host.id)}>
              Review permissions
            </Link>
          </Button>
        )}

        {showRepairButton ? (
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
          disabled={dismissing}
          onClick={() => {
            if (alert.kind === "caught") {
              void dismissCaughtIssue(alert.issue.permission);
            } else {
              onDismissStatic(alert.staticKey);
            }
          }}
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
  padForTrafficLights = false,
}: {
  padForTrafficLights?: boolean;
}) {
  const isFramed = useIsSidebarFramed();
  const { data: teamMe, isLoading: teamMeLoading } = useTeamMe();

  const isOwner =
    !(teamMe !== undefined && teamMe.role !== "owner") &&
    !(teamMe === undefined && teamMeLoading);

  const hostsQuery = useHosts({ enabled: isOwner });
  const hosts = hostsQuery.data ?? [];

  const permissionsByHost = useHostsMacosPermissions(hosts, {
    enabled: isOwner,
  });

  const { localDaemonHostId } = useHostDaemon();
  const systemConfig = useSystemConfig();
  const primaryHostId = systemConfig.data?.primaryHostId ?? null;
  const location = useLocation();
  const queryClient = useQueryClient();

  const [dismissedStaticKeys, setDismissedStaticKeys] = useAtom(
    dismissedStaticBannerKeysAtom,
  );

  const [checking, setChecking] = useState(false);

  const alert = isOwner
    ? selectActiveMacosPermissionsAlert({
        hosts,
        permissionsByHost,
        dismissedStaticKeys,
        currentPathname: location.pathname,
      })
    : null;

  const hadActiveAlertRef = useRef(false);

  useEffect(() => {
    const hasAlert = alert !== null;

    if (hadActiveAlertRef.current && !hasAlert) {
      getDesktopBrowserApi()?.dismissMacosPermissionHelper?.();
    }

    hadActiveAlertRef.current = hasAlert;
  }, [alert]);

  const activeHostId = alert?.host.id ?? null;

  const triggerRecheck = () => {
    if (activeHostId === null) {
      return;
    }

    setChecking(true);
    void queryClient
      .invalidateQueries({
        queryKey: hostMacosPermissionsQueryKey(activeHostId),
      })
      .finally(() => {
        setChecking(false);
      });
  };

  useEffect(() => {
    if (activeHostId === null) {
      return;
    }

    const handleFocus = () => {
      void queryClient.invalidateQueries({
        queryKey: hostMacosPermissionsQueryKey(activeHostId),
      });
    };

    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [activeHostId, queryClient]);

  if (!isOwner || alert === null) {
    return null;
  }

  const isThisMachine = isThisMacosMachineHost({
    hostId: alert.host.id,
    localDaemonHostId,
    primaryHostId,
  });

  return (
    <MacosPermissionsCatcherBannerView
      alert={alert}
      isThisMachine={isThisMachine}
      padForTrafficLights={padForTrafficLights && !isFramed}
      checking={checking}
      onRecheck={triggerRecheck}
      onDismissStatic={(staticKey) =>
        setDismissedStaticKeys((current) =>
          current.includes(staticKey) ? current : [...current, staticKey],
        )
      }
    />
  );
}
