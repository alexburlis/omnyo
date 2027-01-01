import { ServerCommandMetadata } from "./services/skills/command-metadata.js";
import {
  admitConfiguredOmnyoStateWrites,
  retireCompletedOmnyoStateAdmissionV1,
} from "@omnyo/config/omnyo-state-startup";
import { ProjectCommandCatalogs } from "./services/threads/project-command-catalogs.js";
import { setDefaultResultOrder } from "node:dns";
import { randomUUID } from "node:crypto";

try {
  setDefaultResultOrder("ipv4first");
} catch {}

import { ApiError } from "./errors.js";
import { OWNER_AUDIENCE } from "./ws/audience.js";
import { readPrimaryHostIdFromDataDir } from "./services/hosts/primary-host-id.js";
import { closeThreadTimelinePageBuilders } from "./services/threads/timeline-page-builder.js";
import { requestQueuedMessageDispatch } from "./services/threads/queued-message-dispatch.js";
import {
  readRuntimeIdentity,
  verifyRuntimeIdentity,
  verifyHeldRuntimeRepair,
} from "@omnyo/server-archive";
import { ensureStartupHold } from "./services/maintenance/startup-hold.js";
import { prepareStaticAppAssets } from "./services/system/static-app-assets.js";
import {
  setMaintenanceFrozen,
  setServerMoveFrozen,
} from "./services/server-move/freeze-state.js";
import { registerTunnelProof } from "@omnyo/tunnel-client";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import { existsSync, readFileSync } from "node:fs";
import type { AppUpdateService } from "./services/system/app-update.js";
import type { WebUpdateService } from "./services/system/web-update.js";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerConfig } from "@omnyo/config/server";
import { readOrCreateLocalAuthToken } from "@omnyo/config/local-auth";
import { isLoopbackHostname } from "@omnyo/config/loopback";
import { toOptionalString } from "@omnyo/config/strings";
import { createLogger } from "@omnyo/config/logger-runtime";
import {
  buildUncaughtExceptionDiagnostic,
  captureProcessError,
  exitAfterFlushingProcessErrorReports,
  readProcessErrorReportingStatus,
  resolveProcessErrorReportingStatus,
  setProcessErrorReportingEnabled,
} from "@omnyo/process-utils/error-reporting";
import {
  getAppSettings,
  getDisabledProviderIds,
  getInstalledPlugin,
  listHosts,
  primeThreadUpdateActivity,
  getSessionById,
} from "@omnyo/db";
import { initDb } from "./db.js";
import { createApp } from "./server.js";
import { PendingInteractionLifecycle } from "./services/interactions/pending-interactions.js";
import { createMachineAuthService } from "./services/machine-auth.js";
import { openServerVault } from "./services/system/server-vault.js";
import { resolveBuiltinSkillsRootPath } from "./services/skills/builtin-skills-copy.js";
import { SkillTreeRegistry } from "./services/skills/injected-skills.js";
import { PluginHostArtifactRegistry } from "./services/plugins/plugin-host-artifact-registry.js";
import { createProviderNativeRootsCache } from "./services/providers/native-roots.js";
import { createAiServiceRegistry } from "./services/ai/ai-service-registry.js";
import {
  resumeMacosLaunchAgentRepair,
  stopMacosLaunchAgentRepairs,
} from "./services/hosts/macos-launch-agent-repair.js";
import { hasActiveTerminalSessions } from "./services/maintenance/server-maintenance.js";
import { createMacosServiceRepair } from "./services/hosts/macos-service-replacement.js";
import { createAppUpdateService } from "./services/system/app-update.js";
import { countRunningThreadsForAppUpdate } from "./services/threads/thread-runtime-display.js";
import {
  readBundledPluginName,
  readPrivateDeliverySnapshot,
} from "./services/system/private-delivery-guard.js";
import { createAppVersionService } from "./services/system/app-version.js";
import { createLauncherChannel } from "./services/system/launcher-channel.js";
import { startPublicHotUpdates } from "./services/system/public-hot-update.js";
import {
  isServerRestartDraining,
  setServerUpdateDraining,
} from "./services/system/server-update-drain.js";
import { createOmnyoAppManagedConfigReloader } from "./services/system/managed-app-config.js";
import { startGatedPerformanceDiagnostics } from "./services/system/performance-diagnostics.js";
import { startEventLoopStallMonitor } from "./services/system/event-loop-stall-monitor.js";
import { currentEventLoopWorkLabel } from "./services/system/event-loop-work.js";
import {
  runPeriodicSweeps,
  runStartupRecoverySweep,
} from "./services/system/periodic-sweeps.js";
import { sweepAutomaticProviderCliUpdates } from "./services/system/provider-cli-startup.js";
import { recoverServerStartupThreads } from "./services/threads/auto-recovery.js";
import { installProviderModelCatalogPrewarm } from "./services/providers/provider-model-catalog-prewarm.js";
import { installVoiceInputPrewarm } from "./services/ai/voice-prepare.js";
import { installProjectRemoteSync } from "./services/projects/project-remote-sync.js";
import {
  createProviderRegistryService,
  type ProviderRegistryService,
} from "./services/providers/provider-registry.js";
import type { PluginService } from "./services/plugins/plugin-service.js";
import { createTelemetryService } from "./services/system/telemetry.js";
import { TerminalSessionLifecycle } from "./services/terminals/terminal-session-lifecycle.js";
import { createLifecycleDedupers } from "./lifecycle-dedupers.js";
import type { ServerLogger, ServerRuntimeConfig } from "./types.js";
import { NotificationHub } from "./ws/hub.js";
import { startDaemonLivenessChecks } from "./ws/daemon-protocol.js";
import { WatchInterestCoordinator } from "./ws/watch-interests.js";
import { WorkspaceReadCaches } from "./services/environments/workspace-read-cache.js";
import { HostSharedPortCoordinator } from "./ws/host-shared-ports.js";
import { disconnectImportedDaemonSessions } from "./internal/session-owner-side-effects.js";
import {
  applyServerImportAtBoot,
  refuseInterruptedServerImport,
  repairLastServerMoveHostName,
} from "./services/server-move/pending-boot.js";
import { createConnectHold } from "./services/server-move/connect-hold.js";
import { stopRunningWorkForAppUpdate } from "./services/server-move/stop-work.js";
import { isServerMoveFrozen } from "./services/server-move/freeze-state.js";
import { reconcileServerMoveRunAtBoot } from "./services/server-move/reconcile.js";
import {
  retireServerProcess as retireProcessWithDeadline,
  SERVER_RETIRE_FORCE_EXIT_MS,
} from "./services/server-move/retire.js";
import {
  PluginToolCallRegistry,
  setPluginToolCallRegistry,
} from "./services/plugins/plugin-tool-calls.js";
import { startHttpListener } from "./http-listener.js";
import { registerLanListener } from "./services/machines/lan-listener.js";
import { lockServerDataDir } from "./services/system/data-dir-lock.js";
import { createIdleMemoryMaintenance } from "./services/system/idle-memory-maintenance.js";

export interface StartServerPluginsArgs {
  dataDir: string;
  logger: Pick<ServerLogger, "error" | "warn">;
  pluginService: Pick<PluginService, "start" | "startPeriodicUpdateChecks">;
  providerRegistry: Pick<ProviderRegistryService, "markRegistrationsSettled">;
}

export function startServerPlugins(
  args: StartServerPluginsArgs,
): Promise<void> {
  return args.pluginService
    .start({
      hold: createConnectHold({ dataDir: args.dataDir, logger: args.logger }),
    })
    .catch((error) => {
      args.logger.error({ err: error }, "Plugin startup failed");
    })
    .finally(() => {
      args.providerRegistry.markRegistrationsSettled();
      args.pluginService.startPeriodicUpdateChecks();
    });
}

export function getRuntimeBuildIdentity() {
  return { hostDaemonProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION };
}

interface ServerStartupResources {
  database: ReturnType<typeof initDb> | null;
  releaseDataDir: () => Promise<void>;
}

function readStaticSourceCommit(staticDir: string | undefined): string | null {
  if (staticDir === undefined) return null;

  try {
    const raw: unknown = JSON.parse(
      readFileSync(join(staticDir, "web-build.json"), "utf8"),
    );

    const commit =
      typeof raw === "object" && raw !== null && "sourceCommit" in raw
        ? raw.sourceCommit
        : null;

    return typeof commit === "string" && /^[0-9a-f]{40}$/u.test(commit)
      ? commit
      : null;
  } catch {
    return null;
  }
}

export async function runServer(serverConfig: ServerConfig): Promise<void> {
  await admitConfiguredOmnyoStateWrites(serverConfig.OMNYO_DATA_DIR);

  const resources: ServerStartupResources = {
    database: null,
    releaseDataDir: await lockServerDataDir({
      dataDir: serverConfig.OMNYO_DATA_DIR,
    }),
  };

  try {
    await runServerWithDataDirLock(serverConfig, resources);
  } catch (error) {
    resources.database?.$client.close();
    await resources.releaseDataDir();
    throw error;
  }
}

async function runServerWithDataDirLock(
  serverConfig: ServerConfig,
  resources: ServerStartupResources,
): Promise<void> {
  const bootMaintenanceHold = await ensureStartupHold(serverConfig);
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const packaged = existsSync(join(packageRoot, "dist", "omnyo-app.js"));

  const runtimeIdentity = packaged
    ? await verifyRuntimeIdentity(
        packageRoot,
        await readRuntimeIdentity(packageRoot),
      )
    : null;

  if (
    runtimeIdentity !== null &&
    runtimeIdentity.hostDaemonProtocolVersion !== HOST_DAEMON_PROTOCOL_VERSION
  )
    throw new Error("Packaged runtime protocol identity mismatch");

  await verifyHeldRuntimeRepair(
    serverConfig.OMNYO_DATA_DIR,
    bootMaintenanceHold,
    runtimeIdentity,
    packageRoot,
  );

  const runtimeVersion =
    runtimeIdentity?.runtimeVersion ?? serverConfig.OMNYO_APP_VERSION;

  const bootMaintenanceHeld =
    bootMaintenanceHold !== null && bootMaintenanceHold.phase !== "released";

  const logger = createLogger({
    component: "server",
    dataDir: serverConfig.OMNYO_DATA_DIR,
  });

  if (!bootMaintenanceHeld)
    await retireCompletedOmnyoStateAdmissionV1(
      serverConfig.OMNYO_DATA_DIR,
    ).catch((error: unknown) => {
      logger.warn(
        { err: error },
        "Could not retire the completed state migration record; it will be retried at the next start",
      );
    });

  await refuseInterruptedServerImport({
    dataDir: serverConfig.OMNYO_DATA_DIR,
    logger,
  });

  const vault = await openServerVault({
    dataDir: serverConfig.OMNYO_DATA_DIR,
    logger,
  });

  let diagnosticsEnabled = () => false;

  const db = initDb(serverConfig.databasePath, {
    slowQueryThresholdMs: () => (diagnosticsEnabled() ? 25 : 100),
    slowQueryDiagnosticsEnabled: () => diagnosticsEnabled(),
    slowQueryWork: currentEventLoopWorkLabel,
    dataDir: serverConfig.OMNYO_DATA_DIR,
    logger,
  });

  resources.database = db;

  const crashReportsEnabled = getAppSettings(db).crashReportsEnabled;
  setProcessErrorReportingEnabled(
    crashReportsEnabled &&
      resolveProcessErrorReportingStatus({
        dsn: serverConfig.OMNYO_SENTRY_DSN,
        nodeEnv: process.env.NODE_ENV,
        release: serverConfig.OMNYO_APP_VERSION,
      }).enabled,
  );

  const errorReporting = readProcessErrorReportingStatus({
    dsn: serverConfig.OMNYO_SENTRY_DSN,
    nodeEnv: process.env.NODE_ENV,
    release: serverConfig.OMNYO_APP_VERSION,
  });

  logger.info(
    {
      crashReportsEnabled,
      sentryErrorReporting: errorReporting.enabled
        ? "enabled"
        : errorReporting.reason,
    },
    errorReporting.enabled
      ? "Sentry error reporting enabled"
      : "Sentry error reporting disabled",
  );

  setMaintenanceFrozen(db, bootMaintenanceHeld);

  const serverImport = await applyServerImportAtBoot({
    dataDir: serverConfig.OMNYO_DATA_DIR,
    db,
    logger,
    now: Date.now(),
    vault,
  });

  const pendingServerMove = serverImport.pendingMove;

  if (pendingServerMove === null) {
    await repairLastServerMoveHostName({
      dataDir: serverConfig.OMNYO_DATA_DIR,
      db,
      logger,
    });
  }

  const serverMoveRun =
    pendingServerMove === null
      ? await reconcileServerMoveRunAtBoot({
          dataDir: serverConfig.OMNYO_DATA_DIR,
          logger,
          now: Date.now(),
        })
      : null;

  if (serverMoveRun?.kind === "recovery_required")
    setServerMoveFrozen(db, true);
  const hub = new NotificationHub();
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const workspaceReadCaches = new WorkspaceReadCaches({ hub });
  const lifecycleDedupers = createLifecycleDedupers();
  const appUrl = toOptionalString(serverConfig.OMNYO_APP_URL);

  const selfDir = dirname(fileURLToPath(import.meta.url));
  const appDir = resolve(selfDir, "../../app");
  const appDistDir = join(appDir, "dist");
  const isProduction = process.env.NODE_ENV === "production";

  const staticDir =
    isProduction && existsSync(appDistDir) ? appDistDir : undefined;

  const retainedStaticDirs = staticDir
    ? await prepareStaticAppAssets({
        staticDir,
        dataDir: serverConfig.OMNYO_DATA_DIR,
      })
    : [];

  const runningSourceCommit =
    serverConfig.OMNYO_APP_INSTALL_KIND === "source"
      ? (serverConfig.OMNYO_APP_SOURCE_COMMIT ?? null)
      : readStaticSourceCommit(staticDir);

  const runtimeConfig: ServerRuntimeConfig = {
    appAliasOrigins: serverConfig.OMNYO_APP_ALIAS_URLS,
    appCommit: runningSourceCommit,
    appVersion: runtimeVersion,
    builtinSkillsRootPath: resolveBuiltinSkillsRootPath(),
    crossHostAllowedCallerHosts:
      serverConfig.OMNYO_CROSS_HOST_ALLOWED_CALLER_HOSTS,
    crossHostTerminalGrants: serverConfig.OMNYO_CROSS_HOST_TERMINAL_GRANTS,
    customModels: [],
    dataDir: serverConfig.OMNYO_DATA_DIR,
    featureFlags: serverConfig.featureFlags,
    hostDaemonPort: serverConfig.OMNYO_HOST_DAEMON_PORT,
    inheritedSkillsRootPaths: serverConfig.OMNYO_INHERITED_SKILLS_ROOTS,
    isDevelopment: !isProduction,
    performanceDiagnosticsAvailable: serverConfig.OMNYO_PERF_DIAGNOSTICS,
    nativeClaudeProfilesOwnerPilotAvailable: true,
    serverPort: serverConfig.OMNYO_SERVER_PORT,
    sharedSkillRoots: { user: [], project: [] },
  };

  const providerRegistry = createProviderRegistryService({
    deferRegistrationsSettled: true,
    readUserProviderPreferences: () => {
      const settings = getAppSettings(db);

      return {
        providerOrder: settings.providerOrder,
        disabledProviderIds: getDisabledProviderIds(db),
        defaultProviderId: settings.defaultProviderId,
      };
    },
  });

  if (appUrl !== undefined) {
    runtimeConfig.appUrl = appUrl;
  }

  if (serverConfig.OMNYO_DEV_APP_PORT !== undefined) {
    runtimeConfig.devAppPort = serverConfig.OMNYO_DEV_APP_PORT;
  }

  if (
    resolveProcessErrorReportingStatus({
      dsn: serverConfig.OMNYO_SENTRY_DSN,
      nodeEnv: process.env.NODE_ENV,
      release: runtimeVersion,
    }).enabled
  ) {
    runtimeConfig.errorReportingDsn = serverConfig.OMNYO_SENTRY_DSN.trim();
  }

  if (serverConfig.OMNYO_SERVER_LAUNCH_ID !== undefined) {
    runtimeConfig.launchId = serverConfig.OMNYO_SERVER_LAUNCH_ID;
  }

  const terminalSessions = new TerminalSessionLifecycle({
    config: runtimeConfig,
    db,
    hub,
    logger,
    vault,
  });

  const omnyoAppManagedConfig = await createOmnyoAppManagedConfigReloader({
    config: runtimeConfig,
    hub,
    logger,
  });

  const telemetry = await createTelemetryService({
    collectorUrl: serverConfig.OMNYO_USAGE_COLLECTOR_URL,
    countRegion: serverConfig.OMNYO_USAGE_COUNT_REGION,
    db,
    appVersion: runtimeVersion,
    dataDir: serverConfig.OMNYO_DATA_DIR,
    enabled:
      serverConfig.OMNYO_TELEMETRY &&
      isProduction &&
      pendingServerMove === null,
    installKind: serverConfig.OMNYO_APP_INSTALL_KIND ?? "unknown",
    isMultiMachine: () =>
      listHosts(db).filter(
        (host) => host.destroyedAt === null && host.type === "persistent",
      ).length > 1,
    logger,
  });

  const machineAuth = await createMachineAuthService({
    db,
    logger,
    vault,
  });

  await machineAuth.ensureReady();
  const skillTreeRegistry = new SkillTreeRegistry();

  const commandMetadata = new ServerCommandMetadata({
    config: runtimeConfig,
    logger,
  });

  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  const providerNativeRoots = createProviderNativeRootsCache();

  const aiServices = createAiServiceRegistry({
    onStatusChange: () => hub.notifySystem(["config-changed"], OWNER_AUDIENCE),
  });

  const pendingInteractions = new PendingInteractionLifecycle({
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
  });

  if (!bootMaintenanceHeld && !isServerMoveFrozen(db))
    pendingInteractions.start();
  setPluginToolCallRegistry(new PluginToolCallRegistry({ logger }));

  const appUpdateMode = serverConfig.OMNYO_APP_UPDATE_MODE ?? null;

  const appVersion = createAppVersionService({
    installKind: serverConfig.OMNYO_APP_INSTALL_KIND ?? null,
    sourceCommit: serverConfig.OMNYO_APP_SOURCE_COMMIT ?? null,
    updateMode: appUpdateMode,
    config: runtimeConfig,
  });

  const updateHostId = readPrimaryHostIdFromDataDir({
    dataDir: serverConfig.OMNYO_DATA_DIR,
  });

  const requestUpdateAdmission = async (
    command:
      | {
          type: "runtime_update.acquire";
          ownerId: string;
          closePluginLeases: string[];
        }
      | { type: "runtime_update.release"; ownerId: string },
  ): Promise<void> => {
    const sessionId =
      updateHostId === null
        ? null
        : hub.getDaemonSessionIdForHost(updateHostId);

    const session =
      sessionId === null ? null : getSessionById(db, { sessionId });

    if (
      updateHostId === null ||
      session?.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION
    )
      throw new ApiError(
        409,
        "runtime_update_busy",
        "The primary worker is not ready for guarded updates.",
      );

    const response = await hub.requestHostOnlineRpc({
      hostId: updateHostId,
      message: {
        type: "host-rpc.request",
        requestId: randomUUID(),
        command,
      },
      timeoutMs: 15_000,
    });

    if (!response.ok)
      throw new ApiError(409, response.errorCode, response.errorMessage);

    if (response.commandType !== command.type)
      throw new Error(
        "Worker update admission returned an unexpected response",
      );
  };

  let appUpdateRef: AppUpdateService | null = null;
  let webUpdateRef: WebUpdateService | null = null;

  const getRunningCoordinatorCommit = (): string | null =>
    appUpdateRef?.getCurrentCommit() ?? runtimeConfig.appCommit ?? null;

  const getLiveWebCommit = async (): Promise<string | null> =>
    webUpdateRef !== null ? webUpdateRef.activeSourceCommit() : null;

  const workSessionDeps = {
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
    getRunningCoordinatorCommit,
    getLiveWebCommit,
  };

  primeThreadUpdateActivity(db);

  const appUpdate = createAppUpdateService({
    currentCommit: runningSourceCommit,
    appSurface: serverConfig.OMNYO_APP_SURFACE,
    config: runtimeConfig,
    countRunningThreads: () => countRunningThreadsForAppUpdate({ db, hub }),
    acquireRestartHold: (ownerId, closePluginLeases) =>
      requestUpdateAdmission({
        type: "runtime_update.acquire",
        ownerId,
        closePluginLeases: [...closePluginLeases],
      }),
    releaseRestartHold: (ownerId) =>
      requestUpdateAdmission({ type: "runtime_update.release", ownerId }),
    dataDir: serverConfig.OMNYO_DATA_DIR,
    launcher: appUpdateMode === null ? null : createLauncherChannel(process),
    logger,
    mode: appUpdateMode,
    privateDelivery: {
      snapshot: () =>
        readPrivateDeliverySnapshot({
          dataDir: serverConfig.OMNYO_DATA_DIR,
          db,
        }),
      bundledName: async (pluginId) => readBundledPluginName({ db, pluginId }),
      flush: async () => {
        await Promise.all([
          webUpdate.flush(),
          pluginService.flushRegistrationOperations(),
        ]);
      },
    },
    notifyChanged: () =>
      hub.notifySystem(["app-update-changed"], OWNER_AUDIENCE),
    stopRunningThreads: (stopArgs) =>
      stopRunningWorkForAppUpdate(workSessionDeps, {
        ...stopArgs,
        forceForUpdate: true,
      }),
    setDraining: (draining) => {
      setServerUpdateDraining(db, draining, "app-update");

      if (!draining) {
        requestQueuedMessageDispatch(workSessionDeps, {
          kind: "idle-recovery",
          now: Date.now(),
        });
      }
    },
  });

  const appDeps = {
    appUpdate,
    appVersion,
    managedAppConfig: omnyoAppManagedConfig,
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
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
    getRunningCoordinatorCommit,
    getLiveWebCommit,
  };

  appUpdateRef = appUpdate;

  const commandCatalogs = new ProjectCommandCatalogs(appDeps);

  let pluginServiceRef: PluginService | null = null;

  let readProcessQos:
    | (() => ReturnType<
        typeof startEventLoopStallMonitor
      >["getProcessQosState"] extends () => infer R
        ? R
        : never)
    | null = null;

  const idleMemoryMaintenance = createIdleMemoryMaintenance({
    db,
    countRunningThreads: () => countRunningThreadsForAppUpdate({ db, hub }),
    listPluginDatabases: () => pluginServiceRef?.listPluginDatabases() ?? [],
    shrinkPluginDatabases: () => pluginServiceRef?.shrinkPluginDatabases() ?? 0,
  });

  const localAuthToken = await readOrCreateLocalAuthToken({
    dataDir: serverConfig.OMNYO_DATA_DIR,
    env:
      serverConfig.OMNYO_LOCAL_AUTH_TOKEN === undefined
        ? process.env
        : {
            ...process.env,
            OMNYO_LOCAL_AUTH_TOKEN: serverConfig.OMNYO_LOCAL_AUTH_TOKEN,
          },
  });

  const {
    app,
    closeWebSockets,
    injectWebSocket,
    pluginCatalogService,
    pluginService,
    maintenance,
    serverMove,
    tunnelProofToken,
    webUpdate,
  } = createApp(
    { ...appDeps, commandCatalogs },
    {
      localAuthToken,
      onActivity: () => idleMemoryMaintenance.markActivity(),
      serverMove: {
        appSurface: serverConfig.OMNYO_APP_SURFACE,
        bindHost: serverConfig.OMNYO_SERVER_BIND_HOST,
        manualImportPending: serverImport.manualImportPending,
        pending: pendingServerMove,
        restoredRun: serverMoveRun,
        retireProcess: retireServerProcess,
      },
      staticDir,
      retainedStaticDirs,
      readProcessQos: () => readProcessQos?.() ?? null,
      performanceDiagnosticsEnabled: () => diagnosticsEnabled(),
    },
  );

  pluginServiceRef = pluginService;
  webUpdateRef = webUpdate;

  disconnectImportedDaemonSessions(workSessionDeps, {
    sessions: serverImport.importedDaemonSessions,
  });

  const performanceDiagnostics = await startGatedPerformanceDiagnostics({
    allowed: serverConfig.OMNYO_PERF_DIAGNOSTICS,
    dataDir: serverConfig.OMNYO_DATA_DIR,
    db,
    hub,
    logger,
  });

  diagnosticsEnabled = performanceDiagnostics.isEnabled;

  const eventLoopStallMonitor = startEventLoopStallMonitor({
    logger,
    resourceSamplerPath: fileURLToPath(
      new URL(
        import.meta.url.endsWith(".ts")
          ? "../dist/stall-resource-sampler"
          : "./stall-resource-sampler",
        import.meta.url,
      ),
    ),
    thresholdMs: () => (diagnosticsEnabled() ? 100 : 300),
  });

  readProcessQos = () => eventLoopStallMonitor.getProcessQosState();

  const stopDaemonLivenessChecks = startDaemonLivenessChecks({
    ...workSessionDeps,
    sharedPorts,
  });

  const sweepDeps = {
    ...workSessionDeps,
    pluginSchedules: pluginService,
    plugins: pluginService,
  };

  let providerModelCatalogPrewarm: ReturnType<
    typeof installProviderModelCatalogPrewarm
  > | null = null;

  let voiceInputPrewarm: ReturnType<typeof installVoiceInputPrewarm> | null =
    null;

  let projectRemoteSync: ReturnType<typeof installProjectRemoteSync> | null =
    null;

  let sweepInterval: ReturnType<typeof setInterval> | null = null;

  let macosRepair: ReturnType<typeof createMacosServiceRepair> | undefined;
  let stopHotUpdates: (() => Promise<void>) | undefined;
  let backgroundStopped = false;

  function startHotUpdates() {
    const publicRuntime =
      appUpdateMode === "public" ||
      (appUpdateMode === null &&
        serverConfig.OMNYO_APP_SURFACE === "desktop" &&
        serverConfig.OMNYO_PUBLIC_HOT_UPDATES === true);

    if (
      backgroundStopped ||
      stopHotUpdates ||
      !isProduction ||
      !publicRuntime ||
      serverConfig.OMNYO_PUBLIC_HOT_UPDATES === false ||
      serverMoveRun?.kind === "completed"
    )
      return;
    stopHotUpdates = startPublicHotUpdates({
      dataDir: serverConfig.OMNYO_DATA_DIR,
      webUpdate,
      pluginService,
      blocked: () =>
        backgroundStopped ||
        isServerMoveFrozen(db) ||
        isServerRestartDraining(db),
      pluginArtifact: (id) => {
        const plugin = getInstalledPlugin(db, id);

        return plugin?.enabled && plugin.sourceKind === "builtin"
          ? (plugin.activeArtifactId ?? "packaged")
          : null;
      },
      warn: (error) => logger.warn({ err: error }, "Public hot update failed"),
    });
  }

  const backgroundWork = {
    startPrewarms(): void {
      providerModelCatalogPrewarm ??=
        installProviderModelCatalogPrewarm(sweepDeps);
      voiceInputPrewarm ??= installVoiceInputPrewarm(sweepDeps);
      projectRemoteSync ??= installProjectRemoteSync(sweepDeps);
    },
    startPeriodicWorkers(options: {
      includePluginUpdateChecks: boolean;
    }): void {
      backgroundStopped = false;
      resumeMacosLaunchAgentRepair(appDeps);

      if (
        process.platform === "darwin" &&
        isProduction &&
        appUpdateMode === "public" &&
        updateHostId !== null
      ) {
        macosRepair ??= createMacosServiceRepair(
          appDeps,
          updateHostId,
          requestUpdateAdmission,
          () => {
            const status = maintenance.status();

            return (
              status.hold === null &&
              Object.values(status.activity).every((count) => count === 0) &&
              !hasActiveTerminalSessions(db)
            );
          },
        );
      }

      if (options.includePluginUpdateChecks) {
        startHotUpdates();
        pluginService.startPeriodicUpdateChecks();
      }

      pluginCatalogService.startPeriodicRefresh();

      if (sweepInterval === null) {
        let nextServiceCheck = 0;
        sweepInterval = setInterval(() => {
          telemetry.prune();

          if (!isServerMoveFrozen(db)) {
            if (macosRepair && Date.now() >= nextServiceCheck) {
              nextServiceCheck = Date.now() + 60_000;
              void macosRepair.maybeRun();
            }

            void idleMemoryMaintenance.runStepAsync();
            void runPeriodicSweeps(sweepDeps);
            void sweepAutomaticProviderCliUpdates(sweepDeps, Date.now());
          }
        }, 10_000);
        sweepInterval.unref();
      }
    },
    async stopAll(): Promise<void> {
      backgroundStopped = true;
      stopMacosLaunchAgentRepairs(db);
      await Promise.all([stopHotUpdates?.(), macosRepair?.stop()]);
      macosRepair = undefined;
      stopHotUpdates = undefined;
      providerModelCatalogPrewarm?.stop();
      providerModelCatalogPrewarm = null;
      voiceInputPrewarm?.stop();
      voiceInputPrewarm = null;
      projectRemoteSync?.stop();
      projectRemoteSync = null;
      pluginCatalogService.stopPeriodicRefresh();
      await pluginService.stopPeriodicUpdateChecks();

      if (sweepInterval !== null) {
        clearInterval(sweepInterval);
        sweepInterval = null;
      }
    },
  };

  if (pendingServerMove === null && !bootMaintenanceHeld) {
    backgroundWork.startPrewarms();
  }

  if (
    pendingServerMove === null &&
    !bootMaintenanceHeld &&
    !isServerMoveFrozen(db)
  ) {
    await runStartupRecoverySweep(sweepDeps).catch((error) => {
      logger.error({ err: error }, "Startup recovery sweep failed");
    });
  }

  if (!isLoopbackHostname(serverConfig.OMNYO_SERVER_BIND_HOST)) {
    logger.warn(
      { bindHost: serverConfig.OMNYO_SERVER_BIND_HOST },
      "Wildcard server binding is active; requests require a local access token or authenticated session over TLS.",
    );
  }

  const server = startHttpListener({
    fetch: app.fetch,
    logger,
    serverConfig,
  });

  const stopLanListener = registerLanListener(appDeps, app.fetch);
  injectWebSocket(server);

  logger.info(
    {
      bindHost: serverConfig.OMNYO_SERVER_BIND_HOST,
      port: serverConfig.OMNYO_SERVER_PORT,
      dataDir: serverConfig.OMNYO_DATA_DIR,
    },
    "Server listening",
  );
  const loopbackBaseUrl = `http://127.0.0.1:${serverConfig.OMNYO_SERVER_PORT}`;

  const unregisterTunnelProof = registerTunnelProof(
    loopbackBaseUrl,
    tunnelProofToken,
  );

  const loopbackOrigin = new URL(loopbackBaseUrl).origin;

  const inProcessLoopbackFetch: typeof fetch = (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    let target: URL;

    try {
      target = new URL(rawUrl);
    } catch {
      return globalThis.fetch(input, init);
    }

    if (
      target.origin !== loopbackOrigin ||
      init?.body instanceof ReadableStream ||
      (input instanceof Request &&
        input.body !== null &&
        init?.body === undefined)
    ) {
      return globalThis.fetch(input, init);
    }

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );

    headers.delete("accept-encoding");

    const request =
      input instanceof Request
        ? new Request(input, { ...init, headers })
        : new Request(target, { ...init, headers });

    return Promise.resolve(
      app.fetch(request, {
        incoming: { socket: { remoteAddress: "127.0.0.1" } },
      }),
    );
  };

  pluginService.bindSdk({
    baseUrl: loopbackBaseUrl,
    localAuthToken,
    inProcessFetch: inProcessLoopbackFetch,
  });

  if (pendingServerMove === null && !bootMaintenanceHeld) {
    if (serverMoveRun?.kind === "completed") {
      logger.info(
        { moveId: serverMoveRun.run.status.moveId },
        "This server already moved before it restarted; retiring without starting plugins",
      );
      providerRegistry.markRegistrationsSettled();
    } else {
      void startServerPlugins({
        dataDir: serverConfig.OMNYO_DATA_DIR,
        logger,
        pluginService,
        providerRegistry,
      })
        .then(() => {
          startHotUpdates();

          return recoverServerStartupThreads(sweepDeps);
        })
        .catch((error: unknown) => {
          logger.error({ err: error }, "Post-plugin startup recovery failed");
        })
        .finally(() => {
          void serverMove.handlePluginsStarted();
        });
    }

    backgroundWork.startPeriodicWorkers({ includePluginUpdateChecks: false });
  } else {
    logger.info(
      { moveId: pendingServerMove?.moveId ?? bootMaintenanceHold?.id },
      "Server started in pending move mode; waiting for the target machine to activate it",
    );
  }

  maintenance.bindFrameworkResume(
    async () => {
      providerRegistry.markRegistrationsSettled();
    },
    () => {
      pendingInteractions.start();
      backgroundWork.startPrewarms();
      void runStartupRecoverySweep(sweepDeps).catch((error: unknown) =>
        logger.error({ err: error }, "Released maintenance recovery failed"),
      );
      backgroundWork.startPeriodicWorkers({ includePluginUpdateChecks: true });
    },
    () => backgroundWork.stopAll(),
  );
  let shutdownPromise: Promise<void> | null = null;

  const runShutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      unregisterTunnelProof();
      await stopLanListener();
      telemetry.stop();
      await commandCatalogs.dispose();
      await commandMetadata.dispose();
      serverMove.dispose();
      appUpdate.dispose();
      pendingInteractions.dispose();
      eventLoopStallMonitor.stop();
      await performanceDiagnostics.stop();
      stopDaemonLivenessChecks();
      await backgroundWork.stopAll();

      if (pendingServerMove === null) {
        await pluginService.stop().catch((error) => {
          logger.warn({ err: error }, "Plugin shutdown failed");
        });
      }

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
      await closeThreadTimelinePageBuilders(db);
      await closeServer;
      db.$client.close();
      await resources.releaseDataDir();
    })();

    return shutdownPromise;
  };

  function retireServerProcess(): void {
    logger.info({}, "Server moved to another machine; shutting down");
    retireProcessWithDeadline({
      exit: (code) => process.exit(code),
      forceExitAfterMs: SERVER_RETIRE_FORCE_EXIT_MS,
      shutdown: runShutdown,
    });
  }

  let exitingAfterUncaughtException = false;

  process.on(
    "uncaughtException",
    (error: unknown, origin: NodeJS.UncaughtExceptionOrigin) => {
      if (pluginService.handleUncaughtException(error)) return;

      const message =
        error instanceof Error ? (error.stack ?? error.message) : String(error);

      process.stderr.write(`${message}\n`);

      if (exitingAfterUncaughtException) return;
      exitingAfterUncaughtException = true;
      captureProcessError(error, {
        level: "fatal",
        stage: "uncaught-exception",
        diagnostic: buildUncaughtExceptionDiagnostic(error, origin),
      });
      exitAfterFlushingProcessErrorReports(1);
    },
  );

  process.once("SIGINT", () => {
    void runShutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void runShutdown().finally(() => process.exit(0));
  });
}
