import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { Host, HostSharing } from "@omnyo/domain";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import {
  hostQueryKey,
  hostsQueryKey,
  sidebarNavigationQueryKey,
} from "../queries/query-keys";

type SidebarWithOptionalHosts = SidebarBootstrapResponse & {
  hosts?: Host[];
};

export interface HostRenameCacheTransaction {
  hostId: string;
  optimisticName: string;
  previousHostDetail: Host | undefined;
  previousHostLists: ReadonlyArray<readonly [QueryKey, Host[] | undefined]>;
  previousSidebarHosts: Host[] | undefined;
}

export interface HostRemoveCacheTransaction {
  hostId: string;
  previousHostDetail: Host | undefined;
  previousHostLists: ReadonlyArray<readonly [QueryKey, Host[] | undefined]>;
  previousSidebar: SidebarWithOptionalHosts | undefined;
}

export interface HostUpdateCacheTransaction {
  hostId: string;
  patch: Partial<Host>;
  previousFields: Partial<Host> | undefined;
}

function updateHostListName(
  hosts: readonly Host[] | undefined,
  hostId: string,
  name: string,
): Host[] | undefined {
  return hosts?.map((host) => (host.id === hostId ? { ...host, name } : host));
}

function restoreHostListName(
  hosts: Host[] | undefined,
  hostId: string,
  optimisticName: string,
  previousName: string | undefined,
): Host[] | undefined {
  if (hosts === undefined || previousName === undefined) return hosts;

  return hosts.map((host) =>
    host.id === hostId && host.name === optimisticName
      ? { ...host, name: previousName }
      : host,
  );
}

function restoreRemovedHostInList(
  current: Host[] | undefined,
  previous: readonly Host[] | undefined,
  hostId: string,
): Host[] | undefined {
  if (current === undefined || previous === undefined) return current;

  if (current.some((host) => host.id === hostId)) return [...current];
  const index = previous.findIndex((host) => host.id === hostId);

  if (index === -1) return [...current];
  const original = previous[index];

  if (original === undefined) return [...current];
  const restored = [...current];
  restored.splice(Math.min(index, restored.length), 0, original);

  return restored;
}

export function beginHostRenameTransaction({
  hostId,
  name,
  queryClient,
}: {
  hostId: string;
  name: string;
  queryClient: QueryClient;
}): HostRenameCacheTransaction {
  const hostsPrefix = hostsQueryKey();
  const detailKey = hostQueryKey(hostId);
  const sidebarKey = sidebarNavigationQueryKey();

  void queryClient.cancelQueries({ queryKey: hostsPrefix });
  void queryClient.cancelQueries({ queryKey: detailKey });
  void queryClient.cancelQueries({ queryKey: sidebarKey });

  const previousHostLists = queryClient.getQueriesData<Host[]>({
    queryKey: hostsPrefix,
  });

  const previousHostDetail = queryClient.getQueryData<Host>(detailKey);

  const previousSidebar =
    queryClient.getQueryData<SidebarWithOptionalHosts>(sidebarKey);

  const previousSidebarHosts = previousSidebar?.hosts;

  for (const [queryKey] of previousHostLists) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      updateHostListName(current, hostId, name),
    );
  }

  if (previousHostDetail !== undefined) {
    queryClient.setQueryData<Host>(detailKey, (current) =>
      current ? { ...current, name } : current,
    );
  }

  if (previousSidebarHosts !== undefined) {
    queryClient.setQueryData<SidebarWithOptionalHosts>(sidebarKey, (current) =>
      current?.hosts
        ? {
            ...current,
            hosts: updateHostListName(current.hosts, hostId, name),
          }
        : current,
    );
  }

  return {
    hostId,
    optimisticName: name,
    previousHostDetail,
    previousHostLists,
    previousSidebarHosts,
  };
}

export function rollbackHostRenameTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: HostRenameCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;
  const { hostId, optimisticName } = transaction;

  for (const [queryKey, previous] of transaction.previousHostLists) {
    const previousName = previous?.find((host) => host.id === hostId)?.name;
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      restoreHostListName(current, hostId, optimisticName, previousName),
    );
  }

  if (transaction.previousHostDetail !== undefined) {
    const previousName = transaction.previousHostDetail.name;
    queryClient.setQueryData<Host>(hostQueryKey(hostId), (current) =>
      current && current.name === optimisticName
        ? { ...current, name: previousName }
        : current,
    );
  }

  if (transaction.previousSidebarHosts !== undefined) {
    const previousName = transaction.previousSidebarHosts.find(
      (host) => host.id === hostId,
    )?.name;

    queryClient.setQueryData<SidebarWithOptionalHosts>(
      sidebarNavigationQueryKey(),
      (current) =>
        current?.hosts
          ? {
              ...current,
              hosts: restoreHostListName(
                current.hosts,
                hostId,
                optimisticName,
                previousName,
              ),
            }
          : current,
    );
  }
}

export function beginHostRemoveTransaction({
  hostId,
  queryClient,
}: {
  hostId: string;
  queryClient: QueryClient;
}): HostRemoveCacheTransaction {
  const hostsPrefix = hostsQueryKey();
  const detailKey = hostQueryKey(hostId);
  const sidebarKey = sidebarNavigationQueryKey();

  void queryClient.cancelQueries({ queryKey: hostsPrefix });
  void queryClient.cancelQueries({ queryKey: detailKey });
  void queryClient.cancelQueries({ queryKey: sidebarKey });

  const previousHostLists = queryClient.getQueriesData<Host[]>({
    queryKey: hostsPrefix,
  });

  const previousHostDetail = queryClient.getQueryData<Host>(detailKey);

  const previousSidebar =
    queryClient.getQueryData<SidebarWithOptionalHosts>(sidebarKey);

  for (const [queryKey] of previousHostLists) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      current?.filter((host) => host.id !== hostId),
    );
  }

  queryClient.removeQueries({ queryKey: detailKey, exact: true });

  if (previousSidebar !== undefined) {
    queryClient.setQueryData<SidebarWithOptionalHosts>(sidebarKey, (current) =>
      current === undefined
        ? undefined
        : {
            ...current,
            personalProject: {
              ...current.personalProject,
              sources: current.personalProject.sources.filter(
                (source) => source.hostId !== hostId,
              ),
            },
            projects: current.projects.map((project) => ({
              ...project,
              sources: project.sources.filter(
                (source) => source.hostId !== hostId,
              ),
            })),
            ...(current.hosts === undefined
              ? {}
              : {
                  hosts: current.hosts.filter((host) => host.id !== hostId),
                }),
          },
    );
  }

  return {
    hostId,
    previousHostDetail,
    previousHostLists,
    previousSidebar,
  };
}

export function rollbackHostRemoveTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: HostRemoveCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;
  const { hostId } = transaction;

  for (const [queryKey, previous] of transaction.previousHostLists) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      restoreRemovedHostInList(current, previous, hostId),
    );
  }

  if (transaction.previousHostDetail !== undefined) {
    const detailKey = hostQueryKey(hostId);

    if (queryClient.getQueryData<Host>(detailKey) === undefined) {
      queryClient.setQueryData(detailKey, transaction.previousHostDetail);
    }
  }

  if (transaction.previousSidebar !== undefined) {
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      transaction.previousSidebar,
    );
  }
}

export function beginHostUpdateTransaction({
  hostId,
  patch,
  queryClient,
}: {
  hostId: string;
  patch: Partial<Host>;
  queryClient: QueryClient;
}): HostUpdateCacheTransaction {
  const hostsPrefix = hostsQueryKey();
  const detailKey = hostQueryKey(hostId);

  void queryClient.cancelQueries({ queryKey: hostsPrefix });
  void queryClient.cancelQueries({ queryKey: detailKey });

  const hostLists = queryClient.getQueriesData<Host[]>({
    queryKey: hostsPrefix,
  });

  const detail = queryClient.getQueryData<Host>(detailKey);

  const existingHost =
    detail ??
    hostLists
      .flatMap(([, list]) => list ?? [])
      .find((host) => host.id === hostId);

  const previousFields =
    existingHost === undefined
      ? undefined
      : (Object.fromEntries(
          Object.entries(existingHost).filter(([key]) =>
            Object.hasOwn(patch, key),
          ),
        ) as Partial<Host>);

  for (const [queryKey] of hostLists) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      current?.map((host) =>
        host.id === hostId ? { ...host, ...patch } : host,
      ),
    );
  }

  if (detail !== undefined) {
    queryClient.setQueryData<Host>(detailKey, (current) =>
      current ? { ...current, ...patch } : current,
    );
  }

  return { hostId, patch, previousFields };
}

export function rollbackHostUpdateTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: HostUpdateCacheTransaction | undefined;
}): void {
  const previousFields = transaction?.previousFields;

  if (transaction === undefined || previousFields === undefined) return;
  const { hostId, patch } = transaction;

  const revertIfMatches = (host: Host): Host => {
    if (host.id !== hostId) return host;
    const reverted: Partial<Host> = {};

    for (const [key, optimisticValue] of Object.entries(patch)) {
      const hostRecord = host as Record<string, unknown>;

      if (
        hostRecord[key] === optimisticValue &&
        Object.hasOwn(previousFields, key)
      ) {
        (reverted as Record<string, unknown>)[key] = (
          previousFields as Record<string, unknown>
        )[key];
      }
    }

    return { ...host, ...reverted };
  };

  for (const [queryKey] of queryClient.getQueriesData<Host[]>({
    queryKey: hostsQueryKey(),
  })) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      current?.map(revertIfMatches),
    );
  }

  queryClient.setQueryData<Host>(hostQueryKey(hostId), (current) =>
    current ? revertIfMatches(current) : current,
  );
}

export function applyHostUpdateResult({
  host,
  queryClient,
}: {
  host: Host;
  queryClient: QueryClient;
}): void {
  for (const [queryKey] of queryClient.getQueriesData<Host[]>({
    queryKey: hostsQueryKey(),
  })) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      current?.map((candidate) =>
        candidate.id === host.id ? host : candidate,
      ),
    );
  }

  const detailKey = hostQueryKey(host.id);

  if (queryClient.getQueryData<Host>(detailKey) !== undefined) {
    queryClient.setQueryData(detailKey, host);
  }
}

export function applyHostSharingResult({
  hostId,
  sharing,
  queryClient,
}: {
  hostId: string;
  sharing: HostSharing;
  queryClient: QueryClient;
}): void {
  const withSharing = (host: Host): Host =>
    host.id === hostId ? { ...host, sharing } : host;

  for (const [queryKey] of queryClient.getQueriesData<Host[]>({
    queryKey: hostsQueryKey(),
  })) {
    queryClient.setQueryData<Host[]>(queryKey, (current) =>
      current?.map(withSharing),
    );
  }

  queryClient.setQueryData<Host>(hostQueryKey(hostId), (current) =>
    current ? withSharing(current) : current,
  );
}
