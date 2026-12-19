import {
  createMobileUpdateLogin,
  type MobileUpdateContext,
} from "../services/system/mobile-update-login.js";
import { effectiveCrashReportsEnabled } from "../services/system/diagnostics-policy.js";
import {
  setMachineEnvironmentVariable,
  deleteMachineEnvironmentVariable,
} from "../services/machines/environment-storage.js";
import {
  machineEnvironmentView,
  replaceMachineEnvironment,
} from "../services/machines/environment-settings.js";
import {
  assertNotMachineGate,
  assertNotMachineOrAnonymousGate,
  isMachineCredentialRequest,
  isWorkspaceOwner,
  getRequestPrincipal,
  requireOwnerRole,
  requireWorkspaceManager,
} from "../request-context.js";
import {
  APP_SURFACE_HEADER_NAME,
  BOOT_COMPACT_HEADER_NAME,
  parseRequestAppSurface,
} from "@omnyo/config/app-surface";
import { serverAccessStatus } from "../services/machines/server-access.js";
import {
  builtinProviderCommands,
  providerHasCommandSurface,
} from "../services/threads/provider-command-typeahead.js";
import {
  getAppSettings,
  getHost,
  getAppKeybindingOverrides,
  getExperiments,
  getStoredFaviconColor,
  getStoredThemeId,
  getUserPreferences,
  hasActiveThreadAttention,
  setAppSettings,
  setAppKeybindingOverrides,
  setExperiments,
  setStoredAppearance,
} from "@omnyo/db";
import {
  applyAppKeybindingOverrides,
  appSettingsSchema,
  customThemeNameSchema,
  isBuiltInThemeId,
  PERSONAL_PROJECT_ID,
  resolveCodeTheme,
  stripTrailingSlashes,
  type AppKeybindingOverrides,
  type AppTheme,
} from "@omnyo/domain";
import {
  sendProcessBugReport,
  setProcessErrorReportingEnabled,
} from "@omnyo/process-utils/error-reporting";
import {
  publicApiRoutes,
  voiceTranscriptionContextSchema,
  typedRoutes,
  type PublicApiSchema,
  type ServerAccessStatus,
  type SystemEnvironmentProvider,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import {
  hashedAssetCacheControl,
  pluginImageResponse,
  readMultipartFormData,
} from "./route-helpers.js";
import { effectivePort } from "../browser-request-guard.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
  listEnvironmentProviders,
  getMachineProvider,
  listMachineProviders,
} from "../services/plugins/plugin-extension-bridge.js";
import type { ServerAppDeps, ServerRuntimeConfig } from "../types.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import { ApiError } from "../errors.js";
import { OWNER_AUDIENCE } from "../ws/audience.js";
import {
  buildAiServicesView,
  testAiService,
  updateAiServiceSelection,
} from "../services/ai/ai-services-view.js";
import {
  resolveVoiceTranscriptionEnabled,
  transcribeVoiceInput,
} from "../services/ai/voice-transcription.js";
import { prepareVoiceInput } from "../services/ai/voice-prepare.js";
import {
  listSystemProviderInfos,
  resolveSystemExecutionOptions,
} from "../services/system/execution-options.js";
import {
  providerManagementCatalog,
  setProviderEnabled,
} from "../services/system/provider-management.js";
import { getProviderStates } from "../services/system/provider-states.js";
import { manageClaudeProfiles } from "../services/providers/claude-profiles.js";
import { getProviderUsageLimits } from "../services/system/usage-limits.js";
import {
  listCustomThemeNames,
  readCustomThemeCss,
  resolveAppTheme,
  resolveCustomThemeCssPath,
  resolveThemeRootPath,
} from "../services/system/custom-themes.js";
import {
  installGlobalCliSkills,
  listInstallableMachineIds,
  readGlobalCliSkillStatus,
} from "../services/skills/global-skill-install.js";
import { DEFAULT_APP_KEYBINDINGS } from "../services/system/app-keybindings.js";
import { resolvePrimaryHostId } from "../services/hosts/primary-host.js";
import {
  environmentProviderMatchesContext,
  environmentProviderAcceptsEmptyInputs,
} from "../services/environments/provider-availability.js";
import { environmentProviderMachineAvailability } from "../services/environments/provider-machine-availability.js";
import { machineProviderAcceptsEmptyInputs } from "../services/machines/provider-availability.js";
import {
  getNonDestroyedHostWithStatus,
  requirePublicProject,
} from "../services/lib/entity-lookup.js";

const LEADING_ENVIRONMENT_PROVIDER_IDS: readonly string[] = [
  "project-checkout",
  "git-worktree",
];

interface SystemConfigRequest {
  url: string;
  header(name: string): string | undefined;
}

function firstForwardedValue(value: string | undefined): string | undefined {
  return value?.split(",", 1)[0]?.trim() || undefined;
}

function providerLogoUrl(
  kind: "environment" | "machine",
  id: string,
  hash: string,
): string {
  return `/api/v1/system/providers/${encodeURIComponent(`${kind}:${id}`)}/logo?h=${hash}`;
}

function resolveSystemServerUrl(
  request: SystemConfigRequest,
  config: Pick<
    ServerRuntimeConfig,
    "appUrl" | "devAppPort" | "isDevelopment" | "serverPort"
  >,
): string {
  if (config.appUrl !== undefined) {
    return stripTrailingSlashes(config.appUrl);
  }

  const requestUrl = new URL(request.url);
  const forwardedHost = firstForwardedValue(request.header("x-forwarded-host"));

  if (forwardedHost === undefined) return requestUrl.origin;

  const forwardedProtocol =
    firstForwardedValue(request.header("x-forwarded-proto")) ??
    requestUrl.protocol.replace(/:$/u, "");

  const forwardedUrl = new URL(`${forwardedProtocol}://${forwardedHost}`);

  if (
    config.isDevelopment &&
    config.devAppPort !== undefined &&
    effectivePort(forwardedUrl) === config.devAppPort
  ) {
    forwardedUrl.port = String(config.serverPort);
  }

  return forwardedUrl.origin;
}

export function registerSystemRoutes(
  app: Hono,
  deps: ServerAppDeps,
  pluginService: PluginService,
): void {
  const { get, post, put, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.system;

  const themeRoot = resolveThemeRootPath(deps.config.dataDir);

  get(routes.attention, (context) =>
    context.json({
      hasAttention: hasActiveThreadAttention(
        deps.db,
        getRequestPrincipal(context).userId,
      ),
    }),
  );

  function readAppKeybindingOverrides(): AppKeybindingOverrides {
    try {
      return getAppKeybindingOverrides(deps.db);
    } catch (error) {
      deps.logger.error(
        { err: error },
        "Stored keyboard shortcut overrides are invalid; using defaults",
      );

      return [];
    }
  }

  async function resolveSelectedTheme(
    themeId: string,
    faviconColor: AppTheme["faviconColor"],
  ): Promise<AppTheme> {
    const pluginCss = await pluginService.readThemeCss(themeId);

    if (pluginCss !== null) {
      return {
        themeId,
        customCss: pluginCss,
        faviconColor,
        resolvedCodeTheme: resolveCodeTheme(
          pluginService.readThemeCodeTheme(themeId),
          themeId,
        ),
      };
    }

    return resolveAppTheme(themeRoot, themeId, faviconColor);
  }

  async function buildSystemConfigResponse(
    serverUrl: string,
    includeOwnerServerAccess: boolean,
    omitDefaultKeybindings = false,
  ) {
    const keybindingOverrides = readAppKeybindingOverrides();
    const allServerAccess = await serverAccessStatus(deps);

    const connectProvider = allServerAccess.providers.find(
      (provider) => provider.id === "connect",
    );

    const connectServerUrl =
      connectProvider?.availability?.status === "available"
        ? (connectProvider.availability.serverUrl ?? null)
        : null;

    const memberServerAccess: ServerAccessStatus = connectProvider
      ? {
          providers: [connectProvider],
          defaultProviderId: "connect",
          effectiveUrl: connectServerUrl,
          urlSource: null,
        }
      : {
          providers: [],
          defaultProviderId: "",
          effectiveUrl: null,
          urlSource: null,
        };

    const primaryHostId = resolvePrimaryHostId(deps);

    const localHelperPorts = [
      ...new Set([
        deps.config.hostDaemonPort,
        ...deps.hub.listDaemonLocalApiPorts(),
      ]),
    ];

    return {
      commandDefaultsByProvider: Object.fromEntries(
        deps.providerRegistry
          .list()
          .filter(providerHasCommandSurface)
          .map((registration) => [
            registration.info.id,
            builtinProviderCommands(
              registration.serverCapabilities.supportsManualCompaction,
            ),
          ]),
      ),
      generalSettings: compatibleGeneralSettings(),
      serverAccess: includeOwnerServerAccess
        ? allServerAccess
        : memberServerAccess,
      keybindings: omitDefaultKeybindings
        ? []
        : applyAppKeybindingOverrides(
            DEFAULT_APP_KEYBINDINGS,
            keybindingOverrides,
          ),
      defaultKeybindings: omitDefaultKeybindings ? [] : DEFAULT_APP_KEYBINDINGS,
      keybindingOverrides,
      experiments: getExperiments(deps.db),
      performanceDiagnosticsAvailable:
        deps.config.performanceDiagnosticsAvailable,
      appearance: await resolveSelectedTheme(
        getStoredThemeId(deps.db),
        getStoredFaviconColor(deps.db),
      ),
      customThemes: listCustomThemeNames(themeRoot),
      pluginThemes: pluginService.listThemes(),
      featureFlags: deps.config.featureFlags,
      hostDaemonPort: deps.config.hostDaemonPort,
      localHelperPorts,
      serverUrl,
      primaryHostId,
      primaryHostPlatform:
        primaryHostId === null
          ? null
          : deps.hub.getDaemonPlatformForHost(primaryHostId),
      voiceTranscriptionEnabled: resolveVoiceTranscriptionEnabled(deps),
      dataDir: deps.config.dataDir,
      appVersion: deps.config.appVersion,
      nativeTabPages: false,
      diagnostics: {
        release: deps.config.appVersion,
        ...(deps.config.errorReportingDsn === undefined
          ? {}
          : { sentryDsn: deps.config.errorReportingDsn }),
      },
    };
  }

  get(routes.config, async (context) => {
    const principal = getRequestPrincipal(context);
    const serverUrl = resolveSystemServerUrl(context.req, deps.config);

    const omitDefaultKeybindings =
      context.req.header(BOOT_COMPACT_HEADER_NAME) === "1" ||
      parseRequestAppSurface(context.req.header(APP_SURFACE_HEADER_NAME)) ===
        "mobile";

    const config = await buildSystemConfigResponse(
      serverUrl,
      isWorkspaceOwner(principal),
      omitDefaultKeybindings,
    );

    if (!isWorkspaceOwner(principal)) {
      return context.json({
        ...config,
        generalSettings: {
          ...config.generalSettings,
          defaultThreadMachineId:
            getUserPreferences(deps.db, principal.userId)
              ?.defaultThreadMachineId ?? null,
        },
        localHelperPorts: [],
        primaryHostId: null,
        primaryHostPlatform: null,
        voiceTranscriptionEnabled: false,
        dataDir: "",
        diagnostics: {
          release: deps.config.appVersion,
        },
      });
    }

    return context.json(config);
  });

  function compatibleGeneralSettings() {
    const settings = getAppSettings(deps.db);

    return {
      ...settings,
      showUnhandledProviderEvents: settings.showDiagnosticEvents,
    };
  }

  post(routes.claudeProfiles, async (context, payload) => {
    requireOwnerRole(context, "manage Claude profiles");
    assertNotMachineOrAnonymousGate(
      context,
      "Native Claude profiles are available only to the owner.",
    );

    return context.json(await manageClaudeProfiles(deps, payload));
  });

  post(routes.setMachineEnvironmentVariable, async (context, payload) => {
    requireOwnerRole(context, "change global environment settings");
    assertNotMachineGate(context, "change global environment settings", {
      code: "forbidden",
    });
    await setMachineEnvironmentVariable(deps.db, deps.vault, payload, null);
    deps.lifecycleDedupers.providerModelCatalogs.markAllStale();
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(await machineEnvironmentView(deps.db));
  });

  del(routes.deleteMachineEnvironmentVariable, async (context, payload) => {
    requireOwnerRole(context, "change global environment settings");
    assertNotMachineGate(context, "change global environment settings", {
      code: "forbidden",
    });
    await deleteMachineEnvironmentVariable(deps.db, payload.name, null);
    deps.lifecycleDedupers.providerModelCatalogs.markAllStale();
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(await machineEnvironmentView(deps.db));
  });

  get(routes.machineEnvironment, async (context) => {
    requireOwnerRole(context, "view global environment settings");

    return context.json(await machineEnvironmentView(deps.db));
  });
  put(routes.replaceMachineEnvironment, async (context, payload) => {
    requireOwnerRole(context, "change global environment settings");
    assertNotMachineGate(context, "change global environment settings", {
      code: "forbidden",
    });
    await replaceMachineEnvironment(deps.db, deps.vault, payload);
    deps.lifecycleDedupers.providerModelCatalogs.markAllStale();
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(await machineEnvironmentView(deps.db));
  });

  app.use(routes.generalSettings.path, async (context, next) => {
    if (context.req.method === "PUT") {
      requireOwnerRole(context, "change general settings");
      assertNotMachineGate(context, "change general settings");
    }

    await next();
  });

  put(routes.generalSettings, (context, payload) => {
    requireOwnerRole(context, "change general settings");
    assertNotMachineGate(context, "change general settings");

    const { showUnhandledProviderEvents, ...settings } = payload;
    const current = getAppSettings(deps.db);

    if (
      settings.usageConsent !== undefined &&
      JSON.stringify(settings.usageConsent) !==
        JSON.stringify(current.usageConsent)
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Change usage choices through the dedicated usage consent control.",
      );
    }

    const diagnosticValue =
      "showDiagnosticEvents" in settings
        ? settings.showDiagnosticEvents
        : undefined;

    const updatedSettings = appSettingsSchema.parse({
      ...settings,
      autoUpdateProviderClisOnStartup:
        settings.autoUpdateProviderClisOnStartup ??
        current.autoUpdateProviderClisOnStartup,
      defaultThreadMachineId:
        settings.defaultThreadMachineId === undefined
          ? current.defaultThreadMachineId
          : settings.defaultThreadMachineId,
      defaultPermissionMode:
        settings.defaultPermissionMode ?? current.defaultPermissionMode,
      modelPermissionModes:
        settings.modelPermissionModes ?? current.modelPermissionModes,
      allowFastServiceTier:
        settings.allowFastServiceTier ?? current.allowFastServiceTier,
      providerAllowFastServiceTier:
        settings.providerAllowFastServiceTier ??
        current.providerAllowFastServiceTier,
      telemetryEnabled: settings.telemetryEnabled ?? current.telemetryEnabled,
      usageConsent:
        settings.telemetryEnabled === false
          ? {
              ...current.usageConsent,
              count: "declined",
              product: "declined",
              countSource: "settings",
              productSource: "settings",
            }
          : current.usageConsent,
      crashReportsEnabled:
        settings.crashReportsEnabled ?? current.crashReportsEnabled,
      showGitChanges: settings.showGitChanges ?? current.showGitChanges,
      keepHistoryAfterContextClear:
        settings.keepHistoryAfterContextClear ??
        current.keepHistoryAfterContextClear,
      compactExpiredCache:
        settings.compactExpiredCache ?? current.compactExpiredCache,
      confirmThreadArchive:
        settings.confirmThreadArchive ?? current.confirmThreadArchive,
      onboardingCompletedAt:
        settings.onboardingCompletedAt === undefined
          ? current.onboardingCompletedAt
          : settings.onboardingCompletedAt,
      onboardingProgress:
        (settings.onboardingCompletedAt === undefined
          ? current.onboardingCompletedAt
          : settings.onboardingCompletedAt) !== null
          ? null
          : settings.onboardingProgress === undefined
            ? current.onboardingProgress
            : settings.onboardingProgress,
      showDiagnosticEvents:
        diagnosticValue === undefined ||
        (showUnhandledProviderEvents !== undefined &&
          diagnosticValue === current.showDiagnosticEvents)
          ? showUnhandledProviderEvents
          : diagnosticValue,
    });

    if (
      updatedSettings.defaultThreadMachineId !== null &&
      updatedSettings.defaultThreadMachineId !== current.defaultThreadMachineId
    ) {
      const machine = getHost(deps.db, updatedSettings.defaultThreadMachineId);

      if (
        !machine ||
        machine.destroyedAt !== null ||
        machine.type !== "persistent"
      ) {
        throw new ApiError(
          400,
          "invalid_request",
          "Choose an existing persistent machine for new chats.",
        );
      }
    }

    setAppSettings(deps.db, updatedSettings);

    deps.telemetry.setEnabled(updatedSettings.telemetryEnabled);
    setProcessErrorReportingEnabled(effectiveCrashReportsEnabled(deps));

    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(compatibleGeneralSettings());
  });

  get(routes.usageStatus, (context) => {
    requireOwnerRole(context, "view usage status");

    return context.json(
      deps.telemetry.status(context.req.header("x-omnyo-analytics-consent")),
    );
  });
  get(routes.usagePreview, (context) => {
    requireOwnerRole(context, "preview usage telemetry");

    return context.json(deps.telemetry.preview());
  });
  post(routes.usageConsent, (context, payload) => {
    requireOwnerRole(context, "grant usage consent");
    assertNotMachineGate(context, "grant usage consent", {
      code: "forbidden",
      message: "Machines cannot grant usage consent",
    });

    const result = deps.telemetry.choose(
      payload,
      payload.proof ?? context.req.header("x-omnyo-analytics-consent"),
    );

    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(result);
  });
  post(routes.usageErase, async (context, payload) => {
    requireOwnerRole(context, "change usage consent");
    assertNotMachineGate(context, "change usage consent", {
      code: "forbidden",
      message: "Machines cannot change usage consent",
    });

    return context.json(await deps.telemetry.erase(payload.proof));
  });

  post(routes.recordTelemetryEvent, (context, payload) => {
    deps.telemetry.capture(payload);

    return context.json({ ok: true });
  });

  post(routes.reportBug, async (context, payload) => {
    const result = await sendProcessBugReport(payload);

    if (result.status === "failed") {
      throw new ApiError(
        502,
        "bug_report_failed",
        result.reason === "timeout"
          ? "Sentry did not answer in time. Try again."
          : "Sentry did not accept the report. Try again.",
        true,
      );
    }

    return context.json(result);
  });

  put(routes.keyboardSettings, (context, payload) => {
    requireOwnerRole(context, "change keyboard settings");
    setAppKeybindingOverrides(deps.db, payload);
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(getAppKeybindingOverrides(deps.db));
  });

  put(routes.experiments, (context, payload) => {
    requireOwnerRole(context, "change experiment settings");
    setExperiments(deps.db, payload);
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return context.json(getExperiments(deps.db));
  });

  async function requireKnownTheme(themeId: string): Promise<void> {
    if (isBuiltInThemeId(themeId)) return;

    if ((await pluginService.readThemeCss(themeId)) !== null) return;

    if (!customThemeNameSchema.safeParse(themeId).success) {
      throw new ApiError(
        400,
        "invalid_request",
        `Invalid theme id '${themeId}'.`,
      );
    }

    if (readCustomThemeCss(themeRoot, themeId) === null) {
      throw new ApiError(
        404,
        "theme_not_found",
        `Custom theme '${themeId}' not found. Create ${resolveCustomThemeCssPath(themeRoot, themeId)} first.`,
      );
    }
  }

  put(routes.appearance, async (context, payload) => {
    requireOwnerRole(context, "change appearance settings");
    const { themeId, faviconColor } = payload;
    await requireKnownTheme(themeId);
    setStoredAppearance(deps.db, { themeId, faviconColor });
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);
    deps.telemetry.capture({
      name: "feature_used",
      properties: { feature: "theme_change" },
    });
    deps.telemetry.capture({
      name: "preference_changed",
      properties: {
        kind: "theme",
        value: isBuiltInThemeId(themeId) ? themeId : "custom",
      },
    });

    return context.json(await resolveSelectedTheme(themeId, faviconColor));
  });

  get(routes.resolveTheme, async (context) => {
    const themeId = context.req.param("id");
    await requireKnownTheme(themeId);

    return context.json(
      await resolveSelectedTheme(themeId, getStoredFaviconColor(deps.db)),
    );
  });

  get(routes.themes, async (context) =>
    context.json({
      dir: themeRoot,
      custom: listCustomThemeNames(themeRoot),
      plugins: pluginService.listThemes(),
      active: await resolveSelectedTheme(
        getStoredThemeId(deps.db),
        getStoredFaviconColor(deps.db),
      ),
    }),
  );

  post(routes.reloadConfig, async (context) => {
    assertNotMachineGate(context, "reload server configuration", {
      forbidAuthorization: true,
    });
    requireOwnerRole(context, "reload server configuration");

    try {
      await deps.managedAppConfig.reload({ notify: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ApiError(422, "invalid_config", message);
    }

    return context.json({ ok: true });
  });

  get(routes.cliSkillsStatus, async (context, query) => {
    requireOwnerRole(context, "inspect global CLI skills");

    return context.json(
      await readGlobalCliSkillStatus(deps, {
        hostIds:
          query.hostIds === undefined
            ? listInstallableMachineIds(deps)
            : query.hostIds.split(",").filter((hostId) => hostId.length > 0),
      }),
    );
  });

  post(routes.installCliSkills, async (context, body) => {
    requireOwnerRole(context, "install global CLI skills");

    return context.json(
      await installGlobalCliSkills(deps, { hostIds: body.hostIds }),
    );
  });

  get(routes.environmentProviders, async (context, query) => {
    const principal = getRequestPrincipal(context);
    const ownerUserId = principal.userId;
    const isOwner = isWorkspaceOwner(principal);

    if (
      query.hostId !== undefined &&
      getNonDestroyedHostWithStatus(deps, query.hostId, ownerUserId) === null
    ) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }

    const project =
      query.projectId === undefined
        ? null
        : requirePublicProject(deps.db, query.projectId, ownerUserId);

    return context.json({
      providers: (
        await Promise.all(
          listEnvironmentProviders()
            .filter(
              (record) =>
                project === null ||
                record.provider.requires.projectless ===
                  (project.id === PERSONAL_PROJECT_ID),
            )
            .sort((left, right) => {
              const leftIndex = LEADING_ENVIRONMENT_PROVIDER_IDS.indexOf(
                left.provider.id,
              );

              const rightIndex = LEADING_ENVIRONMENT_PROVIDER_IDS.indexOf(
                right.provider.id,
              );

              if (leftIndex !== -1 || rightIndex !== -1) {
                if (leftIndex === -1) return 1;

                if (rightIndex === -1) return -1;

                return leftIndex - rightIndex;
              }

              return (
                left.provider.displayName.localeCompare(
                  right.provider.displayName,
                ) || left.provider.id.localeCompare(right.provider.id)
              );
            })
            .map(async (record): Promise<SystemEnvironmentProvider | null> => {
              if (
                query.projectId !== undefined &&
                !environmentProviderMatchesContext(deps, record, {
                  projectId: query.projectId,
                  ownerUserId,
                  ...(query.hostId === undefined
                    ? {}
                    : { hostId: query.hostId }),
                })
              ) {
                return null;
              }

              const machineAvailability =
                query.projectId === undefined
                  ? {}
                  : environmentProviderMachineAvailability(deps, record, {
                      projectId: query.projectId,
                      ownerUserId,
                      ...(query.hostId === undefined
                        ? {}
                        : { hostId: query.hostId }),
                    });

              return {
                machineProviderId: null,
                id: record.provider.id,
                displayName: record.provider.displayName,
                description: record.provider.description,
                icon: record.provider.icon,
                logoUrl:
                  record.icon === undefined
                    ? null
                    : providerLogoUrl(
                        "environment",
                        record.provider.id,
                        record.icon.hash,
                      ),
                pluginId: record.pluginId,
                requires: record.provider.requires,
                inputs: record.provider.inputsJsonSchema,
                acceptsEmptyInputs:
                  await environmentProviderAcceptsEmptyInputs(record),
                availability:
                  query.hostId === undefined
                    ? null
                    : (machineAvailability[query.hostId] ?? null),
                machineAvailability,
              };
            }),
        )
      )
        .filter((provider) => provider !== null)
        .concat(
          query.hostId !== undefined
            ? []
            : (
                await Promise.all(
                  listEnvironmentCompositions().map(
                    async ({ pluginId, composition, icon }) => {
                      if (
                        !isOwner &&
                        composition.machineProviderId !== "manual"
                      ) {
                        return null;
                      }

                      const record = getEnvironmentProvider(
                        composition.environmentProviderId,
                      );

                      const machine = getMachineProvider(
                        composition.machineProviderId,
                      );

                      if (!record || !machine) return null;

                      if (
                        project !== null &&
                        (record.provider.requires.projectCheckout ||
                          record.provider.requires.gitRemote) &&
                        project.gitRemoteUrl === null
                      )
                        return null;

                      if (
                        project !== null &&
                        record.provider.requires.projectless !==
                          (project.id === PERSONAL_PROJECT_ID)
                      )
                        return null;

                      return {
                        id: composition.id,
                        displayName: composition.displayName,
                        description: composition.description,
                        icon: composition.icon ?? "FolderUnknown",
                        logoUrl:
                          icon === undefined
                            ? null
                            : providerLogoUrl(
                                "environment",
                                composition.id,
                                icon.hash,
                              ),
                        pluginId,
                        machineProviderId: composition.machineProviderId,
                        environmentProviderId:
                          composition.environmentProviderId,
                        requires: record.provider.requires,
                        inputs: record.provider.inputsJsonSchema,
                        acceptsEmptyInputs:
                          await environmentProviderAcceptsEmptyInputs(record),
                        machineInputs: machine.provider.inputsJsonSchema,
                        machineAcceptsEmptyInputs:
                          await machineProviderAcceptsEmptyInputs(machine),
                        machineProviderPluginId: machine.pluginId,
                        availability: null,
                        machineAvailability: {},
                      };
                    },
                  ),
                )
              ).filter((provider) => provider !== null),
        ),
    });
  });

  get(routes.machineProviders, async (context) => {
    const isOwner = isWorkspaceOwner(getRequestPrincipal(context));

    const providers = isOwner
      ? listMachineProviders()
      : listMachineProviders().filter(
          (record) => record.provider.id === "manual",
        );

    return context.json({
      providers: await Promise.all(
        providers.map(async (record) => ({
          id: record.provider.id,
          displayName: record.provider.displayName,
          description: record.provider.description,
          icon: record.provider.icon,
          logoUrl:
            record.icon === undefined
              ? null
              : providerLogoUrl(
                  "machine",
                  record.provider.id,
                  record.icon.hash,
                ),
          pluginId: record.pluginId,
          inputs: record.provider.inputsJsonSchema,
          acceptsEmptyInputs: await machineProviderAcceptsEmptyInputs(record),
          supportsSuspend: record.provider.suspend !== null,
        })),
      ),
    });
  });

  get(routes.providers, async (context, query) =>
    context.json(
      await listSystemProviderInfos(deps, {
        ...query,
        ownerUserId: getRequestPrincipal(context).userId,
      }),
    ),
  );

  get(routes.providerCatalog, async (context) => {
    requireWorkspaceManager(context, "view provider management catalog");
    await deps.providerRegistry.whenRegistrationsSettled();

    return context.json(providerManagementCatalog(deps, pluginService));
  });
  put(routes.providerEnabled, async (context, payload) => {
    requireWorkspaceManager(context, "enable or disable providers");

    return context.json(
      await setProviderEnabled(
        deps,
        pluginService,
        context.req.param("id"),
        payload.enabled,
      ),
    );
  });

  get(routes.providerLogo, async (context) => {
    const providerId = context.req.param("id");

    const registration = providerId.startsWith("environment:")
      ? (getEnvironmentProvider(providerId.slice("environment:".length)) ??
        listEnvironmentCompositions().find(
          (record) =>
            record.composition.id === providerId.slice("environment:".length),
        ))
      : providerId.startsWith("machine:")
        ? getMachineProvider(providerId.slice("machine:".length))
        : deps.providerRegistry.get(providerId);

    if (registration?.icon !== undefined) {
      return pluginImageResponse(
        context,
        registration.icon,
        hashedAssetCacheControl(context.req.query("h"), registration.icon.hash),
      );
    }

    throw new ApiError(
      404,
      "provider_logo_not_found",
      `Provider '${providerId}' has no logo.`,
    );
  });

  get(routes.providerStates, async (context, query) =>
    context.json(
      await getProviderStates(deps, query, getRequestPrincipal(context).userId),
    ),
  );

  get(routes.usageLimits, async (context, query) =>
    context.json(
      await getProviderUsageLimits(
        deps,
        query,
        getRequestPrincipal(context).userId,
      ),
    ),
  );

  get(routes.executionOptions, async (context, query) =>
    context.json(
      await resolveSystemExecutionOptions(deps, {
        ...query,
        ownerUserId: getRequestPrincipal(context).userId,
      }),
    ),
  );

  get(routes.aiServices, async (context) => {
    requireWorkspaceManager(context, "view AI services");

    return context.json(await buildAiServicesView(deps));
  });

  put(routes.setAiServiceSelection, async (context, payload) => {
    requireWorkspaceManager(context, "configure AI services");

    return context.json(await updateAiServiceSelection(deps, payload));
  });

  post(routes.testAiService, async (context, payload) => {
    requireWorkspaceManager(context, "test AI services");

    return context.json(
      await testAiService(deps, {
        task: payload.task,
        signal: context.req.raw.signal,
      }),
    );
  });

  post(routes.attachmentDiagnostic, (context, diagnostic) => {
    deps.logger.warn(
      {
        ...diagnostic,
        appSurface:
          parseRequestAppSurface(context.req.header(APP_SURFACE_HEADER_NAME)) ??
          "api",
        serverVersion: deps.config.appVersion,
      },
      "Attachment upload diagnostic",
    );

    return context.json({ ok: true as const });
  });

  post(routes.voiceDiagnostic, (context, diagnostic) => {
    if (!getAppSettings(deps.db).crashReportsEnabled) {
      return context.json({ ok: true as const });
    }

    const fields = {
      ...diagnostic,
      appSurface:
        parseRequestAppSurface(context.req.header(APP_SURFACE_HEADER_NAME)) ??
        "api",
      serverVersion: deps.config.appVersion,
    };

    if (diagnostic.outcome === "failed")
      deps.logger.warn(fields, "Voice input diagnostic");
    else deps.logger.info(fields, "Voice input diagnostic");

    return context.json({ ok: true as const });
  });

  post(routes.voicePrepare, (context) => {
    requireOwnerRole(context, "prepare voice input");
    prepareVoiceInput(deps, { reason: "requested" });

    return context.json({ ok: true as const });
  });

  post(routes.voiceTranscription, async (context) => {
    requireOwnerRole(context, "use voice transcription");
    const formData = await readMultipartFormData(context.req);
    const file = formData.get("file");

    if (!(file instanceof File)) {
      throw new ApiError(400, "invalid_request", "Audio file is required");
    }

    const hasDiagnostic =
      formData.has("recordingId") || formData.has("attempt");

    const diagnostic = hasDiagnostic
      ? voiceTranscriptionContextSchema.safeParse({
          recordingId: formData.get("recordingId"),
          attempt: Number(formData.get("attempt")),
        })
      : null;

    if (diagnostic && !diagnostic.success) {
      throw new ApiError(
        400,
        "invalid_request",
        "Invalid voice diagnostic context",
      );
    }

    return context.json({
      text: await transcribeVoiceInput(deps, {
        file,
        prompt:
          typeof formData.get("prompt") === "string"
            ? String(formData.get("prompt"))
            : undefined,
        signal: context.req.raw.signal,
        diagnostic: diagnostic?.success ? diagnostic.data : undefined,
        willRetryProviderFailure:
          diagnostic?.success === true &&
          formData.get("willRetryProviderFailure") === "true",
      }),
    });
  });

  get(routes.version, async (context, query) =>
    context.json(
      await deps.appVersion.getSystemVersion({
        forceRefresh: query.force === "true",
      }),
    ),
  );

  const mobileUpdateLogin = createMobileUpdateLogin(deps.db);

  const updateLoginAllowed = (context: MobileUpdateContext) =>
    !isMachineCredentialRequest(context) || mobileUpdateLogin.signedIn(context);

  function assertAppUpdateAllowed(context: MobileUpdateContext): void {
    if (!mobileUpdateLogin.signedIn(context))
      assertNotMachineGate(context, "update the Omnyo server", {
        code: "forbidden",
      });
  }

  get(routes.mobileUpdateLogin, (context) => {
    requireOwnerRole(context, "sign in to mobile updates");
    context.header("Cache-Control", "no-store");

    return context.json({ signedIn: updateLoginAllowed(context) });
  });
  post(routes.startMobileUpdateLogin, (context) =>
    context.json(mobileUpdateLogin.start(context)),
  );
  post(routes.confirmMobileUpdateLogin, (context, body) =>
    context.json(mobileUpdateLogin.confirm(context, body.code)),
  );

  get(routes.appUpdate, async (context, query) =>
    context.json(
      await deps.appUpdate.getStatus({
        forceRefresh: query.force === "true" && updateLoginAllowed(context),
      }),
    ),
  );

  post(routes.applyAppUpdate, async (context, body) => {
    requireOwnerRole(context, "update the Omnyo server");
    assertAppUpdateAllowed(context);

    return context.json(
      await deps.appUpdate.apply({
        confirmInterruptingThreads: body.confirmInterruptingThreads,
        ...(body.drainNewTurns === undefined
          ? {}
          : { drainNewTurns: body.drainNewTurns }),
      }),
    );
  });

  post(routes.acknowledgeAppUpdate, async (context, body) => {
    requireOwnerRole(context, "update the Omnyo server");
    assertAppUpdateAllowed(context);

    return context.json(
      await deps.appUpdate.acknowledgeResult({ id: body.id }),
    );
  });

  post(routes.cancelAppUpdate, async (context) => {
    requireOwnerRole(context, "update the Omnyo server");
    assertAppUpdateAllowed(context);

    return context.json(await deps.appUpdate.cancel());
  });
}
