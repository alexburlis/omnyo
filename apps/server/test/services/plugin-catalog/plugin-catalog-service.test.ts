import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  createConnection,
  getPluginMarketplace,
  listPluginMarketplaceIcons,
  markInstalledPluginRemoved,
  migrate,
  upsertPluginMarketplace,
  upsertInstalledPlugin,
  type DbConnection,
  type PluginSourceIntent,
} from "@omnyo/db";
import {
  PLUGIN_CATALOG_CATEGORIES,
  pluginPackageJsonSchema,
} from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as metadata from "../../../src/services/plugins/manifest.js";
import { createPluginCatalogService } from "../../../src/services/plugin-catalog/plugin-catalog-service.js";
import {
  SERVER_MOVE_FROZEN_RETRY_MS,
  setServerMoveFrozen,
} from "../../../src/services/server-move/freeze-state.js";
import type { MarketplaceFetch } from "../../../src/services/plugin-catalog/marketplace-http.js";
import { loadBundledMarketplace } from "../../../src/services/plugin-catalog/bundled-marketplace.js";
import {
  BUILTIN_PLUGINS,
  BUNDLED_PLUGINS,
  OFFICIAL_PLUGINS,
  listBundledPluginRegistrations,
} from "../../../src/services/plugins/builtin-registry.js";

const MANIFEST_URL = "https://marketplace.test/marketplace.json";

const ICON_URL = "https://marketplace.test/icons/widgets.svg";

const REMOTE = "acme-plugins";

const OFFICIAL_ORDER =
  loadBundledMarketplace(listBundledPluginRegistrations()).catalog
    .collections?.[0]?.pluginIds ?? [];

const VALID_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>',
);

function remoteEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "widgets",
    displayName: "Acme Widgets",
    description: "Widgets for threads.",
    icon: { url: "./icons/widgets.svg" },
    tags: ["interface", "widgets"],
    author: { name: "Acme", github: "acme" },
    source: {
      git: {
        url: "https://github.com/acme/plugins.git",
        subdir: "plugins/widgets",
        ref: "v1.0.0",
      },
    },
    ...overrides,
  };
}

const HOVER_CARDS_ENTRY = {
  id: "thread-hover-cards",
  displayName: "Thread Hover Cards",
  description:
    "Preview thread status, the latest agent update, and repository or PR context from the sidebar.",
  icon: "ZoomIn",
  tags: ["interface", "threads", "sidebar"],
  author: { name: "Bersabel Tadesse", github: "brsbl" },
  source: {
    git: {
      url: "https://github.com/brsbl/bb-plugins.git",
      ref: "30f91fd977ba1ce60532af27a68534464fb62516",
    },
  },
};

function manifest(plugins: unknown[]): unknown {
  return {
    schemaVersion: 1,
    name: REMOTE,
    displayName: "Acme Plugins",
    plugins,
  };
}

function manifestV2(
  plugins: unknown[],
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    schemaVersion: 2,
    name: REMOTE,
    displayName: "Acme Plugins",
    plugins,
    ...overrides,
  };
}

function jsonResponse(
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("plugin catalog service", () => {
  let db: DbConnection;
  let installedNames: string[];
  let installedCatalogEntries: unknown[];

  let dataDir: string;

  beforeEach(async () => {
    db = createConnection(":memory:");
    migrate(db);
    installedNames = [];
    installedCatalogEntries = [];
    dataDir = await mkdtemp(join(tmpdir(), "omnyo-catalog-data-"));
  });

  afterEach(async () => {
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  function service(options?: {
    bundledPlugins?: Parameters<
      typeof createPluginCatalogService
    >[0]["bundledPlugins"];
    consolidatedInto?: (id: string) => string | undefined;
    fetch?: MarketplaceFetch;
    warn?: (message: string) => void;
  }) {
    return createPluginCatalogService({
      db,
      appVersion: "1.0.0",
      dataDir,
      plugins: {
        installOfficialPlugin: async (name: string) => {
          installedNames.push(name);
          throw new Error("installation stopped by test");
        },
        installCatalogPlugin: async (args: unknown) => {
          installedCatalogEntries.push(args);
          throw new Error("catalog installation stopped by test");
        },
        resolveCatalogNpmSource: async () => ({
          outcome: "unavailable" as const,
          detail: "no registry in this test",
        }),
      },
      bundledPlugins:
        options?.bundledPlugins ?? listBundledPluginRegistrations(),
      ...(options?.consolidatedInto === undefined
        ? {}
        : { consolidatedInto: options.consolidatedInto }),
      ...(options?.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options?.warn === undefined ? {} : { warn: options.warn }),
    });
  }

  function seedRemote(plugins: unknown[]): void {
    upsertPluginMarketplace(db, {
      name: REMOTE,
      sourceKind: "https",
      manifestUrl: MANIFEST_URL,
      sourceGitRef: null,
      sourceGitSubdirectory: null,
      sourceGitCommit: null,
      manifestJson: JSON.stringify(manifest(plugins)),
      etag: null,
      lastModified: null,
      lastSuccessfulRefreshAt: null,
      lastAttemptedRefreshAt: null,
      lastError: null,
    });
  }

  async function refreshRemote(
    catalog: ReturnType<typeof service>,
    attemptedAt: number,
  ): Promise<void> {
    if (getPluginMarketplace(db, REMOTE) === undefined) seedRemote([]);

    const [result] = await catalog.refreshMarketplaces({
      name: REMOTE,
      attemptedAt,
    });

    if (result !== undefined && !result.ok) {
      throw new Error(result.error ?? "marketplace refresh failed");
    }
  }

  function registerInstalledOfficial(args: {
    pluginId: string;
    name: string;
  }): void {
    upsertInstalledPlugin(db, {
      id: args.pluginId,
      source: `builtin:${args.name}`,
      provenance: {
        kind: "catalog",
        marketplace: "omnyo-official",
        entryId: args.name,
      },
      sourceIntent: { kind: "builtin", name: args.name },
      exactResolution: { kind: "builtin" },
      updateState: {
        lastCheckAt: null,
        availableCompatibleVersion: null,
        newestIncompatibleVersion: null,
        statusDetail: null,
      },
      activeArtifactId: null,
      rootDir: `/bundled/${args.name}`,
      version: "0.0.1",
      enabled: true,
      enabledFollowsDefault: false,
    });
  }

  it("lists bundled plugins and the seeded official catalog", async () => {
    const catalog = service();
    expect(catalog.status()).toEqual({
      pluginCount: BUNDLED_PLUGINS.length,
      includedPluginCount: BUILTIN_PLUGINS.length,
      optionalPluginCount: OFFICIAL_PLUGINS.length,
    });

    const results = await catalog.search("");
    expect(results.map((entry) => entry.entryId).sort()).toEqual(
      [...BUNDLED_PLUGINS.map((plugin) => plugin.name)].sort(),
    );
    const docs = results.find((entry) => entry.entryId === "docs");
    expect(docs).toMatchObject({
      pluginId: "simple-notes",
      displayName: "Docs",
      icon: "FileText",
      iconUrl: null,
      category: "File Viewers & Editors",
      screenshots: [],
      collections: [
        { id: "omnyo-official", rank: OFFICIAL_ORDER.indexOf("simple-notes") },
      ],
      source: "builtin:docs",
      repositoryUrl: "https://github.com/get-bb/bb/tree/HEAD/plugins/docs",
      marketplace: "omnyo-official",
      marketplaceDisplayName: "Omnyo Official",
      publisherKey: "omnyo-official",
      publisherLabel: "Omnyo Official",
      official: true,
      author: {
        name: "bb",
        github: "get-bb",
        url: "https://github.com/get-bb",
      },
      installed: false,
      installedByDefault: false,
      compatible: true,
    });
    expect(
      Object.fromEntries(
        results.map((entry) => [entry.entryId, entry.installedByDefault]),
      ),
    ).toEqual({
      ...Object.fromEntries(
        BUNDLED_PLUGINS.map((plugin) => [plugin.name, plugin.autoInstall]),
      ),
    });
    expect(catalog.collections()).toEqual([
      {
        id: "omnyo-official",
        displayName: "Omnyo Official",
        pluginIds: OFFICIAL_ORDER,
      },
    ]);

    for (const category of PLUGIN_CATALOG_CATEGORIES) {
      const categoryNames = results
        .filter((entry) => entry.category === category.displayName)
        .map((entry) => entry.displayName);

      expect(categoryNames).toEqual(
        [...categoryNames].sort((a, b) => a.localeCompare(b)),
      );
    }
  });

  it("matches queries against entry id, plugin id, manifest text, and tags", async () => {
    const catalog = service();
    seedRemote([HOVER_CARDS_ENTRY]);
    expect(
      (await catalog.search("docs")).map((entry) => entry.entryId),
    ).toContain("docs");
    expect(
      (await catalog.search("simple-notes")).map((entry) => entry.entryId),
    ).toEqual(["docs"]);
    expect(
      (await catalog.search("sidebar")).map((entry) => entry.entryId),
    ).toContain("thread-hover-cards");
    expect(await catalog.search("no-such-plugin")).toEqual([]);
  });

  it("shows the upstream listing only while it still owns the feature", async () => {
    let owner: string | undefined;

    const catalog = service({
      consolidatedInto: (id) => (id === "inline-vis" ? owner : undefined),
    });

    expect(
      (await catalog.search("inline-vis")).map((entry) => entry.pluginId),
    ).toContain("inline-vis");
    owner = "inline-ui";
    expect(
      (await catalog.search("inline-vis")).map((entry) => entry.pluginId),
    ).not.toContain("inline-vis");
    expect(
      (await catalog.search("docs")).map((entry) => entry.pluginId),
    ).toContain("simple-notes");
  });

  it("reflects install and remove in the installed flag", async () => {
    const catalog = service();
    registerInstalledOfficial({ pluginId: "simple-notes", name: "docs" });
    expect((await catalog.search("docs"))[0]?.installed).toBe(true);

    markInstalledPluginRemoved(db, "simple-notes");
    expect((await catalog.search("docs"))[0]?.installed).toBe(false);
  });

  it("delegates install to the plugin service by bundled name", async () => {
    const catalog = service();
    await expect(catalog.install({ entryId: "docs" })).rejects.toThrow(
      "installation stopped by test",
    );
    expect(installedNames).toEqual(["docs"]);
  });

  it("drops entries whose bundled manifest is unreadable", async () => {
    const missingRoot = await mkdtemp(join(tmpdir(), "omnyo-missing-plugin-"));
    await rm(missingRoot, { recursive: true, force: true });
    const warnings: string[] = [];
    const registrations = listBundledPluginRegistrations();
    const docs = registrations.find((plugin) => plugin.name === "docs");

    const workflows = registrations.find(
      (plugin) => plugin.name === "workflows",
    );

    if (docs === undefined || workflows === undefined) {
      throw new Error("bundled registration missing");
    }

    const catalog = service({
      bundledPlugins: [
        {
          ...docs,
          rootDir: missingRoot,
        },
        workflows,
      ],
      warn: (message) => warnings.push(message),
    });

    const results = await catalog.search("");
    expect(results.map((entry) => entry.entryId)).not.toContain("docs");
    expect(results.map((entry) => entry.entryId)).toContain("workflows");
    expect(warnings.some((warning) => warning.includes("docs"))).toBe(true);
  });

  it("does not associate stale metadata with an older tree swapped in during validation", async () => {
    const docs = listBundledPluginRegistrations().find(
      (plugin) => plugin.name === "docs",
    );

    if (!docs) throw new Error("Missing docs registration");

    const prepare = async (name: string) => {
      const root = join(dataDir, name);
      await mkdir(root);
      await Promise.all([
        writeFile(join(root, "server.js"), ""),
        writeFile(
          join(root, "package.json"),
          JSON.stringify({
            name: "omnyo-plugin-simple-notes",
            version: "1.0.0",
            omnyo: {
              name,
              description: "Test fixture",
              server: "./server.js",
              branding: { icon: "Zap" },
            },
          }),
        ),
      ]);

      return root;
    };

    const [active, staged] = await Promise.all([
      prepare("Initial"),
      prepare("Replacement"),
    ]);

    const catalog = service({ bundledPlugins: [{ ...docs, rootDir: active }] });
    const read = metadata.readPluginMetadata;
    const spy = vi.spyOn(metadata, "readPluginMetadata");

    try {
      expect((await catalog.search(""))[0]?.displayName).toBe("Initial");
      spy.mockImplementationOnce(async (path) => {
        const previous = await read(path);
        await rename(active, join(dataDir, "retired"));
        await rename(staged, active);

        return previous;
      });
      await catalog.search("");
      expect((await catalog.search(""))[0]?.displayName).toBe("Replacement");
      spy.mockClear();
      expect((await catalog.search(""))[0]?.displayName).toBe("Replacement");
      expect(spy).not.toHaveBeenCalled();
      await catalog.refreshMarketplaces({ name: "omnyo-official" });
      expect((await catalog.search(""))[0]?.displayName).toBe("Replacement");
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it("rechecks the files behind a warm listing and never retains failed reads", async () => {
    const docs = listBundledPluginRegistrations().find(
      (plugin) => plugin.name === "docs",
    );

    if (!docs) throw new Error("Missing docs registration");

    const catalog = service({
      bundledPlugins: [{ ...docs, rootDir: dataDir }],
    });

    const manifestPath = join(dataDir, "package.json");

    const write = async (name: string) =>
      writeFile(
        manifestPath,
        JSON.stringify({
          name: "omnyo-plugin-simple-notes",
          version: "1.0.0",
          omnyo: {
            name,
            description: "Test fixture",
            server: "./server.js",
            branding: {
              icon: "./compact.svg",
              experimental_icons: { other: "./other.svg" },
            },
          },
        }),
      );

    const server = join(dataDir, "server.js");
    const compact = join(dataDir, "compact.svg");
    const other = join(dataDir, "other.svg");
    await Promise.all([
      write("First"),
      writeFile(server, ""),
      writeFile(compact, VALID_SVG),
      writeFile(other, VALID_SVG),
    ]);
    const [first] = await catalog.search("");
    expect(first?.displayName).toBe("First");
    expect(await catalog.search("First")).toEqual([first]);
    await write("Second edition");
    expect(await catalog.search("First")).toEqual([]);
    expect((await catalog.search("Second edition"))[0]?.displayName).toBe(
      "Second edition",
    );
    await writeFile(compact, VALID_SVG.toString().replace("h16", "h15"));
    const [changed] = await catalog.search("");
    expect(changed?.iconUrl).not.toBe(first?.iconUrl);
    const icon = await catalog.icon("omnyo-official", "docs");
    expect(changed?.iconUrl).toContain("?h=" + icon?.hash);
    await writeFile(other, "invalid");
    expect(await catalog.search("")).toEqual([]);
    await writeFile(other, VALID_SVG);
    expect(await catalog.search("")).toEqual([changed]);
    await rm(server);
    await expect(catalog.install({ entryId: "docs" })).rejects.toThrow(
      "unavailable",
    );
    expect(await catalog.search("")).toEqual([]);
    await writeFile(server, "");
    expect(await catalog.search("")).toEqual([changed]);
    await catalog.refreshMarketplaces({ name: "omnyo-official" });
    expect(await catalog.search("")).toEqual([changed]);
  });

  it("serves a bundled entry's own compact icon from the catalog route", async () => {
    const registrations = listBundledPluginRegistrations();

    const withSvg = registrations.find(
      (plugin) => plugin.name === "provider-acp-next",
    );

    const withGlyph = registrations.find(
      (plugin) => plugin.name === "workflows",
    );

    if (withSvg === undefined || withGlyph === undefined) {
      throw new Error("expected bundled registrations");
    }

    const catalog = service({ bundledPlugins: [withSvg, withGlyph] });

    const results = await catalog.search("");
    const svgEntry = results.find((entry) => entry.entryId === withSvg.name);

    const glyphEntry = results.find(
      (entry) => entry.entryId === withGlyph.name,
    );

    expect(svgEntry?.icon?.startsWith("./")).toBe(true);
    const icon = await catalog.icon("omnyo-official", withSvg.name);
    expect(icon?.contentType).toBe("image/svg+xml");
    expect(svgEntry?.iconUrl).toBe(
      `/api/v1/plugin-catalog/icons/omnyo-official/${withSvg.name}?h=${icon?.hash}`,
    );
    expect(new TextDecoder().decode(icon?.bytes)).toContain("<svg");
    expect(svgEntry?.iconTinted).toBe(true);

    expect(glyphEntry?.iconUrl).toBeNull();
    expect(glyphEntry?.iconTinted).toBe(false);
    expect(
      await catalog.icon("omnyo-official", withGlyph.name),
    ).toBeUndefined();
  });

  describe("refresh", () => {
    it("projects v2 categories, screenshots, and dates without third-party collections", async () => {
      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(
                manifestV2(
                  [
                    remoteEntry({
                      icon: "Zap",
                      author: {
                        name: "Acme",
                        github: "acme",
                        url: "https://acme.dev",
                      },
                      category: "acme-tools",
                      screenshots: ["./screenshots/widgets/widgets.webp"],
                      overview: "# Widgets\n\nLong-form text.\n",
                      publishedAt: "2026-08-20T11:47:04-07:00",
                      updatedAt: "2026-08-27T16:12:00Z",
                    }),
                    remoteEntry({
                      id: "uncategorized",
                      icon: "Zap",
                      category: "missing-category",
                      overview: `${"a".repeat(4001)}\n`,
                    }),
                  ],
                  {
                    categories: [
                      {
                        id: "acme-tools",
                        displayName: "Acme tools",
                        description: "Tools from Acme.",
                      },
                    ],
                    collections: [
                      {
                        id: "new-and-notable",
                        displayName: "New & notable",
                        pluginIds: ["missing-plugin", "widgets"],
                      },
                    ],
                  },
                ),
              )
            : new Response(null, { status: 404 }),
      });

      await refreshRemote(catalog, 1_000);

      const widgets = (await catalog.search("widgets")).find(
        (entry) => entry.entryId === "widgets",
      );

      expect(widgets).toMatchObject({
        author: {
          name: "Acme",
          github: "acme",
          url: "https://acme.dev",
        },
        categoryId: "acme-tools",
        category: "Acme tools",
        screenshots: [
          "https://marketplace.test/screenshots/widgets/widgets.webp",
        ],
        overview: "# Widgets\n\nLong-form text.\n",
        collections: [],
        publishedAt: "2026-08-20T11:47:04-07:00",
        updatedAt: "2026-08-27T16:12:00Z",
      });
      const uncategorized = (await catalog.search("uncategorized"))[0];
      expect(uncategorized).not.toHaveProperty("categoryId");
      expect(uncategorized).not.toHaveProperty("category");
      expect(uncategorized).not.toHaveProperty("overview");
      expect(uncategorized?.collections).toEqual([]);
      expect(catalog.collections()).toEqual([
        {
          id: "omnyo-official",
          displayName: "Omnyo Official",
          pluginIds: OFFICIAL_ORDER,
        },
      ]);
      expect(catalog.categories().map((category) => category.id)).toEqual(
        PLUGIN_CATALOG_CATEGORIES.map((category) => category.id),
      );
    });

    it("ignores collections from a third-party marketplace", async () => {
      const catalog = service();
      upsertPluginMarketplace(db, {
        name: "acme",
        sourceKind: "path",
        manifestUrl: dataDir,
        sourceGitRef: null,
        sourceGitSubdirectory: null,
        sourceGitCommit: null,
        manifestJson: JSON.stringify(
          manifestV2([remoteEntry({ icon: "Zap" })], {
            name: "acme",
            displayName: "Acme",
            collections: [
              {
                id: "featured",
                displayName: "Featured",
                pluginIds: ["widgets"],
              },
            ],
          }),
        ),
        etag: null,
        lastModified: null,
        lastSuccessfulRefreshAt: 1_000,
        lastAttemptedRefreshAt: 1_000,
        lastError: null,
      });

      expect((await catalog.search("widgets"))[0]?.collections).toEqual([]);
      expect(catalog.collections()).toEqual([
        {
          id: "omnyo-official",
          displayName: "Omnyo Official",
          pluginIds: OFFICIAL_ORDER,
        },
      ]);
    });

    it("tints a catalog SVG but keeps a raster icon's own colors", async () => {
      const PNG = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
      ]);

      const fetchImpl: MarketplaceFetch = async (url) => {
        if (url === MANIFEST_URL) {
          return jsonResponse(
            manifest([
              remoteEntry({
                id: "raster",
                icon: { url: "./icons/raster.png" },
              }),
              remoteEntry({ id: "glyph", icon: { url: "./icons/glyph.svg" } }),
            ]),
          );
        }

        return url.endsWith(".png")
          ? new Response(PNG, {
              status: 200,
              headers: { "content-type": "image/png" },
            })
          : new Response(VALID_SVG, {
              status: 200,
              headers: { "content-type": "image/svg+xml" },
            });
      };

      const catalog = service({ fetch: fetchImpl });

      await refreshRemote(catalog, 1_000);

      const tinted = Object.fromEntries(
        (await catalog.search("")).map((entry) => [
          entry.entryId,
          { iconUrl: entry.iconUrl !== null, iconTinted: entry.iconTinted },
        ]),
      );

      expect(tinted).toMatchObject({
        raster: { iconUrl: true, iconTinted: false },
        glyph: { iconUrl: true, iconTinted: true },
      });
    });

    it("replaces the catalog, caches icons, and revalidates with the ETag", async () => {
      const requests: Array<{ url: string; headers: Headers }> = [];

      const fetchImpl: MarketplaceFetch = async (url, init) => {
        requests.push({ url, headers: new Headers(init.headers) });

        if (url === MANIFEST_URL) {
          return requests.filter((request) => request.url === MANIFEST_URL)
            .length === 1
            ? jsonResponse(manifest([remoteEntry()]), { etag: '"v1"' })
            : new Response(null, { status: 304 });
        }

        return new Response(VALID_SVG, {
          status: 200,
          headers: { "content-type": "image/svg+xml", etag: '"icon-1"' },
        });
      };

      const catalog = service({ fetch: fetchImpl });

      await refreshRemote(catalog, 1_000);
      const results = await catalog.search("widgets");
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        entryId: "widgets",
        displayName: "Acme Widgets",
        category: "Interface",
        icon: null,
        source:
          "git:https://github.com/acme/plugins.git@v1.0.0#plugins/widgets",
      });
      expect(results[0]?.iconUrl).toBe(
        "/api/v1/plugin-catalog/icons/acme-plugins/widgets?h=" +
          (await catalog.icon(REMOTE, "widgets"))?.hash,
      );
      expect(await catalog.icon(REMOTE, "widgets")).toMatchObject({
        contentType: "image/svg+xml",
      });
      expect(results[0]?.iconTinted).toBe(true);
      expect((await catalog.search("thread-hover-cards")).length).toBe(0);
      expect(requests[1]?.url).toBe(ICON_URL);

      await refreshRemote(catalog, 2_000);

      const conditional = requests.filter(
        (request) => request.url === MANIFEST_URL,
      )[1];

      expect(conditional?.headers.get("if-none-match")).toBe('"v1"');
      expect((await catalog.search("widgets"))[0]?.displayName).toBe(
        "Acme Widgets",
      );
      expect(
        requests.filter((request) => request.url === ICON_URL),
      ).toHaveLength(1);
      const row = getPluginMarketplace(db, REMOTE);
      expect(row).toMatchObject({
        etag: '"v1"',
        lastSuccessfulRefreshAt: 2_000,
        lastError: null,
      });
    });

    it("keeps the last-known-good catalog when the payload is invalid", async () => {
      const catalog = service({
        fetch: async () =>
          jsonResponse(manifest([remoteEntry({ id: "Not Valid" })])),
      });

      seedRemote([HOVER_CARDS_ENTRY]);

      await expect(refreshRemote(catalog, 5_000)).rejects.toThrow(
        /invalid marketplace manifest/,
      );
      expect((await catalog.search("thread-hover-cards")).length).toBe(1);
      expect(getPluginMarketplace(db, REMOTE)).toMatchObject({
        lastAttemptedRefreshAt: 5_000,
        lastSuccessfulRefreshAt: null,
      });
      expect(getPluginMarketplace(db, REMOTE)?.lastError).toMatch(
        /invalid marketplace manifest/,
      );
    });

    it("keeps the last-known-good catalog when the request fails", async () => {
      const catalog = service({
        fetch: async () => new Response("nope", { status: 503 }),
      });

      await expect(refreshRemote(catalog, 7_000)).rejects.toThrow("HTTP 503");
      expect((await catalog.search("")).length).toBe(BUNDLED_PLUGINS.length);
      expect(getPluginMarketplace(db, REMOTE)?.lastError).toContain("HTTP 503");
    });

    it("refuses a manifest published under another marketplace name", async () => {
      const catalog = service({
        fetch: async () =>
          jsonResponse({
            ...(manifest([remoteEntry()]) as Record<string, unknown>),
            name: "someone-else",
          }),
      });

      await expect(refreshRemote(catalog, 9_000)).rejects.toThrow(
        /someone-else/,
      );
      expect((await catalog.search("widgets")).length).toBe(0);
    });

    it("keeps an entry whose icon fails validation and warns", async () => {
      const warnings: string[] = [];

      const catalog = service({
        warn: (message) => warnings.push(message),
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(manifest([remoteEntry()]))
            : new Response(Buffer.from("<html>not an icon</html>"), {
                status: 200,
              }),
      });

      await refreshRemote(catalog, 1_000);
      const [entry] = await catalog.search("widgets");
      expect(entry).toMatchObject({ entryId: "widgets", iconUrl: null });
      expect(await catalog.icon(REMOTE, "widgets")).toBeUndefined();
      expect(warnings.some((warning) => warning.includes("widgets"))).toBe(
        true,
      );
    });

    it("refuses an icon larger than the cap", async () => {
      const warnings: string[] = [];

      const catalog = service({
        warn: (message) => warnings.push(message),
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(manifest([remoteEntry()]))
            : new Response(Buffer.alloc(300 * 1024, 0x41), { status: 200 }),
      });

      await refreshRemote(catalog, 1_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeUndefined();
      expect(
        warnings.some((warning) => warning.includes("exceeds 262144 bytes")),
      ).toBe(true);
    });

    it("keeps cached icons while retrying a missing one on a 304", async () => {
      let iconRequests = 0;
      let failFirstIcon = true;

      const catalog = service({
        warn: () => {},
        fetch: async (url) => {
          if (url === MANIFEST_URL) {
            return iconRequests === 0
              ? jsonResponse(
                  manifest([
                    remoteEntry(),
                    remoteEntry({
                      id: "gadgets",
                      icon: { url: "./icons/gadgets.svg" },
                    }),
                  ]),
                  { etag: '"v1"' },
                )
              : new Response(null, { status: 304 });
          }

          iconRequests += 1;

          if (url.endsWith("gadgets.svg") && failFirstIcon) {
            failFirstIcon = false;

            return new Response("boom", { status: 500 });
          }

          return new Response(VALID_SVG, { status: 200 });
        },
      });

      await refreshRemote(catalog, 1_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeDefined();
      expect(await catalog.icon(REMOTE, "gadgets")).toBeUndefined();

      await refreshRemote(catalog, 2_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeDefined();
      expect(await catalog.icon(REMOTE, "gadgets")).toBeDefined();
    });

    it("drops a cached icon the refreshed manifest no longer lists", async () => {
      let listIcon = true;

      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(
                manifest([
                  listIcon ? remoteEntry() : remoteEntry({ icon: "Zap" }),
                ]),
              )
            : new Response(VALID_SVG, { status: 200 }),
      });

      await refreshRemote(catalog, 1_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeDefined();
      listIcon = false;
      await refreshRemote(catalog, 2_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeUndefined();
    });

    it("drops a cached icon when its replacement URL fails", async () => {
      let iconUrl = "./icons/widgets.svg";

      const catalog = service({
        warn: () => {},
        fetch: async (url) => {
          if (url === MANIFEST_URL) {
            return jsonResponse(
              manifest([remoteEntry({ icon: { url: iconUrl } })]),
            );
          }

          return url.endsWith("widgets.svg")
            ? new Response(VALID_SVG, { status: 200 })
            : new Response("nope", { status: 503 });
        },
      });

      await refreshRemote(catalog, 1_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeDefined();

      iconUrl = "./icons/replacement.svg";
      await refreshRemote(catalog, 2_000);
      expect(await catalog.icon(REMOTE, "widgets")).toBeUndefined();
    });

    it("keeps the prior snapshot when an icon-table commit fails", async () => {
      db.$client.exec(`
        CREATE TRIGGER reject_marketplace_icon
        BEFORE INSERT ON plugin_marketplace_icons
        BEGIN
          SELECT RAISE(ABORT, 'icon write failed');
        END;
      `);

      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(manifest([remoteEntry()]))
            : new Response(VALID_SVG, { status: 200 }),
      });

      seedRemote([HOVER_CARDS_ENTRY]);

      await expect(refreshRemote(catalog, 3_000)).rejects.toThrow(
        "icon write failed",
      );
      expect(await catalog.search("widgets")).toEqual([]);
      expect(await catalog.search("thread-hover-cards")).toHaveLength(1);
      expect(getPluginMarketplace(db, REMOTE)).toMatchObject({
        lastSuccessfulRefreshAt: null,
        lastAttemptedRefreshAt: 3_000,
        lastError: expect.stringContaining("icon write failed"),
      });
    });
  });

  describe("catalog installs", () => {
    it.each([
      { name: "the same repository and directory", installed: true },
      {
        name: "the same repository root",
        bundledAtRepositoryRoot: true,
        repository: { url: "git+https://github.com/get-bb/bb.git" },
        installed: true,
      },
      {
        name: "the root of the same repository instead of a subdirectory",
        repository: { url: "https://github.com/get-bb/bb" },
        installed: false,
      },
      {
        name: "another repository",
        repository: {
          url: "https://github.com/another/plugins",
          directory: "plugins/docs",
        },
        installed: false,
      },
      {
        name: "another directory",
        repository: {
          url: "https://github.com/get-bb/bb",
          directory: "plugins/another",
        },
        installed: false,
      },
      {
        name: "a URL with credentials",
        repository: {
          url: "https://user@github.com/get-bb/bb",
          directory: "plugins/docs",
        },
        installed: false,
      },
      {
        name: "a directory with traversal",
        repository: {
          url: "https://github.com/get-bb/bb",
          directory: "plugins/other/../docs",
        },
        installed: false,
      },
      {
        name: "another manifest ID",
        packageName: "omnyo-plugin-another",
        installed: false,
      },
      { name: "a missing repository", repository: null, installed: false },
    ])(
      "recognizes a direct local bundled plugin from $name: $installed",
      async ({
        repository,
        packageName,
        installed,
        bundledAtRepositoryRoot,
      }) => {
        const bundled = listBundledPluginRegistrations().find(
          (plugin) => plugin.name === "docs",
        );

        if (bundled === undefined)
          throw new Error("expected docs registration");

        const packageJson = pluginPackageJsonSchema.parse(
          JSON.parse(
            await readFile(join(bundled.rootDir, "package.json"), "utf8"),
          ),
        );

        const rootDir = join(dataDir, "local-snapshot");

        const bundledRoot = bundledAtRepositoryRoot
          ? join(dataDir, "bundled-root")
          : bundled.rootDir;

        if (bundledAtRepositoryRoot) {
          await mkdir(bundledRoot);
          await writeFile(join(bundledRoot, "server.js"), "export default {};");
          await writeFile(
            join(bundledRoot, "package.json"),
            JSON.stringify({
              ...packageJson,
              repository: { url: "https://github.com/get-bb/bb" },
              omnyo: {
                name: packageJson.omnyo.name,
                description: packageJson.omnyo.description,
                branding: { icon: "Zap" },
                server: "./server.js",
              },
            }),
          );
        }

        await mkdir(rootDir);
        await writeFile(
          join(rootDir, "package.json"),
          JSON.stringify({
            ...packageJson,
            ...(repository === undefined ? {} : { repository }),
            ...(packageName === undefined ? {} : { name: packageName }),
          }),
        );
        const sourcePath = join(dataDir, "source-checkout");
        const source = `path:${sourcePath}`;
        upsertInstalledPlugin(db, {
          id: bundled.pluginId,
          source,
          provenance: { kind: "direct" },
          sourceIntent: { kind: "path", canonicalPath: sourcePath },
          exactResolution: { kind: "path" },
          updateState: {
            lastCheckAt: null,
            availableCompatibleVersion: null,
            newestIncompatibleVersion: null,
            statusDetail: null,
          },
          activeArtifactId: null,
          rootDir,
          version: "0.1.0",
          enabled: true,
          enabledFollowsDefault: false,
        });

        const catalog = service({
          bundledPlugins: [{ ...bundled, rootDir: bundledRoot }],
        });

        expect((await catalog.search("simple-notes"))[0]).toMatchObject({
          installed,
          conflictingInstallSource: installed ? null : source,
        });
      },
    );

    async function refreshedCatalog(entry: Record<string, unknown>) {
      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(manifest([entry]))
            : new Response(VALID_SVG, { status: 200 }),
      });

      await refreshRemote(catalog, 1_000);

      return catalog;
    }

    it("offers a marketplace entry without judging compatibility", async () => {
      const catalog = await refreshedCatalog(remoteEntry({ icon: "Zap" }));
      const [entry] = await catalog.search("widgets");
      expect(entry).toMatchObject({
        compatible: true,
        incompatibleReason: null,
      });
      const plan = await catalog.installPlan({ entryId: "widgets" });
      expect(plan).toMatchObject({
        compatible: true,
        incompatibleReason: null,
      });
    });

    it("reads the installed flag from catalog provenance", async () => {
      const catalog = service();
      seedRemote([HOVER_CARDS_ENTRY]);
      upsertInstalledPlugin(db, {
        id: "hover-cards",
        source:
          "git:https://github.com/brsbl/bb-plugins.git@30f91fd977ba1ce60532af27a68534464fb62516",
        provenance: {
          kind: "catalog",
          marketplace: REMOTE,
          entryId: "thread-hover-cards",
        },
        sourceIntent: {
          kind: "git",
          url: "https://github.com/brsbl/bb-plugins.git",
          subdirectory: null,
          selector: {
            kind: "ref",
            ref: "30f91fd977ba1ce60532af27a68534464fb62516",
            refKind: "commit",
          },
        },
        exactResolution: {
          kind: "git",
          commit: "30f91fd977ba1ce60532af27a68534464fb62516",
        },
        updateState: {
          lastCheckAt: null,
          availableCompatibleVersion: null,
          newestIncompatibleVersion: null,
          statusDetail: null,
        },
        activeArtifactId: null,
        rootDir: "/managed/thread-hover-cards",
        version: "0.1.0",
        enabled: true,
        enabledFollowsDefault: false,
      });
      expect((await catalog.search("thread-hover-cards"))[0]?.installed).toBe(
        true,
      );
    });

    it.each([
      {
        name: "a local checkout",
        source: "path:/Users/me/git/thread-hover-cards",
        sourceIntent: {
          kind: "path",
          canonicalPath: "/Users/me/git/thread-hover-cards",
        },
        installed: false,
      },
      {
        name: "a different git repository",
        source: "git:https://github.com/someone-else/hover-cards.git@main",
        sourceIntent: {
          kind: "git",
          url: "https://github.com/someone-else/hover-cards.git",
          subdirectory: null,
          selector: { kind: "ref", ref: "main", refKind: "branch" },
        },
        installed: false,
      },
      {
        name: "the entry's git repository",
        source: "git:https://github.com/brsbl/bb-plugins@main",
        sourceIntent: {
          kind: "git",
          url: "https://github.com/brsbl/bb-plugins",
          subdirectory: null,
          selector: { kind: "ref", ref: "main", refKind: "branch" },
        },
        installed: true,
      },
    ] satisfies {
      name: string;
      source: string;
      sourceIntent: PluginSourceIntent;
      installed: boolean;
    }[])(
      "reports a direct install from $name with the same id as installed: $installed",
      async ({ source, sourceIntent, installed }) => {
        const catalog = service();
        seedRemote([HOVER_CARDS_ENTRY]);
        upsertInstalledPlugin(db, {
          id: "thread-hover-cards",
          source,
          provenance: { kind: "direct" },
          sourceIntent,
          exactResolution:
            sourceIntent.kind === "git"
              ? { kind: "git", commit: "0".repeat(40) }
              : { kind: "path" },
          updateState: {
            lastCheckAt: null,
            availableCompatibleVersion: null,
            newestIncompatibleVersion: null,
            statusDetail: null,
          },
          activeArtifactId: null,
          rootDir: "/Users/me/git/thread-hover-cards",
          version: "0.1.0",
          enabled: true,
          enabledFollowsDefault: false,
        });
        expect((await catalog.search("thread-hover-cards"))[0]).toMatchObject({
          installed,
          conflictingInstallSource: installed ? null : source,
        });
      },
    );
  });

  describe("catalog limits and trust", () => {
    it("refreshes and searches a catalog with more than 1024 entries", async () => {
      const largeManifest = manifest(
        Array.from({ length: 1025 }, (_unused, index) =>
          remoteEntry({ id: `widgets-${index}`, icon: "Zap" }),
        ),
      );

      const catalog = service({
        fetch: async () => jsonResponse(largeManifest),
      });

      await refreshRemote(catalog, 1_000);
      expect(getPluginMarketplace(db, REMOTE)?.lastError).toBeNull();
      expect(await catalog.search("widgets")).toHaveLength(1025);
      expect(await catalog.search("widgets-1024")).toEqual([
        expect.objectContaining({ entryId: "widgets-1024" }),
      ]);
    });

    it("refreshes a remote manifest larger than 1 MiB", async () => {
      const largeManifest = manifest(
        Array.from({ length: 600 }, (_unused, index) =>
          remoteEntry({
            id: `widgets-${index}`,
            icon: "Zap",
            description: "x".repeat(2_000),
          }),
        ),
      );

      expect(JSON.stringify(largeManifest).length).toBeGreaterThan(1_048_576);

      const catalog = service({
        fetch: async () => jsonResponse(largeManifest),
      });

      await refreshRemote(catalog, 1_000);
      expect(getPluginMarketplace(db, REMOTE)?.lastError).toBeNull();
      expect(await catalog.search("widgets")).toHaveLength(600);
    });

    it("stores catalog icons totaling more than 8 MiB", async () => {
      const bigSvg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><title>${"a".repeat(200 * 1024)}</title><path d="M0 0h16v16H0z"/></svg>`,
      );

      const entries = Array.from({ length: 64 }, (_unused, index) =>
        remoteEntry({
          id: `widgets-${index}`,
          icon: { url: `./icons/widgets-${index}.svg` },
        }),
      );

      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(manifest(entries))
            : new Response(bigSvg, {
                status: 200,
                headers: { "content-type": "image/svg+xml" },
              }),
      });

      await refreshRemote(catalog, 1_000);
      const icons = listPluginMarketplaceIcons(db, REMOTE);
      expect(icons).toHaveLength(64);
      expect(
        icons.reduce((total, icon) => total + icon.bytes.byteLength, 0),
      ).toBeGreaterThan(8 * 1024 * 1024);
    });

    it("fetches entry icons concurrently", async () => {
      let inFlight = 0;
      let peak = 0;

      const entries = Array.from({ length: 12 }, (_unused, index) =>
        remoteEntry({
          id: `widgets-${index}`,
          icon: { url: `./icons/widgets-${index}.svg` },
        }),
      );

      const catalog = service({
        fetch: async (url) => {
          if (url === MANIFEST_URL) return jsonResponse(manifest(entries));
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight -= 1;

          return new Response(VALID_SVG, {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          });
        },
      });

      await refreshRemote(catalog, 1_000);
      expect(peak).toBeGreaterThan(1);
      expect(await catalog.search("widgets-11")).toHaveLength(1);
    });

    it("drops an icon aimed at a non-public address", async () => {
      const warnings: string[] = [];
      const iconRequests: string[] = [];

      const catalog = service({
        warn: (message) => warnings.push(message),
        fetch: async (url) => {
          if (url === MANIFEST_URL) {
            return jsonResponse(
              manifest([
                remoteEntry({ icon: { url: "https://127.0.0.1/widgets.svg" } }),
              ]),
            );
          }

          iconRequests.push(url);

          return new Response(VALID_SVG, {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          });
        },
      });

      await refreshRemote(catalog, 1_000);
      expect(iconRequests).toEqual([]);
      expect(await catalog.icon(REMOTE, "widgets")).toBeUndefined();
      expect(warnings.join("\n")).toMatch(/non-public address 127\.0\.0\.1/u);
    });

    it("drops a remote entry that claims a bundled plugin id", async () => {
      const bundled = listBundledPluginRegistrations();
      const occupied = bundled[0];

      if (occupied === undefined) throw new Error("no bundled plugin");

      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(
                manifest([
                  remoteEntry({ id: occupied.pluginId }),
                  remoteEntry({ id: "widgets" }),
                ]),
              )
            : new Response(VALID_SVG, {
                status: 200,
                headers: { "content-type": "image/svg+xml" },
              }),
      });

      await refreshRemote(catalog, 1_000);
      const results = await catalog.search("");
      expect(
        results.filter((entry) => entry.pluginId === occupied.pluginId),
      ).toHaveLength(1);
      expect(
        results.find((entry) => entry.pluginId === occupied.pluginId)?.source,
      ).toBe(`builtin:${occupied.name}`);
      expect(results.some((entry) => entry.entryId === "widgets")).toBe(true);
      expect(getPluginMarketplace(db, REMOTE)?.lastError).toMatch(
        new RegExp(`matches a bundled plugin: ${occupied.pluginId}`, "u"),
      );
    });

    it("names the pinned npm registry in the entry source display", async () => {
      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(
                manifest([
                  remoteEntry({
                    icon: "ZoomIn",
                    source: {
                      npm: {
                        package: "omnyo-plugin-widgets",
                        range: "^1.0.0",
                        registry: "https://npm.acme.test",
                      },
                    },
                  }),
                ]),
              )
            : new Response(null, { status: 404 }),
      });

      await refreshRemote(catalog, 1_000);
      expect((await catalog.search("widgets"))[0]?.source).toBe(
        "npm:omnyo-plugin-widgets@^1.0.0 (registry https://npm.acme.test)",
      );
    });
  });

  it.skipIf(!process.env.OMNYO_CATALOG_MEASUREMENT_OUTPUT)(
    "records warmed SQLite search costs for a 500-entry catalog",
    async () => {
      const output = process.env.OMNYO_CATALOG_MEASUREMENT_OUTPUT;

      if (output === undefined)
        throw new Error("OMNYO_CATALOG_MEASUREMENT_OUTPUT is required");

      const entryCount = 500;
      const query = "catalog benchmark";

      const entries = Array.from({ length: entryCount }, (_unused, index) => {
        const suffix = index.toString().padStart(4, "0");

        return {
          id: `catalog-benchmark-${suffix}`,
          displayName: `Catalog Benchmark ${suffix}`,
        };
      });

      const fixtureManifest = manifest(
        entries.map(({ id, displayName }) =>
          remoteEntry({
            id,
            displayName,
            icon: "Zap",
            tags: ["catalog-benchmark"],
          }),
        ),
      );

      const fixtureJson = JSON.stringify(fixtureManifest);

      const sha256 = (value: string) =>
        createHash("sha256").update(value).digest("hex");

      const expectedIdentity = entries.map(({ id, displayName }) => ({
        entryId: id,
        pluginId: id,
        displayName,
      }));

      const expectedIdentityHash = sha256(
        JSON.stringify(expectedIdentity) ?? "",
      );

      const catalog = service({
        fetch: async (url) =>
          url === MANIFEST_URL
            ? jsonResponse(fixtureManifest)
            : new Response(null, { status: 404 }),
      });

      await refreshRemote(catalog, 1_000);

      function verifyResults(
        results: Awaited<ReturnType<typeof catalog.search>>,
      ): string {
        expect(results).toHaveLength(entryCount);

        const resultIdentity = results
          .map(({ entryId, pluginId, displayName }) => ({
            entryId,
            pluginId,
            displayName,
          }))
          .sort((left, right) => left.entryId.localeCompare(right.entryId));

        expect(resultIdentity).toEqual(expectedIdentity);
        expect(sha256(JSON.stringify(resultIdentity) ?? "")).toBe(
          expectedIdentityHash,
        );

        return sha256(JSON.stringify(results) ?? "");
      }

      let resultHash: string | undefined;

      for (let warmup = 0; warmup < 5; warmup += 1) {
        const hash = verifyResults(await catalog.search(query));

        if (resultHash === undefined) resultHash = hash;
        else expect(hash).toBe(resultHash);
      }

      if (resultHash === undefined)
        throw new Error("The search warm-up did not produce results");

      type LookupKind = "list" | "byId";

      const lookupKind = (sql: string): LookupKind | null => {
        const normalized = sql.toLowerCase();

        if (!normalized.includes('from "plugins"')) return null;

        return normalized.includes('"plugins"."id" =') ? "byId" : "list";
      };

      const originalPrepare = db.$client.prepare.bind(db.$client);
      const prepareSpy = vi.spyOn(db.$client, "prepare");
      const executions: Record<LookupKind, number> = { list: 0, byId: 0 };
      prepareSpy.mockImplementation((sql) => {
        const statement = originalPrepare(sql);
        const kind = lookupKind(sql);

        if (kind === null) return statement;

        const originalGet = statement.get.bind(statement);
        statement.get = function (...params: unknown[]) {
          executions[kind] += 1;

          return originalGet(...params);
        };

        const originalAll = statement.all.bind(statement);
        statement.all = function (...params: unknown[]) {
          executions[kind] += 1;

          return originalAll(...params);
        };

        return statement;
      });

      const preparationCounts = (): Record<LookupKind, number> => {
        const counts: Record<LookupKind, number> = { list: 0, byId: 0 };

        for (const [sql] of prepareSpy.mock.calls) {
          const kind = lookupKind(sql);

          if (kind !== null) counts[kind] += 1;
        }

        return counts;
      };

      const samples: {
        sample: number;
        cpuMs: number;
        wallMs: number;
        installedLookupSql: Record<
          LookupKind,
          { preparations: number; executions: number }
        >;
      }[] = [];

      try {
        for (let sample = 0; sample < 20; sample += 1) {
          const preparationsBefore = preparationCounts();
          const executionsBefore = { ...executions };
          const cpuStart = process.cpuUsage();
          const wallStart = performance.now();
          const results = await catalog.search(query);
          const wallMs = performance.now() - wallStart;
          const cpu = process.cpuUsage(cpuStart);
          const hash = verifyResults(results);
          expect(hash).toBe(resultHash);

          const preparationsAfter = preparationCounts();

          if (preparationsAfter.list === preparationsBefore.list)
            throw new Error(
              "Installed-plugin SQL instrumentation did not match the schema",
            );
          samples.push({
            sample: sample + 1,
            cpuMs: (cpu.user + cpu.system) / 1_000,
            wallMs,
            installedLookupSql: {
              list: {
                preparations: preparationsAfter.list - preparationsBefore.list,
                executions: executions.list - executionsBefore.list,
              },
              byId: {
                preparations: preparationsAfter.byId - preparationsBefore.byId,
                executions: executions.byId - executionsBefore.byId,
              },
            },
          });
        }
      } finally {
        prepareSpy.mockRestore();
      }

      await writeFile(
        output,
        `${JSON.stringify(
          {
            case: "plugin-catalog-search-500",
            fixture: {
              entryCount,
              manifestSha256: sha256(fixtureJson),
              query,
              resultCount: entryCount,
              resultIdentitySha256: expectedIdentityHash,
              resultSha256: resultHash,
            },
            warmupIterations: 5,
            sampleIterations: samples.length,
            database: "migrated in-memory SQLite",
            fetch: "synthetic injected marketplace responses",
            samples,
          },
          null,
          2,
        )}\n`,
      );
    },
  );

  it("defers the periodic marketplace refresh while the server is moving", async () => {
    const fetched: string[] = [];

    const catalog = service({
      fetch: async (url) => {
        fetched.push(String(url));

        return new Response(null, { status: 503 });
      },
    });

    seedRemote([]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setServerMoveFrozen(db, true);

    try {
      catalog.startPeriodicRefresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetched).toEqual([]);
      expect(
        getPluginMarketplace(db, REMOTE)?.lastAttemptedRefreshAt,
      ).toBeNull();

      setServerMoveFrozen(db, false);
      await vi.advanceTimersByTimeAsync(SERVER_MOVE_FROZEN_RETRY_MS);
      await vi.waitFor(() => {
        expect(fetched).not.toEqual([]);
      });
    } finally {
      catalog.stopPeriodicRefresh();
      setServerMoveFrozen(db, false);
      vi.useRealTimers();
    }
  });
});
