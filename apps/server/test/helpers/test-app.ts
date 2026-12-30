import { createOmnyoSdk } from "@omnyo/sdk/core";
import { createHttpTransport } from "@omnyo/sdk/node";
import {
  LOCAL_AUTH_COOKIE_NAME,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import { registerTunnelProof } from "@omnyo/tunnel-client";
import type { z } from "zod";
import { ServerCommandMetadata } from "../../src/services/skills/command-metadata.js";
import { OWNER_AUDIENCE } from "../../src/ws/audience.js";
import { ProjectCommandCatalogs } from "../../src/services/threads/project-command-catalogs.js";
import { closeThreadTimelinePageBuilders } from "../../src/services/threads/timeline-page-builder.js";
import { installDefaultEnvironmentProviders } from "./environment-provider.js";
import { registerTestHarnessWarmup } from "./test-harness-warmup.js";
import { setPluginEnvironmentProviderBridge } from "../../src/services/plugins/plugin-extension-bridge.js";
import { clearAllThreadProvisionSchedules } from "../../src/services/threads/thread-startup-store.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import {
  createConnection,
  getAppSettings,
  getDisabledProviderIds,
  setAppSettings,
  type DbConnection,
} from "@omnyo/db";
import { getOrBuildCachedSqliteTemplateBuffer } from "@omnyo/db/test-helpers";
import { defaultFeatureFlags } from "@omnyo/domain";
import { initDb } from "../../src/db.js";
import { createApp } from "../../src/server.js";
import { PendingInteractionLifecycle } from "../../src/services/interactions/pending-interactions.js";
import {
  createMachineAuthService,
  DAEMON_HOST_KEY_PREFIX,
} from "../../src/services/machine-auth.js";
import { createProviderRegistryService } from "../../src/services/providers/provider-registry.js";
import { registerFirstPartyProviders } from "./provider-registry.js";
import { validatePluginProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import type { PluginProviderDeclaration } from "@omnyo/plugin-sdk";
import { openSecretVault } from "../../src/services/secret-storage/index.js";
import { buildPluginProviderRegistration } from "../../src/services/providers/plugin-provider-registration.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import { PluginHostArtifactRegistry } from "../../src/services/plugins/plugin-host-artifact-registry.js";
import type { PluginService } from "../../src/services/plugins/plugin-service.js";
import { listBundledPluginRegistrations } from "../../src/services/plugins/builtin-registry.js";
import { createProviderNativeRootsCache } from "../../src/services/providers/native-roots.js";
import { createAiServiceRegistry } from "../../src/services/ai/ai-service-registry.js";
import {
  createAppUpdateService,
  type AppUpdateService,
} from "../../src/services/system/app-update.js";
import { countRunningThreadsForAppUpdate } from "../../src/services/threads/thread-runtime-display.js";
import {
  createAppVersionService,
  type AppVersionService,
} from "../../src/services/system/app-version.js";
import { createOmnyoAppManagedConfigReloader } from "../../src/services/system/managed-app-config.js";
import { createNoopTelemetryService } from "../../src/services/system/telemetry.js";
import { TerminalSessionLifecycle } from "../../src/services/terminals/terminal-session-lifecycle.js";
import { createLifecycleDedupers } from "../../src/lifecycle-dedupers.js";
import type { ServerAppDeps, ServerRuntimeConfig } from "../../src/types.js";
import type { NotificationHub } from "../../src/ws/hub.js";
import { NotificationHub as NotificationHubImpl } from "../../src/ws/hub.js";
import { WatchInterestCoordinator } from "../../src/ws/watch-interests.js";
import { HostSharedPortCoordinator } from "../../src/ws/host-shared-ports.js";
import { WorkspaceReadCaches } from "../../src/services/environments/workspace-read-cache.js";
import {
  PluginToolCallRegistry,
  setPluginToolCallRegistry,
} from "../../src/services/plugins/plugin-tool-calls.js";

const TEST_MACHINE_KEY_PREFIX = `${DAEMON_HOST_KEY_PREFIX}test-daemon-key`;

const TEST_SERVER_HOST = "127.0.0.1";

const TEST_TERMINAL_RPC_TIMEOUT_MS = 10_000;

export interface TestAppHarness {
  app: ReturnType<typeof createApp>["app"];
  rawApp: ReturnType<typeof createApp>["app"];
  localAuthToken: string;
  config: ServerRuntimeConfig;
  db: DbConnection;
  deps: ServerAppDeps;
  hub: NotificationHub;
  pluginService: ReturnType<typeof createApp>["pluginService"];
  pluginCatalogService: ReturnType<typeof createApp>["pluginCatalogService"];
  serverMove: ReturnType<typeof createApp>["serverMove"];
  tunnelProofToken: string;
  cleanup(): Promise<void>;
}

export interface RunningTestServer extends TestAppHarness {
  baseUrl: string;
  close(): Promise<void>;
}

export async function installTestBuiltinPlugin(
  harness: Pick<TestAppHarness, "pluginService">,
  name: "keep-awake",
): Promise<void> {
  const entry = await harness.pluginService.install(`builtin:${name}`, {
    kind: "root",
  });

  if (entry.status !== "running") {
    throw new Error(
      `test builtin ${name} did not start: ${entry.statusDetail ?? entry.status}`,
    );
  }
}

export type TestAppHarnessConfigOverrides = Partial<ServerRuntimeConfig> & {
  databaseSource?: string;

  persistentFixture?: { dataDir: string; port: number };
  listenerHost?: "127.0.0.1" | "0.0.0.0";
  workerQuestions?: ServerAppDeps["workerQuestions"];
  staticDir?: string;
  botOwnerDialog?: import("@omnyo/config/bot-owner-dialog").BotOwnerDialog;
  teamBotExecution?: import("../../src/services/threads/team-bot-coordinator.js").TeamBotExecution;
  appUpdateService?: AppUpdateService;
  appVersionService?: AppVersionService;
  terminalAttachTimeoutMs?: number;
  terminalCloseTimeoutMs?: number;
  terminalOpenTimeoutMs?: number;
  nativeRootsClock?: () => number;
  seedFirstPartyProviders?: boolean;
  extraProviders?: readonly {
    declaration: PluginProviderDeclaration;
    pluginId: string;
  }[];
};

function createTestLogger() {
  return {
    debug(): void {},
    error(): void {},
    info(): void {},
    warn(): void {},
  };
}

export const testLogger = createTestLogger();

interface TestDaemonKeyParts {
  hostId: string;
}

function encodeTestDaemonKey(args: TestDaemonKeyParts): string {
  return `${TEST_MACHINE_KEY_PREFIX}:${args.hostId}`;
}

function decodeTestDaemonKey(token: string): TestDaemonKeyParts | null {
  const parts = token.split(":");

  if (parts.length !== 2 || parts[0] !== TEST_MACHINE_KEY_PREFIX) {
    return null;
  }

  const hostId = parts[1];

  if (hostId.length === 0) {
    return null;
  }

  return { hostId };
}

function shouldAttachDefaultLocalAuth(headers: Headers): boolean {
  if (headers.has(LOCAL_AUTH_TOKEN_HEADER)) {
    return false;
  }

  if (headers.get("cookie")?.includes(`${LOCAL_AUTH_COOKIE_NAME}=`)) {
    return false;
  }

  for (const name of headers.keys()) {
    if (name.toLowerCase().startsWith("x-omnyo-gate-")) {
      return false;
    }
  }

  return true;
}

function wrapTestAppWithLocalAuth(
  rawApp: ReturnType<typeof createApp>["app"],
  localAuthToken: string,
): ReturnType<typeof createApp>["app"] {
  const originalRequest = rawApp.request.bind(rawApp);

  const wrappedRequest: typeof rawApp.request = (
    input,
    requestInit,
    ...rest
  ) => {
    const merged = new Headers(
      input instanceof Request ? input.headers : undefined,
    );

    if (requestInit?.headers !== undefined) {
      const override = new Headers(requestInit.headers);

      override.forEach((value, key) => {
        merged.set(key, value);
      });
    }

    if (shouldAttachDefaultLocalAuth(merged)) {
      merged.set(LOCAL_AUTH_TOKEN_HEADER, localAuthToken);

      if (input instanceof Request) {
        return originalRequest(
          new Request(input, { headers: merged }),
          requestInit === undefined
            ? undefined
            : { ...requestInit, headers: merged },
          ...rest,
        );
      }

      return originalRequest(
        input,
        { ...requestInit, headers: merged },
        ...rest,
      );
    }

    return originalRequest(input, requestInit, ...rest);
  };

  const originalFetch = rawApp.fetch.bind(rawApp);

  const wrappedFetch: typeof rawApp.fetch = (input, env, executionCtx) => {
    const merged = new Headers(
      input instanceof Request ? input.headers : undefined,
    );

    if (shouldAttachDefaultLocalAuth(merged) && input instanceof Request) {
      merged.set(LOCAL_AUTH_TOKEN_HEADER, localAuthToken);

      return originalFetch(
        new Request(input, { headers: merged }),
        env,
        executionCtx,
      );
    }

    return originalFetch(input, env, executionCtx);
  };

  return new Proxy(rawApp, {
    get(target, prop, receiver) {
      if (prop === "request") {
        return wrappedRequest;
      }

      if (prop === "fetch") {
        return wrappedFetch;
      }

      const value = Reflect.get(target, prop, receiver);

      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createTestDaemonHostKey(
  args: Partial<TestDaemonKeyParts> = {},
): string {
  return encodeTestDaemonKey({
    hostId: args.hostId ?? "host-1",
  });
}

let migratedTemplate: Buffer | null = null;

async function initializeTestPlugins(
  pluginService: Pick<PluginService, "start">,
): Promise<void> {
  let startupHoldActive = true;

  try {
    await pluginService.start({
      hold: {
        sources: listBundledPluginRegistrations().map(
          (plugin) => `builtin:${plugin.name}`,
        ),
        detail: "Builtin services are not started by the server test fixture",
        isActive: async () => startupHoldActive,
      },
    });
  } finally {
    startupHoldActive = false;
  }
}

export function createTestDb(): DbConnection {
  if (migratedTemplate === null) {
    migratedTemplate = getOrBuildCachedSqliteTemplateBuffer("server", () => {
      const db = initDb(":memory:");

      try {
        return db.$client.serialize();
      } finally {
        db.$client.close();
      }
    });
  }

  return createConnection(migratedTemplate);
}

interface InternalTestAppHarnessResult {
  harness: TestAppHarness;
  closeWebSockets: () => Promise<void>;
  injectWebSocket: ReturnType<typeof createApp>["injectWebSocket"];
}

async function createInternalTestAppHarness(
  overrides: TestAppHarnessConfigOverrides = {},
): Promise<InternalTestAppHarnessResult> {
  const {
    databaseSource,
    persistentFixture,
    listenerHost,
    workerQuestions,
    botOwnerDialog,
    teamBotExecution,
    staticDir,
    appUpdateService,
    appVersionService,
    terminalAttachTimeoutMs = TEST_TERMINAL_RPC_TIMEOUT_MS,
    terminalCloseTimeoutMs,
    terminalOpenTimeoutMs = TEST_TERMINAL_RPC_TIMEOUT_MS,
    nativeRootsClock,
    seedFirstPartyProviders = true,
    ...configOverrides
  } = overrides;

  const logger = createTestLogger();

  const dataDir =
    persistentFixture?.dataDir ??
    (await mkdtemp(join(tmpdir(), "omnyo-server-test-")));

  const vault = await openSecretVault(dataDir);

  const db =
    databaseSource === undefined ? createTestDb() : initDb(databaseSource);

  setAppSettings(db, {
    ...getAppSettings(db),
    machineGitCredentialsEnabled: false,
  });
  const hub = new NotificationHubImpl();
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const workspaceReadCaches = new WorkspaceReadCaches({ hub });

  const providerRegistry = createProviderRegistryService({
    readUserProviderPreferences: () => {
      const settings = getAppSettings(db);

      return {
        providerOrder: settings.providerOrder,
        disabledProviderIds: getDisabledProviderIds(db),
        defaultProviderId: settings.defaultProviderId,
      };
    },
  });

  const pluginHostArtifacts = new PluginHostArtifactRegistry();

  const providerNativeRoots = createProviderNativeRootsCache(
    nativeRootsClock === undefined ? {} : { now: nativeRootsClock },
  );

  for (const extra of overrides.extraProviders ?? []) {
    providerRegistry.register({
      ...buildPluginProviderRegistration({
        available: true,
        pluginId: extra.pluginId,
        declaration: validatePluginProviderDeclaration(extra.declaration),
        iconHash: null,
        readSettings: () => ({}),
      }),
      pluginId: extra.pluginId,
      iconNames: new Set<string>(),
    });
  }

  if (seedFirstPartyProviders) {
    await registerFirstPartyProviders(providerRegistry, {
      artifacts: pluginHostArtifacts,
    });
  }

  const lifecycleDedupers = createLifecycleDedupers();

  const machineAuth = await createMachineAuthService({
    db,
    logger,
    vault,
  });

  await machineAuth.ensureReady();

  const testMachineAuth = {
    ...machineAuth,
    async verifyDaemonHostKey(token: string) {
      const testKey = decodeTestDaemonKey(token);

      if (testKey) {
        return {
          keyId: `test:${testKey.hostId}`,
          metadata: testKey,
        };
      }

      return machineAuth.verifyDaemonHostKey(token);
    },
  };

  const config: ServerRuntimeConfig = {
    appAliasOrigins: [],
    appVersion: "0.0.0-test",
    builtinSkillsRootPath: join(dataDir, "builtin-skills"),
    customModels: [],
    dataDir,
    featureFlags: defaultFeatureFlags,
    performanceDiagnosticsAvailable: false,
    nativeClaudeProfilesOwnerPilotAvailable: false,
    hostDaemonPort: 3001,
    inheritedSkillsRootPaths: [],
    isDevelopment: true,
    serverPort: 3334,
    sharedSkillRoots: { user: [], project: [] },
    appUrl: "https://omnyo.example.test",
    ...configOverrides,
  };

  const terminalSessions = new TerminalSessionLifecycle({
    attachTimeoutMs: terminalAttachTimeoutMs,
    ...(terminalCloseTimeoutMs === undefined
      ? {}
      : { closeTimeoutMs: terminalCloseTimeoutMs }),
    config,
    db,
    hub,
    logger,
    openTimeoutMs: terminalOpenTimeoutMs,
    vault,
  });

  const omnyoAppManagedConfig = await createOmnyoAppManagedConfigReloader({
    config,
    hub,
    logger,
  });

  const telemetry = createNoopTelemetryService();
  const skillTreeRegistry = new SkillTreeRegistry();
  const commandMetadata = new ServerCommandMetadata({ config, logger });
  const aiServices = createAiServiceRegistry();

  const pendingInteractions = new PendingInteractionLifecycle({
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth: testMachineAuth,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
  });

  pendingInteractions.start();
  setPluginToolCallRegistry(new PluginToolCallRegistry({ logger }));

  const appVersion =
    appVersionService ??
    createAppVersionService({
      sourceCommit: null,
      installKind: null,
      config,
    });

  const appUpdate =
    appUpdateService ??
    createAppUpdateService({
      currentCommit: null,
      appSurface: "web",
      config,
      countRunningThreads: () => countRunningThreadsForAppUpdate({ db, hub }),
      dataDir: config.dataDir,
      launcher: null,
      logger,
      mode: null,
      notifyChanged: () =>
        hub.notifySystem(["app-update-changed"], OWNER_AUDIENCE),
      setDraining: () => undefined,
      stopRunningThreads: async () => undefined,
    });

  const baseDeps: Omit<ServerAppDeps, "commandCatalogs"> = {
    appUpdate,
    appVersion,
    managedAppConfig: omnyoAppManagedConfig,
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth: testMachineAuth,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    providerNativeRoots,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
    watchInterests,
    sharedPorts,
    workspaceReadCaches,
    commandMetadata,
  };

  const commandCatalogs = new ProjectCommandCatalogs(baseDeps);
  const deps: ServerAppDeps = { ...baseDeps, commandCatalogs, workerQuestions };

  const {
    app: rawApp,
    closeWebSockets,
    injectWebSocket,
    localAuthToken,
    pluginCatalogService,
    pluginService,
    serverMove,
    tunnelProofToken,
  } = createApp(deps, {
    listenerHost: listenerHost ?? "127.0.0.1",
    ...(persistentFixture
      ? {
          localAuthToken: await (
            await import("@omnyo/config/local-auth")
          ).readOrCreateLocalAuthToken({ dataDir, env: {} }),
        }
      : {}),
    botOwnerDialog: botOwnerDialog ?? null,
    ...(teamBotExecution && { teamBotExecution }),
    ...(staticDir ? { staticDir } : {}),
  });

  const app = wrapTestAppWithLocalAuth(rawApp, localAuthToken);

  await initializeTestPlugins(pluginService);
  installDefaultEnvironmentProviders();

  return {
    harness: {
      app,
      rawApp,
      localAuthToken,
      config,
      db,
      deps,
      hub,
      pluginService,
      pluginCatalogService,
      serverMove,
      tunnelProofToken,
      async cleanup(): Promise<void> {
        await commandCatalogs.dispose();
        await commandMetadata.dispose();
        pendingInteractions.dispose();
        clearAllThreadProvisionSchedules();
        setPluginEnvironmentProviderBridge(undefined);
        await pluginService.stop();
        await closeThreadTimelinePageBuilders(db);

        if (!persistentFixture)
          await rm(dataDir, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 50,
          });
      },
    },
    closeWebSockets,
    injectWebSocket,
  };
}

export async function createTestAppHarness(
  overrides: TestAppHarnessConfigOverrides = {},
): Promise<TestAppHarness> {
  return (await createInternalTestAppHarness(overrides)).harness;
}

export async function withTestHarness<T>(
  run: (harness: TestAppHarness) => Promise<T>,
): Promise<T>;
export async function withTestHarness<T>(
  overrides: TestAppHarnessConfigOverrides,
  run: (harness: TestAppHarness) => Promise<T>,
): Promise<T>;
export async function withTestHarness<T>(
  overridesOrRun:
    | TestAppHarnessConfigOverrides
    | ((harness: TestAppHarness) => Promise<T>),
  maybeRun?: (harness: TestAppHarness) => Promise<T>,
): Promise<T> {
  const overrides: TestAppHarnessConfigOverrides =
    typeof overridesOrRun === "function" ? {} : overridesOrRun;

  const run = typeof overridesOrRun === "function" ? overridesOrRun : maybeRun;

  if (!run) {
    throw new Error("withTestHarness requires a run callback");
  }

  const harness = await createTestAppHarness(overrides);

  try {
    return await run(harness);
  } finally {
    await harness.cleanup();
  }
}

registerTestHarnessWarmup(() => withTestHarness(async () => undefined));

export async function startTestServer(
  overrides: TestAppHarnessConfigOverrides = {},
): Promise<RunningTestServer> {
  const { harness, closeWebSockets, injectWebSocket } =
    await createInternalTestAppHarness(overrides);

  let server!: ReturnType<typeof serve>;

  const resolvedAddress = await new Promise<AddressInfo>((resolveAddress) => {
    server = serve(
      {
        hostname: TEST_SERVER_HOST,
        port: overrides.persistentFixture?.port ?? 0,
        fetch: harness.rawApp.fetch,
      },
      resolveAddress,
    );
  });

  injectWebSocket(server);
  harness.config.serverPort = resolvedAddress.port;
  const baseUrl = `http://${TEST_SERVER_HOST}:${resolvedAddress.port}`;

  const unregisterTunnelProof = registerTunnelProof(
    baseUrl,
    harness.tunnelProofToken,
  );

  return {
    ...harness,
    baseUrl,
    async close(): Promise<void> {
      unregisterTunnelProof();

      const closeServer = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);

            return;
          }

          resolve();
        });
      });

      await closeWebSockets();
      await closeServer;
      await harness.cleanup();
    },
  };
}

type SdkFetch = NonNullable<Parameters<typeof createHttpTransport>[0]["fetch"]>;

export function createTestSdk(
  harness: Pick<TestAppHarness, "app"> & { localAuthToken?: string },
  fetchImpl?: SdkFetch,
) {
  const defaultFetch: SdkFetch = async (input, init) => {
    const request = new Request(input, init);

    if (
      harness.localAuthToken !== undefined &&
      shouldAttachDefaultLocalAuth(request.headers)
    ) {
      request.headers.set(LOCAL_AUTH_TOKEN_HEADER, harness.localAuthToken);
    }

    return harness.app.fetch(request);
  };

  return createOmnyoSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: fetchImpl ?? defaultFetch,
    }),
  });
}

export async function requestRaw(
  app: Pick<TestAppHarness["app"], "request">,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  return app.request(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
}

export async function requestJson<T>(
  app: Pick<TestAppHarness["app"], "request">,
  path: string,
  schema: z.ZodType<T>,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<{ response: Response; status: number; data: T }> {
  const response = await requestRaw(app, path, options);
  const data = schema.parse(await response.json());

  return { response, status: response.status, data };
}
