// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import type {
  InstalledPlugin,
  PluginInstallJob,
  PluginMarketplace,
  PluginUpdateJob,
} from "@omnyo/server-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginCatalogSearchData } from "../queries/plugin-catalog-queries";
import {
  pluginCatalogSearchQueryKey,
  pluginInstallJobsQueryKey,
  pluginListQueryKey,
  pluginMarketplacesQueryKey,
  pluginSafeModeQueryKey,
  pluginSettingsViewQueryKey,
  pluginUpdateJobsQueryKey,
} from "../queries/query-keys";
import {
  applyAddedPluginMarketplace,
  applyRefreshedPluginMarketplaces,
  beginAddPluginMarketplaceTransaction,
  beginCancelPluginInstallJobTransaction,
  beginPluginEnabledTransaction,
  beginPluginInstallJobTransaction,
  beginPluginRemovalTransaction,
  beginPluginSafeModeTransaction,
  beginPluginSettingsUpdateTransaction,
  beginPluginUpdateJobTransaction,
  beginRefreshPluginMarketplacesTransaction,
  beginRemovePluginMarketplaceTransaction,
  rollbackPluginEnabledTransaction,
  rollbackPluginInstallJobTransaction,
  rollbackPluginMarketplacesTransaction,
  rollbackPluginRemovalTransaction,
  rollbackPluginSafeModeTransaction,
  rollbackPluginSettingsUpdateTransaction,
  rollbackPluginUpdateJobTransaction,
} from "./plugin-cache-owner";
import {
  makeCatalogPluginEntry,
  makeInstalledPlugin,
} from "@/test/fixtures/plugins";
import { isWatchedPluginUpdate } from "@/lib/plugin-update-tracking";

function createTestClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function makeMarketplace(
  overrides: Partial<PluginMarketplace> = {},
): PluginMarketplace {
  return {
    name: "acme-plugins",
    displayName: "Acme Plugins",
    description: null,
    official: false,
    sourceKind: "https",
    source: "https://acme.test/marketplace.json",
    subdirectory: null,
    resolvedCommit: null,
    entryCount: 2,
    lastRefreshAt: 1_700_000_000_000,
    lastAttemptAt: 1_700_000_000_000,
    lastError: null,
    ...overrides,
  };
}

describe("plugin-cache-owner optimistic transactions", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createTestClient();
    sessionStorage.clear();
  });

  afterEach(() => {
    queryClient.clear();
    sessionStorage.clear();
  });

  it("toggles plugin enabled state optimistically and rolls back cleanly without clobbering sibling toggles", () => {
    const alpha = makeInstalledPlugin({
      id: "alpha",
      enabled: true,
      status: "running",
    });

    const beta = makeInstalledPlugin({
      id: "beta",
      enabled: false,
      status: "disabled",
    });

    queryClient.setQueryData<InstalledPlugin[]>(pluginListQueryKey(true), [
      alpha,
      beta,
    ]);

    const txAlpha = beginPluginEnabledTransaction({
      queryClient,
      pluginId: "alpha",
      enabled: false,
    });

    const txBeta = beginPluginEnabledTransaction({
      queryClient,
      pluginId: "beta",
      enabled: true,
    });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([
      { ...alpha, enabled: false, status: "disabled" },
      { ...beta, enabled: true, status: "running" },
    ]);

    rollbackPluginEnabledTransaction({ queryClient, transaction: txAlpha });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([
      alpha,
      { ...beta, enabled: true, status: "running" },
    ]);

    rollbackPluginEnabledTransaction({ queryClient, transaction: txBeta });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([
      alpha,
      beta,
    ]);
  });

  it("removes a plugin from list and catalog search optimistically and rolls back", () => {
    const alpha = makeInstalledPlugin({ id: "alpha" });
    const beta = makeInstalledPlugin({ id: "beta" });
    queryClient.setQueryData(pluginListQueryKey(true), [alpha, beta]);

    const catalogData: PluginCatalogSearchData = {
      entries: [
        makeCatalogPluginEntry({ pluginId: "alpha", installed: true }),
        makeCatalogPluginEntry({ pluginId: "beta", installed: true }),
      ],
      collections: [],
      categories: [],
    };

    queryClient.setQueryData(pluginCatalogSearchQueryKey(""), catalogData);

    const tx = beginPluginRemovalTransaction({
      queryClient,
      pluginId: "alpha",
    });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([beta]);
    expect(
      queryClient
        .getQueryData<PluginCatalogSearchData>(pluginCatalogSearchQueryKey(""))
        ?.entries.map((entry) => [entry.pluginId, entry.installed]),
    ).toEqual([
      ["alpha", false],
      ["beta", true],
    ]);

    rollbackPluginRemovalTransaction({ queryClient, transaction: tx });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([
      alpha,
      beta,
    ]);
    expect(queryClient.getQueryData(pluginCatalogSearchQueryKey(""))).toEqual(
      catalogData,
    );
  });

  it("applies and rolls back safe mode cleanly whether cached or absent", () => {
    const txWhenAbsent = beginPluginSafeModeTransaction({
      queryClient,
      enabled: true,
    });

    expect(queryClient.getQueryData(pluginSafeModeQueryKey())).toBe(true);
    rollbackPluginSafeModeTransaction({
      queryClient,
      transaction: txWhenAbsent,
    });
    expect(queryClient.getQueryData(pluginSafeModeQueryKey())).toBeUndefined();

    queryClient.setQueryData(pluginSafeModeQueryKey(), false);

    const txWhenPresent = beginPluginSafeModeTransaction({
      queryClient,
      enabled: true,
    });

    expect(queryClient.getQueryData(pluginSafeModeQueryKey())).toBe(true);
    rollbackPluginSafeModeTransaction({
      queryClient,
      transaction: txWhenPresent,
    });
    expect(queryClient.getQueryData(pluginSafeModeQueryKey())).toBe(false);
  });

  it("updates plugin settings keys optimistically and rolls back only unchanged failing keys", () => {
    queryClient.setQueryData(pluginSettingsViewQueryKey("demo"), {
      schema: {
        greeting: { type: "string", label: "Greeting" },
        retries: { type: "number", label: "Retries" },
      },
      values: { greeting: "hello", retries: 2 },
    });

    const txGreeting = beginPluginSettingsUpdateTransaction({
      queryClient,
      pluginId: "demo",
      values: { greeting: "hi" },
    });

    beginPluginSettingsUpdateTransaction({
      queryClient,
      pluginId: "demo",
      values: { retries: 5 },
    });

    expect(
      queryClient.getQueryData(pluginSettingsViewQueryKey("demo")),
    ).toMatchObject({
      values: { greeting: "hi", retries: 5 },
    });

    rollbackPluginSettingsUpdateTransaction({
      queryClient,
      transaction: txGreeting,
    });

    expect(
      queryClient.getQueryData(pluginSettingsViewQueryKey("demo")),
    ).toMatchObject({
      values: { greeting: "hello", retries: 5 },
    });
  });

  it("adds, refreshes, and removes marketplaces optimistically with rollback and replacement", () => {
    const official = makeMarketplace({
      name: "omnyo-official",
      displayName: "Omnyo Official",
      official: true,
    });

    queryClient.setQueryData(pluginMarketplacesQueryKey(), [official]);

    const addTx = beginAddPluginMarketplaceTransaction({
      queryClient,
      source: "https://acme.test/marketplace.json",
      subdirectory: null,
    });

    const addedList = queryClient.getQueryData<PluginMarketplace[]>(
      pluginMarketplacesQueryKey(),
    );

    expect(addedList).toHaveLength(2);
    expect(addedList?.[1]?.name).toBe(addTx.optimisticName);

    const serverMarketplace = makeMarketplace();

    applyAddedPluginMarketplace({
      queryClient,
      marketplace: serverMarketplace,
      optimisticName: addTx.optimisticName,
    });

    expect(queryClient.getQueryData(pluginMarketplacesQueryKey())).toEqual([
      official,
      serverMarketplace,
    ]);

    const refreshTx = beginRefreshPluginMarketplacesTransaction({
      queryClient,
      name: "acme-plugins",
    });

    expect(
      queryClient.getQueryData<PluginMarketplace[]>(
        pluginMarketplacesQueryKey(),
      )?.[1]?.lastError,
    ).toBeNull();

    const updatedMarketplace = makeMarketplace({
      entryCount: 5,
      lastRefreshAt: 1_800_000_000_000,
    });

    applyRefreshedPluginMarketplaces({
      queryClient,
      results: [
        {
          name: "acme-plugins",
          ok: true,
          error: null,
          marketplace: updatedMarketplace,
        },
      ],
    });

    expect(queryClient.getQueryData(pluginMarketplacesQueryKey())).toEqual([
      official,
      updatedMarketplace,
    ]);

    const removeTx = beginRemovePluginMarketplaceTransaction({
      queryClient,
      name: "acme-plugins",
    });

    expect(queryClient.getQueryData(pluginMarketplacesQueryKey())).toEqual([
      official,
    ]);

    rollbackPluginMarketplacesTransaction({
      queryClient,
      transaction: removeTx,
    });

    expect(queryClient.getQueryData(pluginMarketplacesQueryKey())).toEqual([
      official,
      updatedMarketplace,
    ]);

    rollbackPluginMarketplacesTransaction({
      queryClient,
      transaction: refreshTx,
    });
    expect(queryClient.getQueryData(pluginMarketplacesQueryKey())).toEqual([
      official,
      updatedMarketplace,
    ]);
  });

  it("rolls back only the failed marketplace when writes overlap", () => {
    const key = pluginMarketplacesQueryKey();
    const first = makeMarketplace({ lastError: "offline" });
    const other = makeMarketplace({ name: "other" });
    queryClient.setQueryData(key, [first, other]);

    const refresh = beginRefreshPluginMarketplacesTransaction({
      queryClient,
      name: first.name,
    });

    const add = beginAddPluginMarketplaceTransaction({
      queryClient,
      source: "https://example.test/manifest.json",
      subdirectory: null,
    });

    const updated = { ...other, entryCount: 11 };
    applyRefreshedPluginMarketplaces({
      queryClient,
      results: [
        { name: other.name, marketplace: updated, ok: true, error: null },
      ],
    });
    rollbackPluginMarketplacesTransaction({
      queryClient,
      transaction: refresh,
    });
    expect(queryClient.getQueryData(key)).toEqual([
      first,
      updated,
      expect.objectContaining({ name: add.optimisticName }),
    ]);
    rollbackPluginMarketplacesTransaction({ queryClient, transaction: add });
    expect(queryClient.getQueryData(key)).toEqual([first, updated]);
  });

  it("rolls back refresh metadata by name when a preceding row disappears", () => {
    const key = pluginMarketplacesQueryKey();
    const first = makeMarketplace({ name: "first" });
    const second = makeMarketplace({ name: "second", lastError: "offline" });
    queryClient.setQueryData(key, [first, second]);

    const refresh = beginRefreshPluginMarketplacesTransaction({
      queryClient,
      name: second.name,
    });

    beginRemovePluginMarketplaceTransaction({ queryClient, name: first.name });
    queryClient.setQueryData<PluginMarketplace[]>(key, (rows) =>
      rows?.map((row) => ({ ...row, entryCount: 17 })),
    );
    rollbackPluginMarketplacesTransaction({
      queryClient,
      transaction: refresh,
    });
    expect(queryClient.getQueryData(key)).toEqual([
      { ...second, entryCount: 17 },
    ]);
  });

  it("provides immediate optimistic install and update job feedback and rolls back on failure", () => {
    const installJob: PluginInstallJob = {
      id: "install-1",
      target: {
        kind: "catalog",
        entryId: "notes",
        marketplace: "acme-plugins",
      },
      displayName: "Notes",
      state: "running",
    };

    const installTx = beginPluginInstallJobTransaction({
      queryClient,
      job: installJob,
    });

    expect(queryClient.getQueryData(pluginInstallJobsQueryKey())).toEqual([
      installJob,
    ]);

    const cancelTx = beginCancelPluginInstallJobTransaction({
      queryClient,
      jobId: "install-1",
    });

    expect(queryClient.getQueryData(pluginInstallJobsQueryKey())).toEqual([
      { ...installJob, state: "cancelling" },
    ]);

    rollbackPluginInstallJobTransaction({
      queryClient,
      transaction: cancelTx,
    });

    expect(queryClient.getQueryData(pluginInstallJobsQueryKey())).toEqual([
      installJob,
    ]);

    rollbackPluginInstallJobTransaction({
      queryClient,
      transaction: installTx,
    });

    expect(
      queryClient.getQueryData(pluginInstallJobsQueryKey()),
    ).toBeUndefined();

    const updateJob: PluginUpdateJob = {
      id: "update-1",
      pluginId: "notes",
      displayName: "Notes",
      state: "queued",
    };

    const updateTx = beginPluginUpdateJobTransaction({
      queryClient,
      job: updateJob,
    });

    expect(queryClient.getQueryData(pluginUpdateJobsQueryKey())).toEqual([
      updateJob,
    ]);
    expect(isWatchedPluginUpdate("update-1")).toBe(true);

    rollbackPluginUpdateJobTransaction({
      queryClient,
      transaction: updateTx,
    });

    expect(
      queryClient.getQueryData(pluginUpdateJobsQueryKey()),
    ).toBeUndefined();
    expect(isWatchedPluginUpdate("update-1")).toBe(false);
  });
});
