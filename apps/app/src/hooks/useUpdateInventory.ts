import { useQueries } from "@tanstack/react-query";
import type { Host } from "@omnyo/domain";
import type { HostProviderCliStatusResponse as ProviderCliStatusResponse } from "@omnyo/server-contract";
import type {
  HostMacosPermissionsResponse,
  SystemAppUpdateStatus,
  SystemVersionResponse,
} from "@omnyo/server-contract";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import {
  buildProviderCliIssue,
  isProviderCliIssue,
  providerCliEntries,
  type ProviderCliIssue,
} from "@/components/provider-cli/provider-cli-install";
import { hasActionableAppUpdate } from "@/components/app-update/app-update-presentation";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { useHosts } from "@/hooks/queries/host-queries";
import { useHostsMacosPermissions } from "@/hooks/queries/macos-permissions-queries";
import { hostProviderCliStatusQueryKey } from "@/hooks/queries/query-keys";
import { SESSION_STATIC_QUERY_POLICY } from "@/hooks/queries/query-policies";
import { useSystemVersion } from "@/hooks/queries/system-queries";
import { hostCanRetryUpdate } from "@/lib/host-update-status";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";

export interface ServiceRestart {
  host: Host;
  permissions: HostMacosPermissionsResponse;
}

export interface UpdateInventoryMachine {
  host: Host;
  macosPermissions?: HostMacosPermissionsResponse | undefined;
  providerStatus: ProviderCliStatusResponse | null;
  statusPending: boolean;
  statusError: boolean;
  startupCheckError?: string | null;
  statusFetching: boolean;
  issues: ProviderCliIssue[];
  canRetryDaemonUpdate: boolean;
}

export interface UpdateInventory {
  isLoading: boolean;
  systemVersion: SystemVersionResponse | undefined;
  desktopInfo: OmnyoDesktopInfo | null;
  desktopApi: OmnyoDesktopApi | null;
  isDesktop: boolean;
  appUpdate: SystemAppUpdateStatus | undefined;
  appUpdateAvailable: boolean;
  desktopUpdateReady: boolean;
  serviceRestarts: ServiceRestart[];
  machines: UpdateInventoryMachine[];
}

export function buildUpdateInventoryProviderIssues(
  providerStatus: ProviderCliStatusResponse,
): ProviderCliIssue[] {
  return providerCliEntries(providerStatus)
    .map(buildProviderCliIssue)
    .filter(isProviderCliIssue);
}

export function resolveAppUpdateAvailable(args: {
  appUpdate: SystemAppUpdateStatus | undefined;
  isDesktop: boolean;
  systemVersion: SystemVersionResponse | undefined;
}): boolean {
  if (hasActionableAppUpdate(args.appUpdate)) return true;

  return (
    !args.isDesktop &&
    args.systemVersion !== undefined &&
    !args.systemVersion.isDevelopment &&
    args.systemVersion.updateAvailable
  );
}

export function updateInventoryHosts(hosts: readonly Host[]): Host[] {
  return hosts.filter((host) => host.type !== "ephemeral");
}

export function pendingServiceRestarts(
  machines: readonly Pick<
    UpdateInventoryMachine,
    "host" | "macosPermissions"
  >[],
): ServiceRestart[] {
  return machines.flatMap(({ host, macosPermissions: permissions }) => {
    // INVARIANT: Switching from standalone Node during setup also requires a restart.
    if (
      host.type === "ephemeral" ||
      host.lifecycle.phase !== "active" ||
      host.status !== "connected" ||
      permissions?.platform !== "darwin" ||
      permissions.launchAgentAttribution.status !== "appBundle" ||
      !permissions.launchAgentAttribution.plistUpdatedPendingRestart
    )
      return [];

    return [{ host, permissions }];
  });
}

export function useUpdateInventory(): UpdateInventory {
  const systemVersionQuery = useSystemVersion();
  const appUpdateStatusQuery = useAppUpdateStatus();
  const hostsQuery = useHosts();
  const { desktopApi, desktopInfo, isDesktop } = useDesktopUpdateInfo();

  const updateHosts = updateInventoryHosts(hostsQuery.data ?? []);
  const isLoading = systemVersionQuery.isPending || hostsQuery.isPending;

  const macosPermissions = useHostsMacosPermissions(updateHosts, {
    enabled: !isLoading,
  });

  const connectedHosts = updateHosts.filter(
    (host) => host.status === "connected",
  );

  const providerStatusQueries = useQueries({
    queries: connectedHosts.map((host) => ({
      queryKey: hostProviderCliStatusQueryKey(host.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        sdk.hosts.providerCliStatus({ hostId: host.id, signal }),
      ...SESSION_STATIC_QUERY_POLICY,
    })),
  });

  const providerStatusByHostId = new Map<
    string,
    (typeof providerStatusQueries)[number]
  >();

  connectedHosts.forEach((host, index) => {
    const query = providerStatusQueries[index];

    if (query !== undefined) {
      providerStatusByHostId.set(host.id, query);
    }
  });

  const machines: UpdateInventoryMachine[] = updateHosts.map((host) => {
    const statusQuery = providerStatusByHostId.get(host.id);
    const error = asHttpError(statusQuery?.error);
    const providerStatus = statusQuery?.data ?? null;

    const issues =
      providerStatus === null
        ? []
        : buildUpdateInventoryProviderIssues(providerStatus);

    return {
      host,
      macosPermissions: macosPermissions.get(host.id),
      providerStatus,
      statusPending: statusQuery?.isPending ?? false,
      statusError: statusQuery?.isError ?? false,
      startupCheckError:
        error?.code === "provider_cli_startup_failed"
          ? getHttpErrorMessage(error)
          : null,
      statusFetching: statusQuery?.isFetching ?? false,
      issues,
      canRetryDaemonUpdate: hostCanRetryUpdate(host),
    };
  });

  const systemVersion = systemVersionQuery.data;

  const appUpdateAvailable = resolveAppUpdateAvailable({
    appUpdate: appUpdateStatusQuery.data,
    isDesktop,
    systemVersion,
  });

  const desktopUpdateReady = desktopInfo?.updateDownloaded === true;

  return {
    isLoading,
    serviceRestarts: pendingServiceRestarts(machines),
    systemVersion,
    desktopInfo,
    desktopApi,
    isDesktop,
    appUpdate: appUpdateStatusQuery.data,
    appUpdateAvailable,
    desktopUpdateReady,
    machines,
  };
}
