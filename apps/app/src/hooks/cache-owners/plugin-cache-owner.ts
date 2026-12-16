import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  InstalledPlugin,
  PluginInstallJob,
  PluginMarketplace,
  PluginMarketplaceRefreshResult,
  PluginUpdateJob,
} from "@omnyo/server-contract";
import { trackPluginUpdate } from "@/lib/plugin-update-tracking";
import type { PluginCatalogSearchData } from "../queries/plugin-catalog-queries";
import {
  pluginListQueryOptions,
  type PluginSettingsView,
} from "../queries/plugin-settings-queries";
import {
  allPluginCatalogSearchQueryKeyPrefix,
  allPluginListQueryKeyPrefix,
  pluginInstallJobsQueryKey,
  pluginListQueryKey,
  pluginMarketplacesQueryKey,
  pluginSafeModeQueryKey,
  pluginSettingsViewQueryKey,
  pluginUpdateJobsQueryKey,
} from "../queries/query-keys";
import { setQueryDataOverInFlightFetch } from "./cache-effect-utils";

export interface PluginEnabledTransaction {
  pluginId: string;
  optimisticEnabled: boolean;
  entries: Array<{
    queryKey: QueryKey;
    enabled: boolean;
    status: InstalledPlugin["status"];
  }>;
}

export interface PluginRemovalTransaction {
  pluginListSnapshots: [QueryKey, InstalledPlugin[] | undefined][];
  catalogSearchSnapshots: [QueryKey, PluginCatalogSearchData | undefined][];
}

export interface PluginSafeModeTransaction {
  hadValue: boolean;
  optimisticEnabled: boolean;
  previous: boolean | undefined;
}

export interface PluginSettingsUpdateTransaction {
  pluginId: string;
  optimisticValues: PluginSettingsView["values"];
  previousEntries: Array<{
    key: string;
    hadValue: boolean;
    value: PluginSettingsView["values"][string] | undefined;
  }>;
}

type AddMarketplace = {
  kind: "add";
  hadValue: boolean;
  optimisticName: string;
};

export type PluginMarketplacesTransaction =
  | AddMarketplace
  | { kind: "remove"; index: number; removed: PluginMarketplace | undefined }
  | {
      kind: "refresh";
      attemptAt: number;
      previous: ReadonlyMap<string, PluginMarketplace>;
    };

export interface PluginInstallJobTransaction {
  hadValue: boolean;
  previous: PluginInstallJob[] | undefined;
}

export interface PluginUpdateJobTransaction {
  hadValue: boolean;
  jobId: string;
  previous: PluginUpdateJob[] | undefined;
}

function upsertPluginInstallJobList(
  current: PluginInstallJob[] | undefined,
  job: PluginInstallJob,
): PluginInstallJob[] {
  const jobs = current ?? [];

  return jobs.some((candidate) => candidate.id === job.id)
    ? jobs.map((candidate) => (candidate.id === job.id ? job : candidate))
    : [...jobs, job];
}

function upsertPluginUpdateJobList(
  current: PluginUpdateJob[] | undefined,
  job: PluginUpdateJob,
): PluginUpdateJob[] {
  const jobs = current ?? [];

  return jobs.some((candidate) => candidate.id === job.id)
    ? jobs.map((candidate) => (candidate.id === job.id ? job : candidate))
    : [...jobs, job];
}

function deriveMarketplaceDisplayName(source: string): string {
  const trimmed = source.trim();
  const withoutScheme = trimmed.replace(/^(git:|path:)/u, "");
  const segments = withoutScheme.split(/[/?#]/u).filter(Boolean);

  return segments.at(-1) ?? trimmed;
}

function inferMarketplaceSourceKind(
  source: string,
): PluginMarketplace["sourceKind"] {
  if (source.startsWith("git:")) return "git";

  if (source.startsWith("path:")) return "path";

  return "https";
}

export function applyPluginSettingsView(args: {
  queryClient: QueryClient;
  pluginId: string;
  view: PluginSettingsView;
}): void {
  setQueryDataOverInFlightFetch<PluginSettingsView>(
    args.queryClient,
    pluginSettingsViewQueryKey(args.pluginId),
    args.view,
  );
}

export function applyInstalledPlugin(args: {
  queryClient: QueryClient;
  plugin: InstalledPlugin;
}): void {
  args.queryClient.setQueryData<InstalledPlugin[]>(
    pluginListQueryKey(true),
    (current) => {
      const plugins = current ?? [];

      const existingIndex = plugins.findIndex(
        (candidate) => candidate.id === args.plugin.id,
      );

      if (existingIndex === -1) {
        return [...plugins, args.plugin];
      }

      return plugins.map((candidate, index) =>
        index === existingIndex ? args.plugin : candidate,
      );
    },
  );
}

export function beginPluginEnabledTransaction(args: {
  queryClient: QueryClient;
  pluginId: string;
  enabled: boolean;
}): PluginEnabledTransaction {
  void args.queryClient.cancelQueries({
    queryKey: allPluginListQueryKeyPrefix(),
  });

  const queries = args.queryClient.getQueriesData<InstalledPlugin[]>({
    queryKey: allPluginListQueryKeyPrefix(),
  });

  const entries: PluginEnabledTransaction["entries"] = [];

  for (const [queryKey, plugins] of queries) {
    const existing = plugins?.find(
      (candidate) => candidate.id === args.pluginId,
    );

    if (existing === undefined) continue;

    entries.push({
      queryKey,
      enabled: existing.enabled,
      status: existing.status,
    });

    args.queryClient.setQueryData<InstalledPlugin[]>(queryKey, (current) =>
      current?.map((candidate) =>
        candidate.id === args.pluginId
          ? {
              ...candidate,
              enabled: args.enabled,
              status: args.enabled
                ? candidate.status === "disabled"
                  ? "running"
                  : candidate.status
                : "disabled",
            }
          : candidate,
      ),
    );
  }

  return {
    pluginId: args.pluginId,
    optimisticEnabled: args.enabled,
    entries,
  };
}

export function rollbackPluginEnabledTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginEnabledTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;

  for (const entry of transaction.entries) {
    args.queryClient.setQueryData<InstalledPlugin[]>(
      entry.queryKey,
      (current) =>
        current?.map((candidate) =>
          candidate.id === transaction.pluginId &&
          candidate.enabled === transaction.optimisticEnabled
            ? {
                ...candidate,
                enabled: entry.enabled,
                status: entry.status,
              }
            : candidate,
        ),
    );
  }
}

export function beginPluginRemovalTransaction(args: {
  queryClient: QueryClient;
  pluginId: string;
}): PluginRemovalTransaction {
  void args.queryClient.cancelQueries({
    queryKey: allPluginListQueryKeyPrefix(),
  });
  void args.queryClient.cancelQueries({
    queryKey: allPluginCatalogSearchQueryKeyPrefix(),
  });

  const pluginListSnapshots = args.queryClient
    .getQueriesData<InstalledPlugin[]>({
      queryKey: allPluginListQueryKeyPrefix(),
    })
    .filter(([, plugins]) =>
      plugins?.some((candidate) => candidate.id === args.pluginId),
    );

  const catalogSearchSnapshots = args.queryClient
    .getQueriesData<PluginCatalogSearchData>({
      queryKey: allPluginCatalogSearchQueryKeyPrefix(),
    })
    .filter(([, data]) =>
      data?.entries.some(
        (entry) => entry.pluginId === args.pluginId && entry.installed,
      ),
    );

  for (const [queryKey] of pluginListSnapshots) {
    args.queryClient.setQueryData<InstalledPlugin[]>(queryKey, (current) =>
      current?.filter((candidate) => candidate.id !== args.pluginId),
    );
  }

  for (const [queryKey] of catalogSearchSnapshots) {
    args.queryClient.setQueryData<PluginCatalogSearchData>(
      queryKey,
      (current) =>
        current === undefined
          ? undefined
          : {
              ...current,
              entries: current.entries.map((entry) =>
                entry.pluginId === args.pluginId
                  ? { ...entry, installed: false }
                  : entry,
              ),
            },
    );
  }

  return { pluginListSnapshots, catalogSearchSnapshots };
}

export function rollbackPluginRemovalTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginRemovalTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;

  for (const [queryKey, snapshot] of transaction.pluginListSnapshots) {
    args.queryClient.setQueryData(queryKey, snapshot);
  }

  for (const [queryKey, snapshot] of transaction.catalogSearchSnapshots) {
    args.queryClient.setQueryData(queryKey, snapshot);
  }
}

export function beginPluginSafeModeTransaction(args: {
  queryClient: QueryClient;
  enabled: boolean;
}): PluginSafeModeTransaction {
  const queryKey = pluginSafeModeQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<boolean>(queryKey);
  const hadValue = previous !== undefined;
  args.queryClient.setQueryData(queryKey, args.enabled);

  return {
    hadValue,
    optimisticEnabled: args.enabled,
    previous,
  };
}

export function rollbackPluginSafeModeTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginSafeModeTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;
  const queryKey = pluginSafeModeQueryKey();
  const current = args.queryClient.getQueryData<boolean>(queryKey);

  if (current !== transaction.optimisticEnabled) return;

  if (!transaction.hadValue) {
    args.queryClient.removeQueries({ queryKey, exact: true });

    return;
  }

  args.queryClient.setQueryData(queryKey, transaction.previous);
}

export function beginPluginSettingsUpdateTransaction(args: {
  queryClient: QueryClient;
  pluginId: string;
  values: PluginSettingsView["values"];
}): PluginSettingsUpdateTransaction | undefined {
  const queryKey = pluginSettingsViewQueryKey(args.pluginId);
  void args.queryClient.cancelQueries({ queryKey });

  const previous = args.queryClient.getQueryData<PluginSettingsView | null>(
    queryKey,
  );

  if (previous === undefined || previous === null) return undefined;

  const previousEntries = Object.keys(args.values).map((key) => ({
    key,
    hadValue: Object.hasOwn(previous.values, key),
    value: previous.values[key],
  }));

  args.queryClient.setQueryData<PluginSettingsView | null>(queryKey, {
    ...previous,
    values: { ...previous.values, ...args.values },
  });

  return {
    pluginId: args.pluginId,
    optimisticValues: args.values,
    previousEntries,
  };
}

export function rollbackPluginSettingsUpdateTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginSettingsUpdateTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;
  const queryKey = pluginSettingsViewQueryKey(transaction.pluginId);

  const current = args.queryClient.getQueryData<PluginSettingsView | null>(
    queryKey,
  );

  if (current === undefined || current === null) return;

  const nextValues = { ...current.values };
  let changed = false;

  for (const entry of transaction.previousEntries) {
    if (nextValues[entry.key] !== transaction.optimisticValues[entry.key]) {
      continue;
    }

    changed = true;

    if (entry.hadValue && entry.value !== undefined) {
      nextValues[entry.key] = entry.value;
    } else {
      delete nextValues[entry.key];
    }
  }

  if (!changed) return;

  args.queryClient.setQueryData<PluginSettingsView | null>(queryKey, {
    ...current,
    values: nextValues,
  });
}

export function beginAddPluginMarketplaceTransaction(args: {
  queryClient: QueryClient;
  source: string;
  subdirectory: string | null;
}): AddMarketplace {
  const queryKey = pluginMarketplacesQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginMarketplace[]>(queryKey);
  const hadValue = previous !== undefined;
  const optimisticName = `optimistic:${args.source}:${Date.now()}`;

  const optimisticMarketplace: PluginMarketplace = {
    name: optimisticName,
    displayName: deriveMarketplaceDisplayName(args.source),
    description: null,
    official: false,
    sourceKind: inferMarketplaceSourceKind(args.source),
    source: args.source,
    subdirectory: args.subdirectory,
    resolvedCommit: null,
    entryCount: 0,
    lastRefreshAt: null,
    lastAttemptAt: Date.now(),
    lastError: null,
  };

  args.queryClient.setQueryData<PluginMarketplace[]>(queryKey, (current) => [
    ...(current ?? []),
    optimisticMarketplace,
  ]);

  return { kind: "add", hadValue, optimisticName };
}

export function applyAddedPluginMarketplace(args: {
  queryClient: QueryClient;
  marketplace: PluginMarketplace;
  optimisticName?: string;
}): void {
  setQueryDataOverInFlightFetch<PluginMarketplace[]>(
    args.queryClient,
    pluginMarketplacesQueryKey(),
    (current) => {
      const list = (current ?? []).filter(
        (candidate) =>
          candidate.name !== args.optimisticName &&
          candidate.name !== args.marketplace.name,
      );

      return [...list, args.marketplace];
    },
  );
}

export function beginRemovePluginMarketplaceTransaction(args: {
  queryClient: QueryClient;
  name: string;
}): PluginMarketplacesTransaction {
  const queryKey = pluginMarketplacesQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginMarketplace[]>(queryKey);
  const index = previous?.findIndex((item) => item.name === args.name) ?? -1;

  if (previous !== undefined) {
    args.queryClient.setQueryData<PluginMarketplace[]>(
      queryKey,
      previous.filter((marketplace) => marketplace.name !== args.name),
    );
  }

  return { kind: "remove", index, removed: previous?.[index] };
}

export function beginRefreshPluginMarketplacesTransaction(args: {
  queryClient: QueryClient;
  name?: string;
}): PluginMarketplacesTransaction {
  const queryKey = pluginMarketplacesQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginMarketplace[]>(queryKey);
  const attemptAt = Date.now();
  const affected = new Map<string, PluginMarketplace>();

  if (previous !== undefined) {
    args.queryClient.setQueryData<PluginMarketplace[]>(
      queryKey,
      previous.map((marketplace) => {
        if (args.name !== undefined && marketplace.name !== args.name)
          return marketplace;
        affected.set(marketplace.name, marketplace);

        return { ...marketplace, lastAttemptAt: attemptAt, lastError: null };
      }),
    );
  }

  return { kind: "refresh", attemptAt, previous: affected };
}

export function applyRefreshedPluginMarketplaces(args: {
  queryClient: QueryClient;
  results: readonly PluginMarketplaceRefreshResult[];
}): void {
  const byName = new Map(
    args.results.map((result) => [result.name, result.marketplace]),
  );

  setQueryDataOverInFlightFetch<PluginMarketplace[]>(
    args.queryClient,
    pluginMarketplacesQueryKey(),
    (current) =>
      current?.map(
        (marketplace) => byName.get(marketplace.name) ?? marketplace,
      ),
  );
}

export function rollbackPluginMarketplacesTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginMarketplacesTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;
  const queryKey = pluginMarketplacesQueryKey();

  /** Rollback only touches rows that still match this prediction. */
  const current = args.queryClient.getQueryData<PluginMarketplace[]>(queryKey);

  if (!current) return;

  switch (transaction.kind) {
    case "add": {
      const next = current.filter(
        (entry) => entry.name !== transaction.optimisticName,
      );

      if (next.length === current.length) return;

      if (next.length === 0 && !transaction.hadValue) {
        args.queryClient.removeQueries({ queryKey, exact: true });
      } else {
        args.queryClient.setQueryData(queryKey, next);
      }

      return;
    }

    case "remove": {
      const { removed, index } = transaction;

      if (!removed || current.some((entry) => entry.name === removed.name))
        return;
      const next = [...current];
      next.splice(index, 0, removed);
      args.queryClient.setQueryData(queryKey, next);

      return;
    }

    case "refresh": {
      args.queryClient.setQueryData(
        queryKey,
        current.map((entry) => {
          const previous = transaction.previous.get(entry.name);

          if (
            !previous ||
            entry.lastAttemptAt !== transaction.attemptAt ||
            entry.lastError !== null ||
            entry.lastRefreshAt !== previous.lastRefreshAt
          )
            return entry;

          return {
            ...entry,
            lastAttemptAt: previous.lastAttemptAt,
            lastError: previous.lastError,
          };
        }),
      );
    }
  }
}

export function applyPluginInstallJob(args: {
  queryClient: QueryClient;
  job: PluginInstallJob;
}): void {
  setQueryDataOverInFlightFetch<PluginInstallJob[]>(
    args.queryClient,
    pluginInstallJobsQueryKey(),
    (current) => upsertPluginInstallJobList(current, args.job),
  );
}

export function beginPluginInstallJobTransaction(args: {
  queryClient: QueryClient;
  job: PluginInstallJob;
}): PluginInstallJobTransaction {
  const queryKey = pluginInstallJobsQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginInstallJob[]>(queryKey);
  const hadValue = previous !== undefined;

  args.queryClient.setQueryData<PluginInstallJob[]>(queryKey, (current) =>
    upsertPluginInstallJobList(current, args.job),
  );

  return { hadValue, previous };
}

export function beginCancelPluginInstallJobTransaction(args: {
  queryClient: QueryClient;
  jobId: string;
}): PluginInstallJobTransaction {
  const queryKey = pluginInstallJobsQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginInstallJob[]>(queryKey);
  const hadValue = previous !== undefined;

  if (previous !== undefined) {
    args.queryClient.setQueryData<PluginInstallJob[]>(
      queryKey,
      previous.map((job) =>
        job.id === args.jobId &&
        (job.state === "queued" || job.state === "running")
          ? { ...job, state: "cancelling" }
          : job,
      ),
    );
  }

  return { hadValue, previous };
}

export function rollbackPluginInstallJobTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginInstallJobTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;
  const queryKey = pluginInstallJobsQueryKey();

  if (!transaction.hadValue) {
    args.queryClient.removeQueries({ queryKey, exact: true });

    return;
  }

  args.queryClient.setQueryData(queryKey, transaction.previous);
}

export function applyPluginSafeMode(args: {
  queryClient: QueryClient;
  enabled: boolean;
}): void {
  args.queryClient.setQueryData(pluginSafeModeQueryKey(), args.enabled);
}

export function invalidatePluginList(args: {
  queryClient: QueryClient;
}): Promise<void> {
  return args.queryClient.invalidateQueries({
    queryKey: allPluginListQueryKeyPrefix(),
  });
}

export async function markEnabledPluginListStale(args: {
  queryClient: QueryClient;
}): Promise<void> {
  const queryKey = pluginListQueryKey(true);

  if (args.queryClient.getQueryState(queryKey)?.fetchStatus === "fetching") {
    try {
      await args.queryClient.fetchQuery(
        pluginListQueryOptions({ enabled: true }),
      );
    } catch {}
  }

  await args.queryClient.invalidateQueries({
    exact: true,
    queryKey,
    refetchType: "none",
  });
}

export function invalidatePluginCatalogSearch(args: {
  queryClient: QueryClient;
}): void {
  void args.queryClient.invalidateQueries({
    queryKey: allPluginCatalogSearchQueryKeyPrefix(),
  });
}

export function invalidatePluginMarketplaces(args: {
  queryClient: QueryClient;
}): void {
  void args.queryClient.invalidateQueries({
    queryKey: pluginMarketplacesQueryKey(),
  });
  invalidatePluginCatalogSearch(args);
}

export function applyPluginUpdateJob(args: {
  queryClient: QueryClient;
  job: PluginUpdateJob;
}): void {
  trackPluginUpdate(args.job.id, true);
  setQueryDataOverInFlightFetch<PluginUpdateJob[]>(
    args.queryClient,
    pluginUpdateJobsQueryKey(),
    (current) => upsertPluginUpdateJobList(current, args.job),
  );
}

export function beginPluginUpdateJobTransaction(args: {
  queryClient: QueryClient;
  job: PluginUpdateJob;
}): PluginUpdateJobTransaction {
  const queryKey = pluginUpdateJobsQueryKey();
  void args.queryClient.cancelQueries({ queryKey });
  const previous = args.queryClient.getQueryData<PluginUpdateJob[]>(queryKey);
  const hadValue = previous !== undefined;

  trackPluginUpdate(args.job.id, true);
  args.queryClient.setQueryData<PluginUpdateJob[]>(queryKey, (current) =>
    upsertPluginUpdateJobList(current, args.job),
  );

  return { hadValue, jobId: args.job.id, previous };
}

export function rollbackPluginUpdateJobTransaction(args: {
  queryClient: QueryClient;
  transaction: PluginUpdateJobTransaction | undefined;
}): void {
  const { transaction } = args;

  if (transaction === undefined) return;
  trackPluginUpdate(transaction.jobId, false);
  const queryKey = pluginUpdateJobsQueryKey();

  if (!transaction.hadValue) {
    args.queryClient.removeQueries({ queryKey, exact: true });

    return;
  }

  args.queryClient.setQueryData(queryKey, transaction.previous);
}

export function clearPluginResourceQueries(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: ["plugin-resource"] });
}
