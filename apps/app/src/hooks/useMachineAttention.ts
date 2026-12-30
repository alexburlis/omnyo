import { useEffect, useMemo } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { Host } from "@omnyo/domain";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import {
  macosPermissionDisplayLabel,
  useHostsMacosPermissions,
  useMacosIssueDismissed,
} from "@/hooks/queries/macos-permissions-queries";
import { hostCanRetryUpdate } from "@/lib/host-update-status";
import { createJsonLocalStorage } from "@/lib/browser-storage";
import {
  getMacosPermissionsRoutePath,
  getSettingsRoutePath,
} from "@/lib/route-paths";

export interface ServiceRestart {
  hostName: string;
  queued: boolean;
  targetPath: string;
}

export interface MachineAttentionIssue {
  serviceRestart?: ServiceRestart;
  key: string;
  label: string;
  offline: boolean;
  targetPath?: string;
}

const acknowledgedIssuesAtom = atomWithStorage<string[]>(
  "omnyo.sidebar.machineAttentionAcknowledged",
  [],
  createJsonLocalStorage<string[]>(
    (value): value is string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string"),
  ),
  { getOnInit: true },
);

export function machineAttentionIssue(
  host: Host,
): MachineAttentionIssue | null {
  if (host.type === "ephemeral") return null;

  if (
    host.lifecycle.phase === "removing" &&
    host.lifecycle.teardown?.status === "failed"
  ) {
    return {
      key: JSON.stringify([
        host.id,
        "cleanup-failed",
        host.lifecycle.teardown.attempt,
        host.lifecycle.message,
      ]),
      label: `${host.name} cleanup failed`,
      offline: false,
    };
  }

  if (host.lifecycle.phase !== "active" || host.status === "connected") {
    return null;
  }

  if (hostCanRetryUpdate(host)) {
    return {
      key: JSON.stringify([
        host.id,
        "update",
        host.lastRejectedProtocolVersion,
      ]),
      label: `${host.name} needs an update`,
      offline: false,
      targetPath: getSettingsRoutePath("updates"),
    };
  }

  return {
    key: JSON.stringify([host.id, "offline", host.lastSeenAt]),
    label: `${host.name} is offline`,
    offline: true,
  };
}

export function macosPermissionsAttentionIssue(
  host: Host,
  permissions: HostMacosPermissionsResponse | null | undefined,
  isDismissed?: ReturnType<typeof useMacosIssueDismissed>,
): MachineAttentionIssue | null {
  if (
    host.type === "ephemeral" ||
    host.lifecycle.phase !== "active" ||
    host.status !== "connected" ||
    permissions == null ||
    permissions.platform !== "darwin" ||
    permissions.overall !== "needsAttention"
  ) {
    return null;
  }

  const fdaStatus = permissions.fullDiskAccess.status;
  const attribution = permissions.launchAgentAttribution;
  const reported = permissions.caughtIssues ?? [];

  const caughtIssues = reported.filter(
    (issue) => !isDismissed?.(host.id, issue),
  );

  if (
    reported.length > 0 &&
    caughtIssues.length === 0 &&
    fdaStatus !== "denied" &&
    attribution.status !== "standaloneNode" &&
    !attribution.plistUpdatedPendingRestart
  )
    return null;
  const topCaughtIssue = caughtIssues[0] ?? null;

  const key = JSON.stringify([
    host.id,
    "macos-permissions",
    fdaStatus,
    attribution.status,
    attribution.appBundleInstalled,
    attribution.plistUpdatedPendingRestart,
    caughtIssues.map((issue) => [issue.permission, issue.occurrenceCount]),
  ]);

  const targetPath = getMacosPermissionsRoutePath(host.id);

  // INVARIANT: A pending switch from standalone Node is setup, not an app update.
  const serviceRestart =
    attribution.status === "appBundle" && attribution.plistUpdatedPendingRestart
      ? {
          hostName: host.name,
          queued: permissions.launchAgentRepair.pendingWhenIdle,
          targetPath,
        }
      : null;

  let label: string;

  if (topCaughtIssue !== null) {
    label = `${host.name} blocked ${macosPermissionDisplayLabel(topCaughtIssue.permission)}`;
  } else if (serviceRestart) {
    label = serviceRestart.queued
      ? `Background service restart queued on ${host.name}`
      : `Restart the background service on ${host.name} to finish updating Omnyo`;
  } else if (
    attribution.status === "standaloneNode" ||
    attribution.plistUpdatedPendingRestart
  ) {
    if (!attribution.appBundleInstalled) {
      label = `Install Omnyo on ${host.name} to use app permissions`;
    } else if (attribution.plistUpdatedPendingRestart) {
      label = `Restart the background service on ${host.name} to apply macOS permissions`;
    } else {
      label = `Switch the background service on ${host.name} to Omnyo.app`;
    }
  } else {
    label = `Check Full Disk Access on ${host.name}`;
  }

  return {
    key,
    label,
    offline: false,
    targetPath,
    ...(serviceRestart && { serviceRestart }),
  };
}

export function useMachineAttention(
  hosts: Host[],
  isLoading: boolean,
): {
  label: string | null;
  issueLabel: string | null;
  serviceRestarts: ServiceRestart[];
  acknowledge: () => void;
  targetPath?: string;
} {
  const [acknowledged, setAcknowledged] = useAtom(acknowledgedIssuesAtom);
  const isDismissed = useMacosIssueDismissed();

  const macosPermissionsByHost = useHostsMacosPermissions(hosts, {
    enabled: !isLoading,
  });

  const issues = useMemo(
    () =>
      hosts.flatMap((host) => {
        const result: MachineAttentionIssue[] = [];
        const lifecycleIssue = machineAttentionIssue(host);

        if (lifecycleIssue !== null) {
          result.push(lifecycleIssue);
        }

        const permissionsIssue = macosPermissionsAttentionIssue(
          host,
          macosPermissionsByHost.get(host.id),
          isDismissed,
        );

        if (permissionsIssue !== null) {
          result.push(permissionsIssue);
        }

        return result;
      }),
    [hosts, isDismissed, macosPermissionsByHost],
  );

  useEffect(() => {
    if (isLoading || hosts.length === 0) return;

    const remaining = acknowledged.filter((key) =>
      issues.some((issue) => issue.key === key),
    );

    if (remaining.length !== acknowledged.length) {
      setAcknowledged(remaining);
    }
  }, [acknowledged, hosts.length, isLoading, issues, setAcknowledged]);

  const unacknowledged = issues.filter(
    (issue) => !acknowledged.includes(issue.key),
  );

  const singleIssue = issues.length === 1 ? issues[0] : undefined;

  const targetPath =
    singleIssue?.targetPath ?? getSettingsRoutePath("machines");

  const issueLabel =
    issues.length === 0
      ? null
      : singleIssue !== undefined
        ? singleIssue.label
        : issues.every((issue) => issue.offline)
          ? "Machines offline"
          : `${issues.length} machines need attention`;

  return {
    issueLabel,
    // INVARIANT: Acknowledging a machine warning does not finish an update.
    serviceRestarts: issues.flatMap((issue) => issue.serviceRestart ?? []),
    label: unacknowledged.length === 0 ? null : issueLabel,
    acknowledge: () => setAcknowledged(issues.map((issue) => issue.key)),
    targetPath,
  };
}
