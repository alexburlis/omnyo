import { useContext, useEffect } from "react";
import type {
  InstalledPlugin,
  PluginCachePruneResponse,
  PluginSafeModeUpdateResponse,
  PluginSettingDescriptor,
  PluginSettingsResponse,
} from "@omnyo/server-contract";
import { pluginSettingsUpdateRequestSchema } from "@omnyo/server-contract";
import {
  QueryClientContext,
  queryOptions,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { appQueryClient } from "@/lib/app-query-client";
import { createPluginsClient } from "./plugin-client";
import {
  pluginListQueryKey,
  pluginSafeModeQueryKey,
  pluginSettingsViewQueryKey,
} from "./query-keys";

type FetchLike = typeof fetch;

type PluginProvenance = InstalledPlugin["provenance"];

interface PluginUpdateFailure {
  version: string;
  at: number | null;
  detail: string;
}

export interface PluginUpdateState {
  outcome: InstalledPlugin["updateState"]["outcome"] | null;
  detail: string | null;
  availableVersion: string | null;
  blockedVersion: string | null;
  blockedReasons: string[];
  lastCheckAt: number | null;
  lastFailure: PluginUpdateFailure | null;
}

export interface PluginListItem {
  id: string;
  rootDir: string;
  version: string;
  enabled: boolean;
  status: InstalledPlugin["status"];
  statusDetail: string | null;
  description: string | null;
  name: string | null;
  shortName: string | null;
  consolidatedInto?: string;
  icon: string | null;
  compactIconUrl: string | null;
  logoUrl: string | null;
  logoDarkUrl: string | null;
  hasSettings: boolean;
  handlerStats: InstalledPlugin["handlerStats"];
  services: InstalledPlugin["services"];
  schedules: InstalledPlugin["schedules"];
  cliCommand: InstalledPlugin["cliCommand"];
  capabilities: InstalledPlugin["capabilities"];
  app: InstalledPlugin["app"];
  provenance: PluginProvenance;
  removable: boolean;
  source: string;
  isOrphanedBuiltin: boolean;
  catalogEntryId: string | null;
  catalogMarketplaceName: string | null;
  categoryId?: InstalledPlugin["categoryId"];
  category?: string;
  publisherLabel: string | null;
  official: boolean;
  author?: InstalledPlugin["author"];
  repositoryUrl: string | null;
  sourceDisplay: string;
  updateState: PluginUpdateState;
}

export interface PluginListResult {
  plugins: PluginListItem[];
}

export function toEpochMs(
  value: number | string | null | undefined,
): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;

  if (typeof value === "string") {
    const parsed = Date.parse(value);

    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

export const EMPTY_PLUGIN_UPDATE_STATE: PluginUpdateState = {
  outcome: null,
  detail: null,
  availableVersion: null,
  blockedVersion: null,
  blockedReasons: [],
  lastCheckAt: null,
  lastFailure: null,
};

export function toPluginListItem(plugin: InstalledPlugin): PluginListItem {
  const state = plugin.updateState;

  return {
    id: plugin.id,
    rootDir: plugin.rootDir,
    version: plugin.version,
    enabled: plugin.enabled,
    status: plugin.status,
    statusDetail: plugin.statusDetail,
    description: plugin.description,
    name: plugin.name,
    shortName: plugin.shortName,
    ...(plugin.consolidatedInto === undefined
      ? {}
      : { consolidatedInto: plugin.consolidatedInto }),
    icon: plugin.icon,
    compactIconUrl: plugin.iconUrl,
    logoUrl: plugin.logoUrl,
    logoDarkUrl: plugin.logoDarkUrl,
    hasSettings: plugin.hasSettings,
    handlerStats: plugin.handlerStats,
    services: plugin.services,
    schedules: plugin.schedules,
    cliCommand: plugin.cliCommand,
    capabilities: plugin.capabilities,
    app: plugin.app,
    provenance: plugin.provenance,
    removable: plugin.removable,
    source: plugin.source,
    isOrphanedBuiltin: plugin.isOrphanedBuiltin,
    catalogEntryId: plugin.catalogEntryId ?? null,
    catalogMarketplaceName: plugin.catalogMarketplaceName ?? null,
    categoryId: plugin.categoryId,
    category: plugin.category,
    publisherLabel: plugin.publisherLabel,
    official: plugin.official,
    author: plugin.author ?? null,
    repositoryUrl: plugin.repositoryUrl,
    sourceDisplay: plugin.sourceDisplay,
    updateState: {
      outcome: state.outcome ?? null,
      detail: state.detail ?? null,
      availableVersion: state.availableVersion ?? null,
      blockedVersion: state.blockedVersion ?? null,
      blockedReasons: state.blockedReasons ?? [],
      lastCheckAt: toEpochMs(state.lastCheckAt),
      lastFailure:
        state.lastFailure === undefined
          ? null
          : {
              version: state.lastFailure.version,
              at: toEpochMs(state.lastFailure.at),
              detail: state.lastFailure.detail,
            },
    },
  };
}

const compactPluginListClients = new WeakSet<QueryClient>();

const fullPluginListRefreshes = new WeakMap<QueryClient, Promise<void>>();

export function markPluginListCompact(queryClient: QueryClient): void {
  compactPluginListClients.add(queryClient);
}

export function clearPluginListCompact(queryClient: QueryClient): void {
  compactPluginListClients.delete(queryClient);
}

export function isPluginListCompact(queryClient: QueryClient): boolean {
  return compactPluginListClients.has(queryClient);
}

export function isCompactInstalledPluginList(
  plugins: readonly InstalledPlugin[],
): boolean {
  return plugins.some(
    (plugin) => plugin.source === "" && plugin.rootDir === "",
  );
}

export async function fetchInstalledPlugins(
  fetchImpl: FetchLike,
  signal?: AbortSignal,
  queryClient?: QueryClient,
  options?: { bypassBootRead?: boolean },
): Promise<InstalledPlugin[]> {
  const result = await createPluginsClient(fetchImpl, options).list({ signal });

  if (queryClient !== undefined) {
    if (result.compact === true) markPluginListCompact(queryClient);
    else clearPluginListCompact(queryClient);
  }

  return result.plugins;
}

function refreshFullPluginList(queryClient: QueryClient): Promise<void> {
  const existing = fullPluginListRefreshes.get(queryClient);

  if (existing !== undefined) return existing;

  const pending = fetchInstalledPlugins(fetch, undefined, queryClient, {
    bypassBootRead: true,
  })
    .then((plugins) => {
      queryClient.setQueryData(pluginListQueryKey(true), plugins);
    })
    .catch(() => undefined)
    .finally(() => {
      if (fullPluginListRefreshes.get(queryClient) === pending) {
        fullPluginListRefreshes.delete(queryClient);
      }
    });

  fullPluginListRefreshes.set(queryClient, pending);

  return pending;
}

export type PluginSettingFieldDescriptor = PluginSettingDescriptor;

export interface PluginSettingsView {
  schema: Record<string, PluginSettingFieldDescriptor>;
  values: PluginSettingsResponse["values"];
}

async function fetchPluginSettingsView(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<PluginSettingsView | null> {
  try {
    const result = await createPluginsClient(fetchImpl).getSettings({
      pluginId,
    });

    return { schema: result.schema, values: result.values };
  } catch {
    return null;
  }
}

export async function updatePluginSettings(
  fetchImpl: FetchLike,
  pluginId: string,
  values: Record<string, unknown>,
): Promise<PluginSettingsView> {
  const request = pluginSettingsUpdateRequestSchema.parse({ values });

  const result = await createPluginsClient(fetchImpl).updateSettings({
    pluginId,
    values: request.values,
  });

  return { schema: result.schema, values: result.values };
}

export async function setPluginEnabled(
  fetchImpl: FetchLike,
  pluginId: string,
  enabled: boolean,
): Promise<void> {
  const plugins = createPluginsClient(fetchImpl);

  if (enabled) await plugins.enable({ pluginId });
  else await plugins.disable({ pluginId });
}

export async function reloadPlugin(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<void> {
  await createPluginsClient(fetchImpl).reload({ pluginId });
}

export async function removePlugin(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<void> {
  await createPluginsClient(fetchImpl).remove({ pluginId });
}

export async function setPluginSafeMode(
  fetchImpl: FetchLike,
  enabled: boolean,
): Promise<PluginSafeModeUpdateResponse> {
  return createPluginsClient(fetchImpl).experimental_setSafeMode({ enabled });
}

export async function prunePluginCache(
  fetchImpl: FetchLike,
): Promise<PluginCachePruneResponse> {
  return createPluginsClient(fetchImpl).experimental_pruneCache();
}

export function usePluginSafeMode(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: pluginSafeModeQueryKey(),
    queryFn: async ({ signal }) =>
      (await createPluginsClient(fetch).experimental_getSafeMode({ signal }))
        .enabled,
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
  });
}

export function pluginListQueryOptions(args: { enabled: boolean }) {
  return queryOptions({
    queryKey: pluginListQueryKey(true),
    queryFn: ({ client, signal }) =>
      fetchInstalledPlugins(fetch, signal, client),
    enabled: args.enabled,
    staleTime: 5 * 60_000,
  });
}

function selectPluginList(plugins: InstalledPlugin[]): PluginListResult {
  return { plugins: plugins.map(toPluginListItem) };
}

export function usePluginList(args: { enabled: boolean; full?: boolean }) {
  const contextClient = useContext(QueryClientContext);
  const effectiveClient = contextClient ?? appQueryClient;
  const fullRequested = args.full === true && args.enabled;

  const query = useQuery(
    {
      ...pluginListQueryOptions({
        enabled: contextClient !== undefined && args.enabled,
      }),
      select: selectPluginList,
    },
    effectiveClient,
  );

  useEffect(() => {
    if (!fullRequested) return;

    if (!isPluginListCompact(effectiveClient)) return;
    void refreshFullPluginList(effectiveClient);
  }, [effectiveClient, fullRequested, query.dataUpdatedAt]);

  return query;
}

export function pluginSettingsViewQueryOptions(
  pluginId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: pluginSettingsViewQueryKey(pluginId),
    queryFn: () => fetchPluginSettingsView(fetch, pluginId),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function usePluginSettingsView(
  pluginId: string,
  options: { enabled: boolean },
) {
  return useQuery(pluginSettingsViewQueryOptions(pluginId, options.enabled));
}
