import { RequestTraces, TRACE_MIGRATION } from "./traces.js";
import { registerVoice } from "./voice-service.js";
import { HISTORY_ROUTE, RESPONSES_ROUTE } from "./history.js";
import { requirePoolOwner } from "./access.js";
import {
  registerWorkflowService,
  registerMaintenanceAccount,
} from "./workflow-service.js";
import {
  PoolTelemetry,
  TELEMETRY_MIGRATION,
  TRAFFIC_MIGRATION,
  telemetryRpcContract,
} from "./telemetry.js";
import {
  retryAvailabilityContract,
  retryAvailabilityMethod,
  type RetryAvailability,
} from "./retry-contract.js";
import { modelFamily } from "./quota.js";
import { modelFamilySchema } from "./contracts.js";
import { registerComposerPredictions } from "./composer-predictions.js";
import { registerNativeClaudeRouting } from "./native-claude-routing.js";
import { registerUsageSource } from "./usage-source.js";
import {
  createUpstreamTransport,
  transportErrorCode,
} from "./upstream-transport.js";
import { z } from "zod";
import type {
  ExperimentalPluginProviderEnvContext,
  ExperimentalPluginProviderEnvHealthContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { poolModelNotice } from "./model-notice.js";
import { registerPoolCli } from "./cli.js";
import {
  CLAUDE_POOL_THREAD_RETIRED,
  accountPoolConfigSchema,
  accountPoolConfigSetInputSchema,
  poolAvailabilitySchema,
  type AccountPoolConfigController,
  type PoolProvider,
  type PoolStatus,
} from "./contracts.js";
import {
  AVAILABILITY_PATH,
  CLAUDE_API_KEY_PROXY_HEADER,
  CLAUDE_API_KEY_PROXY_PREFIX,
  PARENT_TOKEN_ENV,
  PARENT_URL_ENV,
  ParentAvailability,
  parentAllowsActor,
  readParentPool,
  type ParentPool,
} from "./parent-pool.js";
import {
  CODEX_COMPACT_PATH,
  createHub,
  DEFAULT_ACCOUNT_POOL_DRAIN_TIMEOUT_MS,
} from "./hub.js";

import { PoolOperations } from "./operations.js";
import {
  accountPoolRpcContract,
  createRpcHandlers,
  registerCodexResetRpc,
} from "./rpc.js";
import { CodexDeviceLogin } from "./codex-device-login.js";
import {
  ACCOUNT_POOL_ACCOUNTS_CHANGED,
  ACCOUNT_POOL_CONFIG_CHANGED,
} from "./realtime.js";
import {
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  pruneTelemetryTables,
  QUOTA_MIGRATIONS,
  QuotaStore,
  RoutingStore,
  TELEMETRY_RETENTION_BATCH_SIZE,
  TELEMETRY_RETENTION_MAX_AGE_MS,
  TELEMETRY_RETENTION_MAX_ROWS,
} from "./store.js";

export interface AccountPoolPluginOptions {
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  availabilityTtlMs?: number;
  codexRefreshUrl?: string;
  codexUsageUrl?: string;
  drainTimeoutMs?: number;
  maxAffinityBindings?: number;
  disposeTimeoutMs?: number;
  codexAuthBaseUrl?: string;
}

const DISPOSE_INSPECTION_TIMEOUT_MS = 2_000;

const TELEMETRY_PRUNE_INTERVAL_MS = 15 * 60_000;

const TELEMETRY_PRUNE_CATCHUP_DELAY_MS = 1_000;

const TELEMETRY_PRUNE_MAX_BATCHES_PER_RUN = 10;

const DISPOSE_INSPECTION_TIMEOUT = Symbol("dispose-inspection-timeout");

const HUB_BASE_PATH = "/api/v1/plugins/account-pool/http";

const RETIRED_CLAUDE_PATH = "/retired-claude-pool";

const CLAUDE_MODELS_ROUTE = "/claude/v1/models";

const PROVIDER_ROUTING_ENV: Record<PoolProvider, readonly string[]> = {
  claude: [
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
    "OMNYO_CLAUDE_MODELS_URL",
  ],
  codex: ["CODEX_OPENAI_BASE_URL", "CODEX_POOL_AUTH_TOKEN"],
};

interface PoolEnvEntry {
  name: string;
  value: string | { serverPath: string };
  reason: string;
}

export function helloResponse(): Response {
  return new Response(null, { status: 200 });
}

export function createAccountPoolPlugin(
  options: AccountPoolPluginOptions = {},
) {
  return async function accountPoolPlugin(api: PluginApi): Promise<void> {
    const storedConfig = z
      .record(z.string(), z.unknown())
      .parse((await api.storage.kv.get("config")) ?? {});

    const hasRemovedSettings =
      "cacheMissDebug" in storedConfig || "cacheMissMinTokens" in storedConfig;

    delete storedConfig.cacheMissDebug;
    delete storedConfig.cacheMissMinTokens;
    delete storedConfig.composerPredictionAllowance;
    let currentSettings = accountPoolConfigSchema.parse(storedConfig);

    if (hasRemovedSettings) {
      await api.storage.kv.set("config", currentSettings);
    }

    const config: AccountPoolConfigController = {
      get: () => currentSettings,
      set: async (input) => {
        const update = accountPoolConfigSetInputSchema.parse(input);

        const next = accountPoolConfigSchema.parse({
          ...currentSettings,
          ...update,
        });

        await api.storage.kv.set("config", next);
        currentSettings = next;
        api.realtime.publish(ACCOUNT_POOL_CONFIG_CHANGED, {});

        return next;
      },
    };

    const accounts = new AccountStore(api.storage.kv, api.experimental_secrets);
    const now = options.now ?? Date.now;
    const hubTokens = new HubTokenStore(api.experimental_secrets, now);
    await hubTokens.initialize();
    const enrolledHosts = await api.sdk.hosts.list();
    await hubTokens.prune(enrolledHosts.map((host) => host.id));
    const routing = new RoutingStore(api.storage.kv, now);
    const env = options.env ?? process.env;
    const parentPool = readParentPool(env);

    const proxyingParent = (): ParentPool | null =>
      parentPool !== null && currentSettings.parentMode === "proxy"
        ? parentPool
        : null;

    const db = api.storage.database();
    api.storage.migrate(db, [
      ...QUOTA_MIGRATIONS,
      TELEMETRY_MIGRATION,
      TRAFFIC_MIGRATION,
      TRACE_MIGRATION,
    ]);
    let disposed = false;
    let catchupTimer: ReturnType<typeof setTimeout> | null = null;

    const runTelemetryPrune = () => {
      if (disposed) return;

      try {
        const result = pruneTelemetryTables(db, {
          nowMs: now(),
          maxAgeMs: TELEMETRY_RETENTION_MAX_AGE_MS,
          maxRows: TELEMETRY_RETENTION_MAX_ROWS,
          batchSize: TELEMETRY_RETENTION_BATCH_SIZE,
          maxBatchesPerRun: TELEMETRY_PRUNE_MAX_BATCHES_PER_RUN,
        });

        if (
          result.measurementsDeleted > 0 ||
          result.quotaObservationsDeleted > 0
        ) {
          api.log.info(
            `Account Pooler pruned ${result.measurementsDeleted} measurements and ${result.quotaObservationsDeleted} quota observations.`,
          );
        }

        if (result.hasMore && !disposed && catchupTimer === null) {
          catchupTimer = setTimeout(() => {
            catchupTimer = null;
            runTelemetryPrune();
          }, TELEMETRY_PRUNE_CATCHUP_DELAY_MS);
          catchupTimer.unref();
        }
      } catch (error) {
        api.log.warn(
          `Account Pooler telemetry retention prune failed: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    };

    runTelemetryPrune();

    const pruneInterval = setInterval(
      runTelemetryPrune,
      TELEMETRY_PRUNE_INTERVAL_MS,
    );

    pruneInterval.unref();
    api.onDispose(() => {
      disposed = true;
      clearInterval(pruneInterval);

      if (catchupTimer !== null) {
        clearTimeout(catchupTimer);
        catchupTimer = null;
      }
    });
    const traces = new RequestTraces(db, now);
    api.onDispose(() => traces.dispose());
    const telemetry = new PoolTelemetry(db, now);
    const quotas = new QuotaStore(db, (quota) => telemetry.observeQuota(quota));
    api.rpc.register(telemetryRpcContract, {
      "experimental_telemetry.v1.report": async ({ accountId }, context) => {
        requirePoolOwner(context);

        if (
          accountId !== null &&
          (await accounts.get(accountId))?.ownerUserId !== "local-owner"
        )
          throw new Error("Telemetry account is not authorized");

        if (
          context.experimental_caller.kind !== "client" &&
          (context.experimental_caller.kind !== "plugin" ||
            context.experimental_caller.pluginId !== "omnyo--account-usage")
        )
          throw new Error("Telemetry caller is not authorized");

        if (
          accountId === null &&
          (await accounts.list()).some(
            (account) => account.ownerUserId !== "local-owner",
          )
        )
          throw new Error("Select an owned account for telemetry.");

        return telemetry.report(accountId);
      },
    });

    const transport =
      options.fetch === undefined ? createUpstreamTransport() : null;

    const upstreamFetch = options.fetch ?? transport?.fetch;

    const isAuthorizedActor = (
      actorUserId: string | undefined,
    ): actorUserId is string =>
      typeof actorUserId === "string" &&
      actorUserId.length > 0 &&
      (actorUserId === "local-owner" ||
        (api.experimental_team
          ?.listMembers()
          .some((member) => member.userId === actorUserId) ??
          false));

    const hub = createHub({
      resolveBotRoute: api.experimental_botRoute,
      telemetry,
      traces,
      accounts,
      quotas,
      affinity: new PoolAffinityStore(db),
      hubTokens,
      getSettings: () => currentSettings,
      fetch: upstreamFetch,
      now,
      codexRefreshUrl: options.codexRefreshUrl,
      codexUsageUrl: options.codexUsageUrl,
      drainTimeoutMs: options.drainTimeoutMs,
      maxAffinityBindings: options.maxAffinityBindings,
      getParentRoute: proxyingParent,
      isActorAuthorized(actor, sessionId) {
        if (!isAuthorizedActor(actor)) return false;

        if (sessionId === null) return true;

        if (!sessionId.startsWith("team:"))
          return (
            api.experimental_team?.getThreadOwnerUserId(sessionId) === actor
          );
        const route = api.experimental_botRoute?.(sessionId);

        return (
          route?.kind === "included" &&
          route.provider === "codex" &&
          route.actorUserId === actor &&
          route.sessionId === sessionId &&
          sessionId === "team:" + route.requestId &&
          route.routeId.startsWith("team/")
        );
      },
      onHandoffTiming:
        env.OMNYO_CODEX_HANDOFF_TRACE === "1"
          ? (sample) =>
              api.log.info(`Codex handoff pool ${JSON.stringify(sample)}`)
          : undefined,
      onUpstreamError: (provider, error) =>
        api.log.warn(
          `Account Pooler ${provider} transport failed: ${transportErrorCode(error)}.`,
        ),
      onUpstreamDiagnostic: (provider, diagnostic) =>
        api.log.warn(
          `Account Pooler ${provider} upstream diagnostic: ${JSON.stringify(diagnostic)}`,
        ),
      onAccountsChanged: () =>
        api.realtime.publish(ACCOUNT_POOL_ACCOUNTS_CHANGED, {}),
      onOAuthRefresh: (provider, accountId, outcome, detail) => {
        const message = `Account Pooler ${provider} account ${accountId} OAuth refresh ${outcome}: ${detail}`;

        if (outcome === "succeeded") api.log.info(message);
        else api.log.warn(message);
      },
    });

    if (transport !== null) {
      api.onDispose(async () => {
        await hub.stop();
        await transport.destroy();
      });
    }

    const availability =
      parentPool === null
        ? null
        : new ParentAvailability({
            parent: parentPool,
            fetch: upstreamFetch ?? fetch,
            now,
            ...(options.availabilityTtlMs === undefined
              ? {}
              : { ttlMs: options.availabilityTtlMs }),
            onError: (error) =>
              api.log.warn(
                `Account Pooler could not read parent availability: ${error instanceof Error ? error.message : String(error)}.`,
              ),
          });

    const parentStatus = async (): Promise<PoolStatus["parent"]> =>
      parentPool === null || availability === null
        ? null
        : {
            baseUrl: parentPool.baseUrl,
            mode: currentSettings.parentMode,
            availability: await availability.get(),
          };

    const operations = new PoolOperations(
      accounts,
      quotas,
      hub,
      hubTokens,
      routing,
      () => api.sdk.hosts.list(),
      async (hostId) =>
        (await api.sdk.system.providerStates({ hostId })).providers,
      now,
      () => api.realtime.publish(ACCOUNT_POOL_ACCOUNTS_CHANGED, {}),
      (accountId) => hub.refreshUsage(accountId, true),
      parentStatus,
      (threadId) =>
        api.experimental_team?.getThreadOwnerUserId(threadId) ?? null,
    );

    const codexLogin = new CodexDeviceLogin({
      fetch: upstreamFetch,
      now,
      authBaseUrl: options.codexAuthBaseUrl,
      validateTarget: (target, actorUserId) =>
        operations.validateLoginTarget("codex", target, actorUserId),
      saveLogin: (authenticated, target, actorUserId) =>
        operations.addCodexOAuth(authenticated, target, actorUserId),
    });

    if ((await accounts.listRoutable()).every((account) => !account.enabled)) {
      api.status.needsConfiguration(
        "Add an Anthropic API key or Codex account with `omnyo pool account add`.",
      );
    }

    const routedProviderSchema = z.enum(["claude", "codex"]);

    const claudeApiKeyRoute = "claude-api-key";

    const retryRouteSchema = z
      .enum(["claude", "claude-api-key", "codex"])
      .transform((route) => (route === claudeApiKeyRoute ? "claude" : route));

    const failedRequestSchema = z.object({
      requestId: z.string(),
      execution: z.object({
        model: z.string(),
        serviceTier: z.string().nullish(),
      }),
    });

    const retryAvailability = async (
      input: {
        threadId: string;
        requestId: string;
      },
      actorUserId: string,
    ): Promise<RetryAvailability> => {
      const provider = retryRouteSchema.safeParse(
        await api.storage.kv.get(`retry-route:${input.threadId}`),
      );

      if (!provider.success) return { kind: "not-routed" };

      const events = await api.sdk.threads.events.list({
        threadId: input.threadId,
        types: ["client/turn/requested"],
        order: "desc",
        limit: "1",
      });

      const request = failedRequestSchema.safeParse(events[0]?.data);

      if (!request.success || request.data.requestId !== input.requestId)
        return { kind: "unavailable", reason: "source-unavailable" };

      return hub.retryAvailability(
        provider.data,
        modelFamily(request.data.execution.model),
        request.data.execution.model,
        request.data.execution.serviceTier ?? null,
        actorUserId,
      );
    };

    api.rpc.register(
      retryAvailabilityContract,
      {
        [retryAvailabilityMethod]: async (
          input,
          context,
        ): Promise<RetryAvailability> => {
          const isTrustedProviderRetryPlugin =
            context.experimental_caller.kind === "plugin" &&
            context.experimental_caller.pluginId === "provider-retry";

          const threadOwnerUserId = api.experimental_team
            ? api.experimental_team.getThreadOwnerUserId(input.threadId)
            : "local-owner";

          if (!isTrustedProviderRetryPlugin) {
            requirePoolOwner(context);

            if (
              api.experimental_team?.getThreadOwnerUserId(input.threadId) !==
              context.experimental_callerUser?.userId
            )
              throw new Error("Thread routing is not authorized");
          }

          if (!threadOwnerUserId || !isAuthorizedActor(threadOwnerUserId))
            return { kind: "not-routed" };

          return retryAvailability(input, threadOwnerUserId);
        },
      },
      {
        experimental_discoverable: true,
        experimental_description:
          "Account Pooler retry availability for routed failed turns.",
      },
    );
    registerUsageSource(api, hub, now);
    registerNativeClaudeRouting(api, () => config.get().switchThreshold, now);
    registerComposerPredictions(api, hub, routing);
    registerVoice(api, hub, routing);
    registerWorkflowService(api, hub, routing);
    registerMaintenanceAccount(api, accounts, routing);
    registerCodexResetRpc(api, hub);
    api.rpc.register(
      accountPoolRpcContract,
      createRpcHandlers(operations, codexLogin, config, traces),
    );
    registerPoolCli(api, operations, codexLogin, config, hub, telemetry);

    api.experimental_botSources?.registerPrivatePool?.({
      async reviewMember(memberId, signal) {
        if (
          !memberId ||
          !(await operations.isRoutingEnabled("codex")) ||
          proxyingParent() !== null
        )
          throw new Error("Review your included Codex routing.");
        const account = await hub.workflowAccount("codex", signal, memberId);

        return {
          accountId: account.id,
          ...(await hub.privateAccount(account.id, memberId, signal)),
        };
      },
      async review(accountId, owner, signal) {
        if (!(await operations.isRoutingEnabled("codex")))
          throw new Error("Enable Codex routing.");

        return hub.privateAccount(accountId, owner, signal);
      },
      async send(route, instructions, input, reasoning, signal) {
        if (
          !(await operations.isRoutingEnabled("codex")) ||
          proxyingParent() !== null ||
          JSON.stringify(api.experimental_botRoute?.(route.sessionId)) !==
            JSON.stringify(route)
        )
          throw new Error("Private Ask routing changed.");

        const capability = await hubTokens.forRun({
          hostId: route.hostId,
          actorUserId: route.actorUserId,
          provider: "codex",
          sessionId: route.sessionId,
          botRequestId: route.requestId,
        });

        return hub.handle(
          new Request("https://hub.invalid/v1/responses", {
            method: "POST",
            signal,
            headers: {
              authorization: "Bearer " + capability,
              "content-type": "application/json",
              "thread-id": route.sessionId,
            },
            body: JSON.stringify({
              model: route.model,
              instructions,
              input: [
                {
                  role: "user",
                  content: [{ type: "input_text", text: input }],
                },
              ],
              reasoning: { effort: reasoning },
              tools: [],
              store: false,
              stream: true,
            }),
          }),
          "codex",
          "/v1/responses",
        );
      },
    });

    const canServe = async (
      provider: PoolProvider,
      actorUserId = "local-owner",
    ): Promise<boolean> => {
      if (!(await operations.isRoutingEnabled(provider))) return false;

      if (proxyingParent() !== null && availability !== null) {
        const parent = proxyingParent();

        return (
          parent !== null &&
          parentAllowsActor(parent, actorUserId, provider) &&
          (await availability.get())[provider]
        );
      }

      return operations.hasUsableEnabledAccount(provider, actorUserId);
    };

    const markerEntries = (token: string): PoolEnvEntry[] => [
      {
        name: PARENT_URL_ENV,
        value: { serverPath: HUB_BASE_PATH },
        reason: "Account Pooler hub for nested Omnyo servers on this machine",
      },
      {
        name: PARENT_TOKEN_ENV,
        value: token,
        reason: "Account Pooler hub token for this machine",
      },
    ];

    const legacyClaudeOverrides = (
      [
        "ENABLE_PROMPT_CACHING_1H",
        "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
      ] as const
    ).flatMap((name) =>
      parentPool !== null && env[name] !== undefined
        ? [
            {
              name,
              value: "",
              reason: "Clear the parent pool's Claude subscription override.",
            },
          ]
        : [],
    );

    const neutralized = (provider: PoolProvider): PoolEnvEntry[] => [
      ...PROVIDER_ROUTING_ENV[provider].map((name) => ({
        name,
        value: "",
        reason:
          "Account Pooler is isolated from the parent Omnyo server's pool on this instance",
      })),
      ...(provider === "claude" ? legacyClaudeOverrides : []),
    ];

    const canKeepOldClaudeRoute = async (
      context: Extract<
        ExperimentalPluginProviderEnvContext,
        { threadId: string }
      >,
    ): Promise<boolean> => {
      if (proxyingParent() !== null) return false;

      const [completion] = await api.sdk.threads.events.list({
        threadId: context.threadId,
        types: ["turn/completed"],
        order: "desc",
        limit: "1",
      });

      return (
        completion?.type === "turn/completed" &&
        typeof completion.data.providerThreadId === "string" &&
        (await hub.hasClaudeApiKeyAffinity(
          context.hostId,
          completion.data.providerThreadId,
          api.experimental_team?.getThreadOwnerUserId(context.threadId) ?? "",
          context.threadId,
        ))
      );
    };

    const contributeFor =
      (
        provider: PoolProvider,
        serving: (token: string) => Promise<PoolEnvEntry[]>,
      ) =>
      async (context: ExperimentalPluginProviderEnvContext) => {
        if (context.purpose === "model-list") {
          const actorUserId = context.actorUserId;

          if (!isAuthorizedActor(actorUserId)) {
            if (
              (await operations.isRoutingEnabled(provider)) &&
              ((await accounts.listRoutable()).some(
                (account) => account.enabled && account.provider === provider,
              ) ||
                proxyingParent() !== null)
            )
              throw new Error(
                "Account Pooler model listing requires an authenticated actor context.",
              );

            return parentPool === null ? [] : neutralized(provider);
          }

          if (await canServe(provider, actorUserId)) {
            const token = await hubTokens.forRun({
              hostId: context.hostId,
              actorUserId,
              provider,
              sessionId: "model-list",
              purpose: "model-list",
            });

            return serving(token);
          }

          if (actorUserId !== "local-owner")
            throw new Error(
              "No authorized pooled account is available for this user.",
            );

          return parentPool === null ? [] : neutralized(provider);
        }

        const actorUserId = api.experimental_team?.getThreadOwnerUserId(
          context.threadId,
        );

        if (
          !actorUserId ||
          (actorUserId !== "local-owner" &&
            !api.experimental_team
              ?.listMembers()
              .some((member) => member.userId === actorUserId))
        )
          throw new Error(
            "Account Pooler could not authenticate the thread owner.",
          );

        const parent = proxyingParent();

        if (
          parent !== null &&
          !parentAllowsActor(parent, actorUserId, provider)
        )
          throw new Error(
            "The parent pool has no authenticated capability for this actor and provider.",
          );
        const routeKey = `retry-route:${context.threadId}`;
        const bypassed = await routing.isBypassed(context.threadId);
        const bot = api.experimental_botRoute?.(context.threadId);

        if (bot?.kind === "held") throw new Error(bot.reason);

        if (
          bot &&
          (bypassed ||
            parent !== null ||
            bot.hostId !== context.hostId ||
            bot.provider !== provider ||
            bot.actorUserId !== actorUserId ||
            bot.sessionId !== context.threadId)
        )
          throw new Error("Protected account routing changed.");

        if (bypassed && actorUserId !== "local-owner")
          throw new Error(
            "Pool bypass requires authorization for the direct credential.",
          );

        if (
          !bypassed &&
          provider === "claude" &&
          (await operations.isRoutingEnabled(provider)) &&
          (await api.storage.kv.get(routeKey)) === "claude" &&
          !(await canKeepOldClaudeRoute(context))
        )
          throw new Error(CLAUDE_POOL_THREAD_RETIRED);

        if (!bypassed && (await canServe(provider, actorUserId))) {
          await api.storage.kv.set(
            routeKey,
            provider === "claude" ? claudeApiKeyRoute : provider,
          );

          const shareCodexPool =
            provider === "codex" &&
            process.env.OMNYO_CODEX_SHARED_APP_SERVER !== "0" &&
            context.sharedRun !== true &&
            !bot &&
            !bypassed &&
            parent === null &&
            !context.threadId.startsWith("team:");

          const token = await hubTokens.forRun(
            shareCodexPool
              ? {
                  hostId: context.hostId,
                  actorUserId,
                  provider: "codex",
                  sessionId: null,
                  purpose: "actor-codex-pool",
                }
              : {
                  hostId: context.hostId,
                  actorUserId,
                  provider,
                  sessionId: context.threadId,
                  ...(bot && { botRequestId: bot.requestId }),
                },
          );

          if (provider === "claude") {
            await routing.recordRouted(context.threadId, context.hostId);
          }

          return [...(await serving(token)), ...markerEntries(token)];
        }

        if (bot || actorUserId !== "local-owner")
          throw new Error(
            "No authorized pooled account is available for this thread.",
          );
        await api.storage.kv.delete(routeKey);

        return parentPool === null ? [] : neutralized(provider);
      };

    const proxiedHealth = async (
      provider: PoolProvider,
      context: ExperimentalPluginProviderEnvHealthContext,
    ) =>
      isAuthorizedActor(context.actorUserId) &&
      (await canServe(provider, context.actorUserId))
        ? {
            label: "Proxied",
            statusMessage:
              proxyingParent() === null
                ? "Credentials are provided by the Account Pooler hub."
                : "Credentials are proxied to the parent Omnyo server's Account Pooler.",
          }
        : null;

    api.providers.experimental_contributeEnv(
      "claude-code",
      contributeFor("claude", async (token) => [
        ...legacyClaudeOverrides,
        {
          name: "ANTHROPIC_BASE_URL",
          value: { serverPath: HUB_BASE_PATH },
          reason: "Routed through the Account Pooler hub",
        },
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          value: token,
          reason: "Account Pooler hub token for this machine",
        },
        {
          name: "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
          value: "1",
          reason:
            "Claude Code otherwise refreshes this machine's own Claude login while routed, which can spend its single-use refresh token and sign it out",
        },
        {
          name: "ENABLE_TOOL_SEARCH",
          value: "true",
          reason:
            "Claude Code turns tool search off behind a custom base URL; the hub forwards tool_reference blocks",
        },
        {
          name: "OMNYO_CLAUDE_MODELS_URL",
          value: { serverPath: `${HUB_BASE_PATH}${CLAUDE_MODELS_ROUTE}` },
          reason:
            "Claude Code lists only its cached models behind a custom base URL; Omnyo lists the pooled accounts' models from the hub",
        },
      ]),
    );
    api.providers.experimental_contributeEnvHealth("claude-code", (context) =>
      proxiedHealth("claude", context),
    );
    api.providers.experimental_contributeEnv(
      "codex",
      contributeFor("codex", async (token) => [
        {
          name: "CODEX_OPENAI_BASE_URL",
          value: { serverPath: `${HUB_BASE_PATH}/v1` },
          reason: "Routed through the Account Pooler hub",
        },
        {
          name: "CODEX_POOL_AUTH_TOKEN",
          value: token,
          reason: "Account Pooler hub token for this machine",
        },
      ]),
    );
    api.providers.experimental_contributeEnvHealth("codex", (context) =>
      proxiedHealth("codex", context),
    );
    api.providers.experimental_contributeModelNotice(
      "codex",
      async (context) =>
        isAuthorizedActor(context.actorUserId) &&
        proxyingParent() === null &&
        (await operations.isRoutingEnabled("codex"))
          ? poolModelNotice(
              (await hub.status(context.actorUserId)).accounts,
              "codex",
              currentSettings.switchThreshold,
              now(),
            )
          : null,
    );
    api.onDispose(async () => {
      codexLogin.dispose();
      let timer: ReturnType<typeof setTimeout> | null = null;

      try {
        const inspection = inspectDisableState(api, operations);

        const timeout = new Promise<typeof DISPOSE_INSPECTION_TIMEOUT>(
          (resolve) => {
            timer = setTimeout(
              () => resolve(DISPOSE_INSPECTION_TIMEOUT),
              options.disposeTimeoutMs ?? DISPOSE_INSPECTION_TIMEOUT_MS,
            );
            timer.unref();
          },
        );

        const result = await Promise.race([inspection, timeout]);

        if (result === DISPOSE_INSPECTION_TIMEOUT) {
          api.log.debug("Account Pooler disable inspection timed out.");

          return;
        }

        if (result !== null) api.log.warn(result);
      } catch (error) {
        api.log.debug(
          `Account Pooler disable inspection skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    });

    for (const [method, route] of [
      ["POST", "/v1/messages"],
      ["POST", "/v1/messages/count_tokens"],
      ["GET", CLAUDE_MODELS_ROUTE],
    ] as const) {
      api.http.route(
        method,
        route,
        (context) => hub.handle(context.req.raw, "claude", route),
        { auth: "none" },
      );
      api.http.route(
        method,
        `${CLAUDE_API_KEY_PROXY_PREFIX}${route}`,
        (context) => {
          const url = new URL(context.req.raw.url);
          url.pathname = `${HUB_BASE_PATH}${route}`;

          return hub.handle(new Request(url, context.req.raw), "claude", route);
        },
        { auth: "none" },
      );
      api.http.route(
        method,
        `${RETIRED_CLAUDE_PATH}${route}`,
        () =>
          Response.json(
            {
              type: "error",
              error: { type: "api_error", message: CLAUDE_POOL_THREAD_RETIRED },
            },
            { status: 409 },
          ),
        { auth: "none" },
      );
    }

    for (const route of [
      RESPONSES_ROUTE,
      HISTORY_ROUTE,
      CODEX_COMPACT_PATH,
      "/v1/images/generations",
      "/v1/images/edits",
      "/v1/alpha/search",
    ]) {
      api.http.route(
        "POST",
        route,
        (context) =>
          hub.handle(
            context.req.raw,
            "codex",
            route,
            route === HISTORY_ROUTE
              ? context.get("omnyoSubmittedImage")
              : undefined,
            context.get("omnyoPoolTraffic"),
          ),
        { auth: "none" },
      );
    }

    api.http.route(
      "POST",
      "/v1/review-trace",
      (context) => hub.reviewTrace(context.req.raw),
      { auth: "none" },
    );
    api.http.route(
      "GET",
      "/v1/models",
      (context) => hub.handle(context.req.raw, "codex", "/v1/models"),
      { auth: "none" },
    );
    api.http.route(
      "GET",
      AVAILABILITY_PATH,
      async (context) => {
        const identity = await hub.authenticateRun(context.req.raw);

        if (identity === null) return new Response(null, { status: 401 });

        if (identity.purpose === "model-list")
          return new Response(null, { status: 403 });

        return Response.json(
          poolAvailabilitySchema.parse({
            claude:
              identity.provider === "claude" &&
              (await canServe("claude", identity.actorUserId)),
            codex:
              identity.provider === "codex" &&
              (await canServe("codex", identity.actorUserId)),
          }),
          { headers: { [CLAUDE_API_KEY_PROXY_HEADER]: "1" } },
        );
      },
      { auth: "none" },
    );
    api.http.route(
      "GET",
      "/retry-availability",
      async (context) => {
        const identity = await hub.authenticateRun(context.req.raw);

        if (identity === null) return new Response(null, { status: 401 });

        if (identity.purpose === "model-list")
          return new Response(null, { status: 403 });

        const query = z
          .object({
            provider: routedProviderSchema,
            family: modelFamilySchema,
            model: z.string().min(1).optional(),
            serviceTier: z.string().min(1).optional(),
          })
          .safeParse(
            Object.fromEntries(new URL(context.req.raw.url).searchParams),
          );

        if (!query.success) return new Response(null, { status: 400 });

        if (identity.provider !== query.data.provider)
          return new Response(null, { status: 403 });

        return Response.json(
          await hub.retryAvailability(
            query.data.provider,
            query.data.family,
            query.data.model ?? null,
            query.data.serviceTier ?? null,
            identity.actorUserId,
          ),
        );
      },
      { auth: "none" },
    );
    api.http.route("HEAD", "/api/hello", () => helloResponse(), {
      auth: "none",
    });
    api.background.service("hub", {
      experimental_stopTimeoutMs:
        (options.drainTimeoutMs ?? DEFAULT_ACCOUNT_POOL_DRAIN_TIMEOUT_MS) +
        5_000,
      start: (signal) => hub.start(signal),
    });
  };
}

async function inspectDisableState(
  api: PluginApi,
  operations: PoolOperations,
): Promise<string | null> {
  const installed = await api.sdk.plugins.list();

  const disabled =
    installed.plugins.find((plugin) => plugin.id === api.pluginId)?.enabled ===
    false;

  if (!disabled) return null;
  const warnings = await operations.routedThreadsWithoutLocalLogin();

  if (warnings.length === 0) return null;

  return `Account Pooler disabled with ${warnings.length} recently routed thread${warnings.length === 1 ? "" : "s"} on machines without a local Claude login. Run omnyo pool status before disabling to inspect them.`;
}

export default createAccountPoolPlugin();
