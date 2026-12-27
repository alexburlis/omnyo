import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getInstalledPlugin,
  setPluginKvValue,
  setPluginSettingsValues,
  upsertInstalledPlugin,
} from "@omnyo/db";
import { withTestHarness } from "../../helpers/test-app.js";
import {
  BUILTIN_PLUGIN_ID_PREFIX,
  BUNDLED_PLUGINS,
  isBundledPluginEnabledByDefault,
  listBundledPluginRegistrations,
  resolveBuiltinPluginRootPathForModuleDir,
} from "../../../src/services/plugins/builtin-registry.js";
import { resolveBundledMarketplaceDirectory } from "../../../src/services/plugin-catalog/bundled-marketplace.js";

const UNPREFIXED_BUNDLED_PLUGIN_IDS = [
  "account-pool",
  "agent-annotations",
  "ask-user-question",
  "automations",
  "branch-tree",
  "browser-automation",
  "canvas",
  "chat-groups",
  "chat-topics",
  "chime-local",
  "concurrency-limit",
  "connect",
  "custom-instructions",
  "decisions",
  "drafts",
  "environment-git-worktree",
  "environment-modal-sandbox",
  "environment-personal-workspace",
  "environment-project-checkout",
  "environment-temporary-copy",
  "glance",
  "inline-ui",
  "inline-vis",
  "keep-awake",
  "leftover-processes",
  "local-voice",
  "memory",
  "monaco-editor",
  "omnyo-account",
  "omnyo-guide",
  "pdf-preview",
  "plugin-api-docs",
  "project-actions",
  "provider-claude-code",
  "provider-codex",
  "provider-pi",
  "provider-retry",
  "pursue",
  "push-notifications",
  "scheduled-send",
  "secrets",
  "self-improvement",
  "sentry",
  "side-chat",
  "simple-notes",
  "skill-discovery",
  "smart-queues",
  "state-machines",
  "stats",
  "tasks",
  "team-chat",
  "theme-preview",
  "tidy",
  "voice-mode",
  "workdesk",
  "workflows",
  "workspace-github",
];

describe("bundled plugin ids", () => {
  it("prefixes every bundled plugin added after the reservation with omnyo--", () => {
    const unprefixed = BUNDLED_PLUGINS.map((plugin) => plugin.pluginId)
      .filter((pluginId) => !pluginId.startsWith(BUILTIN_PLUGIN_ID_PREFIX))
      .sort();

    expect(unprefixed).toEqual(UNPREFIXED_BUNDLED_PLUGIN_IDS);
  });

  it("enables all 18 bundled active standalone plugins by default including omnyo--report-bug and omnyo--runshelf", () => {
    for (const id of [
      "canvas",
      "chat-topics",
      "chime-local",
      "glance",
      "inline-ui",
      "leftover-processes",
      "local-voice",
      "omnyo--report-bug",
      "omnyo--runshelf",
      "project-actions",
      "pursue",
      "self-improvement",
      "sentry",
      "skill-discovery",
      "state-machines",
      "stats",
      "tidy",
      "workspace-github",
    ]) {
      const plugin = BUNDLED_PLUGINS.find((entry) => entry.pluginId === id);
      expect(plugin, id).toMatchObject({
        autoInstall: true,
        defaultEnabled: true,
        repoDir: "standalone-plugins",
      });
      expect(isBundledPluginEnabledByDefault(plugin!)).toBe(true);
    }
  });
});

describe("bundled plugin artifact resolution", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "omnyo-builtin-resolution-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeBundle(directory: string) {
    await mkdir(join(directory, "connect"), { recursive: true });
    await writeFile(join(directory, "marketplace.json"), "{}");
  }

  it("uses newly prepared plugins and catalog when an upgrade leaves old server artifacts", async () => {
    const moduleDir = join(root, "apps/server/dist");
    const stale = join(moduleDir, "builtin-plugins");
    const prepared = join(root, "packages/bundled-plugins/dist");
    await writeBundle(stale);
    await writeBundle(prepared);

    expect(
      resolveBuiltinPluginRootPathForModuleDir({ moduleDir, name: "connect" }),
    ).toBe(join(prepared, "connect"));
    expect(resolveBundledMarketplaceDirectory(moduleDir)).toBe(prepared);
  });

  it("loads the bundled artifacts shipped inside an installed package", async () => {
    const moduleDir = join(root, "node_modules/omnyo-app/server/dist");
    const packaged = join(moduleDir, "builtin-plugins");
    await writeBundle(packaged);

    expect(
      resolveBuiltinPluginRootPathForModuleDir({ moduleDir, name: "connect" }),
    ).toBe(join(packaged, "connect"));
    expect(resolveBundledMarketplaceDirectory(moduleDir)).toBe(packaged);
  });

  it("retains source development plugin and generated catalog resolution", async () => {
    const moduleDir = join(root, "apps/server/src/services/plugins");
    const plugin = join(root, "plugins/connect");

    const catalog = join(
      root,
      "apps/server/src/generated/omnyo-official-marketplace",
    );

    await mkdir(plugin, { recursive: true });
    await mkdir(catalog, { recursive: true });
    await writeFile(join(catalog, "marketplace.json"), "{}");

    expect(
      resolveBuiltinPluginRootPathForModuleDir({ moduleDir, name: "connect" }),
    ).toBe(plugin);
    expect(resolveBundledMarketplaceDirectory(moduleDir)).toBe(catalog);

    const standalone = join(root, "standalone-plugins/sentry");
    await mkdir(standalone, { recursive: true });
    expect(
      resolveBuiltinPluginRootPathForModuleDir({
        moduleDir,
        name: "sentry",
        repoDir: "standalone-plugins",
      }),
    ).toBe(standalone);
  });
});

it("enables Connect, Chat Topics, and Tasks on a fresh installation while leaving Resources off", async () => {
  await withTestHarness(async (harness) => {
    expect(getInstalledPlugin(harness.db, "connect")).toMatchObject({
      enabled: true,
    });
    expect(getInstalledPlugin(harness.db, "chat-topics")).toMatchObject({
      enabled: true,
    });
    expect(getInstalledPlugin(harness.db, "thread-list")).toBeUndefined();
    expect(getInstalledPlugin(harness.db, "tasks")).toMatchObject({
      enabled: true,
    });
    expect(getInstalledPlugin(harness.db, "resources")).toBeUndefined();
  });
});

it("removes a pre-existing builtin:thread-list row and its persisted plugin data on startup", async () => {
  await withTestHarness(async (harness) => {
    upsertInstalledPlugin(harness.db, {
      id: "thread-list",
      source: "builtin:thread-list",
      provenance: { kind: "builtin" },
      sourceIntent: { kind: "builtin", name: "thread-list" },
      exactResolution: { kind: "builtin" },
      updateState: {
        lastCheckAt: null,
        availableCompatibleVersion: null,
        newestIncompatibleVersion: null,
        statusDetail: null,
      },
      activeArtifactId: null,
      rootDir: join(harness.config.dataDir, "builtin-plugins", "thread-list"),
      version: "0.1.0",
      enabled: true,
      enabledFollowsDefault: false,
    });
    setPluginSettingsValues(harness.db, "thread-list", {
      organizationMode: JSON.stringify("project"),
    });
    setPluginKvValue(harness.db, "thread-list", "preference:sort", "updated");

    await harness.pluginService.stop();
    await harness.pluginService.start({
      hold: {
        sources: listBundledPluginRegistrations().map(
          (plugin) => `builtin:${plugin.name}`,
        ),
        detail: "Builtin services are not started by the server test fixture",
        isActive: async () => true,
      },
    });

    expect(getInstalledPlugin(harness.db, "thread-list")).toBeUndefined();
    expect(getInstalledPlugin(harness.db, "chat-topics")).toMatchObject({
      enabled: true,
    });
  });
});
