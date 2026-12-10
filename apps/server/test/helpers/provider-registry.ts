import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HostDaemonBridgeLaunch } from "@omnyo/host-daemon-contract";
import {
  buildPluginHost,
  PLUGIN_TOOLCHAIN_PINS,
  resolvePluginBuildToolchain,
} from "@omnyo/plugin-build";
import {
  atomicWriteFile,
  mapLimit,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "../../../../scripts/lib/build-cache.mjs";
import {
  validatePluginProviderDeclaration,
  type NormalizedPluginProviderDeclaration,
} from "@omnyo/plugin-sdk/internal/host-policy";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
  type JsonValue,
  parseNamespacedGlyph,
  PLUGIN_SDK_VERSION,
  pluginPackageJsonSchema,
  type ProviderInfo,
  type ProviderNativeRootSet,
} from "@omnyo/domain";
import type { PluginProviderDeclaration } from "@omnyo/plugin-sdk";
import {
  captureFirstPartyProviderDeclarations,
  firstPartyPluginRootDir,
} from "@omnyo/agent-runtime/test";
import { buildPluginProviderRegistration } from "../../src/services/providers/plugin-provider-registration.js";
import { readPluginProviderIcon } from "../../src/services/plugins/plugin-runtime.js";
import {
  createProviderRegistryService,
  type ProviderRegistration,
  type ProviderRegistryService,
  type ProviderServerCapabilities,
} from "../../src/services/providers/provider-registry.js";
import { PluginHostArtifactRegistry } from "../../src/services/plugins/plugin-host-artifact-registry.js";
import type { PluginHostArtifactSnapshot } from "../../src/services/plugins/plugin-service-internal.js";

const FIRST_PARTY_PROVIDER_PLUGIN_IDS = [
  "provider-codex",
  "provider-claude-code",
  "provider-pi",
  "omnyo--provider-acp-next",
] as const;

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

const firstPartyDeclarationsCache = new Map<
  string,
  Promise<readonly NormalizedPluginProviderDeclaration[]>
>();

function cachedCaptureFirstPartyProviderDeclarations(
  pluginId: string,
): Promise<readonly NormalizedPluginProviderDeclaration[]> {
  let pending = firstPartyDeclarationsCache.get(pluginId);

  if (pending === undefined) {
    pending = captureFirstPartyProviderDeclarations(pluginId).catch(
      (error: unknown) => {
        firstPartyDeclarationsCache.delete(pluginId);
        throw error;
      },
    );
    firstPartyDeclarationsCache.set(pluginId, pending);
  }

  return pending;
}

export async function loadFirstPartyProviderDeclarations(): Promise<
  ReadonlyMap<string, readonly NormalizedPluginProviderDeclaration[]>
> {
  const entries = await Promise.all(
    FIRST_PARTY_PROVIDER_PLUGIN_IDS.map(
      async (pluginId) =>
        [
          pluginId,
          await cachedCaptureFirstPartyProviderDeclarations(pluginId),
        ] as const,
    ),
  );

  return new Map(entries);
}

const NO_PLUGIN_SETTINGS = (): Readonly<Record<string, never>> => ({});

const declaredIconsCache = new Map<string, Promise<Map<string, string>>>();

async function declaredIcons(pluginId: string): Promise<Map<string, string>> {
  let pending = declaredIconsCache.get(pluginId);

  if (pending === undefined) {
    pending = (async () => {
      const manifest = pluginPackageJsonSchema.parse(
        JSON.parse(
          await readFile(
            join(firstPartyPluginRootDir(pluginId), "package.json"),
            "utf8",
          ),
        ),
      );

      return new Map(
        Object.entries(manifest.omnyo.branding.experimental_icons ?? {}),
      );
    })().catch((error: unknown) => {
      declaredIconsCache.delete(pluginId);
      throw error;
    });
    declaredIconsCache.set(pluginId, pending);
  }

  return pending;
}

const providerIconSnapshotCache = new Map<
  string,
  { bytes: Uint8Array; contentType: string; hash: string } | null
>();

function providerIconSnapshot(args: {
  pluginId: string;
  icon: string | undefined;
  icons: ReadonlyMap<string, string>;
}): { bytes: Uint8Array; contentType: string; hash: string } | null {
  const namespaced =
    args.icon === undefined ? null : parseNamespacedGlyph(args.icon);

  const asset =
    namespaced === null
      ? args.icon
      : namespaced.pluginId === args.pluginId
        ? args.icons.get(namespaced.name)
        : undefined;

  const key = `${args.pluginId}\0${asset ?? ""}`;
  let cached = providerIconSnapshotCache.get(key);

  if (cached === undefined && !providerIconSnapshotCache.has(key)) {
    cached = readPluginProviderIcon(
      firstPartyPluginRootDir(args.pluginId),
      asset,
    );
    providerIconSnapshotCache.set(key, cached);
  }

  return cached ?? null;
}

export async function registerFirstPartyProviders(
  registry: ProviderRegistryService,
  options: {
    excludePluginIds?: readonly string[];
    unavailablePluginIds?: readonly string[];
    artifacts?: PluginHostArtifactRegistry;
    installationMaintenance?: boolean;
  } = {},
): Promise<void> {
  const excluded = new Set(options.excludePluginIds ?? []);
  const unavailable = new Set(options.unavailablePluginIds ?? []);

  const prepared = await Promise.all(
    FIRST_PARTY_PROVIDER_PLUGIN_IDS.map(async (pluginId, bundledIndex) => {
      if (excluded.has(pluginId)) {
        return null;
      }

      const rootDir = firstPartyPluginRootDir(pluginId);

      const [declarations, icons, hostEntry] = await Promise.all([
        cachedCaptureFirstPartyProviderDeclarations(pluginId),
        declaredIcons(pluginId),
        options.artifacts !== undefined && !unavailable.has(pluginId)
          ? hasHostEntry(rootDir)
          : Promise.resolve(false),
      ]);

      return { pluginId, bundledIndex, declarations, icons, hostEntry };
    }),
  );

  for (const item of prepared) {
    if (item === null) {
      continue;
    }

    const { pluginId, bundledIndex, declarations, icons, hostEntry } = item;

    if (options.artifacts !== undefined && hostEntry) {
      options.artifacts.set(pluginId, stubHostArtifact(pluginId));
    }

    for (const declaration of declarations) {
      const icon = providerIconSnapshot({
        pluginId,
        icon: declaration.icon,
        icons,
      });

      registry.register({
        ...buildPluginProviderRegistration({
          available: !unavailable.has(pluginId),
          pluginId,
          declaration:
            options.installationMaintenance === false
              ? {
                  ...declaration,
                  maintenance: {
                    ...declaration.maintenance,
                    installation: false,
                  },
                }
              : declaration,
          iconHash: null,
          readSettings: NO_PLUGIN_SETTINGS,
        }),
        ...(icon === null ? {} : { icon }),
        pluginId,
        iconNames: new Set(icons.keys()),
        installRank: {
          bundledIndex,
          installedAt: 0,
        },
      });
    }
  }
}

export function minimalProviderRegistration(args: {
  pluginId: string;
  info: ProviderInfo;
  serverCapabilities: ProviderServerCapabilities;
}): ProviderRegistration {
  return {
    info: args.info,
    serverCapabilities: args.serverCapabilities,
    pluginId: args.pluginId,
    bridgeOptions: {},
    extensionKinds: {},
    visibility: "always",
    fallbackModels: [],
    envPassthrough: [],
    nativeSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    nativeCommandRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    resolvesNativeRoots: false,
    deriveProviderOptions: () => ({}),
    iconNames: new Set<string>(),
  };
}

const stubHostArtifactsCache = new Map<string, PluginHostArtifactSnapshot>();

export function stubHostArtifact(pluginId: string): PluginHostArtifactSnapshot {
  const path = join(tmpdir(), `omnyo-stub-host-artifact-${pluginId}.mjs`);
  const cached = stubHostArtifactsCache.get(path);

  if (cached !== undefined && existsSync(path)) {
    return cached;
  }

  const bytes = Buffer.from(`// stub host artifact for ${pluginId}\n`);
  writeFileSync(path, bytes);

  const snapshot: PluginHostArtifactSnapshot = {
    digest: createHash("sha256").update(bytes).digest("hex"),
    byteLength: bytes.byteLength,
    path,
    generation: `stub-${pluginId}`,
  };

  stubHostArtifactsCache.set(path, snapshot);

  return snapshot;
}

const BRIDGE_ARTIFACT_CACHE_VERSION = "0.0.0-test";

const bridgeToolchainKey = sha256Hex(
  JSON.stringify([
    BRIDGE_ARTIFACT_CACHE_VERSION,
    PLUGIN_SDK_VERSION,
    PLUGIN_TOOLCHAIN_PINS.esbuild,
  ]),
);

let cachedToolchainPromise:
  | Promise<Awaited<ReturnType<typeof resolvePluginBuildToolchain>>>
  | undefined;

function getTestPluginBuildToolchain() {
  cachedToolchainPromise ??= resolvePluginBuildToolchain(
    join(tmpdir(), "omnyo-plugin-build-toolchain"),
  );

  return cachedToolchainPromise;
}

interface BridgeArtifactDepRecord {
  mtimeMs: number;
  size: number;
  sha256: string;
}

interface CachedBridgeArtifactMeta {
  schema: 1;
  toolchainKey: string;
  digest: string;
  byteLength: number;
  deps: [string, BridgeArtifactDepRecord][];
}

async function verifyBridgeArtifactDeps(
  deps: readonly [string, BridgeArtifactDepRecord][],
): Promise<{
  needsRefresh: boolean;
  deps: [string, BridgeArtifactDepRecord][];
} | null> {
  let needsRefresh = false;

  const results = await mapLimit(deps, 32, async ([relPath, prev]) => {
    const absPath = resolve(repoRoot, relPath);

    try {
      const info = await stat(absPath);

      if (!info.isFile()) return { ok: false as const, relPath, record: prev };

      if (info.mtimeMs === prev.mtimeMs && info.size === prev.size) {
        return { ok: true as const, relPath, record: prev };
      }

      const content = await readFile(absPath);

      if (sha256Hex(content) !== prev.sha256) {
        return { ok: false as const, relPath, record: prev };
      }

      needsRefresh = true;

      return {
        ok: true as const,
        relPath,
        record: {
          mtimeMs: info.mtimeMs,
          size: info.size,
          sha256: prev.sha256,
        },
      };
    } catch {
      return { ok: false as const, relPath, record: prev };
    }
  });

  if (results.some((entry) => !entry.ok)) return null;

  return {
    needsRefresh,
    deps: results.map((entry) => [entry.relPath, entry.record]),
  };
}

async function buildOrLoadCachedHostArtifact(args: {
  cacheKey: string;
  generation: string;
  rootDir: string;
}): Promise<PluginHostArtifactSnapshot> {
  const cacheDir =
    process.env.OMNYO_TEST_BRIDGE_CACHE === "0"
      ? null
      : resolveGitCommonCacheDir(repoRoot, "test-bridge-artifacts-v1", null);

  const metaPath =
    cacheDir !== null ? join(cacheDir, `${args.cacheKey}.meta.json`) : null;

  if (cacheDir !== null && metaPath !== null && existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(
        await readFile(metaPath, "utf8"),
      ) as CachedBridgeArtifactMeta;

      const blobPath = join(cacheDir, `${parsed.digest}.mjs`);

      if (
        parsed?.schema === 1 &&
        parsed.toolchainKey === bridgeToolchainKey &&
        typeof parsed.digest === "string" &&
        typeof parsed.byteLength === "number" &&
        Array.isArray(parsed.deps) &&
        existsSync(blobPath) &&
        statSync(blobPath).size === parsed.byteLength
      ) {
        const verified = await verifyBridgeArtifactDeps(parsed.deps);

        if (verified !== null) {
          if (verified.needsRefresh) {
            await atomicWriteFile(
              metaPath,
              JSON.stringify({
                schema: 1,
                toolchainKey: bridgeToolchainKey,
                digest: parsed.digest,
                byteLength: parsed.byteLength,
                deps: verified.deps,
              } satisfies CachedBridgeArtifactMeta),
            );
          }

          return {
            digest: parsed.digest,
            byteLength: parsed.byteLength,
            path: blobPath,
            generation: args.generation,
          };
        }
      }
    } catch {}
  }

  const toolchain = await getTestPluginBuildToolchain();

  const build = await buildPluginHost(
    args.rootDir,
    BRIDGE_ARTIFACT_CACHE_VERSION,
    toolchain,
  );

  const bytes = await readFile(build.jsPath);

  if (cacheDir !== null && metaPath !== null) {
    try {
      const buildMeta = JSON.parse(await readFile(build.metaPath, "utf8")) as {
        buildInputs?: { paths?: Array<{ path: string; state: string }> } | null;
      };

      const rawPaths = buildMeta.buildInputs?.paths ?? [];

      const relDepsCandidates = new Set<string>();

      for (const item of rawPaths) {
        if (!item?.path || item.state === "missing") continue;
        const abs = resolve(item.path);
        const rel = relative(repoRoot, abs);

        if (
          rel.startsWith("..") ||
          isAbsolute(rel) ||
          rel.includes(`${sep}node_modules${sep}`)
        ) {
          continue;
        }

        relDepsCandidates.add(rel.split(sep).join("/"));
      }

      const deps = (
        await mapLimit([...relDepsCandidates].sort(), 32, async (relPath) => {
          const abs = resolve(repoRoot, relPath);

          try {
            const info = await stat(abs);

            if (!info.isFile()) return null;
            const content = await readFile(abs);

            return [
              relPath,
              {
                mtimeMs: info.mtimeMs,
                size: info.size,
                sha256: sha256Hex(content),
              },
            ] as [string, BridgeArtifactDepRecord];
          } catch {
            return null;
          }
        })
      ).filter(
        (entry): entry is [string, BridgeArtifactDepRecord] => entry !== null,
      );

      if (deps.length > 0) {
        const blobPath = join(cacheDir, `${build.artifactDigest}.mjs`);
        await mkdir(cacheDir, { recursive: true });

        if (!existsSync(blobPath)) {
          const tmpBlob = `${blobPath}.${process.pid}.${randomUUID()}.tmp`;

          try {
            await atomicWriteFile(tmpBlob, bytes);
            await rename(tmpBlob, blobPath);
          } catch {
            await rm(tmpBlob, { force: true }).catch(() => undefined);
          }
        }

        await atomicWriteFile(
          metaPath,
          JSON.stringify({
            schema: 1,
            toolchainKey: bridgeToolchainKey,
            digest: build.artifactDigest,
            byteLength: bytes.byteLength,
            deps,
          } satisfies CachedBridgeArtifactMeta),
        );

        return {
          digest: build.artifactDigest,
          byteLength: bytes.byteLength,
          path: blobPath,
          generation: args.generation,
        };
      }
    } catch {}
  }

  return {
    digest: build.artifactDigest,
    byteLength: bytes.byteLength,
    path: build.jsPath,
    generation: args.generation,
  };
}

const firstPartyBridgeArtifactBuilds = new Map<
  string,
  Promise<PluginHostArtifactSnapshot | null>
>();

async function buildFirstPartyBridgeArtifact(
  pluginId: string,
): Promise<PluginHostArtifactSnapshot | null> {
  const rootDir = firstPartyPluginRootDir(pluginId);

  if (!(await hasHostEntry(rootDir))) {
    return null;
  }

  return buildOrLoadCachedHostArtifact({
    cacheKey: `first-party-${pluginId}`,
    generation: `test-${pluginId}`,
    rootDir,
  });
}

export async function recordFirstPartyProviderBridgeArtifacts(
  artifacts: PluginHostArtifactRegistry,
): Promise<void> {
  const snapshots = await Promise.all(
    FIRST_PARTY_PROVIDER_PLUGIN_IDS.map(async (pluginId) => {
      let build = firstPartyBridgeArtifactBuilds.get(pluginId);

      if (!build) {
        build = buildFirstPartyBridgeArtifact(pluginId);
        firstPartyBridgeArtifactBuilds.set(pluginId, build);
      }

      return [pluginId, await build] as const;
    }),
  );

  for (const [pluginId, snapshot] of snapshots) {
    if (snapshot !== null) {
      artifacts.set(pluginId, snapshot);
    }
  }
}

const hasHostEntryCache = new Map<string, Promise<boolean>>();

async function hasHostEntry(rootDir: string): Promise<boolean> {
  let pending = hasHostEntryCache.get(rootDir);

  if (pending === undefined) {
    pending = (async () => {
      const raw = await readFile(join(rootDir, "package.json"), "utf8");
      const manifest = pluginPackageJsonSchema.parse(JSON.parse(raw));

      return manifest.omnyo.host !== undefined;
    })().catch((error: unknown) => {
      hasHostEntryCache.delete(rootDir);
      throw error;
    });
    hasHostEntryCache.set(rootDir, pending);
  }

  return pending;
}

export function declaredNativeRootSet(
  registry: ProviderRegistryService,
  providerId: string,
): ProviderNativeRootSet {
  const registration = registry.get(providerId);

  if (registration === null) {
    throw new Error(`provider "${providerId}" is not registered`);
  }

  return {
    skills: registration.nativeSkillRoots,
    commands: registration.nativeCommandRoots,
    resolved: EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
  };
}

export async function createTestProviderRegistry(): Promise<ProviderRegistryService> {
  const registry = createProviderRegistryService();
  await registerFirstPartyProviders(registry);

  return registry;
}

export const TRANSPORT_TEST_BRIDGE_LAUNCH: HostDaemonBridgeLaunch = {
  pluginId: "provider-pi",
  source: { kind: "artifact", digest: "a".repeat(64), byteLength: 1 },
  providerOptions: {},
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "none",
  },
};

const FAKE_PROVIDER_IDS = ["fake", "fake-alpha", "fake-beta"] as const;

export function scriptedEchoProviderRootDir(): string {
  return fileURLToPath(
    new URL("../../../../tests/scripted-echo-provider", import.meta.url),
  );
}

let scriptedEchoBuildPromise: Promise<PluginHostArtifactSnapshot> | undefined;

export function buildScriptedEchoProviderArtifact(): Promise<PluginHostArtifactSnapshot> {
  scriptedEchoBuildPromise ??= buildOrLoadCachedHostArtifact({
    cacheKey: "scripted-echo-provider",
    generation: "test-scripted-echo",
    rootDir: scriptedEchoProviderRootDir(),
  });

  return scriptedEchoBuildPromise;
}

export async function registerFakeProviders(
  registry: ProviderRegistryService,
  artifacts: PluginHostArtifactRegistry,
): Promise<void> {
  const artifact = await buildScriptedEchoProviderArtifact();

  for (const providerId of FAKE_PROVIDER_IDS) {
    const pluginId = `provider-${providerId}`;
    registry.register({
      ...buildPluginProviderRegistration({
        iconHash: null,
        available: true,
        pluginId,
        declaration: validatePluginProviderDeclaration({
          id: providerId,
          displayName: providerId,
          maintenance: { health: true, usage: true, installation: false },
          capabilities: {
            supportsServiceTier: true,
            supportsNativeUserQuestion: true,
            fork: "checkpoint",
            supportsManualCompaction: true,
            supportsThreadArchive: true,
            supportsThreadRename: true,
            permissionModes: ["accept-edits", "auto", "full"],
            reasoningLevels: ["low", "medium", "high"],
          },
          composerActions: ["plan", "goal"],
        }),
        readSettings: NO_PLUGIN_SETTINGS,
      }),
      pluginId,
      iconNames: new Set<string>(),
    });
    artifacts.set(pluginId, artifact);
  }
}

export async function acpProviderDeclarationsFromSetting(
  entries: readonly JsonValue[],
): Promise<NormalizedPluginProviderDeclaration[]> {
  const shipped = new Set(
    (
      await captureFirstPartyProviderDeclarations("omnyo--provider-acp-next")
    ).map((declaration) => declaration.id),
  );

  const withSetting = await captureFirstPartyProviderDeclarations(
    "omnyo--provider-acp-next",
    {
      settings: { customAgents: JSON.stringify(entries) },
    },
  );

  const configured = withSetting.filter(
    (declaration) => !shipped.has(declaration.id),
  );

  if (configured.length !== entries.length) {
    throw new Error(
      `the ACP plugin registered ${configured.length} of ${entries.length} configured agents; check the setting entries`,
    );
  }

  return configured;
}

export async function configuredAcpProvider(
  entry: Record<string, JsonValue>,
): Promise<{ declaration: PluginProviderDeclaration; pluginId: string }> {
  const [declaration] = await acpProviderDeclarationsFromSetting([entry]);

  if (declaration === undefined) {
    throw new Error("the ACP plugin registered no provider for this entry");
  }

  return { declaration, pluginId: "omnyo--provider-acp-next" };
}

export async function registerConfiguredAcpProvider(
  registry: ProviderRegistryService,
  entry: Record<string, JsonValue>,
): Promise<void> {
  const pluginId = "omnyo--provider-acp-next";

  for (const declaration of await acpProviderDeclarationsFromSetting([entry])) {
    registry.register({
      ...buildPluginProviderRegistration({
        available: true,
        pluginId,
        declaration,
        iconHash: null,
        readSettings: NO_PLUGIN_SETTINGS,
      }),
      pluginId,
      iconNames: new Set<string>(),
    });
  }
}
