import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  PLUGIN_CATALOG_CATEGORIES as BUILTIN_DISCOVERY_CATEGORIES,
  derivePluginId,
  pluginPackageJsonSchema,
  type PluginMarketplaceCategory,
} from "@omnyo/domain";
import { readPluginPackageJsonFile } from "@omnyo/plugin-build";
import { z } from "zod";
import {
  deletePluginMarketplace,
  getPluginMarketplace,
  getPluginMarketplaceIcon,
  listInstalledPlugins,
  listInstalledPluginsFromMarketplace,
  listPluginMarketplaces,
  recordPluginMarketplaceRefreshFailure,
  replacePluginMarketplaceIcons,
  setInstalledPluginDirectProvenance,
  upsertPluginMarketplace,
  type DbConnection,
  type InstalledPluginRow,
  type PluginMarketplaceRow,
} from "@omnyo/db";
import {
  type InstalledPlugin,
  type PluginCatalogAuthor,
  type PluginCatalogCollection,
  type PluginCatalogCollectionMembership,
  type PluginCatalogInstallPlan,
  type PluginCatalogResolvedSource,
  type PluginCatalogSearchResult,
  type PluginCatalogStatus,
  type PluginMarketplace,
  type PluginMarketplaceRefreshResult,
} from "@omnyo/server-contract";
import { brandingAssetHash } from "../plugins/app-bundle.js";
import {
  builtinPluginSource,
  listBundledPluginRegistrations,
  type BundledPluginRegistration,
} from "../plugins/builtin-registry.js";
import { readPluginMetadata } from "../plugins/manifest.js";
import type { PluginService } from "../plugins/plugin-service.js";
import {
  SERVER_MOVE_FROZEN_RETRY_MS,
  isServerMoveFrozen,
} from "../server-move/freeze-state.js";
import {
  evaluateCompatibility,
  listGitSemverTags,
  resolveGitRef,
  selectGitSemverTag,
} from "../plugins/update-resolver.js";
import { fetchMarketplaceIcons } from "./marketplace-icons.js";
import {
  marketplaceErrorMessage,
  publicMarketplaceFetch,
  type MarketplaceFetch,
} from "./marketplace-http.js";
import {
  BUNDLED_MARKETPLACE_NAME,
  catalogEntryMetadata,
  entryIconName,
  entryIconTinted,
  entryRepositoryUrl,
  entryOverview,
  entrySourceDisplay,
  isBundledMarketplaceEntry,
  marketplaceCollections,
  marketplaceRowIconBase,
  parseStoredMarketplaceManifest,
  resolvedEntrySource,
  type MarketplaceEntry,
  type MarketplaceManifest,
} from "./marketplace-manifest.js";
import {
  marketplaceSourceColumns,
  marketplaceSourceDisplay,
  marketplaceSourceFromRow,
  materializeMarketplace,
  parseMarketplaceSource,
} from "./marketplace-source.js";
import { loadBundledMarketplace } from "./bundled-marketplace.js";
import { marketplacePublisherLabel } from "./marketplace-publishers.js";
import { createKeyedLock } from "../lib/async-deduper.js";

const MARKETPLACE_REFRESH_INTERVAL_MS = 2 * 60 * 60 * 1_000;

const BUNDLED_ICON_CONTENT_TYPE = "image/svg+xml";

interface PluginCatalogIcon {
  bytes: Buffer;
  contentType: string;
  hash: string;
}

export interface PluginCatalogEntrySelector {
  entryId: string;
  marketplace?: string;
}

interface PluginCatalogInstallInput extends PluginCatalogEntrySelector {
  confirmedSource?: PluginCatalogResolvedSource;
}

export interface PluginCatalogService {
  status(): PluginCatalogStatus;
  refreshMarketplaces(args?: {
    name?: string;
    attemptedAt?: number;
  }): Promise<PluginMarketplaceRefreshResult[]>;
  search(query: string): Promise<PluginCatalogSearchResult[]>;
  collections(): PluginCatalogCollection[];
  categories(): PluginMarketplaceCategory[];
  installPlan(
    selector: PluginCatalogEntrySelector,
  ): Promise<PluginCatalogInstallPlan>;
  install(input: PluginCatalogInstallInput): Promise<InstalledPlugin>;
  describeEntry(selector: PluginCatalogEntrySelector): {
    entryId: string;
    marketplace: string;
    displayName: string;
  };
  icon(
    marketplace: string,
    entryId: string,
  ): Promise<PluginCatalogIcon | undefined>;
  listMarketplaces(): PluginMarketplace[];
  addMarketplace(input: {
    source: string;
    subdirectory: string | null;
  }): Promise<PluginMarketplace>;
  removeMarketplace(name: string): Promise<{ convertedPluginIds: string[] }>;
  startPeriodicRefresh(): void;
  stopPeriodicRefresh(): void;
}

type ResolvedCatalogEntry = {
  row: PluginMarketplaceRow;
  entry: MarketplaceEntry;
};

interface ReservedCollectionIndex {
  catalogsByMarketplace: ReadonlyMap<string, MarketplaceManifest>;
  collections: readonly PluginCatalogCollection[];
  categories: readonly PluginMarketplaceCategory[];
  membershipsByEntry: ReadonlyMap<
    string,
    readonly PluginCatalogCollectionMembership[]
  >;
}

export function createPluginCatalogService(deps: {
  db: DbConnection;
  appVersion: string;
  dataDir: string;
  plugins: Pick<
    PluginService,
    "installOfficialPlugin" | "installCatalogPlugin" | "resolveCatalogNpmSource"
  >;
  bundledPlugins?: readonly BundledPluginRegistration[];
  consolidatedInto?: (id: string) => string | undefined;
  fetch?: MarketplaceFetch;
  notifyCatalogChanged?: () => void;
  warn?: (message: string) => void;
}): PluginCatalogService {
  const bundledPlugins =
    deps.bundledPlugins ?? listBundledPluginRegistrations();

  const fetchMarketplace = deps.fetch ?? publicMarketplaceFetch;
  const stagingDir = join(deps.dataDir, "marketplaces", "staging");
  let stagingReady: Promise<void> | null = null;

  function prepareMarketplaceStaging(): Promise<void> {
    if (stagingReady === null) {
      stagingReady = rm(stagingDir, { recursive: true, force: true }).then(
        async () => {
          await mkdir(stagingDir, { recursive: true });
        },
      );
    }

    return stagingReady;
  }

  seedBundledMarketplace(Date.now());
  let reservedCollections = buildReservedCollectionIndex();

  const withLock = createKeyedLock<string>();
  const ADD_LOCK_KEY = "\0add";
  let cancelPeriodic: (() => void) | null = null;
  let periodicStopped = true;

  function seedBundledMarketplace(refreshedAt: number): void {
    const bundled = loadBundledMarketplace(bundledPlugins);
    upsertPluginMarketplace(deps.db, {
      name: BUNDLED_MARKETPLACE_NAME,
      sourceKind: "path",
      manifestUrl: bundled.directory,
      sourceGitRef: null,
      sourceGitSubdirectory: null,
      sourceGitCommit: null,
      manifestJson: bundled.manifestJson,
      etag: null,
      lastModified: null,
      lastSuccessfulRefreshAt: refreshedAt,
      lastAttemptedRefreshAt: refreshedAt,
      lastError: null,
    });
  }

  function requireRow(name: string): PluginMarketplaceRow {
    const row = getPluginMarketplace(deps.db, name);

    if (row === undefined) throw new Error(`unknown marketplace "${name}"`);

    return row;
  }

  function catalogOf(row: PluginMarketplaceRow): MarketplaceManifest | null {
    try {
      return parseStoredMarketplaceManifest(row, deps.warn);
    } catch (error) {
      deps.warn?.(marketplaceErrorMessage(error));

      return null;
    }
  }

  function orderedMarketplaces(): PluginMarketplaceRow[] {
    return listPluginMarketplaces(deps.db).sort((left, right) => {
      const rankDifference =
        marketplaceRank(left.name) - marketplaceRank(right.name);

      return rankDifference || left.name.localeCompare(right.name);
    });
  }

  function marketplaceView(row: PluginMarketplaceRow): PluginMarketplace {
    const catalog = catalogOf(row);

    return {
      name: row.name,
      displayName: catalog?.displayName ?? row.name,
      description: catalog?.description ?? null,
      official: isReservedMarketplace(row.name),
      sourceKind: row.sourceKind,
      source: marketplaceSourceDisplay(marketplaceSourceFromRow(row)),
      subdirectory: row.sourceGitSubdirectory,
      resolvedCommit: row.sourceGitCommit,
      entryCount: catalog?.plugins.length ?? 0,
      lastRefreshAt: row.lastSuccessfulRefreshAt,
      lastAttemptAt: row.lastAttemptedRefreshAt,
      lastError: row.lastError,
    };
  }

  function buildReservedCollectionIndex(
    overrides: ReadonlyMap<string, MarketplaceManifest> = new Map(),
  ): ReservedCollectionIndex {
    const catalogsByMarketplace = new Map<string, MarketplaceManifest>();
    const collectionsByKey = new Map<string, PluginCatalogCollection>();

    const membershipsByEntry = new Map<
      string,
      PluginCatalogCollectionMembership[]
    >();

    const marketplacesByExposedId = new Map<string, string>();

    for (const row of orderedMarketplaces()) {
      if (!isReservedMarketplace(row.name)) continue;
      const catalog = overrides.get(row.name) ?? catalogOf(row);

      if (catalog === null) continue;
      catalogsByMarketplace.set(row.name, catalog);

      for (const collection of marketplaceCollections(catalog)) {
        const existingMarketplace = marketplacesByExposedId.get(collection.id);

        if (existingMarketplace !== undefined) {
          throw new Error(
            `duplicate reserved marketplace collection id "${collection.id}" in "${existingMarketplace}" and "${row.name}"`,
          );
        }

        marketplacesByExposedId.set(collection.id, row.name);
        const collectionKey = catalogEntryKey(row.name, collection.id);
        collectionsByKey.set(collectionKey, collection);
        collection.pluginIds.forEach((pluginId, rank) => {
          const entryKey = catalogEntryKey(row.name, pluginId);
          const memberships = membershipsByEntry.get(entryKey) ?? [];
          memberships.push({ id: collection.id, rank });
          membershipsByEntry.set(entryKey, memberships);
        });
      }
    }

    const categoriesById = new Map<string, PluginMarketplaceCategory>();

    for (const category of BUILTIN_DISCOVERY_CATEGORIES) {
      if (!categoriesById.has(category.id)) {
        categoriesById.set(category.id, category);
      }
    }

    return {
      catalogsByMarketplace,
      collections: [...collectionsByKey.values()],
      categories: [...categoriesById.values()],
      membershipsByEntry,
    };
  }

  function compatibilityProblem(ranges: {
    coreEngineRange: string | undefined;
    sdkRange: string | undefined;
  }): string | null {
    const compatibility = evaluateCompatibility({
      coreEngineRange: ranges.coreEngineRange,
      sdkRange: ranges.sdkRange,
      appVersion: deps.appVersion,
    });

    return compatibility.effective.length === 0
      ? null
      : compatibility.effective.map((problem) => problem.message).join("; ");
  }

  function entryMetadata(entry: BundledPluginRegistration) {
    return readPluginMetadata(entry.rootDir).catch((error: unknown) => {
      deps.warn?.(
        `official plugin ${entry.name} is unavailable: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      return null;
    });
  }

  type Metadata = Awaited<ReturnType<typeof readPluginMetadata>>;

  type Listing =
    | { kind: "discovered"; files: string[] }
    | { kind: "verified"; files: string[]; stamps: string[]; data: Metadata };

  const searchMetadata = new WeakMap<MarketplaceEntry, Listing>();

  async function fileStamps(files: string[]) {
    try {
      return await Promise.all(
        files.map(async (path) => {
          const file = await stat(path, { bigint: true });

          return [
            file.dev,
            file.ino,
            file.size,
            file.mtimeNs,
            file.ctimeNs,
          ].join("/");
        }),
      );
    } catch {
      return null;
    }
  }

  async function metadataForSearch(
    entry: MarketplaceEntry,
    bundled: BundledPluginRegistration,
  ) {
    const cached = searchMetadata.get(entry);
    const before = cached ? await fileStamps(cached.files) : null;

    if (cached?.kind === "verified" && isDeepStrictEqual(before, cached.stamps))
      return cached.data;

    const data = await entryMetadata(bundled);

    if (!data) {
      searchMetadata.delete(entry);

      return null;
    }

    const files = data.files;

    searchMetadata.set(
      entry,
      before &&
        isDeepStrictEqual(cached?.files, files) &&
        isDeepStrictEqual(before, await fileStamps(files))
        ? { kind: "verified", files, stamps: before, data }
        : { kind: "discovered", files },
    );

    return data;
  }

  async function requireBundledManifest(bundled: BundledPluginRegistration) {
    const manifest = (await entryMetadata(bundled))?.manifest ?? null;

    if (manifest === null) {
      throw new Error(
        `official plugin "${bundled.name}" is unavailable in this build`,
      );
    }

    return {
      manifest,
      problem: compatibilityProblem({
        coreEngineRange: manifest.coreEngineRange,
        sdkRange: manifest.pluginSdkRange,
      }),
    };
  }

  function entryIconAssetUrl(
    marketplace: string,
    entryId: string,
    contentHash: string,
  ): string {
    return `/api/v1/plugin-catalog/icons/${encodeURIComponent(marketplace)}/${encodeURIComponent(entryId)}?h=${contentHash}`;
  }

  function entryIconAsset(
    marketplace: string,
    entryId: string,
  ): { iconUrl: string | null; iconTinted: boolean } {
    const icon = getPluginMarketplaceIcon(deps.db, marketplace, entryId);

    return icon === undefined
      ? { iconUrl: null, iconTinted: false }
      : {
          iconUrl: entryIconAssetUrl(marketplace, entryId, icon.contentHash),
          iconTinted: entryIconTinted(icon.contentType),
        };
  }

  async function catalogSearchResult(args: {
    query: string;
    entry: MarketplaceEntry;
    row: PluginMarketplaceRow;
    catalog: MarketplaceManifest;
    installedEntryIds: ReadonlySet<string>;
    installedPlugin: InstalledPluginRow | undefined;
    collections: readonly PluginCatalogCollectionMembership[];
  }): Promise<PluginCatalogSearchResult | null> {
    const { entry, row, catalog, installedPlugin } = args;
    const official = isReservedMarketplace(row.name);
    const bundled = bundledRegistration(entry);

    const bundle =
      bundled === undefined ? null : await metadataForSearch(entry, bundled);

    const manifest = bundle?.manifest ?? null;

    if (bundled !== undefined && manifest === null) return null;
    const pluginId = bundled?.pluginId ?? entry.id;
    const entryId = bundled?.name ?? entry.id;

    const displayName = manifest?.name ?? entry.displayName;
    const description = manifest?.description ?? entry.description;

    const metadata = catalogEntryMetadata({
      manifest: catalog,
      entry,
      base: marketplaceRowIconBase(row),
    });

    if (
      args.query.length > 0 &&
      ![
        entryId,
        pluginId,
        displayName,
        description,
        metadata.category ?? "",
        catalog.displayName,
        ...(entry.tags ?? []),
        ...(manifest?.providerCatalog.flatMap(({ id, displayName }) => [
          id,
          displayName,
        ]) ?? []),
        ...(manifest?.keywords.flatMap((keyword) => [
          keyword,
          keyword.replaceAll("-", " "),
        ]) ?? []),
      ].some((term) => term.toLowerCase().includes(args.query))
    )
      return null;

    const iconAsset =
      bundled === undefined
        ? entryIconAsset(row.name, entry.id)
        : !bundle?.compactIcon
          ? { iconUrl: null, iconTinted: false }
          : {
              iconUrl: entryIconAssetUrl(
                row.name,
                entryId,
                brandingAssetHash(bundle.compactIcon),
              ),
              iconTinted: true,
            };

    const compatibility =
      manifest === null
        ? null
        : compatibilityProblem({
            coreEngineRange: manifest.coreEngineRange,
            sdkRange: manifest.pluginSdkRange,
          });

    const overview = entryOverview(entry, deps.warn);

    const installed =
      args.installedEntryIds.has(catalogEntryKey(row.name, entryId)) ||
      (installedPlugin !== undefined &&
        (installedPluginMayComeFromEntry(installedPlugin, entry) ||
          (bundled !== undefined &&
            (await localPluginMatchesBundled(installedPlugin, bundled)))));

    return {
      entryId,
      pluginId,
      displayName,
      description,
      icon: manifest?.branding.icon ?? entryIconName(entry),
      ...iconAsset,
      ...metadata,
      ...(overview === undefined ? {} : { overview }),
      collections: [...args.collections],
      source: entrySourceDisplay(entry),
      repositoryUrl:
        bundled === undefined
          ? entryRepositoryUrl(entry)
          : (manifest?.repositoryUrl ?? null),
      marketplace: row.name,
      marketplaceDisplayName: catalog.displayName,
      publisherKey: row.name,
      publisherLabel: marketplacePublisherLabel({
        marketplaceName: row.name,
        displayName: catalog.displayName,
      }),
      official,
      author: entryAuthor(entry),
      installed,
      installedByDefault: bundled?.autoInstall ?? false,
      conflictingInstallSource:
        installed || installedPlugin === undefined
          ? null
          : installedPlugin.source,
      compatible: compatibility === null,
      incompatibleReason: compatibility,
    };
  }

  function bundledRegistration(
    entry: MarketplaceEntry,
  ): BundledPluginRegistration | undefined {
    if (!isBundledMarketplaceEntry(entry)) return undefined;

    return bundledPlugins.find(
      (plugin) => plugin.name === entry.source.bundled.plugin,
    );
  }

  function rejectBundledIdCollisions(catalog: MarketplaceManifest): {
    catalog: MarketplaceManifest;
    error: string | null;
  } {
    const bundledIds = new Set(bundledPlugins.map((plugin) => plugin.pluginId));

    const colliding = catalog.plugins.filter((entry) =>
      bundledIds.has(entry.id),
    );

    if (colliding.length === 0) return { catalog, error: null };
    const ids = colliding.map((entry) => entry.id).join(", ");
    const filteredCatalog = structuredClone(catalog);

    for (const collidingEntry of colliding) {
      const index = filteredCatalog.plugins.findIndex(
        (entry) => entry.id === collidingEntry.id,
      );

      if (index >= 0) filteredCatalog.plugins.splice(index, 1);
    }

    return {
      catalog: filteredCatalog,
      error: `dropped ${colliding.length} catalog ${colliding.length === 1 ? "entry" : "entries"} whose id matches a bundled plugin: ${ids}`,
    };
  }

  async function performRefresh(
    row: PluginMarketplaceRow,
    attemptedAt: number,
  ): Promise<void> {
    if (row.name === BUNDLED_MARKETPLACE_NAME) {
      seedBundledMarketplace(attemptedAt);
      reservedCollections = buildReservedCollectionIndex();
      deps.notifyCatalogChanged?.();

      return;
    }

    let collisionError: string | null = null;
    const source = marketplaceSourceFromRow(row);

    if (source.kind === "git") await prepareMarketplaceStaging();

    const materialized = await materializeMarketplace({
      source,
      cached: {
        manifestJson: row.manifestJson,
        etag: row.etag,
        lastModified: row.lastModified,
        commit: row.sourceGitCommit,
      },
      stagingDir,
      fetch: fetchMarketplace,
      ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    });

    try {
      if (materialized.catalog.name !== row.name) {
        throw new Error(
          `invalid marketplace manifest: expected name "${row.name}", got ${JSON.stringify(materialized.catalog.name)}`,
        );
      }

      const rejection = rejectBundledIdCollisions(materialized.catalog);
      const catalog = rejection.catalog;

      const nextReservedCollections = isReservedMarketplace(row.name)
        ? buildReservedCollectionIndex(new Map([[row.name, catalog]]))
        : null;

      collisionError = rejection.error;

      if (collisionError !== null) {
        deps.warn?.(`marketplace ${row.name} refresh ${collisionError}`);
      }

      const manifestJson =
        collisionError === null
          ? materialized.manifestJson
          : JSON.stringify(catalog);

      const icons = await fetchMarketplaceIcons({
        db: deps.db,
        marketplaceName: row.name,
        base: materialized.iconBase,
        entries: catalog.plugins,
        onlyMissing: materialized.unchanged,
        fetch: fetchMarketplace,
        ...(deps.warn === undefined ? {} : { warn: deps.warn }),
      });

      deps.db.transaction((tx) => {
        upsertPluginMarketplace(tx, {
          name: row.name,
          ...marketplaceSourceColumns(source),
          sourceGitCommit: materialized.commit,
          manifestJson,
          etag: materialized.etag,
          lastModified: materialized.lastModified,
          lastSuccessfulRefreshAt: attemptedAt,
          lastAttemptedRefreshAt: attemptedAt,
          lastError: collisionError,
        });
        replacePluginMarketplaceIcons(tx, row.name, icons);
      });

      if (nextReservedCollections !== null) {
        reservedCollections = nextReservedCollections;
      }

      deps.notifyCatalogChanged?.();
    } finally {
      await materialized.dispose();
    }
  }

  async function refreshOne(
    name: string,
    attemptedAt: number,
  ): Promise<PluginMarketplaceRefreshResult> {
    return withLock(name, async () => {
      const row = requireRow(name);

      try {
        await performRefresh(row, attemptedAt);

        return {
          name,
          ok: true,
          error: null,
          marketplace: marketplaceView(requireRow(name)),
        };
      } catch (error) {
        const message = marketplaceErrorMessage(error);
        recordPluginMarketplaceRefreshFailure(
          deps.db,
          name,
          attemptedAt,
          message,
        );

        return {
          name,
          ok: false,
          error: message,
          marketplace: marketplaceView(requireRow(name)),
        };
      }
    });
  }

  async function refreshMarketplaces(args?: {
    name?: string;
    attemptedAt?: number;
  }): Promise<PluginMarketplaceRefreshResult[]> {
    const attemptedAt = args?.attemptedAt ?? Date.now();

    if (args?.name !== undefined) {
      requireRow(args.name);

      return [await refreshOne(args.name, attemptedAt)];
    }

    const results: PluginMarketplaceRefreshResult[] = [];

    for (const row of orderedMarketplaces()) {
      results.push(await refreshOne(row.name, attemptedAt));
    }

    return results;
  }

  function scheduleNextPeriodicRefresh(): void {
    if (periodicStopped) return;
    cancelPeriodic?.();

    const attempts = orderedMarketplaces()
      .filter((row) => !isReservedMarketplace(row.name))
      .map((row) => row.lastAttemptedRefreshAt);

    const delay =
      attempts.length === 0
        ? MARKETPLACE_REFRESH_INTERVAL_MS
        : attempts.includes(null)
          ? 0
          : Math.max(
              0,
              MARKETPLACE_REFRESH_INTERVAL_MS -
                Math.max(
                  0,
                  Date.now() -
                    Math.min(
                      ...attempts.filter(
                        (attempt): attempt is number => attempt !== null,
                      ),
                    ),
                ),
            );

    schedulePeriodicRefresh(delay);
  }

  function schedulePeriodicRefresh(delay: number): void {
    const timer = setTimeout(runPeriodicRefresh, delay);
    timer.unref();
    cancelPeriodic = () => clearTimeout(timer);
  }

  function runPeriodicRefresh(): void {
    if (periodicStopped) return;
    cancelPeriodic = null;

    if (isServerMoveFrozen(deps.db)) {
      schedulePeriodicRefresh(SERVER_MOVE_FROZEN_RETRY_MS);

      return;
    }

    void refreshMarketplaces()
      .then((results) => {
        for (const result of results) {
          if (result.ok) continue;
          deps.warn?.(
            `periodic ${result.name} catalog refresh failed: ${result.error ?? "unknown error"}`,
          );
        }
      })
      .catch((error: unknown) => {
        deps.warn?.(
          `periodic catalog refresh failed: ${marketplaceErrorMessage(error)}`,
        );
      })
      .finally(scheduleNextPeriodicRefresh);
  }

  function resolveEntry(
    selector: PluginCatalogEntrySelector,
  ): ResolvedCatalogEntry {
    const { entryId } = selector;

    if (selector.marketplace !== undefined) {
      const row = requireRow(selector.marketplace);

      const entry = catalogOf(row)?.plugins.find((candidate) =>
        entryMatchesSelector(candidate, entryId),
      );

      if (entry !== undefined) return { row, entry };
      throw new Error(
        `unknown marketplace entry "${entryId}@${selector.marketplace}"`,
      );
    }

    const matches: { row: PluginMarketplaceRow; entry: MarketplaceEntry }[] =
      [];

    for (const row of orderedMarketplaces()) {
      const entry = catalogOf(row)?.plugins.find((candidate) =>
        entryMatchesSelector(candidate, entryId),
      );

      if (entry !== undefined) matches.push({ row, entry });
    }

    if (matches.length > 1) {
      const choices = matches
        .map((match) => `${entryId}@${match.row.name}`)
        .join(", ");

      throw new Error(
        `"${entryId}" is listed by several marketplaces; install one of: ${choices}`,
      );
    }

    const only = matches[0];

    if (only !== undefined) return only;
    throw new Error(`unknown plugin catalog entry "${entryId}"`);
  }

  function entryMatchesSelector(
    entry: MarketplaceEntry,
    entryId: string,
  ): boolean {
    return (
      entry.id === entryId ||
      (isBundledMarketplaceEntry(entry) &&
        entry.source.bundled.plugin === entryId)
    );
  }

  async function resolveGitEntrySource(
    git: Extract<MarketplaceEntry["source"], { git: unknown }>["git"],
  ): Promise<PluginCatalogResolvedSource> {
    const base = gitSourceView(git);

    try {
      if ("ref" in git) {
        const resolved = await resolveGitRef({ url: git.url, ref: git.ref });

        return resolved.outcome === "resolved"
          ? { ...base, resolvedCommit: resolved.commit }
          : { ...base, unresolvedReason: resolved.detail };
      }

      const tagPrefix = git.tagPrefix ?? "";
      const tags = await listGitSemverTags({ url: git.url, tagPrefix });
      const selected = selectGitSemverTag({ tags, range: git.range });

      return selected === null
        ? {
            ...base,
            unresolvedReason: `no release tag of ${git.url} matches ${git.range}`,
          }
        : {
            ...base,
            resolvedTag: selected.tag,
            resolvedCommit: selected.commit,
          };
    } catch (error) {
      return { ...base, unresolvedReason: marketplaceErrorMessage(error) };
    }
  }

  async function resolveNpmEntrySource(
    npm: Extract<MarketplaceEntry["source"], { npm: unknown }>["npm"],
  ): Promise<PluginCatalogResolvedSource> {
    const base = npmSourceView(npm);

    try {
      const resolved = await deps.plugins.resolveCatalogNpmSource({
        packageName: npm.package,
        ...(npm.registry === undefined ? {} : { registry: npm.registry }),
        requestedSpec: npm.range ?? npm.tag ?? "",
        specKind:
          npm.range !== undefined
            ? "range"
            : npm.tag !== undefined
              ? "tag"
              : "default",
      });

      if (resolved.outcome === "unavailable") {
        return { ...base, unresolvedReason: resolved.detail };
      }

      return {
        ...base,
        resolvedVersion: resolved.version,
        ...(resolved.integrity.length === 0
          ? {}
          : { resolvedIntegrity: resolved.integrity }),
      };
    } catch (error) {
      return { ...base, unresolvedReason: marketplaceErrorMessage(error) };
    }
  }

  async function resolvedEntrySourceView(
    entry: MarketplaceEntry,
  ): Promise<PluginCatalogResolvedSource> {
    if ("bundled" in entry.source) {
      throw new Error("a bundled marketplace entry has no remote source");
    }

    if ("npm" in entry.source) return resolveNpmEntrySource(entry.source.npm);

    return resolveGitEntrySource(entry.source.git);
  }

  type ConfirmedEntryBinding =
    | { kind: "git"; commit: string }
    | { kind: "npm"; version: string; integrity: string | undefined };

  async function installMarketplaceEntry(
    row: PluginMarketplaceRow,
    entry: MarketplaceEntry,
    binding: ConfirmedEntryBinding,
  ): Promise<InstalledPlugin> {
    if (isBundledMarketplaceEntry(entry)) {
      throw new Error("a bundled marketplace entry must install from disk");
    }

    const resolved = resolvedEntrySource(entry);

    return deps.plugins.installCatalogPlugin({
      marketplace: row.name,
      entryId: entry.id,
      pluginId: entry.id,
      source: resolved.source,
      selection: resolved.selection,
      ...(resolved.npmRegistry === undefined
        ? {}
        : { npmRegistry: resolved.npmRegistry }),
      ...(binding.kind === "git" ? { expectedGitCommit: binding.commit } : {}),
      ...(binding.kind === "npm"
        ? {
            expectedNpmVersion: binding.version,
            ...(binding.integrity === undefined
              ? {}
              : { expectedNpmIntegrity: binding.integrity }),
          }
        : {}),
    });
  }

  async function confirmedThirdPartySource(args: {
    entry: MarketplaceEntry;
    confirmed: PluginCatalogResolvedSource | undefined;
  }): Promise<ConfirmedEntryBinding> {
    if (args.confirmed === undefined) {
      throw new Error(
        "install refused: confirm the third-party marketplace source first",
      );
    }

    const current = await resolvedEntrySourceView(args.entry);

    if (!isDeepStrictEqual(current, args.confirmed)) {
      throw new Error(
        "install refused: the marketplace source changed after confirmation; review it again",
      );
    }

    if (current.kind === "npm") {
      if (current.resolvedVersion === undefined) {
        throw new Error(
          `install refused: the npm source could not be resolved (${current.unresolvedReason ?? "no version"})`,
        );
      }

      return {
        kind: "npm",
        version: current.resolvedVersion,
        integrity: current.resolvedIntegrity,
      };
    }

    if (current.resolvedCommit === undefined) {
      throw new Error(
        `install refused: the git source could not be resolved (${current.unresolvedReason ?? "no commit"})`,
      );
    }

    return { kind: "git", commit: current.resolvedCommit };
  }

  return {
    status() {
      const marketplaceEntryCount = orderedMarketplaces().reduce(
        (total, row) => total + (catalogOf(row)?.plugins.length ?? 0),
        0,
      );

      return {
        pluginCount: marketplaceEntryCount,
        includedPluginCount: bundledPlugins.filter(
          (plugin) => plugin.autoInstall,
        ).length,
        optionalPluginCount:
          marketplaceEntryCount -
          bundledPlugins.filter((plugin) => plugin.autoInstall).length,
      };
    },

    refreshMarketplaces,

    async icon(marketplace, entryId) {
      const row = getPluginMarketplaceIcon(deps.db, marketplace, entryId);

      if (row !== undefined) {
        return {
          bytes: row.bytes,
          contentType: row.contentType,
          hash: row.contentHash,
        };
      }

      if (marketplace !== BUNDLED_MARKETPLACE_NAME) return undefined;
      const catalog = catalogOf(requireRow(BUNDLED_MARKETPLACE_NAME));

      const entry = catalog?.plugins.find((candidate) =>
        entryMatchesSelector(candidate, entryId),
      );

      const bundled =
        entry === undefined ? undefined : bundledRegistration(entry);

      if (bundled === undefined) return undefined;
      const bytes = (await entryMetadata(bundled))?.compactIcon;

      return bytes
        ? {
            bytes,
            contentType: BUNDLED_ICON_CONTENT_TYPE,
            hash: brandingAssetHash(bytes),
          }
        : undefined;
    },

    listMarketplaces() {
      return orderedMarketplaces().map(marketplaceView);
    },

    collections() {
      return [...reservedCollections.collections];
    },

    categories() {
      return [...reservedCollections.categories];
    },

    async addMarketplace(input) {
      return withLock(ADD_LOCK_KEY, async () => {
        const source = parseMarketplaceSource(input.source, input.subdirectory);

        if (source.kind === "git") await prepareMarketplaceStaging();

        const materialized = await materializeMarketplace({
          source,
          cached: null,
          stagingDir,
          fetch: fetchMarketplace,
          ...(deps.warn === undefined ? {} : { warn: deps.warn }),
        });

        try {
          const name = materialized.catalog.name;

          if (isReservedMarketplace(name)) {
            throw new Error(
              `marketplace name "${name}" is reserved for a marketplace that ships with Omnyo`,
            );
          }

          if (getPluginMarketplace(deps.db, name) !== undefined) {
            throw new Error(`marketplace "${name}" is already added`);
          }

          const icons = await fetchMarketplaceIcons({
            db: deps.db,
            marketplaceName: name,
            base: materialized.iconBase,
            entries: materialized.catalog.plugins,
            onlyMissing: false,
            fetch: fetchMarketplace,
            ...(deps.warn === undefined ? {} : { warn: deps.warn }),
          });

          const addedAt = Date.now();
          deps.db.transaction((tx) => {
            upsertPluginMarketplace(tx, {
              name,
              ...marketplaceSourceColumns(source),
              sourceGitCommit: materialized.commit,
              manifestJson: materialized.manifestJson,
              etag: materialized.etag,
              lastModified: materialized.lastModified,
              lastSuccessfulRefreshAt: addedAt,
              lastAttemptedRefreshAt: addedAt,
              lastError: null,
            });
            replacePluginMarketplaceIcons(tx, name, icons);
          });
          deps.notifyCatalogChanged?.();

          return marketplaceView(requireRow(name));
        } finally {
          await materialized.dispose();
        }
      });
    },

    async removeMarketplace(name) {
      return withLock(name, async () => {
        if (isReservedMarketplace(name)) {
          throw new Error(`marketplace "${name}" cannot be removed`);
        }

        requireRow(name);

        const convertedPluginIds = deps.db.transaction((tx) => {
          const converted: string[] = [];

          for (const plugin of listInstalledPluginsFromMarketplace(tx, name)) {
            if (!setInstalledPluginDirectProvenance(tx, plugin.id)) {
              throw new Error(
                `plugin "${plugin.id}" disappeared during marketplace removal`,
              );
            }

            converted.push(plugin.id);
          }

          deletePluginMarketplace(tx, name);

          return converted;
        });

        deps.notifyCatalogChanged?.();

        return { convertedPluginIds };
      });
    },

    async search(rawQuery) {
      const query = rawQuery.trim().toLowerCase();
      const collectionIndex = reservedCollections;

      const categoryOrder = new Map<string, number>(
        collectionIndex.categories.map((category, index) => [
          category.displayName,
          index,
        ]),
      );

      const installedPlugins = listInstalledPlugins(deps.db);
      const installedPluginsById = new Map<string, InstalledPluginRow>();
      const installedEntryIds = new Set<string>();

      for (const installedPlugin of installedPlugins) {
        installedPluginsById.set(installedPlugin.id, installedPlugin);

        if (
          installedPlugin.catalogMarketplaceName !== null &&
          installedPlugin.catalogEntryId !== null
        ) {
          installedEntryIds.add(
            catalogEntryKey(
              installedPlugin.catalogMarketplaceName,
              installedPlugin.catalogEntryId,
            ),
          );
        }
      }

      const catalogEntryPromises = orderedMarketplaces().flatMap(
        (row, index) => {
          const catalog = isReservedMarketplace(row.name)
            ? (collectionIndex.catalogsByMarketplace.get(row.name) ?? null)
            : catalogOf(row);

          if (catalog === null) return [];

          return catalog.plugins.map(async (entry) => {
            const bundled = bundledRegistration(entry);
            const pluginId = bundled?.pluginId ?? entry.id;

            if (
              bundled !== undefined &&
              deps.consolidatedInto?.(pluginId) !== undefined
            )
              return null;

            const result = await catalogSearchResult({
              query,
              entry,
              row,
              catalog,
              installedEntryIds,
              installedPlugin: installedPluginsById.get(pluginId),
              collections:
                collectionIndex.membershipsByEntry.get(
                  catalogEntryKey(row.name, entry.id),
                ) ?? [],
            });

            return result === null
              ? null
              : {
                  marketplaceRank: index,
                  result,
                };
          });
        },
      );

      const catalogEntries = (await Promise.all(catalogEntryPromises)).filter(
        (entry) => entry !== null,
      );

      return catalogEntries
        .sort((left, right) => {
          const marketplaceDifference =
            left.marketplaceRank - right.marketplaceRank;

          if (marketplaceDifference !== 0) return marketplaceDifference;
          const leftCategory = left.result.category ?? "";
          const rightCategory = right.result.category ?? "";

          const categoryDifference =
            (categoryOrder.get(leftCategory) ?? categoryOrder.size) -
            (categoryOrder.get(rightCategory) ?? categoryOrder.size);

          return (
            categoryDifference ||
            leftCategory.localeCompare(rightCategory) ||
            left.result.displayName.localeCompare(right.result.displayName)
          );
        })
        .map(({ result }) => result);
    },

    async installPlan(selector) {
      const resolved = resolveEntry(selector);
      const bundled = bundledRegistration(resolved.entry);

      if (bundled !== undefined) {
        const { manifest, problem } = await requireBundledManifest(bundled);

        return {
          kind: "bundled",
          entryId: bundled.name,
          pluginId: bundled.pluginId,
          displayName: manifest.name,
          source: builtinPluginSource(bundled.name),
          compatible: problem === null,
          incompatibleReason: problem,
        };
      }

      const { row, entry } = resolved;
      const official = isReservedMarketplace(row.name);

      return {
        kind: "marketplace",
        entryId: entry.id,
        pluginId: entry.id,
        displayName: entry.displayName,
        marketplace: row.name,
        marketplaceDisplayName: catalogOf(row)?.displayName ?? row.name,
        official,
        author: entryAuthor(entry),
        source: resolvedEntrySource(entry).source,
        resolvedSource: await resolvedEntrySourceView(entry),
        compatible: true,
        incompatibleReason: null,
      };
    },

    describeEntry(selector) {
      const { row, entry } = resolveEntry(selector);

      return {
        entryId: bundledRegistration(entry)?.name ?? entry.id,
        marketplace: row.name,
        displayName: entry.displayName,
      };
    },

    async install(input) {
      const resolved = resolveEntry(input);

      return withLock(resolved.row.name, async () => {
        const current = resolveEntry({
          ...input,
          marketplace: resolved.row.name,
        });

        const bundled = bundledRegistration(current.entry);

        if (bundled !== undefined) {
          if (input.confirmedSource !== undefined) {
            throw new Error(
              "install refused: confirmedSource applies only to third-party marketplaces",
            );
          }

          const { problem } = await requireBundledManifest(bundled);

          if (problem !== null) throw new Error(`install refused: ${problem}`);

          return deps.plugins.installOfficialPlugin(bundled.name);
        }

        const binding = await confirmedThirdPartySource({
          entry: current.entry,
          confirmed: input.confirmedSource,
        });

        return installMarketplaceEntry(current.row, current.entry, binding);
      });
    },

    startPeriodicRefresh() {
      if (!periodicStopped) return;
      periodicStopped = false;
      runPeriodicRefresh();
    },

    stopPeriodicRefresh() {
      periodicStopped = true;
      cancelPeriodic?.();
      cancelPeriodic = null;
    },
  };
}

function gitSourceView(
  git: Extract<MarketplaceEntry["source"], { git: unknown }>["git"],
): Extract<PluginCatalogResolvedSource, { kind: "git" }> {
  return {
    kind: "git",
    url: git.url,
    ...(git.subdir === undefined ? {} : { subdir: git.subdir }),
    ...("ref" in git
      ? { ref: git.ref }
      : {
          range: git.range,
          ...(git.tagPrefix === undefined ? {} : { tagPrefix: git.tagPrefix }),
        }),
  };
}

function npmSourceView(
  npm: Extract<MarketplaceEntry["source"], { npm: unknown }>["npm"],
): Extract<PluginCatalogResolvedSource, { kind: "npm" }> {
  return {
    kind: "npm",
    package: npm.package,
    ...(npm.range === undefined ? {} : { range: npm.range }),
    ...(npm.tag === undefined ? {} : { tag: npm.tag }),
    ...(npm.registry === undefined ? {} : { registry: npm.registry }),
  };
}

function installedPluginMayComeFromEntry(
  plugin: InstalledPluginRow,
  entry: MarketplaceEntry,
): boolean {
  switch (plugin.provenance) {
    case "builtin":
      return (
        "bundled" in entry.source &&
        plugin.sourceBuiltinName === entry.source.bundled.plugin
      );
    case "catalog":
      return false;
    case "direct":
      if ("npm" in entry.source) {
        return plugin.sourceNpmPackage === entry.source.npm.package;
      }

      if ("git" in entry.source) {
        return (
          plugin.sourceGitUrl !== null &&
          gitRepositoryKey(plugin.sourceGitUrl) ===
            gitRepositoryKey(entry.source.git.url) &&
          plugin.sourceGitSubdirectory === (entry.source.git.subdir ?? null)
        );
      }

      return false;
  }
}

async function localPluginMatchesBundled(
  plugin: InstalledPluginRow,
  bundled: BundledPluginRegistration,
): Promise<boolean> {
  if (
    plugin.provenance !== "direct" ||
    plugin.sourceKind !== "path" ||
    plugin.id !== bundled.pluginId
  ) {
    return false;
  }

  try {
    const [installedPackage, includedPackage] = await Promise.all([
      readPluginPackageJsonFile(join(plugin.rootDir, "package.json")),
      readPluginPackageJsonFile(join(bundled.rootDir, "package.json")),
    ]);

    const installed = pluginPackageJsonSchema.parse(installedPackage);
    const included = pluginPackageJsonSchema.parse(includedPackage);

    if (
      derivePluginId(installed.name) !== plugin.id ||
      derivePluginId(included.name) !== bundled.pluginId
    ) {
      return false;
    }

    const includedRepository = localRepositoryIdentity(included.repository);

    return (
      includedRepository !== null &&
      localRepositoryIdentity(installed.repository) === includedRepository
    );
  } catch {
    return false;
  }
}

const localRepositorySchema = z.object({
  url: z.string(),
  directory: z.string().optional(),
});

function localRepositoryIdentity(repository: unknown): string | null {
  const parsed = localRepositorySchema.safeParse(repository);

  if (!parsed.success) return null;
  const directory = parsed.data.directory?.split("/") ?? [];

  if (
    directory.some(
      (segment) =>
        !/^[A-Za-z0-9._-]+$/u.test(segment) ||
        segment === "." ||
        segment === "..",
    )
  ) {
    return null;
  }

  const match =
    /^(?:git\+)?https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/u.exec(
      parsed.data.url,
    );

  const owner = match?.[1];
  const name = match?.[2];

  if (
    owner === undefined ||
    name === undefined ||
    name === "." ||
    name === ".."
  ) {
    return null;
  }

  return `${owner.toLowerCase()}/${name.toLowerCase()}/${parsed.data.directory ?? ""}`;
}

function gitRepositoryKey(url: string): string {
  return url
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")
    .toLowerCase();
}

function catalogEntryKey(marketplace: string, entryId: string): string {
  return `${marketplace}\u0000${entryId}`;
}

function isReservedMarketplace(name: string): boolean {
  return name === BUNDLED_MARKETPLACE_NAME;
}

function marketplaceRank(name: string): number {
  return name === BUNDLED_MARKETPLACE_NAME ? 0 : 1;
}

function entryAuthor(entry: MarketplaceEntry): PluginCatalogAuthor {
  const url =
    entry.author.url ??
    (entry.author.github === undefined
      ? null
      : `https://github.com/${entry.author.github}`);

  return {
    name: entry.author.name,
    github: entry.author.github ?? null,
    url,
  };
}
