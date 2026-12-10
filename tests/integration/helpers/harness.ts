import { sweepProviderLifecycles } from "../../../apps/server/src/services/environments/environment-engine.js";
import { runEventSourcePoll } from "../../../apps/server/src/services/inbox/event-source-runner.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { listRunningThreads, type DbConnection } from "@omnyo/db";
import { defaultFeatureFlags } from "@omnyo/domain";
import {
  acquireDaemonLock,
  createHostDaemonApp,
  loadHostIdentity,
  persistHostId,
  type HostDaemon,
  type HostDaemonApp,
} from "@omnyo/host-daemon/test";
import { LOCAL_AUTH_TOKEN_HEADER } from "@omnyo/config/local-auth";
import { createTestDb } from "../../../apps/server/test/helpers/test-app.js";
import { createLifecycleDedupers } from "../../../apps/server/src/lifecycle-dedupers.js";
import { createApp } from "../../../apps/server/src/server.js";
import { createAiServiceRegistry } from "../../../apps/server/src/services/ai/ai-service-registry.js";
import { PendingInteractionLifecycle } from "../../../apps/server/src/services/interactions/pending-interactions.js";
import { createMachineAuthService } from "../../../apps/server/src/services/machine-auth.js";
import { openServerVault } from "../../../apps/server/src/services/system/server-vault.js";
import {
  createProviderRegistryService,
  type ProviderRegistryService,
} from "../../../apps/server/src/services/providers/provider-registry.js";
import {
  recordFirstPartyProviderBridgeArtifacts,
  registerFakeProviders,
  registerFirstPartyProviders,
} from "../../../apps/server/test/helpers/provider-registry.js";
import {
  copyBuiltinSkills,
  resolveBuiltinSkillsRootPath,
} from "../../../apps/server/src/services/skills/builtin-skills-copy.js";
import { ServerCommandMetadata } from "../../../apps/server/src/services/skills/command-metadata.js";
import { SkillTreeRegistry } from "../../../apps/server/src/services/skills/injected-skills.js";
import { PluginHostArtifactRegistry } from "../../../apps/server/src/services/plugins/plugin-host-artifact-registry.js";
import { createAppUpdateService } from "../../../apps/server/src/services/system/app-update.js";
import { stopRunningWorkForAppUpdate } from "../../../apps/server/src/services/server-move/stop-work.js";
import { ProjectCommandCatalogs } from "../../../apps/server/src/services/threads/project-command-catalogs.js";
import { createAppVersionService } from "../../../apps/server/src/services/system/app-version.js";
import { createProviderNativeRootsCache } from "../../../apps/server/src/services/providers/native-roots.js";
import { createOmnyoAppManagedConfigReloader } from "../../../apps/server/src/services/system/managed-app-config.js";
import { createNoopTelemetryService } from "../../../apps/server/src/services/system/telemetry.js";
import { TerminalSessionLifecycle } from "../../../apps/server/src/services/terminals/terminal-session-lifecycle.js";
import type {
  ServerAppDeps,
  ServerLogger,
  ServerRuntimeConfig,
} from "../../../apps/server/src/types.js";
import { HostSharedPortCoordinator } from "../../../apps/server/src/ws/host-shared-ports.js";
import { NotificationHub } from "../../../apps/server/src/ws/hub.js";
import { WatchInterestCoordinator } from "../../../apps/server/src/ws/watch-interests.js";
import { WorkspaceReadCaches } from "../../../apps/server/src/services/environments/workspace-read-cache.js";
import { createPublicApiClient } from "@omnyo/server-contract";
import { resolveProjectEnvCandidates } from "@omnyo/test-helpers";
import { waitForHostConnected } from "./assertions.js";
import { createIntegrationFetch } from "./fetch.js";
import { isNodeError, removePathWithRetry } from "./remove-path.js";
import { createTestGitRepo } from "./seed.js";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const HARNESS_DAEMON_START_RETRY_DELAY_MS = 50;

const HARNESS_DAEMON_START_MAX_ATTEMPTS = 2;

const TEST_SERVER_HOST = "127.0.0.1";

let loadedProjectEnvPath: string | null | undefined;

type PublicApiClient = ReturnType<typeof createPublicApiClient>;

const testLogger: ServerLogger = {
  debug(): void {},
  error(): void {},
  info(): void {},
  warn(): void {},
};

export interface RunningTestServer {
  sweepEnvironments(): Promise<void>;
  pollEventSources(): Promise<void>;
  baseUrl: string;
  localAuthToken: string;
  close(): Promise<void>;
  config: ServerRuntimeConfig;
  db: DbConnection;
  hub: NotificationHub;
  machineAuth: Awaited<ReturnType<typeof createMachineAuthService>>;
  pendingInteractions: PendingInteractionLifecycle;
  providerRegistry: ProviderRegistryService;
}

export interface IntegrationHarness {
  api: PublicApiClient;
  cleanup(): Promise<void>;
  crashDaemon(): Promise<void>;
  daemonApp: HostDaemonApp;
  db: DbConnection;
  hostId: string;
  hub: NotificationHub;
  repoDir: string;
  restartDaemon(reason?: string): Promise<void>;
  server: RunningTestServer;
  serverUrl: string;
  shutdownDaemon(reason?: string): Promise<void>;
  startDaemon(): Promise<void>;
}

export const PROJECT_CHECKOUT_BUILTIN_PLUGIN = "environment-project-checkout";

interface CreateHarnessOptions {
  serverPort?: number;
  bindHost?: "127.0.0.1" | "0.0.0.0";
  staticDir?: string;
  builtinPlugins?: readonly string[];
  realFirstPartyProviderBridges?: boolean;
}

export type WithHarnessCallback<T> = (
  harness: IntegrationHarness,
) => Promise<T>;

type WithHarnessInvocation<T> = CreateHarnessOptions | WithHarnessCallback<T>;

interface HarnessDaemonResources {
  daemon: HostDaemon;
  daemonApp: HostDaemonApp;
  hostId: string;
  releaseLock: () => Promise<void>;
}

interface ListeningAddress {
  port: number;
}

function requireListeningAddress(
  address: ListeningAddress | null,
): ListeningAddress {
  if (!address) {
    throw new Error("Server address was not assigned");
  }

  return address;
}

function isRetryableSessionOpenFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.startsWith("Failed to open session: 401 Unauthorized")
  );
}

export async function loadProjectEnvFile(): Promise<string | null> {
  if (loadedProjectEnvPath !== undefined) {
    return loadedProjectEnvPath;
  }

  for (const candidate of await resolveProjectEnvCandidates(repoRoot)) {
    try {
      await fs.access(candidate);
      process.loadEnvFile(candidate);
      loadedProjectEnvPath = candidate;

      return candidate;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        continue;
      }

      throw error;
    }
  }

  loadedProjectEnvPath = null;

  return loadedProjectEnvPath;
}

async function startIntegrationServer(
  tmpRoot: string,
  options: CreateHarnessOptions,
): Promise<RunningTestServer> {
  const serverDataDir = path.join(tmpRoot, "server-data");
  await fs.mkdir(serverDataDir, { recursive: true });

  const vault = await openServerVault({
    dataDir: serverDataDir,
    env: { ...process.env, OMNYO_VAULT_KEY_STORE: "key-file" },
    logger: testLogger,
  });

  const builtinSkillsRootPath = path.join(serverDataDir, "builtin-skills");
  await copyBuiltinSkills({
    skillsRootPath: resolveBuiltinSkillsRootPath(),
    targetPath: builtinSkillsRootPath,
  });

  const db = createTestDb();
  const hub = new NotificationHub();
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  const workspaceReadCaches = new WorkspaceReadCaches({ hub });

  const config: ServerRuntimeConfig = {
    appVersion: "0.0.0-dev",
    builtinSkillsRootPath,
    customModels: [],
    dataDir: serverDataDir,
    featureFlags: defaultFeatureFlags,
    hostDaemonPort: 3001,
    inheritedSkillsRootPaths: [],
    appUrl: "https://omnyo.example.test",
    appAliasOrigins: [],
    serverPort: 0,
    sharedSkillRoots: { user: [], project: [] },
    isDevelopment: false,
    nativeClaudeProfilesOwnerPilotAvailable: false,
    performanceDiagnosticsAvailable: false,
  };

  const terminalSessions = new TerminalSessionLifecycle({
    attachTimeoutMs: 50,
    config,
    db,
    hub,
    logger: testLogger,
    openTimeoutMs: 50,
    vault,
  });

  const machineAuth = await createMachineAuthService({
    db,
    logger: testLogger,
    vault,
  });

  await machineAuth.ensureReady();
  const lifecycleDedupers = createLifecycleDedupers();

  const omnyoAppManagedConfig = await createOmnyoAppManagedConfigReloader({
    config,
    hub,
    logger: testLogger,
  });

  const telemetry = createNoopTelemetryService();
  const skillTreeRegistry = new SkillTreeRegistry();

  const commandMetadata = new ServerCommandMetadata({
    config,
    logger: testLogger,
  });

  const providerRegistry = createProviderRegistryService({});
  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  await registerFirstPartyProviders(providerRegistry, {
    installationMaintenance: false,
    ...(options.realFirstPartyProviderBridges
      ? {}
      : { artifacts: pluginHostArtifacts }),
  });
  await registerFakeProviders(providerRegistry, pluginHostArtifacts);

  if (options.realFirstPartyProviderBridges) {
    await recordFirstPartyProviderBridgeArtifacts(pluginHostArtifacts);
  }

  const aiServices = createAiServiceRegistry();

  const pendingInteractions = new PendingInteractionLifecycle({
    config,
    db,
    hub,
    lifecycleDedupers,
    logger: testLogger,
    machineAuth,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
  });

  pendingInteractions.start();

  const appVersion = createAppVersionService({
    installKind: null,
    sourceCommit: null,
    config,
  });

  const appUpdate = createAppUpdateService({
    currentCommit: null,
    appSurface: "web",
    config,
    countRunningThreads: () => listRunningThreads(db).length,
    dataDir: config.dataDir,
    launcher: null,
    logger: testLogger,
    mode: null,
    notifyChanged: () =>
      hub.notifySystem(["app-update-changed"], { kind: "all" }),
    stopRunningThreads: (stopArgs) =>
      stopRunningWorkForAppUpdate(serverDeps, stopArgs),
    setDraining: () => undefined,
  });

  const baseDeps: Omit<ServerAppDeps, "commandCatalogs"> = {
    appUpdate,
    appVersion,
    managedAppConfig: omnyoAppManagedConfig,
    providerRegistry,
    providerNativeRoots: createProviderNativeRootsCache(),
    pluginHostArtifacts,
    aiServices,
    commandMetadata,
    config,
    db,
    hub,
    lifecycleDedupers,
    logger: testLogger,
    machineAuth,
    pendingInteractions,
    sharedPorts,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
    watchInterests,
    workspaceReadCaches,
  };

  const commandCatalogs = new ProjectCommandCatalogs(baseDeps);
  const serverDeps: ServerAppDeps = { ...baseDeps, commandCatalogs };

  const {
    app,
    closeWebSockets,
    injectWebSocket,
    localAuthToken,
    pluginService,
  } = createApp(
    serverDeps,
    options.staticDir === undefined
      ? undefined
      : { staticDir: options.staticDir },
  );

  let server!: ReturnType<typeof serve>;

  const addressInfo = await new Promise<ListeningAddress>((resolveAddress) => {
    server = serve(
      {
        hostname: options.bindHost ?? TEST_SERVER_HOST,
        port: options.serverPort ?? 0,
        fetch: app.fetch,
      },
      (info) => {
        resolveAddress({ port: info.port });
      },
    );
  });

  injectWebSocket(server);

  const { port } = requireListeningAddress(addressInfo);
  config.serverPort = port;
  const baseUrl = `http://${TEST_SERVER_HOST}:${port}`;

  pluginService.bindSdk({ baseUrl });
  pluginService.reconcileFrozenBoot();

  const builtinPlugins = new Set([
    PROJECT_CHECKOUT_BUILTIN_PLUGIN,
    ...(options.builtinPlugins ?? []),
  ]);

  for (const name of builtinPlugins) {
    const entry = await pluginService.install(`builtin:${name}`, {
      kind: "root",
    });

    if (entry.status !== "running") {
      throw new Error(
        `builtin plugin ${name} did not start: ${entry.statusDetail ?? entry.status}`,
      );
    }
  }

  return {
    sweepEnvironments: () => sweepProviderLifecycles(serverDeps),
    pollEventSources: () => runEventSourcePoll(serverDeps, Date.now()),
    baseUrl,
    localAuthToken,
    config,
    db,
    hub,
    machineAuth,
    pendingInteractions,
    providerRegistry,
    async close(): Promise<void> {
      await commandCatalogs.dispose();
      await commandMetadata.dispose();
      await pluginService.stop();

      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);

            return;
          }

          resolve();
        });
      });

      await closeWebSockets();
      await closed;
    },
  };
}

async function startHarnessDaemon(
  dataDir: string,
  server: RunningTestServer,
): Promise<HarnessDaemonResources> {
  const releaseLock = await acquireDaemonLock(dataDir);

  try {
    const identity = await loadHostIdentity({ dataDir });

    const hostKey = await server.machineAuth.issueDaemonHostKey({
      hostId: identity.hostId,
    });

    await persistHostId({ dataDir, hostId: identity.hostId });

    const testBridgeBundleDir = path.join(
      repoRoot,
      "packages/agent-runtime/dist/test-bridges",
    );

    const daemonApp = await createHostDaemonApp({
      dataDir,
      ...(existsSync(testBridgeBundleDir)
        ? { bridgeBundleDir: testBridgeBundleDir }
        : {}),
      hostKey,
      hostId: identity.hostId,
      hostName: identity.hostName,
      instanceId: randomUUID(),
      localApiConfig: null,
      logger: testLogger,
      releaseLock,
      serverUrl: server.baseUrl,
    });

    for (
      let attempt = 1;
      attempt <= HARNESS_DAEMON_START_MAX_ATTEMPTS;
      attempt += 1
    ) {
      try {
        await daemonApp.daemon.start();
        break;
      } catch (error) {
        if (
          attempt === HARNESS_DAEMON_START_MAX_ATTEMPTS ||
          !isRetryableSessionOpenFailure(error)
        ) {
          throw error;
        }

        await new Promise((resolve) =>
          setTimeout(resolve, HARNESS_DAEMON_START_RETRY_DELAY_MS),
        );
      }
    }

    return {
      daemon: daemonApp.daemon,
      daemonApp,
      hostId: identity.hostId,
      releaseLock,
    };
  } catch (error) {
    await releaseLock().catch(() => undefined);
    throw error;
  }
}

export async function createIntegrationHarness(
  options: CreateHarnessOptions = {},
): Promise<IntegrationHarness> {
  await loadProjectEnvFile();

  const tmpRoot = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), "omnyo-integration-")),
  );

  await fs.writeFile(
    path.join(tmpRoot, "parent.pid"),
    `${process.pid}\n`,
    "utf8",
  );
  const reposRoot = path.join(tmpRoot, "repos");
  const daemonDataDir = path.join(tmpRoot, "daemon-data");
  const threadStorageRootPath = path.join(daemonDataDir, "thread-storage");
  await fs.mkdir(threadStorageRootPath, { recursive: true });

  const repoDir = await createTestGitRepo({
    repoDir: path.join(reposRoot, "test-project"),
  });

  let server: RunningTestServer | null = null;
  let daemonResources: HarnessDaemonResources | null = null;
  let cleanedUp = false;
  let harness: IntegrationHarness | null = null;

  async function startDaemon(): Promise<void> {
    if (!server) {
      throw new Error("Server has not been started");
    }

    if (!harness) {
      throw new Error("Harness has not been initialized");
    }

    if (daemonResources) {
      return;
    }

    daemonResources = await startHarnessDaemon(daemonDataDir, server);

    if (daemonResources.hostId !== harness.hostId) {
      const mismatchedResources = daemonResources;
      daemonResources = null;
      await mismatchedResources.daemon
        .shutdown("integration-host-id-mismatch", 0)
        .catch(() => undefined);
      throw new Error(
        `Restarted daemon host ID ${mismatchedResources.hostId} did not match existing harness host ID ${harness.hostId}`,
      );
    }

    harness.daemonApp = daemonResources.daemonApp;
    harness.hostId = daemonResources.hostId;
    await waitForHostConnected(harness.api);
  }

  async function shutdownDaemon(
    reason = "integration-shutdown",
  ): Promise<void> {
    if (!daemonResources) {
      return;
    }

    const currentResources = daemonResources;
    daemonResources = null;
    await currentResources.daemon.shutdown(reason, 0);
  }

  async function restartDaemon(reason = "integration-restart"): Promise<void> {
    await shutdownDaemon(reason);
    await startDaemon();
  }

  async function crashDaemon(): Promise<void> {
    if (!daemonResources) {
      return;
    }

    const currentResources = daemonResources;
    daemonResources = null;
    await currentResources.daemonApp.connection
      .shutdown()
      .catch(() => undefined);
    await currentResources.daemonApp.localApi?.close().catch(() => undefined);
    await currentResources.daemonApp.runtimeManager
      .shutdownAll()
      .catch(() => undefined);
    await currentResources.daemonApp.eventSink.dispose().catch(() => undefined);
    await currentResources.releaseLock().catch(() => undefined);
  }

  async function cleanup(): Promise<void> {
    if (cleanedUp) {
      return;
    }

    cleanedUp = true;

    await shutdownDaemon("integration-cleanup").catch(() => undefined);
    await server?.close().catch(() => undefined);
    await removePathWithRetry(tmpRoot);
  }

  try {
    server = await startIntegrationServer(tmpRoot, options);

    const api = createPublicApiClient(server.baseUrl, {
      fetch: createIntegrationFetch({
        [LOCAL_AUTH_TOKEN_HEADER]: server.localAuthToken,
      }),
    });

    daemonResources = await startHarnessDaemon(daemonDataDir, server);
    await waitForHostConnected(api);
    await persistHostId({
      dataDir: server.config.dataDir,
      hostId: daemonResources.hostId,
    });

    harness = {
      api,
      cleanup,
      crashDaemon,
      daemonApp: daemonResources.daemonApp,
      db: server.db,
      hostId: daemonResources.hostId,
      hub: server.hub,
      repoDir,
      restartDaemon,
      server,
      serverUrl: server.baseUrl,
      shutdownDaemon,
      startDaemon,
    };

    return harness;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function withHarness<T>(run: WithHarnessCallback<T>): Promise<T>;
export async function withHarness<T>(
  options: CreateHarnessOptions,
  run: WithHarnessCallback<T>,
): Promise<T>;
export async function withHarness<T>(
  arg1: WithHarnessInvocation<T>,
  arg2?: WithHarnessCallback<T>,
): Promise<T> {
  const options = typeof arg1 === "function" ? {} : arg1;
  const run = typeof arg1 === "function" ? arg1 : arg2;

  if (!run) {
    throw new Error("withHarness requires a callback");
  }

  const harness = await createIntegrationHarness(options);

  try {
    return await run(harness);
  } finally {
    await harness.cleanup();
  }
}
