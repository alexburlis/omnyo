import {
  reviewEventSchema,
  type RequestTraces,
  type TraceAttempt,
} from "./traces.js";
import {
  unpackHistory,
  MODELS_DIGEST_HEADER,
  HISTORY_CHUNKS,
  HISTORY_CHUNKS_HEADER,
  HISTORY_CHUNKS_PACKED,
  unpackImageHistory,
  HISTORY_IMAGES,
  HISTORY_IMAGES_PACKED,
  HISTORY_PACKED,
  HISTORY_ENCODING_HEADER,
  HISTORY_HEADER,
  HISTORY_MISS,
  HISTORY_OFFER,
  HISTORY_ROUTE,
  historyAck,
  HistoryCache,
  historyFromWire,
  historyToWire,
  historyScope,
  isPooledCodexRunToken,
  MAX_HISTORY_PATCH_BYTES,
  RESPONSES_ROUTE,
  type HistoryEntry,
} from "./history.js";
import {
  maintenanceAccountRevision,
  validatePooledWorkflowAllowance,
} from "./workflow-allowance.js";
import {
  workflowRequest,
  inspectWorkflowResponse,
} from "./workflow-transport.js";
import {
  CLAUDE_WORKFLOW_UNAVAILABLE,
  WORKFLOW_SYSTEM_PROMPT,
  type PoolWorkflowInput,
} from "./workflow-contract.js";
import {
  AUTO_CODEX_PREDICTION_MODEL,
  AUTO_CODEX_PREDICTION_MODEL_ORDER,
  DEFAULT_CODEX_PREDICTION_MODEL,
  type ComposerPredictionModelsResult,
  type composerPredictionSchema,
} from "./prediction-contract.js";
import { HandoffTiming, type HandoffReporter } from "./handoff-timing.js";
import type { PoolTelemetry, PoolTrafficContext } from "./telemetry.js";
import {
  retryAvailabilitySchema,
  type RetryAvailability,
} from "./retry-contract.js";
import {
  CLAUDE_API_KEY_PROXY_PREFIX,
  HUB_TOKEN_HEADER,
  readHubHeaderV1,
} from "./parent-pool.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  codexRejectionRequestDiagnostic,
  type CacheContext,
  type CodexMeasurement,
} from "./request-body.js";
import {
  isHostUnreachableTransportError,
  observeUpstreamResponse,
  upstreamDiagnostic,
  type UpstreamDiagnostic,
  type UpstreamDiagnosticContext,
} from "./upstream-transport.js";
import {
  codexResetCreditsInputSchema,
  codexRedeemResetInputSchema,
  type CodexResetCredits,
  type CodexRedeemReset,
  type CodexRedeemResetInput,
} from "./codex-reset-contract.js";
import {
  CodexResetAuthorizationError,
  fetchCodexResetCredits,
  redeemCodexReset,
  fetchCodexUsageAfterReset,
} from "./codex-resets.js";
import {
  DEFAULT_ACCOUNT_POOL_CONFIG,
  CLAUDE_POOL_LOGIN_RETIRED,
  CLAUDE_POOL_THREAD_RETIRED,
  isLegacyClaudeAccount,
  canUseAccount,
} from "./contracts.js";
import type {
  Account,
  AccountPoolConfig,
  AccountQuota,
  AccountSecret,
  ModelCatalogSummary,
  ModelFamily,
  PoolProvider,
  StoredPoolStatus,
} from "./contracts.js";
import { createClaudeAdapter } from "./claude-adapter.js";
import {
  isActiveModelRejection,
  isActivePredictionRejection,
  rejectsOtherModel,
} from "./model-compatibility.js";
import {
  advertisesServiceTier,
  codexCatalogFromOpenAi,
  codexServiceTierId,
  isActiveModelCatalog,
  listsModel,
  MAX_MODEL_CATALOG_BYTES,
  mergedCatalogEtag,
  mergeModelCatalogs,
  MODEL_CATALOG_INVALIDATION_INTERVAL_MS,
  MODEL_CATALOG_LIST_WAIT_MS,
  MODEL_CATALOG_PROBE_TIMEOUT_MS,
  MODEL_CATALOG_RETRY_MS,
  parseModelCatalog,
  type ModelCatalogHeader,
} from "./model-catalog.js";
import {
  codexQuotaFromUsage,
  createCodexAdapter,
  DEFAULT_CODEX_REFRESH_URL,
  DEFAULT_CODEX_USAGE_URL,
} from "./codex-adapter.js";
import type { ProviderAdapter } from "./provider-adapter.js";
import {
  OAuthRefreshError,
  TransientOAuthRefreshError,
} from "./provider-adapter.js";
import {
  accountStatus,
  routeRank,
  isSubscriptionRank,
  rejoinAt,
  hasUnknownPastThresholdReset,
  isSharedQuotaExhausted,
  isUsageRestricted,
  modelFamily,
  retryAfterMilliseconds,
} from "./quota.js";
import type {
  AccountBinding,
  PoolRunIdentity,
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QuotaStore,
} from "./store.js";
import {
  parentAllowsActor,
  parentRequestHeaders,
  readPoolRequestAttribution,
  type ParentPool,
} from "./parent-pool.js";

const ROUTE = "/api/v1/plugins/account-pool/http";

function hasStampedRun(request: Request): boolean {
  return readPoolRequestAttribution(request.headers).kind !== "none";
}

function matchesStampedRun(
  request: Request,
  identity: PoolRunIdentity,
): boolean {
  const attribution = readPoolRequestAttribution(request.headers);

  return (
    attribution.kind === "none" ||
    (attribution.kind === "bound" &&
      attribution.actorUserId === identity.actorUserId &&
      attribution.sessionId === identity.sessionId)
  );
}

const DEFAULT_USAGE_REFRESH_INTERVAL_MS = 5 * 60 * 1_000;

export const DEFAULT_ACCOUNT_POOL_DRAIN_TIMEOUT_MS = 60_000;

const EXHAUSTED_USAGE_REFRESH_INTERVAL_MS = 30 * 1_000;

const USAGE_FAILURE_INITIAL_BACKOFF_MS = 30 * 1_000;

const USAGE_FAILURE_MAX_BACKOFF_MS = 5 * 60 * 1_000;

const MAX_INLINE_HOLD_MS = 20_000;

const TRANSIENT_RETRY_DELAYS_MS = [1_000, 2_000];

const TRANSPORT_BACKOFF_INITIAL_MS = 2_000;

const TRANSPORT_BACKOFF_MAX_MS = 30_000;

const MAX_REFRESH_BACKOFF_MS = 60_000;

const MAX_REFRESH_BACKOFFS = 1_024;

const UPSTREAM_REJECTION_HOLD_MS = 60_000;

const MAX_FAILURE_DETAIL_BYTES = 1_024;

const FAILURE_DISPOSAL_TIMEOUT_MS = 250;

const AFFINITY_IDLE_TTL_MS = 65 * 60 * 1_000;

const MAX_AFFINITY_BINDINGS = 4_096;

export const CODEX_COMPACT_PATH = "/v1/responses/compact";

const CODEX_MODELS_PATH = "/v1/models";

const MODELS_ETAG_HEADER = "x-models-etag";

const MAX_REMEMBERED_MODELS_ETAGS = 256;

const VERIFIED_ACCOUNT_MODEL_TTL_MS = 60 * 60 * 1_000;

const MERGED_MODEL_CATALOG_CACHE_TTL_MS = 5 * 60 * 1_000;

interface CachedMergedModelCatalog {
  digest: string;
  etag: string | null;
  accountIds: string[];
  fetchedAt: number;
  accountsRevision: number;
}

const CATALOG_TOO_LARGE =
  "The Codex model list exceeded the Account Pooler's size limit.";

const DROPPED_RESPONSE_HEADERS = new Set([
  MODELS_DIGEST_HEADER,
  HISTORY_CHUNKS_HEADER,
  HISTORY_ENCODING_HEADER,
  HISTORY_HEADER,
  "content-encoding",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

type BotRoute = import("@omnyo/plugin-sdk").ProtectedPoolRoute;

type IncludedRoute = Extract<BotRoute, { kind: "included" }>;

interface HubOptions {
  traces?: RequestTraces;
  resolveBotRoute?: ((sessionId: string) => BotRoute | null) | undefined;
  codexUsageUrl: string;
  telemetry?: PoolTelemetry;
  onHandoffTiming?: HandoffReporter;
  accounts: AccountStore;
  quotas: QuotaStore;
  affinity: PoolAffinityStore;
  maxAffinityBindings: number;
  hubTokens: HubTokenStore;
  getSettings: () => AccountPoolConfig;
  adapters: ReadonlyMap<PoolProvider, ProviderAdapter>;
  fetch: typeof fetch;
  now: () => number;
  drainTimeoutMs: number;
  getParentRoute: () => ParentPool | null;
  isActorAuthorized: (actorUserId: string, sessionId: string | null) => boolean;
  onAccountsChanged: () => void;
  onUpstreamError: (provider: PoolProvider, error: unknown) => void;
  onUpstreamDiagnostic: (
    provider: PoolProvider,
    diagnostic: UpstreamDiagnostic,
  ) => void;
  onOAuthRefresh: (
    provider: PoolProvider,
    accountId: string,
    outcome: "succeeded" | "failed",
    message: string,
  ) => void;
}

interface SelectedAccount {
  rank: number;
  account: Account;
  quota: AccountQuota;
  keepAffinity: boolean;
  markedIncompatible: boolean;
  accept: () => void;
}

type Maintenance = NonNullable<PoolWorkflowInput["maintenance"]>;

type SourceCheck = (phase: "prepare" | "handoff" | "result") => Promise<void>;

function selectedAccount(account: Account, pin?: Maintenance) {
  return (
    !pin ||
    (pin.route === "pool" &&
      account.id === pin.accountId &&
      maintenanceAccountRevision(account) === pin.accountRevision)
  );
}

interface WorkflowLease {
  check?: SourceCheck;
  verifiedText?: string;
  input: PoolWorkflowInput;
  actorUserId: string;
  account: Account;
  controller: AbortController;
  used: boolean;
  revoke: () => void;
}

interface ActiveAccount {
  accountId: string;
}

interface PacingFlight {
  heldUntil: number;
  result: Promise<void>;
}

interface RoutingAttempt {
  binding: AccountBinding | null;
  active: ActiveAccount | null;
  pinnedAccountId: string | null;
}

interface UpstreamResult {
  trace?: TraceAttempt;
  observeDeliveredBytes?: boolean;
  response: Response;
  controller: AbortController;
  release: () => void;
}

interface RefreshBackoff {
  kind: "proactive" | "rejected" | "upstream";
  accessToken: string;
  retryAt: number;
  delayMs: number;
  error: TransientOAuthRefreshError;
}

type SecretUse = { kind: "normal" } | { kind: "rejected"; accessToken: string };

type SecretFlight =
  | { kind: "refresh"; use: SecretUse; result: Promise<AccountSecret> }
  | { kind: "rejection-check" | "replacement"; result: Promise<void> };

interface FailureSummary {
  status: number;
  message: string;
  headers: Record<string, string>;
}

interface TransportBackoff {
  retryAt: number;
  delayMs: number;
  probing: boolean;
}

interface UsageCheckFailure {
  kind: "rate-limited" | "failed";
  retryAt: number;
  attempts: number;
}

class UpstreamConnectionError extends Error {}

export class AccountPoolHub {
  private readonly workflowLeases = new Map<string, WorkflowLease>();
  private readonly history = new HistoryCache();
  private accepting = false;
  private stopping: Promise<void> | null = null;
  private stopped = new AbortController();
  private readonly inFlightByAccount = new Map<string, number>();
  private readonly activeControllers = new Map<
    AbortController,
    TraceAttempt | undefined
  >();
  private readonly refreshes = new Map<string, SecretFlight>();
  private readonly refreshBackoffs = new Map<string, RefreshBackoff>();
  private readonly transportBackoffs = new Map<
    PoolProvider,
    TransportBackoff
  >();
  private readonly pacingByAccount = new Map<string, PacingFlight>();
  private affinityBindings = new Map<string, AccountBinding>();
  private activeAccounts = new Map<string, ActiveAccount>();
  private readonly usageRefreshes = new Map<string, Promise<void>>();
  private readonly lastUsageRefreshAt = new Map<string, number>();
  private readonly usageFailures = new Map<string, UsageCheckFailure>();
  private readonly drainWaiters = new Set<() => void>();
  private readonly catalogProbes = new Map<string, Promise<void>>();
  private readonly modelsEtags = new Map<string, string>();
  private readonly catalogProbeRetryAt = new Map<string, number>();
  private readonly catalogInvalidatedAt = new Map<string, number>();
  private readonly verifiedAccountModels = new Map<string, number>();
  private readonly mergedModelCatalogCache = new Map<
    string,
    CachedMergedModelCatalog
  >();

  constructor(private readonly options: HubOptions) {}

  activeAccountId(provider: PoolProvider): string | null {
    return (
      [...this.activeAccounts].reverse().find(([key]) => {
        try {
          const scope: unknown = JSON.parse(key);

          return (
            Array.isArray(scope) &&
            scope[0] === "local-owner" &&
            scope[1] === provider
          );
        } catch {
          return false;
        }
      })?.[1].accountId ?? null
    );
  }

  async hasClaudeApiKeyAffinity(
    hostId: string,
    sessionId: string,
    actorUserId = "local-owner",
    threadId = sessionId,
  ): Promise<boolean> {
    const key = JSON.stringify([
      actorUserId,
      "claude",
      hostId,
      threadId,
      `session:${sessionId}`,
    ]);

    const binding = this.affinityBindings.get(key);

    if (
      !binding ||
      this.options.now() - binding.lastUsedAt >= AFFINITY_IDLE_TTL_MS
    )
      return false;
    const account = await this.options.accounts.get(binding.accountId);

    return (
      account?.provider === "claude" &&
      account.kind === "api-key" &&
      account.enabled &&
      canUseAccount(account, actorUserId)
    );
  }

  async start(signal: AbortSignal): Promise<void> {
    this.affinityBindings = this.options.affinity.loadBindings(
      this.options.now() - AFFINITY_IDLE_TTL_MS,
      MAX_AFFINITY_BINDINGS,
    );
    this.activeAccounts = new Map(
      [...this.affinityBindings]
        .filter(([key]) => key.startsWith("active:"))
        .map(([key, binding]) => [
          key.slice(7),
          { accountId: binding.accountId },
        ]),
    );
    this.pacingByAccount.clear();
    this.transportBackoffs.clear();
    this.stopped = new AbortController();
    this.stopping = null;

    if (signal.aborted) return;
    this.accepting = true;

    const abort = () => {
      void this.stop();
    };

    signal.addEventListener("abort", abort, { once: true });

    try {
      while (!signal.aborted) {
        await this.refreshUsage(undefined, false, signal);
        await waitForDelay(DEFAULT_USAGE_REFRESH_INTERVAL_MS, signal);
      }
    } finally {
      signal.removeEventListener("abort", abort);
      await this.stop();
      await Promise.all(this.usageRefreshes.values());
    }
  }

  async authenticateRun(request: Request): Promise<PoolRunIdentity | null> {
    const header = readHubHeaderV1(request.headers);

    const token =
      header.kind === "credential"
        ? header.token
        : readBearer(request.headers.get("authorization"));

    const identity = await this.options.hubTokens.authenticateRun(token);

    if (
      identity !== null &&
      !(
        (identity.purpose === "model-list" ||
          identity.purpose === "actor-codex-pool") &&
        hasStampedRun(request)
      ) &&
      matchesStampedRun(request, identity)
    )
      return this.options.isActorAuthorized(
        identity.actorUserId,
        identity.purpose === "model-list" || identity.sessionId === null
          ? null
          : identity.sessionId,
      )
        ? identity
        : null;

    return null;
  }

  async reviewTrace(request: Request): Promise<Response> {
    const identity = await this.authenticateRun(request);

    if (!identity) return new Response(null, { status: 401 });

    if (
      identity.actorUserId !== "local-owner" ||
      identity.provider !== "codex" ||
      identity.purpose === "model-list" ||
      identity.botRequestId !== undefined ||
      hasStampedRun(request) ||
      identity.sessionId?.startsWith("team:")
    )
      return new Response(null, { status: 403 });
    const traces = this.options.traces;

    if (!this.accepting || !traces) return new Response(null, { status: 503 });
    const body = await readBoundedBody(request.body, 512, request.signal);

    if (!body) return new Response(null, { status: 413 });
    let data: unknown;

    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response(null, { status: 400 });
    }

    const event = reviewEventSchema.safeParse(data);

    return new Response(null, {
      status: event.success && traces.review(event.data) ? 204 : 400,
    });
  }

  async replaceSecret(accountId: string, secret: AccountSecret): Promise<void> {
    while (true) {
      const existing = this.refreshes.get(accountId);

      if (existing !== undefined) {
        await existing.result.then(
          () => undefined,
          () => undefined,
        );
        continue;
      }

      const flight: SecretFlight = {
        kind: "replacement",
        result: this.options.accounts
          .writeSecret(accountId, secret)
          .then(async () => {
            this.refreshBackoffs.delete(accountId);
            await this.options.accounts.clearRejectedRefresh(accountId);
            const quota = this.options.quotas.get(accountId);
            this.options.quotas.put({ ...quota, error: null });
            this.options.quotas.clearModelRejections(accountId);
            this.options.quotas.clearPredictionRejection(accountId);
            this.options.quotas.clearModelCatalog(accountId);
            this.catalogProbeRetryAt.delete(accountId);
            this.clearVerifiedModelsForAccount(accountId);
            this.mergedModelCatalogCache.clear();
          })
          .finally(() => {
            if (this.refreshes.get(accountId) === flight)
              this.refreshes.delete(accountId);
          }),
      };

      this.refreshes.set(accountId, flight);

      return flight.result;
    }
  }

  async handle(
    request: Request,
    provider: PoolProvider,
    routePath: string,
    resolveImage?: (
      identity: PoolRunIdentity,
      ticket: string,
      encodedLength: number,
    ) => Promise<Uint8Array | null>,
    traffic?: PoolTrafficContext,
  ): Promise<Response> {
    const timing =
      provider === "codex" &&
      this.options.onHandoffTiming &&
      (routePath === RESPONSES_ROUTE || routePath === HISTORY_ROUTE)
        ? new HandoffTiming(this.options.onHandoffTiming)
        : undefined;

    const adapter = this.adapter(provider);

    const stamped = hasStampedRun(request);

    const stampedIdentity = stamped
      ? await this.authenticateRun(request)
      : null;

    if (stamped && stampedIdentity === null)
      return adapter.errorResponse(401, "Invalid Account Pooler run binding.");

    const workflowCapability = request.headers.get("x-omnyo-workflow-token");

    if (workflowCapability !== null) {
      if (stamped)
        return adapter.errorResponse(
          403,
          "Workflow capabilities do not authorize a shared run.",
        );

      if (provider === "claude")
        return adapter.errorResponse(403, CLAUDE_WORKFLOW_UNAVAILABLE);

      if (request.method !== "POST" || routePath !== RESPONSES_ROUTE)
        return adapter.errorResponse(
          403,
          "Workflow capabilities only allow text inference.",
        );

      return this.forwardWorkflow(request, workflowCapability, provider);
    }

    const identity = stampedIdentity ?? (await this.authenticateRun(request));

    if (identity === null) {
      return adapter.errorResponse(401, "Invalid Account Pooler bearer token.");
    }

    if (identity.provider !== provider)
      return adapter.errorResponse(
        403,
        "This Account Pooler capability is for another provider.",
      );

    const bot =
      identity.purpose === "model-list" || identity.sessionId === null
        ? null
        : this.options.resolveBotRoute?.(identity.sessionId);

    if (bot?.kind === "held") return adapter.errorResponse(403, bot.reason);

    if (identity.botRequestId !== bot?.requestId)
      return adapter.errorResponse(
        403,
        "The protected run is no longer authorized.",
      );

    if (
      bot &&
      (identity.actorUserId !== bot.actorUserId ||
        identity.sessionId !== bot.sessionId ||
        identity.hostId !== bot.hostId ||
        provider !== bot.provider ||
        request.method !== "POST" ||
        routePath !== RESPONSES_ROUTE ||
        this.options.getParentRoute() !== null)
    )
      return adapter.errorResponse(403, "Protected request route changed.");

    const isModelListRoute =
      request.method === "GET" &&
      ((provider === "codex" && routePath === CODEX_MODELS_PATH) ||
        (provider === "claude" && routePath === "/claude/v1/models"));

    if (identity.purpose === "model-list" && !isModelListRoute)
      return adapter.errorResponse(
        403,
        "This Account Pooler capability only allows listing models.",
      );
    const hostId = identity.hostId;

    if (!this.accepting)
      return adapter.errorResponse(
        503,
        "Account Pooler is not accepting requests.",
      );
    const parent = this.options.getParentRoute();

    if (parent !== null) {
      if (routePath === HISTORY_ROUTE) return historyMiss();

      return this.forwardToParent(
        request,
        adapter,
        routePath,
        parent,
        identity.actorUserId,
      );
    }

    if (
      provider === "codex" &&
      routePath === CODEX_MODELS_PATH &&
      request.method === "GET"
    )
      return this.listCodexModels(request, adapter, identity);

    timing?.mark("authorized");
    const alternate = routePath === HISTORY_ROUTE;

    const scope =
      provider === "codex" && !stamped && !bot
        ? codexHistoryScope(request, routePath)
        : null;

    const stopped = this.stopped.signal;
    let wire: Uint8Array | Promise<Uint8Array | null>;
    let entry: HistoryEntry | null;
    let dispatch = request;

    if (alternate) {
      if (scope === null) return historyMiss();

      const patch = await readBoundedBody(
        request.body,
        MAX_HISTORY_PATCH_BYTES,
        AbortSignal.any([request.signal, stopped]),
      );

      if (patch === null) return historyMiss();
      timing?.mark("readBody");

      if (traffic)
        this.options.telemetry?.recordUpload(
          traffic,
          identity,
          request.headers,
          patch.byteLength,
          true,
        );
      const marker = request.headers.get(HISTORY_HEADER);

      const lookupBase = (digest: string) =>
        this.history.getByDigest(scope, digest);

      if (marker === HISTORY_CHUNKS || marker === HISTORY_CHUNKS_PACKED) {
        entry = await this.history.chunks.unpack(
          scope,
          patch,
          marker === HISTORY_CHUNKS_PACKED,
        );
      } else if (
        marker === HISTORY_IMAGES ||
        marker === HISTORY_IMAGES_PACKED
      ) {
        if (!resolveImage) return historyMiss();
        entry = await unpackImageHistory(
          lookupBase,
          patch,
          marker === HISTORY_IMAGES_PACKED,
          (ticket, length) => resolveImage(identity, ticket, length),
        );
      } else {
        entry = await unpackHistory(
          lookupBase,
          patch,
          marker === HISTORY_PACKED,
        );
      }

      if (entry === null) return historyMiss();

      const encoding = request.headers.get(HISTORY_ENCODING_HEADER);
      const headers = new Headers(request.headers);
      headers.delete(HISTORY_HEADER);
      headers.delete(HISTORY_ENCODING_HEADER);
      headers.delete(HISTORY_CHUNKS_HEADER);
      headers.delete("content-length");

      if (encoding === null) headers.delete("content-encoding");
      else headers.set("content-encoding", encoding);

      const url = new URL(request.url);
      url.pathname =
        url.pathname.slice(0, -HISTORY_ROUTE.length) + RESPONSES_ROUTE;
      dispatch = new Request(url, {
        method: request.method,
        headers,
        signal: request.signal,
      });
      wire = historyToWire(entry, encoding);
    } else {
      wire = new Uint8Array(await request.arrayBuffer());
      timing?.mark("readBody");

      if (traffic)
        this.options.telemetry?.recordUpload(
          traffic,
          identity,
          request.headers,
          wire.byteLength,
          false,
        );
      entry =
        scope === null
          ? null
          : await historyFromWire(
              wire,
              request.headers.get("content-encoding"),
            );
    }

    timing?.mark("history");

    let parsed:
      | Awaited<ReturnType<ProviderAdapter["parseRequest"]>>
      | undefined;

    if (entry) {
      const headers = new Headers(dispatch.headers);
      headers.delete("content-encoding");
      parsed = await adapter.parseRequest(entry.bytes, headers, !!timing);
      timing?.mark("parse");
    }

    const body = await wire;

    if (!body) return historyMiss();
    timing?.mark("wireReady");

    if (
      this.options.traces &&
      provider === "codex" &&
      (alternate || routePath === RESPONSES_ROUTE) &&
      !stamped &&
      !bot &&
      identity.actorUserId === "local-owner" &&
      !identity.sessionId?.startsWith("team:")
    ) {
      const operationId = randomUUID();
      this.upstreamOperations.set(dispatch, {
        operationId,
        attempt: 0,
        trace: this.options.traces.request(operationId),
      });
    }

    const response = await this.forward(
      dispatch,
      body,
      adapter,
      hostId,
      alternate ? RESPONSES_ROUTE : routePath,
      undefined,
      identity.actorUserId,
      identity.sessionId,
      identity.purpose === "model-list",
      bot ?? undefined,
      parsed,
      timing,
    );

    if (scope !== null && response.ok && !stopped.aborted && entry !== null) {
      const chunks =
        request.headers.get(HISTORY_CHUNKS_HEADER) === HISTORY_CHUNKS;

      this.history.set(scope, entry, chunks);
      response.headers.set(HISTORY_HEADER, historyAck(entry, chunks));
    }

    return response;
  }

  private async listCodexModels(
    request: Request,
    adapter: ProviderAdapter,
    identity: PoolRunIdentity,
  ): Promise<Response> {
    const clientVersion = new URL(request.url).searchParams.get(
      "client_version",
    );

    const cacheKey = JSON.stringify([identity.actorUserId, clientVersion]);
    const accountsRevision = this.options.accounts.revision;
    const validator = request.headers.get(MODELS_DIGEST_HEADER);
    const cached = this.mergedModelCatalogCache.get(cacheKey);

    const unchanged = (digest: string, etag: string | null) => {
      const headers = new Headers({
        [MODELS_DIGEST_HEADER]: digest,
        "cache-control": "private, no-store",
      });

      if (etag !== null) headers.set("etag", etag);

      return new Response(null, { status: 204, headers });
    };

    if (
      identity.purpose !== "model-list" &&
      cached &&
      validator === cached.digest &&
      cached.accountsRevision === accountsRevision &&
      this.options.now() - cached.fetchedAt <
        MERGED_MODEL_CATALOG_CACHE_TTL_MS &&
      cached.accountIds.every(
        (id) => this.options.quotas.get(id).error === null,
      )
    ) {
      return unchanged(cached.digest, cached.etag);
    }

    const served: { account: Account | null } = { account: null };

    const response = await this.forward(
      request,
      new Uint8Array(),
      adapter,
      identity.hostId,
      CODEX_MODELS_PATH,
      (account) => {
        served.account = account;
      },
      identity.actorUserId,
      identity.sessionId,
      identity.purpose === "model-list",
    );

    const account = served.account;

    if (account === null || !response.ok) return response;

    const signal = AbortSignal.any([request.signal, this.stopped.signal]);
    let text: string | null;

    try {
      text = await readCatalogText(response, signal);
    } catch (error) {
      if (!signal.aborted) throw error;

      return adapter.errorResponse(
        request.signal.aborted ? 499 : 503,
        request.signal.aborted
          ? "Account Pooler request was canceled."
          : "Account Pooler stopped accepting requests.",
      );
    }

    if (text === null) return adapter.errorResponse(502, CATALOG_TOO_LARGE);

    const headers = new Headers(response.headers);

    const body =
      account.kind === "api-key" ? codexCatalogFromOpenAi(text) : text;

    if (body === null)
      return adapter.errorResponse(
        502,
        "OpenAI returned an invalid model list.",
      );

    const reply = (content: string) =>
      new Response(content, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });

    const parsed = parseModelCatalog(body);

    if (parsed === null) return reply(body);

    const baseEtag = response.headers.get("etag");

    const previous = this.options.quotas.modelCatalog(
      account.id,
      clientVersion,
    );

    const changed =
      previous === null ||
      previous.etag !== baseEtag ||
      previous.models.map(({ slug }) => slug).join("\n") !==
        parsed.models.map(({ slug }) => slug).join("\n");

    this.options.quotas.replaceModelCatalog({
      accountId: account.id,
      plan: account.subscriptionType,
      clientVersion,
      etag: baseEtag,
      fetchedAt: this.options.now(),
      models: parsed.models,
    });

    const others = (await this.options.accounts.listRoutable())
      .filter(
        (other) =>
          canUseAccount(other, identity.actorUserId) &&
          other.provider === "codex" &&
          other.enabled &&
          other.id !== account.id,
      )
      .sort((left, right) => left.priority - right.priority);

    await this.probeModelCatalogs(
      others,
      request,
      adapter,
      clientVersion,
      changed,
      identity.actorUserId,
    );

    const now = this.options.now();
    const current = await this.options.accounts.listRoutable();

    const catalogs = others.flatMap((other) => {
      const latest = current.find((candidate) => candidate.id === other.id);
      const catalog = this.options.quotas.modelCatalog(other.id, clientVersion);

      return latest !== undefined &&
        latest.enabled &&
        canUseAccount(latest, identity.actorUserId) &&
        this.options.quotas.get(latest.id).error === null &&
        catalog !== null &&
        isActiveModelCatalog(latest, catalog, now)
        ? [catalog]
        : [];
    });

    const merged = mergeModelCatalogs(parsed, catalogs);
    const contributing = [baseEtag, ...catalogs.map(({ etag }) => etag)];

    const content = merged.changed ? merged.text : body;
    const etag = merged.changed ? mergedCatalogEtag(content) : baseEtag;

    if (etag !== null) this.rememberModelsEtag(contributing, etag);
    headers.delete("content-length");

    if (merged.changed && etag !== null) {
      headers.set("content-type", "application/json");
      headers.set("etag", etag);
    }

    this.mergedModelCatalogCache.delete(cacheKey);

    if (etag && request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers: { etag } });

    if (validator && response.status === 200) {
      const digest = createHash("sha256").update(content).digest("hex");
      headers.set(MODELS_DIGEST_HEADER, digest);

      if (
        this.catalogProbes.size === 0 &&
        catalogs.length === others.length &&
        accountsRevision === this.options.accounts.revision
      ) {
        if (this.mergedModelCatalogCache.size >= MAX_REMEMBERED_MODELS_ETAGS)
          this.mergedModelCatalogCache.delete(
            this.mergedModelCatalogCache.keys().next().value!,
          );

        this.mergedModelCatalogCache.set(cacheKey, {
          digest,
          etag,
          accountIds: [account.id, ...others.map((other) => other.id)],
          fetchedAt: now,
          accountsRevision,
        });
      }

      if (validator === digest) return unchanged(digest, etag);
    }

    return reply(content);
  }

  private modelCatalogSummary(
    account: Account,
    now: number,
  ): ModelCatalogSummary | null {
    const header = this.options.quotas.latestModelCatalogHeader(account.id);

    const catalog =
      header === null
        ? null
        : this.options.quotas.modelCatalog(account.id, header.clientVersion);

    if (catalog === null || !isActiveModelCatalog(account, catalog, now))
      return null;

    return {
      plan: catalog.plan,
      clientVersion: catalog.clientVersion,
      fetchedAt: catalog.fetchedAt,
      models: catalog.models.filter(listsModel).map(({ slug }) => slug),
    };
  }

  private noteModelsEtag(account: Account, etag: string | null): void {
    if (etag === null || this.modelsEtags.has(etag)) return;
    const headers = this.options.quotas.modelCatalogHeadersFor(account.id);

    if (
      !headers.some((header) => header.etag !== null) ||
      headers.some((header) => header.etag === etag)
    )
      return;

    const now = this.options.now();
    const invalidatedAt = this.catalogInvalidatedAt.get(account.id);

    if (
      invalidatedAt !== undefined &&
      now - invalidatedAt < MODEL_CATALOG_INVALIDATION_INTERVAL_MS
    )
      return;

    this.catalogInvalidatedAt.set(account.id, now);
    this.catalogProbeRetryAt.delete(account.id);
    this.options.quotas.clearModelCatalog(account.id);
    this.mergedModelCatalogCache.clear();
    this.options.onAccountsChanged();
  }

  private rememberModelsEtag(
    upstream: ReadonlyArray<string | null>,
    merged: string,
  ): void {
    if (this.modelsEtags.size > MAX_REMEMBERED_MODELS_ETAGS)
      this.modelsEtags.clear();

    for (const etag of upstream) {
      if (etag === null) continue;

      if (etag === merged) this.modelsEtags.delete(etag);
      else this.modelsEtags.set(etag, merged);
    }
  }

  private async probeModelCatalogs(
    accounts: readonly Account[],
    request: Request,
    adapter: ProviderAdapter,
    clientVersion: string | null,
    force: boolean,
    actorUserId: string,
  ): Promise<void> {
    const now = this.options.now();

    const stale = accounts.filter((account) => {
      const catalog = this.options.quotas.modelCatalogHeader(
        account.id,
        clientVersion,
      );

      return (
        this.options.quotas.get(account.id).error === null &&
        (this.catalogProbeRetryAt.get(account.id) ?? 0) <= now &&
        (force ||
          catalog === null ||
          !isActiveModelCatalog(account, catalog, now))
      );
    });

    if (stale.length === 0) return;

    const probes = Promise.all(
      stale.map((account) => {
        const existing = this.catalogProbes.get(account.id);

        if (existing !== undefined) return existing;

        const probe = this.probeModelCatalog(
          account,
          request,
          adapter,
          actorUserId,
        ).finally(() => {
          if (this.catalogProbes.get(account.id) === probe)
            this.catalogProbes.delete(account.id);
        });

        this.catalogProbes.set(account.id, probe);

        return probe;
      }),
    );

    let timer: ReturnType<typeof setTimeout> | undefined;

    await Promise.race([
      probes,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, MODEL_CATALOG_LIST_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  private async probeModelCatalog(
    account: Account,
    request: Request,
    adapter: ProviderAdapter,
    actorUserId: string,
  ): Promise<void> {
    const signal = AbortSignal.any([
      this.stopped.signal,
      AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_MS),
    ]);

    const url = adapter.upstreamUrl(
      request,
      this.options.getSettings(),
      account,
    );

    const retryLater = () =>
      this.catalogProbeRetryAt.set(
        account.id,
        this.options.now() + MODEL_CATALOG_RETRY_MS,
      );

    try {
      let credential = await abortable(
        this.freshSecret(account, adapter, { kind: "normal" }),
        signal,
      );

      for (const retry of [false, true]) {
        const current = await this.options.accounts.get(account.id);

        if (!current?.enabled || !canUseAccount(current, actorUserId)) return;
        const probe = new Request(url, { signal });
        const tracked = this.trackRequest(probe);

        try {
          const response = await this.options.fetch(probe.url, {
            headers: adapter.requestHeaders(
              request.headers,
              account,
              credential,
            ),
            signal: tracked.controller.signal,
            ...(account.kind === "api-key" ? { redirect: "error" } : {}),
          });

          if (
            (response.status === 401 || response.status === 403) &&
            !retry &&
            credential.kind === "oauth"
          ) {
            await response.body?.cancel().catch(() => undefined);
            const accessToken = credential.accessToken;
            credential = await abortable(
              this.freshSecret(account, adapter, {
                kind: "rejected",
                accessToken,
              }),
              signal,
            );
            continue;
          }

          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            retryLater();

            return;
          }

          const raw = await readCatalogText(response, signal);

          const text =
            raw !== null && account.kind === "api-key"
              ? codexCatalogFromOpenAi(raw)
              : raw;

          const parsed = text === null ? null : parseModelCatalog(text);

          const latest = (await this.options.accounts.listRoutable()).find(
            (candidate) => candidate.id === account.id,
          );

          if (parsed === null || latest === undefined) {
            retryLater();

            return;
          }

          this.catalogProbeRetryAt.delete(account.id);
          this.options.quotas.replaceModelCatalog({
            accountId: account.id,
            plan: latest.subscriptionType,
            clientVersion: new URL(request.url).searchParams.get(
              "client_version",
            ),
            etag: response.headers.get("etag"),
            fetchedAt: this.options.now(),
            models: parsed.models,
          });
          this.options.onAccountsChanged();

          return;
        } finally {
          tracked.release();
        }
      }
    } catch (error) {
      retryLater();

      if (!this.stopped.signal.aborted)
        this.options.onUpstreamError(adapter.provider, error);
    }
  }

  private includedWorkflowQuota(account: Account): boolean {
    const quota = this.options.quotas.get(account.id);
    const now = this.options.now();

    if (
      quota.extraUsage?.status !== "rejected" ||
      quota.extraUsage.observedAt > now ||
      now - quota.extraUsage.observedAt > 60_000
    )
      return false;

    return account.provider === "codex" && this.hasFreshIncludedQuota(account);
  }

  private async verifyWorkflowAllowance(
    account: Account,
    signal: AbortSignal,
    secret?: AccountSecret,
    requireIdentity = false,
  ): Promise<void> {
    const adapter = this.adapter(account.provider);

    const credential =
      secret ??
      (await abortable(
        this.freshSecret(account, adapter, { kind: "normal" }),
        signal,
      ));

    if (account.kind !== "oauth" || credential.kind !== "oauth")
      throw new Error("Workflow inference requires an included subscription.");

    validatePooledWorkflowAllowance(
      await this.readCodexUsage(account, credential, signal),
      account,
      this.options.now(),
      requireIdentity,
    );
  }

  private async readCodexUsage(
    account: Account,
    credential: AccountSecret,
    signal: AbortSignal,
  ): Promise<unknown> {
    const adapter = this.adapter(account.provider);

    const response = await this.options.fetch(this.options.codexUsageUrl, {
      headers: adapter.requestHeaders(
        new Headers({ accept: "application/json" }),
        account,
        credential,
      ),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Codex allowance could not be verified.");
    }

    return response.json();
  }

  async startVoice(
    signal: AbortSignal,
    connect: (login: {
      accessToken: string;
      accountId: string;
    }) => Promise<string | null>,
  ) {
    const actorUserId = "local-owner";

    const accounts = (await this.options.accounts.listRoutable()).filter(
      (account) =>
        account.enabled &&
        account.provider === "codex" &&
        canUseAccount(account, actorUserId),
    );

    if (!this.localCodexRouteAvailable())
      throw new Error("Voice Mode requires the local ChatGPT account pool.");

    if (!accounts.length) return null;

    const ids = new Set(
      accounts
        .filter((a) => a.kind === "oauth" && a.codexAccountId)
        .map((a) => a.id),
    );

    const attempted = new Set<string>();

    const routing: RoutingAttempt = {
      binding: null,
      active: null,
      pinnedAccountId: null,
    };

    const activeKey = JSON.stringify([actorUserId, "codex", "voice-mode"]);
    let previous: string | null = null;
    const requestSignal = AbortSignal.any([signal, this.stopped.signal]);
    await this.refreshExhaustedUsage(ids, attempted, "other", requestSignal);

    while (attempted.size < ids.size) {
      const selected = await this.select(
        "codex",
        ids,
        attempted,
        "other",
        null,
        null,
        null,
        previous,
        routing,
        requestSignal,
        { actorUserId, activeKey },
      );

      if (!selected || !isSubscriptionRank(selected.rank)) break;
      const { account } = selected;
      attempted.add(account.id);
      previous = account.id;

      if (!account.codexAccountId) continue;
      let secret: AccountSecret;

      try {
        secret = await abortable(
          this.freshSecret(account, this.adapter("codex"), { kind: "normal" }),
          requestSignal,
        );

        if (secret.kind !== "oauth") continue;
        const now = this.options.now();
        const raw = await this.readCodexUsage(account, secret, requestSignal);

        if (
          !raw ||
          typeof raw !== "object" ||
          !("account_id" in raw) ||
          raw.account_id !== account.codexAccountId
        )
          continue;

        const quota = codexQuotaFromUsage(
          account.id,
          raw,
          this.options.quotas.get(account.id),
          now,
        );

        if (!quota) continue;
        this.options.quotas.put(quota);

        const rank = routeRank(
          account,
          quota,
          "other",
          this.options.getSettings().switchThreshold,
          now,
        );

        if (
          !quota.limitWindows.length ||
          quota.limitWindows.some(
            (window) =>
              window.status !== "allowed" ||
              window.resetAt === null ||
              window.resetAt <= now,
          ) ||
          rank === null ||
          !isSubscriptionRank(rank)
        )
          continue;
      } catch {
        requestSignal.throwIfAborted();
        continue;
      }

      const current = await this.options.accounts.get(account.id);
      requestSignal.throwIfAborted();

      if (
        !current?.enabled ||
        current.createdAt !== account.createdAt ||
        current.codexAccountId !== account.codexAccountId ||
        !canUseAccount(current, actorUserId) ||
        !this.localCodexRouteAvailable()
      )
        throw new Error("Voice Mode account changed.");
      this.increment(account.id);
      let retained = false;

      try {
        const answer = await connect({
          accessToken: secret.accessToken,
          accountId: account.codexAccountId,
        });

        requestSignal.throwIfAborted();

        if (answer === null) {
          await this.refreshUsage(account.id, true, requestSignal);
          continue;
        }

        selected.accept();
        retained = true;
        const release = () => this.decrement(account.id);
        requestSignal.addEventListener("abort", release, { once: true });

        return answer;
      } finally {
        if (!retained) this.decrement(account.id);
      }
    }

    throw new Error(
      "No pooled ChatGPT account has verified included voice allowance. Check Account Usage.",
    );
  }

  async hasWorkflowAccounts(
    provider: PoolProvider,
    actorUserId = "local-owner",
  ): Promise<boolean> {
    if (provider === "claude") return false;

    return (await this.options.accounts.listRoutable()).some(
      (account) =>
        canUseAccount(account, actorUserId) && account.provider === provider,
    );
  }

  async privateAccount(id: string, owner: string, signal: AbortSignal) {
    const account = await this.options.accounts.get(id);

    if (
      !this.accepting ||
      this.options.getParentRoute() !== null ||
      !account?.enabled ||
      account.kind !== "oauth" ||
      account.provider !== "codex" ||
      !account.codexAccountId ||
      !canUseAccount(account, owner)
    )
      throw new Error("Review your included Codex account.");
    await this.verifyWorkflowAllowance(account, signal);

    return {
      accountIdentity: account.codexAccountId,
      revision: account.createdAt,
      label: account.label,
      upstream: this.options.getSettings().codexUpstreamBaseUrl,
      validUntil: this.options.now() + 60000,
    };
  }

  private localCodexRouteAvailable() {
    return (
      this.accepting &&
      this.options.getParentRoute() === null &&
      this.options.getSettings().codexUpstreamBaseUrl ===
        DEFAULT_ACCOUNT_POOL_CONFIG.codexUpstreamBaseUrl &&
      this.options.codexUsageUrl === DEFAULT_CODEX_USAGE_URL
    );
  }

  private async workflowCandidates(
    provider: PoolProvider,
    signal: AbortSignal,
    actorUserId: string,
    pin?: Maintenance,
  ): Promise<Account[]> {
    if (provider === "claude") throw new Error(CLAUDE_WORKFLOW_UNAVAILABLE);

    if (
      !this.accepting ||
      this.options.getParentRoute() !== null ||
      (pin && !this.localCodexRouteAvailable())
    )
      throw new Error(
        "Workflow inference requires the local Account Pooler owner.",
      );

    const eligible = (account: Account) =>
      canUseAccount(account, actorUserId) &&
      account.provider === provider &&
      account.kind === "oauth" &&
      selectedAccount(account, pin) &&
      account.enabled;

    const accounts = (await this.options.accounts.listRoutable()).filter(
      eligible,
    );

    await abortable(
      this.refreshAccountsSequentiallyByProvider(accounts, 0, false, signal),
      signal,
    );

    return (await this.options.accounts.listRoutable())
      .filter(eligible)
      .sort((a, b) => a.priority - b.priority);
  }

  async workflowAccount(
    provider: PoolProvider,
    signal: AbortSignal,
    actorUserId = "local-owner",
    pin?: Maintenance,
  ): Promise<Account> {
    const candidates = await this.workflowCandidates(
      provider,
      signal,
      actorUserId,
      pin,
    );

    const account = candidates.find((candidate) =>
      this.includedWorkflowQuota(candidate),
    );

    if (account === undefined)
      throw new Error(
        "Workflow inference needs fresh included subscription allowance with extra usage disabled.",
      );

    await this.verifyWorkflowAllowance(account, signal, undefined, !!pin);

    return account;
  }

  async prepareWorkflow(
    input: PoolWorkflowInput,
    signal: AbortSignal,
    actorUserId = "local-owner",
    check?: SourceCheck,
  ) {
    input = structuredClone(input);
    const pin = input.maintenance;

    if (
      pin &&
      (!check ||
        input.attemptId !== pin.attemptId ||
        input.prompt.length > 8000 ||
        createHash("sha256").update(input.prompt).digest("hex") !==
          pin.promptDigest)
    )
      throw new Error("Missing or mismatched maintenance authorization.");
    const provider = input.providerId === "codex" ? "codex" : "claude";

    const account = await this.workflowAccount(
      provider,
      signal,
      actorUserId,
      pin,
    );

    if (pin) {
      await check?.("prepare");

      if (!this.localCodexRouteAvailable())
        throw new Error("The included route changed.");
    }

    return this.createWorkflowLease(input, account, signal, actorUserId, check);
  }

  private createWorkflowLease(
    input: PoolWorkflowInput,
    account: Account,
    signal: AbortSignal,
    actorUserId: string,
    check?: SourceCheck,
  ) {
    signal.throwIfAborted();

    if (this.workflowLeases.size >= 16)
      throw new Error("Workflow inference capacity is full.");
    const capability = randomBytes(32).toString("base64url");
    const controller = new AbortController();

    const revoke = () => {
      controller.abort();
      this.workflowLeases.delete(capability);
      signal.removeEventListener("abort", revoke);
      clearTimeout(timer);
    };

    const timer = setTimeout(revoke, input.timeoutMs);
    timer.unref();

    const lease: WorkflowLease = {
      check,
      input,
      account,
      actorUserId,
      controller,
      used: false,
      revoke,
    };

    this.workflowLeases.set(capability, lease);
    signal.addEventListener("abort", revoke, { once: true });

    if (signal.aborted) revoke();

    return {
      capability,
      revoke,
      verified: (text: string) => lease.verifiedText === text,
    };
  }

  private predictionModelsForAccount(account: Account, now: number): string[] {
    const catalog = [
      ...new Set(this.modelCatalogSummary(account, now)?.models ?? []),
    ];

    const preferred = new Set<string>(AUTO_CODEX_PREDICTION_MODEL_ORDER);

    const ordered =
      catalog.length === 0
        ? [DEFAULT_CODEX_PREDICTION_MODEL]
        : [
            ...AUTO_CODEX_PREDICTION_MODEL_ORDER.filter((model) =>
              catalog.includes(model),
            ),
            ...catalog.filter((model) => !preferred.has(model)),
          ];

    return ordered.filter(
      (model) => !this.markedAccountIds([account], model).has(account.id),
    );
  }

  async predictionModels(
    actorUserId = "local-owner",
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<Omit<ComposerPredictionModelsResult, "codexRoutingEnabled">> {
    const eligibleOwnerCodex = (account: Account) =>
      canUseAccount(account, actorUserId) &&
      account.provider === "codex" &&
      account.kind === "oauth";

    let accounts = (await this.options.accounts.listRoutable()).filter(
      eligibleOwnerCodex,
    );

    if (options?.refresh) {
      const enabledBefore = accounts.filter((account) => account.enabled);
      const signal = options.signal ?? AbortSignal.timeout(15_000);

      await abortable(
        this.refreshAccountsSequentiallyByProvider(
          enabledBefore,
          0,
          false,
          signal,
        ),
        signal,
      );
      accounts = (await this.options.accounts.listRoutable()).filter(
        eligibleOwnerCodex,
      );
    }

    const now = this.options.now();
    const threshold = this.options.getSettings().switchThreshold;

    const ineligibleCounts = {
      exhausted: 0,
      hasCredits: 0,
      unverifiedBalance: 0,
      disabled: 0,
    };

    const eligibleIds = new Set<string>();
    const enabledAccounts: Account[] = [];

    for (const account of accounts) {
      if (!account.enabled) {
        ineligibleCounts.disabled += 1;
        continue;
      }

      enabledAccounts.push(account);
      const quota = this.options.quotas.get(account.id);
      const extra = quota.extraUsage;

      if (
        extra?.hasCredits === true ||
        extra?.unlimited === true ||
        (extra?.creditBalance?.amount ?? 0) > 0
      ) {
        ineligibleCounts.hasCredits += 1;
        continue;
      }

      if (
        extra?.status !== "rejected" ||
        extra.creditBalance == null ||
        extra.creditBalance.amount !== 0
      ) {
        ineligibleCounts.unverifiedBalance += 1;
        continue;
      }

      if (
        quota.error !== null ||
        isUsageRestricted(quota, now) ||
        quota.limitWindows.length === 0 ||
        quota.limitWindows.some(
          (window) =>
            window.utilization === null ||
            window.utilization >= threshold ||
            window.status !== "allowed" ||
            window.resetAt === null ||
            window.resetAt <= now,
        ) ||
        isSharedQuotaExhausted(quota, threshold, now) ||
        (quota.heldUntil !== null && quota.heldUntil > now)
      ) {
        ineligibleCounts.exhausted += 1;
        continue;
      }

      eligibleIds.add(account.id);
    }

    const catalogsByAccount = new Map<string, string[] | null>();
    const modelIds = new Set<string>([DEFAULT_CODEX_PREDICTION_MODEL]);

    for (const account of enabledAccounts) {
      const summary = this.modelCatalogSummary(account, now);
      const models = summary?.models ?? null;
      catalogsByAccount.set(account.id, models);

      if (models !== null) {
        for (const id of models) modelIds.add(id);
      }
    }

    const orderIndex = (id: string) => {
      const index = (
        AUTO_CODEX_PREDICTION_MODEL_ORDER as readonly string[]
      ).indexOf(id);

      return index === -1 ? Number.POSITIVE_INFINITY : index;
    };

    const models = [...modelIds]
      .map((id) => {
        const excluded = this.modelExclusions(
          enabledAccounts,
          id,
          this.markedAccountIds(enabledAccounts, id),
        );

        const supporting = enabledAccounts.filter((account) => {
          if (excluded.has(account.id)) return false;
          const catalog = catalogsByAccount.get(account.id);

          return catalog == null || catalog.includes(id);
        });

        const plans = [
          ...new Set(
            supporting
              .map((account) => account.subscriptionType)
              .filter(
                (plan): plan is string => plan !== null && plan.length > 0,
              ),
          ),
        ].sort();

        return {
          id,
          eligibleAccounts: supporting.filter((account) =>
            eligibleIds.has(account.id),
          ).length,
          totalAccounts: supporting.length,
          plans,
        };
      })
      .sort((left, right) => {
        const leftEligible = left.eligibleAccounts > 0 ? 1 : 0;
        const rightEligible = right.eligibleAccounts > 0 ? 1 : 0;

        if (leftEligible !== rightEligible) return rightEligible - leftEligible;

        const leftRank = orderIndex(left.id);
        const rightRank = orderIndex(right.id);

        if (leftRank !== rightRank) return leftRank - rightRank;

        return left.id.localeCompare(right.id);
      });

    return {
      defaultModel: DEFAULT_CODEX_PREDICTION_MODEL,
      autoModel: AUTO_CODEX_PREDICTION_MODEL,
      eligibleAccountCount: eligibleIds.size,
      totalAccountCount: accounts.length,
      ineligibleCounts,
      models,
    };
  }

  async completePrediction(
    input: Pick<
      PoolWorkflowInput,
      "hostId" | "attemptId" | "model" | "prompt" | "timeoutMs"
    >,
    schema: ReturnType<typeof composerPredictionSchema>,
    signal: AbortSignal,
    validateSource: () => Promise<void>,
    actorUserId = "local-owner",
  ): Promise<string> {
    const job: PoolWorkflowInput = {
      hostId: input.hostId,
      attemptId: input.attemptId,
      model: input.model,
      prompt: input.prompt,
      timeoutMs: input.timeoutMs,
      providerId: "codex",
      maxOutputBytes: 64_000,
    };

    const isAuto = job.model === AUTO_CODEX_PREDICTION_MODEL;

    const prediction = {
      validateSource,
      upstream: this.options.getSettings().codexUpstreamBaseUrl,
    };

    const candidates = await this.workflowCandidates(
      "codex",
      signal,
      actorUserId,
    );

    const excluded = isAuto
      ? new Set<string>()
      : this.modelExclusions(
          candidates,
          job.model,
          this.markedAccountIds(candidates, job.model),
        );

    const request = (resolvedModel: string) =>
      new Request(`http://localhost${ROUTE}${RESPONSES_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          session_id: job.attemptId,
        },
        signal,
        body: JSON.stringify({
          model: resolvedModel,
          stream: true,
          store: false,
          instructions: WORKFLOW_SYSTEM_PROMPT,
          reasoning: { effort: "low" },
          text: {
            format: {
              type: "json_schema",
              name: "composer_prediction",
              schema,
              strict: true,
            },
          },
          input: [
            {
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text: WORKFLOW_SYSTEM_PROMPT }],
            },
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: job.prompt }],
            },
          ],
        }),
      });

    for (const account of candidates) {
      signal.throwIfAborted();

      if (excluded.has(account.id) || !this.includedWorkflowQuota(account))
        continue;

      const modelsToTry = isAuto
        ? this.predictionModelsForAccount(account, this.options.now())
        : [job.model];

      if (modelsToTry.length === 0) continue;

      try {
        await this.verifyWorkflowAllowance(account, signal);
      } catch {
        signal.throwIfAborted();

        continue;
      }

      for (const resolvedModel of modelsToTry) {
        signal.throwIfAborted();

        const lease = this.createWorkflowLease(
          { ...job, model: resolvedModel },
          account,
          signal,
          actorUserId,
        );

        try {
          const response = await this.forwardWorkflow(
            request(resolvedModel),
            lease.capability,
            "codex",
            prediction,
          );

          if (response.ok) return await response.text();
          await response.body?.cancel();
          signal.throwIfAborted();

          if (response.status === 429) break;

          if (
            isAuto &&
            this.markedAccountIds([account], resolvedModel).has(account.id)
          )
            continue;

          throw new Error(
            "Codex could not generate a reply. Retry the prediction.",
          );
        } finally {
          lease.revoke();
        }
      }
    }

    throw new Error("Predictions need fresh included Codex allowance.");
  }

  private async currentWorkflowAccount(lease: WorkflowLease) {
    const account = await this.options.accounts.get(lease.account.id);

    if (
      !account ||
      account.codexAccountId !== lease.account.codexAccountId ||
      account.subscriptionType !== lease.account.subscriptionType ||
      !selectedAccount(account, lease.input.maintenance) ||
      !canUseAccount(account, lease.actorUserId) ||
      !this.includedWorkflowQuota(account)
    )
      return null;

    return account;
  }

  private async forwardWorkflow(
    request: Request,
    capability: string,
    provider: PoolProvider,
    prediction?: { validateSource: () => Promise<void>; upstream: string },
  ): Promise<Response> {
    const adapter = this.adapter(provider);
    const lease = this.workflowLeases.get(capability);

    if (
      !this.accepting ||
      lease === undefined ||
      lease.controller.signal.aborted ||
      (lease.input.providerId === "codex" ? "codex" : "claude") !== provider
    )
      return adapter.errorResponse(401, "Workflow capability is unavailable.");

    if (lease.used)
      return adapter.errorResponse(
        409,
        "Workflow capability was already used.",
      );
    lease.used = true;

    const signal = AbortSignal.any([
      request.signal,
      lease.controller.signal,
      this.stopped.signal,
    ]);

    try {
      const account = await this.currentWorkflowAccount(lease);

      if (!account)
        return adapter.errorResponse(
          429,
          "Included subscription allowance is unavailable.",
        );

      const secret = await abortable(
        this.freshSecret(account, adapter, { kind: "normal" }),
        signal,
      );

      signal.throwIfAborted();

      const currentAccount = await this.currentWorkflowAccount(lease);

      if (!currentAccount || secret.kind !== "oauth")
        return adapter.errorResponse(
          429,
          "Included subscription allowance changed.",
        );

      try {
        await this.verifyWorkflowAllowance(
          currentAccount,
          signal,
          secret,
          !!lease.input.maintenance,
        );
      } catch (error) {
        if (!prediction || signal.aborted) throw error;

        return adapter.errorResponse(
          429,
          "Included subscription allowance is unavailable.",
        );
      }

      const raw = await workflowRequest(request, lease.input);
      await prediction?.validateSource();

      if (lease.input.maintenance) {
        if (
          !lease.check ||
          !(await this.currentWorkflowAccount(lease)) ||
          !this.localCodexRouteAvailable()
        )
          return adapter.errorResponse(429, "Reviewed account unavailable.");
        await lease.check("handoff");
      }

      if (
        !(await this.currentWorkflowAccount(lease)) ||
        (lease.input.maintenance && !this.localCodexRouteAvailable())
      )
        return adapter.errorResponse(429, "Included route changed.");

      if (
        prediction &&
        (this.options.getParentRoute() !== null ||
          this.options.getSettings().codexUpstreamBaseUrl !==
            prediction.upstream)
      )
        return adapter.errorResponse(403, "Prediction route changed.");

      signal.throwIfAborted();
      const headers = new Headers(request.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      headers.delete("x-omnyo-workflow-token");

      const upstream = await this.fetchUpstream(
        new Request(request.url, {
          method: "POST",
          body: raw,
          headers,
          signal,
        }),
        raw,
        currentAccount,
        secret,
        adapter,
      );

      this.options.quotas.put(
        adapter.quotaFromHeaders(
          account.id,
          upstream.response.headers,
          this.options.quotas.get(account.id),
          modelFamily(lease.input.model),
          this.options.now(),
        ),
      );

      if (!upstream.response.ok || signal.aborted) {
        const status = signal.aborted ? 499 : upstream.response.status;
        await this.discardUpstream(upstream, false);

        return adapter.errorResponse(
          status,
          "Workflow provider did not accept the text request.",
        );
      }

      try {
        const result = await inspectWorkflowResponse(
          upstream.response,
          lease.input,
          signal,
        );

        upstream.response = result.response;

        if (lease.input.maintenance) {
          if (!lease.check)
            throw new Error("Missing maintenance authorization.");
          await lease.check("result");
          signal.throwIfAborted();
          lease.verifiedText = result.text;
        }

        const changed = await this.options.accounts.recordUsed(
          account.id,
          this.options.now(),
          lease.input.hostId,
        );

        if (changed) this.options.onAccountsChanged();

        if (prediction) {
          upstream.release();

          return new Response(result.text);
        }

        return this.clientResponse(upstream);
      } catch (error) {
        await this.discardUpstream(upstream, false);
        throw error;
      }
    } catch {
      return adapter.errorResponse(
        signal.aborted ? 499 : 502,
        "Workflow text inference failed.",
      );
    }
  }

  private hasFreshIncludedQuota(account: Account): boolean {
    const now = this.options.now();
    const quota = this.options.quotas.get(account.id);
    const threshold = this.options.getSettings().switchThreshold;

    return (
      account.enabled &&
      account.provider === "codex" &&
      account.kind === "oauth" &&
      account.codexAccountId !== undefined &&
      quota.error === null &&
      !isUsageRestricted(quota, now) &&
      quota.observedAt !== null &&
      now - quota.observedAt <= 60000 &&
      quota.limitWindows.length > 0 &&
      quota.limitWindows.every(
        (window) =>
          window.utilization !== null &&
          window.utilization < threshold &&
          window.status === "allowed" &&
          window.resetAt !== null &&
          window.resetAt > now &&
          now - window.observedAt <= 60000,
      ) &&
      !isSharedQuotaExhausted(quota, threshold, now) &&
      (quota.heldUntil === null || quota.heldUntil <= now)
    );
  }

  private trackRequest(
    request: Request,
    onRelease?: () => void,
    trace?: TraceAttempt,
  ): { controller: AbortController; release: () => void } {
    const controller = new AbortController();

    const abortFromRequest = () => {
      trace?.end("client-abort");
      controller.abort(request.signal.reason);
    };

    this.activeControllers.set(controller, trace);

    if (request.signal.aborted) abortFromRequest();
    else
      request.signal.addEventListener("abort", abortFromRequest, {
        once: true,
      });
    let released = false;

    return {
      controller,
      release: () => {
        if (released) return;
        released = true;
        request.signal.removeEventListener("abort", abortFromRequest);
        this.activeControllers.delete(controller);
        onRelease?.();
      },
    };
  }

  private async forwardToParent(
    request: Request,
    adapter: ProviderAdapter,
    routePath: string,
    parent: ParentPool,
    actorUserId: string,
  ): Promise<Response> {
    const attribution = readPoolRequestAttribution(request.headers);

    if (
      !parentAllowsActor(
        parent,
        actorUserId,
        adapter.provider,
        attribution.kind === "bound" ? attribution.sessionId : undefined,
      )
    )
      return adapter.errorResponse(
        403,
        "The parent pool cannot preserve this actor's authorization.",
      );
    const { controller, release } = this.trackRequest(request);

    try {
      const search = new URL(request.url).search;

      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();

      const context = this.upstreamContext(request, "parent");

      const path =
        adapter.provider === "claude"
          ? `${CLAUDE_API_KEY_PROXY_PREFIX}${routePath}`
          : routePath;

      const response = await this.options
        .fetch(`${parent.baseUrl}${path}${search}`, {
          method: request.method,
          headers: parentRequestHeaders(request.headers, parent.token),
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) {
            this.options.onUpstreamError(adapter.provider, cause);
            this.options.onUpstreamDiagnostic(
              adapter.provider,
              upstreamDiagnostic(context, cause),
            );
          }

          throw new UpstreamConnectionError("Parent pool unreachable.", {
            cause,
          });
        });

      return this.clientResponse({
        response: observeUpstreamResponse(response, context, (diagnostic) =>
          this.options.onUpstreamDiagnostic(adapter.provider, diagnostic),
        ),
        controller,
        release,
      });
    } catch (error) {
      release();

      if (request.signal.aborted)
        return adapter.errorResponse(
          499,
          "Account Pooler request was canceled.",
        );

      if (error instanceof UpstreamConnectionError)
        return adapter.errorResponse(
          502,
          "Account Pooler could not reach the parent pool.",
        );
      throw error;
    }
  }

  async refreshUsage(
    accountId?: string,
    force = false,
    signal?: AbortSignal,
  ): Promise<void> {
    const accounts = (await this.options.accounts.listRoutable()).filter(
      (account) =>
        account.enabled &&
        account.kind === "oauth" &&
        (accountId === undefined || account.id === accountId),
    );

    await this.refreshAccountsSequentiallyByProvider(
      accounts,
      force ? 0 : DEFAULT_USAGE_REFRESH_INTERVAL_MS,
      force,
      signal,
    );
  }

  private async refreshAccountsSequentiallyByProvider(
    accounts: readonly Account[],
    minIntervalMs: number,
    recoverError = false,
    signal?: AbortSignal,
  ): Promise<void> {
    const byProvider = new Map<PoolProvider, Account[]>();

    for (const account of accounts) {
      const group = byProvider.get(account.provider);

      if (group === undefined) byProvider.set(account.provider, [account]);
      else group.push(account);
    }

    await Promise.all(
      [...byProvider.values()].map(async (group) => {
        for (const account of group) {
          if (signal?.aborted) return;
          await this.refreshAccountUsage(account, minIntervalMs, recoverError);
        }
      }),
    );
  }

  private async withCodexResetAccount<T>(
    accountId: string,
    work: (
      account: Account,
      oauth: Extract<AccountSecret, { kind: "oauth" }>,
      signal: AbortSignal,
    ) => Promise<T>,
  ): Promise<T> {
    const account = await this.options.accounts.get(accountId);

    if (
      account === null ||
      !account.enabled ||
      account.provider !== "codex" ||
      account.kind !== "oauth" ||
      !account.codexAccountId ||
      account.ownerUserId !== "local-owner"
    )
      throw new Error("Choose an enabled Codex OAuth account for resets.");

    const signal = AbortSignal.any([
      this.stopped.signal,
      AbortSignal.timeout(20000),
    ]);

    const adapter = this.adapter("codex");

    const validate = async () => {
      signal.throwIfAborted();
      const current = await this.options.accounts.get(accountId);

      if (
        current === null ||
        !current.enabled ||
        current.provider !== "codex" ||
        current.kind !== "oauth" ||
        current.codexAccountId !== account.codexAccountId ||
        current.ownerUserId !== "local-owner"
      )
        throw new Error("Choose an enabled Codex OAuth account for resets.");
    };

    const loadLogin = (use: SecretUse = { kind: "normal" }) =>
      this.freshSecret(account, adapter, use).catch(() => {
        throw new Error(
          "Codex login is unavailable; refresh this account's login before retrying resets.",
        );
      });

    let oauth = await loadLogin();

    if (oauth.kind !== "oauth")
      throw new Error("Choose an enabled Codex OAuth account for resets.");
    await validate();

    try {
      return await work(account, oauth, signal);
    } catch (error) {
      if (!(error instanceof CodexResetAuthorizationError)) throw error;
      oauth = await loadLogin({
        kind: "rejected",
        accessToken: oauth.accessToken,
      });

      if (oauth.kind !== "oauth")
        throw new Error("Choose an enabled Codex OAuth account for resets.");
      await validate();

      return work(account, oauth, signal);
    }
  }

  async codexResetCredits(accountId: string): Promise<CodexResetCredits> {
    const input = codexResetCreditsInputSchema.parse({ accountId });

    return this.withCodexResetAccount(
      input.accountId,
      (account, oauth, signal) =>
        fetchCodexResetCredits(
          this.options.fetch,
          account,
          oauth,
          signal,
          this.options.now(),
        ),
    );
  }

  async codexRedeemReset(
    input: CodexRedeemResetInput,
  ): Promise<CodexRedeemReset> {
    const parsed = codexRedeemResetInputSchema.parse(input);

    const code = await this.withCodexResetAccount(
      parsed.accountId,
      (account, oauth, signal) =>
        redeemCodexReset(this.options.fetch, account, oauth, signal, parsed),
    );

    let usageRefreshError: string | null = null;

    if (code === "reset" || code === "already_redeemed") {
      try {
        const quota = await this.withCodexResetAccount(
          parsed.accountId,
          (account, oauth, signal) =>
            fetchCodexUsageAfterReset(
              this.options.fetch,
              account,
              oauth,
              signal,
              this.options.quotas.get(account.id),
              this.options.now(),
            ),
        );

        this.options.quotas.put(quota);
      } catch {
        usageRefreshError =
          "Reset acknowledged; account usage could not be refreshed.";
      }

      this.options.onAccountsChanged();
    }

    return { accountId: parsed.accountId, code, usageRefreshError };
  }

  private async refreshExhaustedUsage(
    candidateIds: ReadonlySet<string>,
    attempted: ReadonlySet<string>,
    family: ModelFamily,
    signal?: AbortSignal,
    actorUserId = "local-owner",
  ): Promise<boolean> {
    const now = this.options.now();
    const threshold = this.options.getSettings().switchThreshold;

    const accounts = (await this.options.accounts.listRoutable()).filter(
      (account) => {
        if (
          !canUseAccount(account, actorUserId) ||
          !candidateIds.has(account.id) ||
          attempted.has(account.id) ||
          !account.enabled ||
          account.kind !== "oauth"
        )
          return false;
        const quota = this.options.quotas.get(account.id);

        return (
          quota.error === null &&
          hasUnknownPastThresholdReset(quota, family, threshold, now)
        );
      },
    );

    if (accounts.length === 0) return false;

    await this.refreshAccountsSequentiallyByProvider(
      accounts,
      EXHAUSTED_USAGE_REFRESH_INTERVAL_MS,
      false,
      signal,
    );

    return true;
  }

  private recordUsageFailure(
    accountId: string,
    kind: UsageCheckFailure["kind"],
    retryAfterMs: number | null,
  ): void {
    const now = this.options.now();
    const previous = this.usageFailures.get(accountId);
    const attempts = previous?.kind === kind ? previous.attempts + 1 : 1;

    const backoffMs = Math.min(
      USAGE_FAILURE_MAX_BACKOFF_MS,
      USAGE_FAILURE_INITIAL_BACKOFF_MS * 2 ** (attempts - 1),
    );

    const delayMs =
      kind === "rate-limited" && retryAfterMs !== null
        ? Math.max(retryAfterMs, backoffMs)
        : backoffMs;

    this.usageFailures.set(accountId, {
      kind,
      retryAt: now + delayMs,
      attempts,
    });
  }

  private async refreshAccountUsage(
    account: Account,
    minIntervalMs: number,
    recoverError = false,
  ): Promise<void> {
    const adapter = this.adapter(account.provider);
    const running = this.usageRefreshes.get(account.id);

    if (running !== undefined) return running;
    const now = this.options.now();
    const failure = this.usageFailures.get(account.id);

    if (failure !== undefined) {
      if (
        failure.retryAt > now &&
        (failure.kind === "rate-limited" || minIntervalMs > 0)
      )
        return;
    } else {
      const last = this.lastUsageRefreshAt.get(account.id);

      if (last !== undefined && now - last < minIntervalMs) return;
    }

    const recover =
      recoverError && this.options.quotas.get(account.id).error !== null;

    const refresh = adapter
      .refreshUsage({
        signal: this.stopped.signal,
        account,
        freshSecret: () =>
          this.freshSecret(account, adapter, { kind: "normal" }, recover).catch(
            (error: unknown) => {
              if (
                !(error instanceof TransientOAuthRefreshError) &&
                (recover || error instanceof OAuthRefreshError)
              )
                this.setError(account.id, errorMessage(error));
              throw error;
            },
          ),
        accounts: this.options.accounts,
        quotas: this.options.quotas,
        fetch: this.options.fetch,
        now: this.options.now,
      })
      .then((result) => {
        if (result.kind === "done") {
          this.usageFailures.delete(account.id);
          this.lastUsageRefreshAt.set(account.id, this.options.now());
        } else {
          this.recordUsageFailure(
            account.id,
            result.kind,
            result.kind === "rate-limited" ? result.retryAfterMs : null,
          );
        }
      })
      .catch(() => {
        this.recordUsageFailure(account.id, "failed", null);
      })
      .finally(() => this.usageRefreshes.delete(account.id));

    this.usageRefreshes.set(account.id, refresh);

    return refresh;
  }

  usageCheckFailure(accountId: string): "rate-limited" | "failed" | null {
    return this.usageFailures.get(accountId)?.kind ?? null;
  }

  stop(): Promise<void> {
    return (this.stopping ??= this.drain());
  }

  private async drain(): Promise<void> {
    this.accepting = false;
    this.history.clear();

    for (const lease of this.workflowLeases.values()) lease.revoke();
    this.workflowLeases.clear();

    this.stopped.abort(new Error("Account Pooler stopped accepting requests."));

    if (this.inFlightCount() === 0) return;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      new Promise<void>((resolve) => this.drainWaiters.add(resolve)),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, this.options.drainTimeoutMs);
      }),
    ]);

    if (timeout !== null) clearTimeout(timeout);

    if (this.inFlightCount() === 0) return;

    for (const [controller, trace] of this.activeControllers) {
      trace?.end("pool-stop");
      controller.abort(
        new Error(
          "Account Pooler stopped before the upstream response completed.",
        ),
      );
    }
  }

  async status(
    actorUserId = "local-owner",
  ): Promise<Omit<StoredPoolStatus, "routing" | "parent">> {
    const settings = this.options.getSettings();
    const now = this.options.now();

    const accounts = (await this.options.accounts.list())
      .filter((account) => canUseAccount(account, actorUserId))
      .sort((left, right) => left.priority - right.priority);

    return {
      route: ROUTE,
      enabledAccountCount: accounts.filter(
        (account) => account.enabled && !isLegacyClaudeAccount(account),
      ).length,
      inFlight: accounts.reduce(
        (total, account) =>
          total + (this.inFlightByAccount.get(account.id) ?? 0),
        0,
      ),
      accepting: this.accepting,
      hosts: await this.options.hubTokens.list(),
      accounts: accounts.map((account) => {
        const quota = this.options.quotas.get(account.id);
        const { accountId: _accountId, ...quotaFields } = quota;

        const predictionRejection = this.options.quotas.predictionRejection(
          account.id,
        );

        const retired = isLegacyClaudeAccount(account);

        return {
          ...account,
          enabled: retired ? false : account.enabled,
          lastUsedHostName: null,
          ...quotaFields,
          incompatibleModels: this.options.quotas
            .modelRejections(account.id)
            .filter((rejection) =>
              isActiveModelRejection(account, rejection, now),
            )
            .map(({ model, plan, observedAt }) => ({
              model,
              plan,
              observedAt,
            })),
          modelCatalog: this.modelCatalogSummary(account, now),
          composerPredictionsDisabled: isActivePredictionRejection(
            account,
            predictionRejection,
            now,
          )
            ? {
                plan: predictionRejection.plan,
                observedAt: predictionRejection.observedAt,
              }
            : null,
          inFlight: this.inFlightByAccount.get(account.id) ?? 0,
          error: retired ? CLAUDE_POOL_LOGIN_RETIRED : quota.error,
          status: retired
            ? "disabled"
            : accountStatus(account, quota, settings.switchThreshold, now),
        };
      }),
    };
  }

  private async forward(
    request: Request,
    body: Uint8Array,
    adapter: ProviderAdapter,
    hostId: string,
    routePath: string,
    served: ((account: Account) => void) | undefined,
    actorUserId: string,
    sessionId: string | null,
    isModelList = false,
    bot?: IncludedRoute,
    parsedHistory?: Awaited<ReturnType<ProviderAdapter["parseRequest"]>>,
    timing?: HandoffTiming,
  ): Promise<Response> {
    const signal = AbortSignal.any([request.signal, this.stopped.signal]);

    const metadata =
      adapter.provider === "claude" &&
      request.method === "GET" &&
      routePath === "/claude/v1/models";

    const attempted = new Set<string>();
    const waited = new Set<string>();

    const routing: RoutingAttempt = {
      binding: null,
      active: null,
      pinnedAccountId: null,
    };

    let previousAccountId: string | null = null;
    let failure: FailureSummary | null = null;
    let usageRefreshed = false;

    const accounts = (await this.options.accounts.list()).filter(
      (account) =>
        canUseAccount(account, actorUserId) &&
        account.provider === adapter.provider &&
        (!bot ||
          (account.id === bot.accountId &&
            account.kind === "oauth" &&
            account.codexAccountId === bot.accountIdentity)) &&
        (routePath !== "/v1/alpha/search" || account.kind === "oauth"),
    );

    const candidateIds = new Set(
      accounts
        .filter((account) => !isLegacyClaudeAccount(account))
        .map((account) => account.id),
    );

    timing?.mark("accounts");

    const parsed =
      parsedHistory ??
      (await adapter.parseRequest(body, request.headers, !!timing));

    if (!parsedHistory) timing?.mark("parse");
    timing?.parsed(parsed.affinityId, parsed.handoffOutput);

    const family = parsed.family;

    const model =
      request.method === "POST" &&
      (routePath === RESPONSES_ROUTE || routePath === CODEX_COMPACT_PATH)
        ? parsed.model
        : null;

    const serviceTier =
      model === null ? null : requestedCodexServiceTier(parsed.serviceTier);

    if (
      bot &&
      (model !== bot.model || serviceTier !== null || candidateIds.size !== 1)
    )
      return adapter.errorResponse(
        403,
        "The included account or model is unavailable.",
      );

    const affinityKey =
      parsed.affinityId === null
        ? null
        : JSON.stringify([
            actorUserId,
            adapter.provider,
            hostId,
            sessionId,
            parsed.affinityId,
          ]);

    const parentAffinityKey =
      affinityKey === null || parsed.parentAffinityId === null
        ? null
        : JSON.stringify([
            actorUserId,
            adapter.provider,
            hostId,
            sessionId,
            parsed.parentAffinityId,
          ]);

    if (adapter.provider === "claude" && !metadata) {
      const retiredKeys = [affinityKey, parentAffinityKey];

      if (actorUserId === "local-owner") {
        for (const id of [parsed.affinityId, parsed.parentAffinityId])
          if (id !== null)
            retiredKeys.push(JSON.stringify([adapter.provider, hostId, id]));
      }

      const retiredAffinity = retiredKeys.some((key) => {
        if (key === null) return false;
        const binding = this.affinityBindings.get(key);

        return (
          binding !== undefined &&
          accounts.some(
            (account) =>
              account.id === binding.accountId &&
              isLegacyClaudeAccount(account),
          )
        );
      });

      if (
        retiredAffinity ||
        (candidateIds.size === 0 && accounts.some(isLegacyClaudeAccount))
      )
        return adapter.errorResponse(409, CLAUDE_POOL_THREAD_RETIRED);
    }

    let transportProbe: TransportBackoff | null = null;

    try {
      signal.throwIfAborted();

      if (
        accounts.some(
          (account) => account.enabled && !isLegacyClaudeAccount(account),
        )
      ) {
        const attempt = this.beginProviderTransportAttempt(adapter.provider);

        if (attempt.retryAfterSeconds !== null) {
          return adapter.errorResponse(
            502,
            "Account Pooler could not reach " + adapter.upstreamName + ".",
            { "retry-after": String(attempt.retryAfterSeconds) },
          );
        }

        transportProbe = attempt.probe;
      }

      while (attempted.size < candidateIds.size) {
        signal.throwIfAborted();

        timing?.mark("selectStart");

        const selected = await this.select(
          adapter.provider,
          candidateIds,
          attempted,
          family,
          model,
          affinityKey,
          parentAffinityKey,
          previousAccountId,
          routing,
          signal,
          {
            metadata,
            serviceTier,
            actorUserId,
            activeKey: JSON.stringify([
              actorUserId,
              adapter.provider,
              hostId,
              sessionId,
            ]),
          },
        );

        timing?.mark("selected");

        if (
          !metadata &&
          !usageRefreshed &&
          (selected === null || !isSubscriptionRank(selected.rank))
        ) {
          usageRefreshed = true;

          const refreshed = await abortable(
            this.refreshExhaustedUsage(
              candidateIds,
              attempted,
              family,
              signal,
              actorUserId,
            ),
            signal,
          );

          if (refreshed) continue;
        }

        if (
          bot &&
          (!selected ||
            !isSubscriptionRank(selected.rank) ||
            selected.markedIncompatible ||
            selected.account.id !== bot.accountId)
        )
          return adapter.errorResponse(
            403,
            "No verified included allowance remains.",
          );

        if (selected === null) break;
        let pacing: PacingFlight | null = null;

        const heldMs = metadata
          ? 0
          : (selected.quota.heldUntil ?? 0) - this.options.now();

        let activePacing = this.pacingByAccount.get(selected.account.id);

        if (
          !metadata &&
          activePacing !== undefined &&
          (activePacing.heldUntil !== selected.quota.heldUntil || heldMs <= 0)
        ) {
          this.releasePacing(selected.account.id, activePacing);
          activePacing = undefined;
        }

        if (heldMs > 0) {
          if (activePacing !== undefined) {
            pacing = activePacing;
            waited.add(selected.account.id);
            timing?.mark("waitStart");
            await abortable(activePacing.result, signal);
            timing?.mark("waitEnd");
          } else if (
            heldMs > MAX_INLINE_HOLD_MS ||
            waited.has(selected.account.id)
          ) {
            failure = {
              status: 429,
              message:
                "The current Account Pooler account is temporarily rate limited.",
              headers: { "retry-after": String(Math.ceil(heldMs / 1_000)) },
            };

            if (selected.keepAffinity)
              return adapter.errorResponse(
                failure.status,
                failure.message,
                failure.headers,
              );
            attempted.add(selected.account.id);
            previousAccountId = selected.account.id;
            continue;
          } else {
            waited.add(selected.account.id);
            timing?.mark("waitStart");
            await waitForDelay(heldMs, signal);
            timing?.mark("waitEnd");
            continue;
          }
        }

        previousAccountId = selected.account.id;
        attempted.add(selected.account.id);

        const changed =
          !metadata &&
          (await this.options.accounts.recordUsed(
            selected.account.id,
            this.options.now(),
            hostId,
          ));

        if (changed) this.options.onAccountsChanged();
        timing?.mark("recordUse");
        let secret: AccountSecret;

        try {
          signal.throwIfAborted();
          const current = await this.options.accounts.get(selected.account.id);

          if (!current || !canUseAccount(current, actorUserId))
            return adapter.errorResponse(
              403,
              "Account Pooler authorization changed.",
            );
          secret = await abortable(
            this.freshSecret(selected.account, adapter, { kind: "normal" }),
            signal,
          );
        } catch (error) {
          if (pacing !== null) {
            this.releasePacing(selected.account.id, pacing);
            pacing = null;
          }

          signal.throwIfAborted();

          if (error instanceof TransientOAuthRefreshError) {
            failure = { status: 503, message: error.message, headers: {} };
          } else {
            this.setError(selected.account.id, errorMessage(error));
          }

          continue;
        }

        timing?.mark("credentialsReady");
        let authRetried = false;
        let transientRetries = 0;
        let paced = waited.has(selected.account.id);

        const retryTransient = async (
          retryAfter: string | null,
        ): Promise<boolean> => {
          if (!selected.keepAffinity) return false;

          const delayMs = transientRetryDelay(
            transientRetries,
            retryAfter,
            this.options.now(),
          );

          if (delayMs === null) return false;
          transientRetries++;
          timing?.mark("waitStart");
          await waitForDelay(delayMs, signal);
          timing?.mark("waitEnd");
          signal.throwIfAborted();

          return true;
        };

        while (true) {
          signal.throwIfAborted();
          let upstream: UpstreamResult;

          try {
            const current = await this.options.accounts.get(
              selected.account.id,
            );

            if (
              !current?.enabled ||
              !canUseAccount(current, actorUserId) ||
              !this.options.isActorAuthorized(
                actorUserId,
                isModelList || sessionId === null ? null : sessionId,
              )
            )
              return adapter.errorResponse(
                403,
                "Account Pooler authorization changed.",
              );

            if (
              bot &&
              (bot.routeId.startsWith("private-ask/") ||
                bot.routeId.startsWith("team/"))
            ) {
              if (current.createdAt !== bot.accountRevision)
                return adapter.errorResponse(403, "Account changed.");

              try {
                await this.verifyWorkflowAllowance(current, signal, secret);
              } catch {
                return adapter.errorResponse(
                  403,
                  "Verify included allowance before asking again.",
                );
              }
            }

            const live =
              sessionId === null
                ? null
                : this.options.resolveBotRoute?.(sessionId);

            if (
              !isModelList &&
              (live || bot) &&
              (!bot ||
                live?.kind !== "included" ||
                JSON.stringify(live) !== JSON.stringify(bot) ||
                current.id !== bot.accountId ||
                current.codexAccountId !== bot.accountIdentity ||
                current.kind !== "oauth" ||
                secret.kind !== "oauth" ||
                this.options.getParentRoute() !== null ||
                this.options.getSettings().codexUpstreamBaseUrl !==
                  bot.upstream)
            )
              return adapter.errorResponse(
                403,
                "Protected account, grant or allowance changed.",
              );
            upstream = await this.fetchUpstream(
              request,
              body,
              selected.account,
              secret,
              adapter,
              parsed.measurement,
              parsed.cacheContext,
              timing,
            );
          } catch (error) {
            if (pacing !== null) {
              this.releasePacing(selected.account.id, pacing);
              pacing = null;
            }

            signal.throwIfAborted();

            if (!(error instanceof UpstreamConnectionError)) throw error;

            if (isHostUnreachableTransportError(error.cause)) {
              const retryAfterSeconds = this.recordHostUnreachable(
                adapter.provider,
                transportProbe,
              );

              return adapter.errorResponse(
                502,
                "Account Pooler could not reach " + adapter.upstreamName + ".",
                { "retry-after": String(retryAfterSeconds) },
              );
            }

            this.clearProviderTransportBackoff(adapter.provider);
            failure = {
              status: 502,
              message:
                "Account Pooler could not reach " + adapter.upstreamName + ".",
              headers: {},
            };

            if (await retryTransient(null)) continue;
            break;
          }

          if (upstream.response.status < 500) {
            this.clearProviderTransportBackoff(adapter.provider);
          }

          if (request.signal.aborted) {
            await this.discardUpstream(upstream, false);
            signal.throwIfAborted();
          }

          const { response } = upstream;

          const observed = metadata
            ? this.options.quotas.get(selected.account.id)
            : adapter.quotaFromHeaders(
                selected.account.id,
                response.headers,
                this.options.quotas.get(selected.account.id),
                family,
                this.options.now(),
              );

          if (!metadata) this.options.quotas.put(observed);

          if (pacing !== null && !response.ok) {
            this.releasePacing(selected.account.id, pacing);
            pacing = null;
          }

          if (response.status === 429) {
            if (metadata) return this.clientResponse(upstream);

            if (adapter.isQuotaRejection(response.headers)) {
              await this.discardUpstream(upstream, false);
              break;
            }

            const waitMs = retryAfterMilliseconds(
              response.headers.get("retry-after"),
              this.options.now(),
            );

            const heldUntil = this.options.now() + waitMs;
            this.options.quotas.put({
              ...observed,
              heldUntil,
            });

            if (!paced && waitMs <= MAX_INLINE_HOLD_MS) {
              paced = true;
              pacing = {
                heldUntil,
                result: waitForDelay(waitMs, this.stopped.signal),
              };
              this.pacingByAccount.set(selected.account.id, pacing);
              await this.discardUpstream(upstream, false);
              timing?.mark("waitStart");
              await abortable(pacing.result, signal);
              timing?.mark("waitEnd");
              continue;
            }

            if (!selected.keepAffinity) {
              failure = {
                status: 429,
                message: await this.discardUpstream(upstream, true),
                headers: { "retry-after": String(Math.ceil(waitMs / 1_000)) },
              };
              break;
            }
          }

          if (
            response.status === 401 ||
            response.status === 403 ||
            response.status === 408 ||
            response.status === 500 ||
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504 ||
            response.status === 529
          ) {
            const retryAfter = response.headers.get("retry-after");
            const rejected = response.status === 401 || response.status === 403;

            const openAiKeyRejected =
              rejected &&
              adapter.provider === "codex" &&
              secret.kind === "api-key";

            const detail = await this.discardUpstream(
              upstream,
              !openAiKeyRejected,
            );

            signal.throwIfAborted();
            failure = {
              status: response.status,
              message: openAiKeyRejected
                ? `OpenAI rejected this API key (HTTP ${response.status}).`
                : detail ||
                  `${adapter.upstreamName} returned HTTP ${response.status}.`,
              headers: retryAfter === null ? {} : { "retry-after": retryAfter },
            };

            if (!rejected) {
              if (await retryTransient(retryAfter)) continue;
              break;
            }

            if (secret.kind === "oauth" && !authRetried) {
              authRetried = true;

              try {
                secret = await abortable(
                  this.freshSecret(selected.account, adapter, {
                    kind: "rejected",
                    accessToken: secret.accessToken,
                  }),
                  signal,
                );
              } catch (error) {
                signal.throwIfAborted();

                if (error instanceof TransientOAuthRefreshError) {
                  failure = {
                    status: 503,
                    message: error.message,
                    headers: {},
                  };
                } else {
                  const message = errorMessage(error);
                  await this.rejectCredential(
                    selected.account,
                    secret,
                    signal,
                    () => this.setError(selected.account.id, message),
                  );
                }

                break;
              }

              continue;
            }

            if (secret.kind === "oauth") {
              const accessToken = secret.accessToken;

              const hold = new TransientOAuthRefreshError(
                adapter.upstreamName +
                  " returned HTTP " +
                  response.status +
                  " for a freshly refreshed credential, so the Account Pooler is treating it as an upstream failure: " +
                  failure.message,
                0,
              );

              failure = { status: 503, message: hold.message, headers: {} };
              await this.rejectCredential(
                selected.account,
                secret,
                signal,
                () =>
                  this.holdUpstreamRejection(
                    selected.account.id,
                    accessToken,
                    hold,
                  ),
              );
            } else {
              const message = failure.message;
              await this.rejectCredential(
                selected.account,
                secret,
                signal,
                () => this.setError(selected.account.id, message),
              );
            }

            break;
          }

          let modelRejected = false;

          const skipOkSseInspection =
            model !== null &&
            response.ok &&
            !bot &&
            !selected.markedIncompatible &&
            this.isVerifiedAccountModel(selected.account.id, model);

          if (model !== null && !skipOkSseInspection) {
            const inspected = await adapter.inspectModelRejection(
              response,
              model,
              upstream.controller.signal,
            );

            upstream = { ...upstream, response: inspected.response };

            if (request.signal.aborted) {
              await this.discardUpstream(upstream, false);
              signal.throwIfAborted();
            }

            modelRejected = inspected.rejected;

            if (
              modelRejected &&
              (bot ||
                this.anotherAccountMayServe(
                  accounts,
                  selected.account,
                  model,
                  serviceTier,
                ))
            ) {
              if (pacing !== null) {
                this.releasePacing(selected.account.id, pacing);
                pacing = null;
              }

              await this.discardUpstream(upstream, false);
              signal.throwIfAborted();
              this.recordModelRejection(selected.account, model);

              if (bot)
                return adapter.errorResponse(
                  403,
                  "The approved account rejected the selected model.",
                );
              break;
            }
          }

          if (response.ok && !modelRejected) {
            selected.accept();

            if (model !== null) {
              this.markVerifiedAccountModel(selected.account.id, model);

              if (selected.markedIncompatible) {
                this.clearModelRejection(selected.account, model);
              }
            }

            served?.(selected.account);
          }

          if (adapter.provider === "codex" && response.ok && !modelRejected)
            this.noteModelsEtag(
              selected.account,
              response.headers.get(MODELS_ETAG_HEADER),
            );

          return this.clientResponse(
            upstream,
            adapter.provider === "codex" ? this.modelsEtags : null,
          );
        }
      }

      signal.throwIfAborted();

      return failure === null
        ? this.noEligibleResponse(accounts, family, model, serviceTier, adapter)
        : adapter.errorResponse(
            failure.status,
            failure.message,
            failure.headers,
          );
    } catch (error) {
      if (!signal.aborted) throw error;

      return adapter.errorResponse(
        request.signal.aborted ? 499 : 503,
        request.signal.aborted
          ? "Account Pooler request was canceled."
          : "Account Pooler stopped accepting requests.",
      );
    } finally {
      this.releaseProviderTransportProbe(adapter.provider, transportProbe);
    }
  }

  private async discardUpstream(
    upstream: UpstreamResult,
    readDetail: boolean,
  ): Promise<string> {
    upstream.trace?.end("pool-discard");
    const reader = upstream.response.body?.getReader();

    if (reader === undefined) {
      upstream.controller.abort();
      upstream.release();

      return "";
    }

    let timeout: ReturnType<typeof setTimeout> | undefined;

    const deadline = new Promise<string>((resolve) => {
      timeout = setTimeout(() => resolve(""), FAILURE_DISPOSAL_TIMEOUT_MS);
    });

    let detail = "";

    try {
      if (!readDetail) return detail;

      return await Promise.race([
        (async () => {
          const decoder = new TextDecoder();
          let bytes = 0;

          while (bytes < MAX_FAILURE_DETAIL_BYTES) {
            const chunk = await reader.read();

            if (chunk.done) break;

            const part = chunk.value.subarray(
              0,
              MAX_FAILURE_DETAIL_BYTES - bytes,
            );

            bytes += part.byteLength;
            detail += decoder.decode(part, { stream: true });
          }

          return (detail + decoder.decode()).trim();
        })().catch(() => detail.trim()),
        deadline,
      ]);
    } finally {
      upstream.controller.abort();
      await Promise.race([reader.cancel().catch(() => undefined), deadline]);
      clearTimeout(timeout);
      upstream.release();
    }
  }

  private async rejectCredential(
    account: Account,
    rejected: AccountSecret,
    signal: AbortSignal,
    apply: () => void,
  ): Promise<void> {
    if (rejected.kind !== "oauth") {
      apply();

      return;
    }

    while (true) {
      signal.throwIfAborted();
      const existing = this.refreshes.get(account.id);

      if (existing !== undefined) {
        await abortable(
          existing.result.then(
            () => undefined,
            () => undefined,
          ),
          signal,
        );
        continue;
      }

      const flight: SecretFlight = {
        kind: "rejection-check",
        result: this.options.accounts
          .readSecret(account)
          .then((current) => {
            const backoff = this.refreshBackoffs.get(account.id);

            if (
              !signal.aborted &&
              current.kind === "oauth" &&
              current.accessToken === rejected.accessToken &&
              !(
                backoff !== undefined &&
                backoff.kind !== "proactive" &&
                backoff.accessToken === current.accessToken
              )
            ) {
              apply();
            }
          })
          .finally(() => {
            if (this.refreshes.get(account.id) === flight)
              this.refreshes.delete(account.id);
          }),
      };

      this.refreshes.set(account.id, flight);
      await abortable(flight.result, signal);

      return;
    }
  }

  private async select(
    provider: PoolProvider,
    candidateIds: ReadonlySet<string>,
    attempted: ReadonlySet<string>,
    family: ModelFamily,
    model: string | null,
    affinityKey: string | null,
    parentAffinityKey: string | null,
    previousAccountId: string | null,
    routing: RoutingAttempt,
    signal: AbortSignal,
    {
      metadata = false,
      serviceTier = null,
      actorUserId = "local-owner",
      activeKey = provider,
    }: {
      metadata?: boolean;
      serviceTier?: string | null;
      actorUserId?: string;
      activeKey?: string;
    } = {},
  ): Promise<SelectedAccount | null> {
    const accounts = (await this.options.accounts.listRoutable())
      .filter((account) => canUseAccount(account, actorUserId))
      .sort((left, right) => left.priority - right.priority);

    signal.throwIfAborted();
    const now = this.options.now();
    const threshold = this.options.getSettings().switchThreshold;

    const providerAccounts = accounts.filter(
      (account) => account.provider === provider,
    );

    if (metadata) {
      const account = providerAccounts.find(
        (candidate) =>
          candidateIds.has(candidate.id) &&
          !attempted.has(candidate.id) &&
          candidate.enabled &&
          this.options.quotas.get(candidate.id).error === null,
      );

      return account === undefined
        ? null
        : {
            account,
            quota: this.options.quotas.get(account.id),
            rank: 0,
            keepAffinity: false,
            markedIncompatible: false,
            accept: () => {},
          };
    }

    const marked = this.markedAccountIds(providerAccounts, model);

    const excluded = routingExclusions(
      providerAccounts,
      this.modelExclusions(providerAccounts, model, marked),
    );

    const entitled = this.tierAccountIds(providerAccounts, model, serviceTier);

    const pool = providerAccounts.map((account) => {
      const quota = this.options.quotas.get(account.id);

      return {
        account,
        quota,
        rank:
          excluded.has(account.id) || entitled?.has(account.id) === false
            ? null
            : routeRank(account, quota, family, threshold, now),
      };
    });

    const ranked = pool.flatMap(({ account, quota, rank }) =>
      rank === null ? [] : [{ account, quota, rank }],
    );

    const unattempted = ranked.filter(
      ({ account }) =>
        candidateIds.has(account.id) && !attempted.has(account.id),
    );

    const ready = unattempted.filter(
      ({ quota }) => quota.heldUntil === null || quota.heldUntil <= now,
    );

    const floor = Math.min(...ready.map(({ rank }) => rank));

    const narrow = isSubscriptionRank(floor)
      ? null
      : this.narrowPlanAccountIds(providerAccounts, model);

    const narrowCredit =
      narrow !== null &&
      ready.some(
        ({ account, rank }) => rank === floor && narrow.has(account.id),
      )
        ? narrow
        : null;

    const spendsFirst = (rank: number, accountId: string) =>
      isSubscriptionRank(rank) ||
      narrowCredit === null ||
      narrowCredit.has(accountId);

    const keepsCursor = (rank: number, accountId: string) =>
      rank <= floor && spendsFirst(rank, accountId);

    const keepsPin = (rank: number, accountId: string) =>
      isSubscriptionRank(rank) ||
      (rank <= floor && spendsFirst(rank, accountId));

    const candidates = ready.filter(
      ({ account, rank }) => rank === floor && spendsFirst(rank, account.id),
    );

    let binding =
      affinityKey === null ? undefined : this.affinityBindings.get(affinityKey);

    const boundAccountId =
      binding !== undefined && now - binding.lastUsedAt < AFFINITY_IDLE_TTL_MS
        ? binding.accountId
        : null;

    const bound =
      boundAccountId !== null
        ? ranked.find(
            ({ account, rank }) =>
              account.id === boundAccountId && keepsPin(rank, account.id),
          )
        : undefined;

    let inherited: (typeof candidates)[number] | undefined;

    if (bound === undefined && parentAffinityKey !== null) {
      const parent = this.affinityBindings.get(parentAffinityKey);

      if (
        parent !== undefined &&
        now - parent.lastUsedAt < AFFINITY_IDLE_TTL_MS
      ) {
        inherited = unattempted.find(
          ({ account, rank }) =>
            account.id === parent.accountId && keepsPin(rank, account.id),
        );
      }
    }

    let active = this.activeAccounts.get(activeKey);

    const activeAccount = ranked.find(
      ({ account, rank }) =>
        account.id === active?.accountId && keepsCursor(rank, account.id),
    );

    const anchorId = previousAccountId ?? boundAccountId ?? active?.accountId;

    const anchorIndex = accounts.findIndex(
      (account) => account.id === anchorId,
    );

    const ordered = [
      ...accounts.slice(anchorIndex + 1),
      ...accounts.slice(0, anchorIndex + 1),
    ];

    const next = ordered
      .map((account) =>
        candidates.find((candidate) => candidate.account.id === account.id),
      )
      .find((candidate) => candidate !== undefined);

    const selected =
      bound !== undefined && unattempted.includes(bound)
        ? bound
        : (inherited ??
          (boundAccountId === null &&
          previousAccountId === null &&
          activeAccount !== undefined &&
          unattempted.includes(activeAccount)
            ? activeAccount
            : next) ??
          null);

    if (selected === null) return null;

    if (routing.active === null)
      routing.pinnedAccountId = boundAccountId ?? inherited?.account.id ?? null;

    if (affinityKey !== null && binding === undefined) {
      binding = { accountId: selected.account.id, lastUsedAt: now };
      this.affinityBindings.set(affinityKey, binding);
    }

    if (binding !== undefined && binding.accountId === selected.account.id) {
      binding.lastUsedAt = now;

      if (affinityKey !== null) {
        this.affinityBindings.delete(affinityKey);
        this.affinityBindings.set(affinityKey, binding);
      }
    }

    while (this.affinityBindings.size > this.options.maxAffinityBindings) {
      const oldest = this.affinityBindings.keys().next();

      if (!oldest.done) {
        this.affinityBindings.delete(oldest.value);
        this.options.affinity.removeBinding(oldest.value);
      }
    }

    if (active === undefined) {
      active = { accountId: selected.account.id };
      this.activeAccounts.set(activeKey, active);
    }

    routing.binding ??= binding ?? null;
    routing.active ??= active;

    const capabilityDetour = (
      accountId: string | null,
      keeps: (rank: number, accountId: string) => boolean,
    ) =>
      pool.some(({ account, quota, rank }) => {
        if (account.id !== accountId || account.id === selected.account.id)
          return false;
        const shared = routeRank(account, quota, null, threshold, now);

        return (
          shared !== null &&
          keeps(shared, account.id) &&
          (rank === null || !keeps(rank, account.id))
        );
      });

    const rebind =
      affinityKey !== null &&
      !capabilityDetour(boundAccountId, keepsPin) &&
      (bound === undefined ||
        bound.account.id === selected.account.id ||
        (binding === routing.binding && attempted.has(bound.account.id)));

    const advance =
      !capabilityDetour(active.accountId, keepsCursor) &&
      (activeAccount === undefined ||
        active.accountId === selected.account.id ||
        (active === routing.active && attempted.has(active.accountId)));

    return {
      ...selected,
      keepAffinity: selected.account.id === routing.pinnedAccountId,
      markedIncompatible: marked.has(selected.account.id),
      accept: () => {
        if (rebind && this.affinityBindings.get(affinityKey) === binding) {
          const accepted = {
            accountId: selected.account.id,
            lastUsedAt: this.options.now(),
          };

          this.options.affinity.putBinding(affinityKey, accepted);
          this.affinityBindings.delete(affinityKey);
          this.affinityBindings.set(affinityKey, accepted);
        }

        if (advance && this.activeAccounts.get(activeKey) === active) {
          this.options.affinity.putBinding(`active:${activeKey}`, {
            accountId: selected.account.id,
            lastUsedAt: this.options.now(),
          });
          this.activeAccounts.set(activeKey, {
            accountId: selected.account.id,
          });
        }
      },
    };
  }

  private async freshSecret(
    account: Account,
    adapter: ProviderAdapter,
    use: SecretUse,
    recover = false,
  ): Promise<AccountSecret> {
    while (true) {
      const existing = this.refreshes.get(account.id);

      if (existing !== undefined) {
        if (existing.kind !== "refresh") {
          await existing.result;
          continue;
        }

        let secret: AccountSecret;

        try {
          secret = await existing.result;
        } catch (error) {
          const current = this.refreshes.get(account.id);

          if (current !== undefined && current !== existing) continue;
          throw error;
        }

        const current = this.refreshes.get(account.id);

        if (current !== undefined && current !== existing) continue;
        const backoff = this.refreshBackoffs.get(account.id);

        if (
          secret.kind === "oauth" &&
          backoff?.accessToken === secret.accessToken &&
          backoff.kind !== "proactive"
        )
          continue;

        if (
          use.kind === "normal" ||
          secret.kind !== "oauth" ||
          secret.accessToken !== use.accessToken ||
          (existing.use.kind === "rejected" &&
            existing.use.accessToken === use.accessToken)
        ) {
          return secret;
        }

        continue;
      }

      const flight: Extract<SecretFlight, { kind: "refresh" }> = {
        kind: "refresh",
        use,
        result: this.options.accounts
          .readSecret(account)
          .then(async (secret) => {
            let backoff = this.refreshBackoffs.get(account.id);

            if (
              secret.kind !== "oauth" ||
              backoff?.accessToken !== secret.accessToken
            ) {
              this.refreshBackoffs.delete(account.id);
              backoff = undefined;
            }

            const explicitlyRejected =
              secret.kind === "oauth" &&
              use.kind === "rejected" &&
              secret.accessToken === use.accessToken;

            const forceRefresh =
              recover || explicitlyRejected || backoff?.kind === "rejected";

            if (forceRefresh && secret.kind === "oauth") {
              flight.use = {
                kind: "rejected",
                accessToken: secret.accessToken,
              };
            }

            const rejection =
              secret.kind === "oauth"
                ? await this.options.accounts.rejectedRefresh(
                    account.id,
                    secret.refreshToken,
                  )
                : null;

            const error = this.options.quotas.get(account.id).error;

            if (error !== null && !recover) throw new Error(error);

            if (rejection?.sameToken && !recover && secret.kind === "oauth") {
              if (
                !forceRefresh &&
                accessTokenUnexpired(secret, this.options.now())
              )
                return secret;
              throw new OAuthRefreshError(rejection.message);
            }

            if (
              !recover &&
              backoff !== undefined &&
              this.options.now() < backoff.retryAt &&
              (!explicitlyRejected || backoff.kind !== "proactive")
            ) {
              if (
                backoff.kind === "proactive" &&
                !forceRefresh &&
                secret.kind === "oauth" &&
                secret.expiresAt !== null &&
                secret.expiresAt > this.options.now()
              ) {
                return secret;
              }

              throw backoff.error;
            }

            try {
              const result = await adapter.refreshSecret({
                account,
                secret,
                accounts: this.options.accounts,
                quotas: this.options.quotas,
                fetch: this.options.fetch,
                now: this.options.now,
                forceRefresh,
              });

              this.refreshBackoffs.delete(account.id);

              if (result.refreshed) {
                this.options.onOAuthRefresh(
                  account.provider,
                  account.id,
                  "succeeded",
                  `previousExpiresAt=${secret.kind === "oauth" ? secret.expiresAt : null}, expiresAt=${result.secret.kind === "oauth" ? result.secret.expiresAt : null}, forced=${forceRefresh}.`,
                );
                this.setError(account.id, null);
              }

              if (rejection !== null)
                await this.options.accounts.clearRejectedRefresh(account.id);

              return result.secret;
            } catch (error) {
              this.options.onOAuthRefresh(
                account.provider,
                account.id,
                "failed",
                `${error instanceof OAuthRefreshError ? error.message : "Stored credential refresh failed."} expiresAt=${secret.kind === "oauth" ? secret.expiresAt : null}, forced=${forceRefresh}.`,
              );

              if (
                !(error instanceof TransientOAuthRefreshError) ||
                secret.kind !== "oauth"
              ) {
                this.refreshBackoffs.delete(account.id);

                if (
                  error instanceof OAuthRefreshError &&
                  secret.kind === "oauth"
                ) {
                  await this.options.accounts.recordRejectedRefresh(
                    account.id,
                    secret.refreshToken,
                    error.message,
                  );

                  if (
                    !forceRefresh &&
                    accessTokenUnexpired(secret, this.options.now())
                  )
                    return secret;
                }

                throw error;
              }

              const delayMs = Math.min(
                MAX_REFRESH_BACKOFF_MS,
                Math.max(
                  backoff === undefined ? 1_000 : backoff.delayMs * 2,
                  error.retryAfterMs,
                ),
              );

              this.refreshBackoffs.delete(account.id);
              this.refreshBackoffs.set(account.id, {
                kind: forceRefresh ? "rejected" : "proactive",
                accessToken: secret.accessToken,
                retryAt: this.options.now() + delayMs,
                delayMs,
                error,
              });

              while (this.refreshBackoffs.size > MAX_REFRESH_BACKOFFS) {
                const oldest = this.refreshBackoffs.keys().next();

                if (!oldest.done) this.refreshBackoffs.delete(oldest.value);
              }

              if (
                !forceRefresh &&
                secret.expiresAt !== null &&
                secret.expiresAt > this.options.now()
              ) {
                return secret;
              }

              throw error;
            }
          })
          .finally(() => {
            if (this.refreshes.get(account.id) === flight)
              this.refreshes.delete(account.id);
          }),
      };

      this.refreshes.set(account.id, flight);

      return flight.result;
    }
  }

  private readonly upstreamOperations = new WeakMap<
    Request,
    {
      operationId: string;
      attempt: number;
      trace?: ReturnType<RequestTraces["request"]>;
    }
  >();

  private upstreamContext(
    request: Request,
    endpoint: UpstreamDiagnosticContext["endpoint"],
  ): UpstreamDiagnosticContext {
    const operation = this.upstreamOperations.get(request) ?? {
      operationId: randomUUID(),
      attempt: 0,
    };

    operation.attempt++;
    this.upstreamOperations.set(request, operation);

    return {
      operationId: operation.operationId,
      attempt: operation.attempt,
      endpoint,
      startedAt: performance.now(),
    };
  }

  private async fetchUpstream(
    request: Request,
    body: Uint8Array,
    account: Account,
    secret: AccountSecret,
    adapter: ProviderAdapter,
    metadata?: CodexMeasurement | null,
    cacheContext?: CacheContext,
    timing?: HandoffTiming,
  ): Promise<UpstreamResult> {
    timing?.mark("validated");
    this.increment(account.id);

    const context = this.upstreamContext(
      request,
      new URL(request.url).pathname.endsWith("/models")
        ? "models"
        : adapter.provider === "claude"
          ? "messages"
          : "responses",
    );

    const trace = this.upstreamOperations
      .get(request)
      ?.trace?.(context.attempt);

    const { controller, release } = this.trackRequest(
      request,
      () => this.decrement(account.id),
      trace,
    );

    const measurement =
      adapter.provider === "codex" && request.method === "POST"
        ? this.options.telemetry?.start(
            account.id,
            body,
            request.headers,
            metadata,
            cacheContext,
          )
        : null;

    try {
      const upstreamBody =
        body.buffer instanceof ArrayBuffer &&
        body.byteOffset === 0 &&
        body.byteLength === body.buffer.byteLength
          ? body.buffer
          : new Uint8Array(body).buffer;

      const url = adapter.upstreamUrl(
        request,
        this.options.getSettings(),
        account,
      );

      const headers = adapter.requestHeaders(request.headers, account, secret);

      const send = () =>
        this.options.fetch(url, {
          method: request.method,
          headers,
          redirect: "error",
          ...(request.method === "GET" || request.method === "HEAD"
            ? {}
            : { body: upstreamBody }),
          signal: controller.signal,
        });

      const response = await (timing ? timing.dispatch(send) : send()).catch(
        (cause: unknown) => {
          timing?.finish(null);

          if (!controller.signal.aborted) {
            this.options.onUpstreamError(adapter.provider, cause);
            this.options.onUpstreamDiagnostic(
              adapter.provider,
              upstreamDiagnostic(context, cause),
            );
          }

          throw new UpstreamConnectionError("Upstream connection failed.", {
            cause,
          });
        },
      );

      timing?.finish(response.status);

      trace?.headers(response.status);

      const requestDiagnostic =
        adapter.provider === "codex" &&
        request.method === "POST" &&
        new URL(request.url).pathname.endsWith(RESPONSES_ROUTE) &&
        response.status === 400
          ? codexRejectionRequestDiagnostic(
              new Uint8Array(upstreamBody),
              headers,
            )
          : null;

      const observed = observeUpstreamResponse(
        response,
        context,
        (diagnostic) =>
          this.options.onUpstreamDiagnostic(
            adapter.provider,
            requestDiagnostic === null
              ? diagnostic
              : { ...diagnostic, codexRequest: requestDiagnostic },
          ),
      );

      return {
        response: measurement?.wrap(observed, trace) ?? observed,
        observeDeliveredBytes: !measurement || !observed.ok,
        trace,
        controller,
        release,
      };
    } catch (error) {
      trace?.end("upstream-error");
      measurement?.failed();
      release();
      throw error;
    }
  }

  private clientResponse(
    upstream: UpstreamResult,
    modelsEtags: ReadonlyMap<string, string> | null = null,
  ): Response {
    const headers = new Headers();

    for (const [name, value] of upstream.response.headers) {
      if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase()))
        headers.append(name, value);
    }

    const modelsEtag = headers.get(MODELS_ETAG_HEADER);

    const mergedEtag =
      modelsEtag === null ? undefined : modelsEtags?.get(modelsEtag);

    if (mergedEtag !== undefined) headers.set(MODELS_ETAG_HEADER, mergedEtag);

    if (upstream.response.body === null) {
      upstream.trace?.end("stream-end");
      upstream.release();

      return new Response(null, {
        status: upstream.response.status,
        statusText: upstream.response.statusText,
        headers,
      });
    }

    const reader = upstream.response.body.getReader();

    const eventStream =
      upstream.response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase() === "text/event-stream";

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read();

          if (chunk.done) {
            upstream.trace?.end("stream-end");
            upstream.release();
            controller.close();
          } else {
            if (upstream.observeDeliveredBytes && chunk.value.byteLength > 0)
              upstream.trace?.byte();
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          upstream.trace?.end("upstream-error");
          upstream.release();

          if (!eventStream) {
            controller.error(
              error instanceof Error ? error : new Error(String(error)),
            );

            return;
          }

          controller.enqueue(
            new TextEncoder().encode(
              `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message: errorMessage(error) } })}\n\n`,
            ),
          );
          controller.close();
        }
      },
      async cancel() {
        upstream.trace?.end("client-cancel");
        upstream.controller.abort();
        await reader.cancel().catch(() => undefined);
        upstream.release();
      },
    });

    return new Response(body, {
      status: upstream.response.status,
      statusText: upstream.response.statusText,
      headers,
    });
  }

  async retryAvailability(
    provider: PoolProvider,
    family: ModelFamily,
    model: string | null,
    tier: string | null = null,
    actorUserId = "local-owner",
  ): Promise<RetryAvailability> {
    const serviceTier =
      provider === "codex" ? requestedCodexServiceTier(tier) : null;

    const parent = this.options.getParentRoute();

    if (parent !== null) {
      if (!parentAllowsActor(parent, actorUserId, provider))
        return { kind: "unavailable", reason: "source-unavailable" };

      try {
        const query = new URLSearchParams({ provider, family });

        if (serviceTier !== null && model !== null) {
          query.set("model", model);
          query.set("serviceTier", serviceTier);
        }

        const response = await this.options.fetch(
          `${parent.baseUrl}/retry-availability?${query}`,
          {
            headers: { [HUB_TOKEN_HEADER]: parent.token },
            signal: AbortSignal.timeout(2_000),
          },
        );

        if (response.ok)
          return retryAvailabilitySchema.parse(await response.json());
        await response.body?.cancel();
      } catch {
        return { kind: "unavailable", reason: "source-unavailable" };
      }

      return { kind: "unavailable", reason: "source-unavailable" };
    }

    const accounts = (await this.options.accounts.listRoutable()).filter(
      (account) =>
        canUseAccount(account, actorUserId) && account.provider === provider,
    );

    return this.accountAvailability(
      accounts,
      family,
      model,
      this.tierAccountIds(accounts, model, serviceTier),
    );
  }

  private markedAccountIds(
    accounts: readonly Account[],
    model: string | null,
  ): Set<string> {
    if (model === null) return new Set();
    const now = this.options.now();
    const byId = new Map(accounts.map((account) => [account.id, account]));

    return new Set(
      this.options.quotas.modelRejectionsFor(model).flatMap((rejection) => {
        const account = byId.get(rejection.accountId);

        return account !== undefined &&
          isActiveModelRejection(account, rejection, now)
          ? [account.id]
          : [];
      }),
    );
  }

  private narrowPlanAccountIds(
    accounts: readonly Account[],
    model: string | null,
  ): Set<string> | null {
    if (model === null) return null;
    const catalogNarrow = this.catalogNarrowAccountIds(accounts, model);

    const narrow = accounts.filter(
      (account) =>
        catalogNarrow.has(account.id) ||
        rejectsOtherModel(
          account,
          this.options.quotas.modelRejections(account.id),
          model,
        ),
    );

    return narrow.length === 0
      ? null
      : new Set(narrow.map((account) => account.id));
  }

  private catalogNarrowAccountIds(
    accounts: readonly Account[],
    model: string,
  ): Set<string> {
    const now = this.options.now();

    const lists = accounts.flatMap((account) => {
      if (
        !account.enabled ||
        this.options.quotas.get(account.id).error !== null
      )
        return [];
      const header = this.options.quotas.latestModelCatalogHeader(account.id);

      if (header === null || !isActiveModelCatalog(account, header, now))
        return [];

      return [
        {
          accountId: account.id,
          clientVersion: header.clientVersion,
          slugs: new Set(
            this.options.quotas.modelCatalogSlugs(
              account.id,
              header.clientVersion,
            ),
          ),
        },
      ];
    });

    return new Set(
      lists
        .filter((own) =>
          lists.some(
            (other) =>
              other.clientVersion === own.clientVersion &&
              [...other.slugs].some(
                (slug) => slug !== model && !own.slugs.has(slug),
              ),
          ),
        )
        .map(({ accountId }) => accountId),
    );
  }

  private modelExclusions(
    accounts: readonly Account[],
    model: string | null,
    marked: ReadonlySet<string>,
  ): ReadonlySet<string> {
    if (model === null) return marked;
    const now = this.options.now();
    const byId = new Map(accounts.map((account) => [account.id, account]));

    const active = (header: ModelCatalogHeader) => {
      const account = byId.get(header.accountId);

      return (
        account !== undefined &&
        account.enabled &&
        this.options.quotas.get(account.id).error === null &&
        isActiveModelCatalog(account, header, now)
      );
    };

    const listing = this.options.quotas
      .modelCatalogHeadersListing(model)
      .filter(active);

    if (listing.length === 0) return marked;

    const listers = new Set(listing.map((header) => header.accountId));
    const versions = new Set(listing.map((header) => header.clientVersion));

    return new Set([
      ...marked,
      ...this.options.quotas
        .modelCatalogHeaders()
        .filter(
          (header) =>
            active(header) &&
            !listers.has(header.accountId) &&
            versions.has(header.clientVersion),
        )
        .map((header) => header.accountId),
    ]);
  }

  private tierAccountIds(
    accounts: readonly Account[],
    model: string | null,
    serviceTier: string | null,
  ): ReadonlySet<string> | null {
    if (model === null || serviceTier === null) return null;
    const now = this.options.now();

    const enabled = new Map(
      accounts
        .filter((account) => account.enabled)
        .map((account) => [account.id, account]),
    );

    return new Set(
      this.options.quotas
        .latestModelCatalogEntriesListing(model)
        .flatMap((catalog) => {
          const account = enabled.get(catalog.accountId);

          return account !== undefined &&
            isActiveModelCatalog(account, catalog, now) &&
            advertisesServiceTier(catalog.entry, serviceTier)
            ? [account.id]
            : [];
        }),
    );
  }

  private anotherAccountMayServe(
    accounts: readonly Account[],
    account: Account,
    model: string,
    serviceTier: string | null,
  ): boolean {
    const excluded = this.modelExclusions(
      accounts,
      model,
      this.markedAccountIds(accounts, model),
    );

    const entitled = this.tierAccountIds(accounts, model, serviceTier);

    return accounts.some(
      (other) =>
        other.enabled &&
        other.id !== account.id &&
        !excluded.has(other.id) &&
        entitled?.has(other.id) !== false,
    );
  }

  private isVerifiedAccountModel(accountId: string, model: string): boolean {
    const key = `${accountId}\0${model}`;
    const verifiedAt = this.verifiedAccountModels.get(key);

    if (verifiedAt === undefined) return false;

    if (this.options.now() - verifiedAt >= VERIFIED_ACCOUNT_MODEL_TTL_MS) {
      this.verifiedAccountModels.delete(key);

      return false;
    }

    return true;
  }

  private markVerifiedAccountModel(accountId: string, model: string): void {
    this.verifiedAccountModels.set(
      `${accountId}\0${model}`,
      this.options.now(),
    );
  }

  private clearVerifiedModelsForAccount(accountId: string): void {
    const prefix = `${accountId}\0`;

    for (const key of this.verifiedAccountModels.keys()) {
      if (key.startsWith(prefix)) {
        this.verifiedAccountModels.delete(key);
      }
    }
  }

  private recordModelRejection(account: Account, model: string): void {
    this.verifiedAccountModels.delete(`${account.id}\0${model}`);
    this.mergedModelCatalogCache.clear();
    this.options.quotas.recordModelRejection({
      accountId: account.id,
      model,
      plan: account.subscriptionType,
      observedAt: this.options.now(),
    });
    this.options.onAccountsChanged();
  }

  private clearModelRejection(account: Account, model: string): void {
    this.mergedModelCatalogCache.clear();
    this.options.quotas.clearModelRejection(account.id, model);
    this.options.onAccountsChanged();
  }

  private accountAvailability(
    accounts: readonly Account[],
    family: ModelFamily,
    model: string | null,
    entitled: ReadonlySet<string> | null,
  ): RetryAvailability {
    const enabled = accounts.filter((account) => account.enabled);

    if (enabled.length === 0)
      return { kind: "unavailable", reason: "no-enabled-account" };

    const excluded = routingExclusions(
      enabled,
      this.modelExclusions(
        enabled,
        model,
        this.markedAccountIds(enabled, model),
      ),
    );

    if (entitled?.size === 0)
      return { kind: "unavailable", reason: "source-unavailable" };

    const compatible = enabled.filter(
      (account) =>
        !excluded.has(account.id) && entitled?.has(account.id) !== false,
    );

    const now = this.options.now();
    const threshold = this.options.getSettings().switchThreshold;
    const resets: number[] = [];
    let unknown = false;

    for (const account of compatible) {
      const quota = this.options.quotas.get(account.id);

      if (quota.error !== null) continue;

      const rank = routeRank(account, quota, family, threshold, now);

      const resetAt =
        rank === null ? rejoinAt(quota, family, threshold, now) : now;

      if (resetAt === null) {
        unknown = true;
        continue;
      }

      const availableAt = Math.max(resetAt, quota.heldUntil ?? 0);

      if (availableAt <= now) return { kind: "ready" };
      resets.push(availableAt);
    }

    return resets.length > 0
      ? { kind: "blocked", retryAt: Math.min(...resets) }
      : {
          kind: "unavailable",
          reason: unknown ? "reset-unknown" : "authentication",
        };
  }

  private noEligibleResponse(
    accounts: readonly Account[],
    family: ModelFamily,
    model: string | null,
    serviceTier: string | null,
    adapter: ProviderAdapter,
  ): Response {
    if (!accounts.some((account) => account.enabled)) {
      return adapter.errorResponse(
        503,
        "Account Pooler has no enabled account",
      );
    }

    const now = this.options.now();
    const entitled = this.tierAccountIds(accounts, model, serviceTier);

    if (entitled?.size === 0)
      return adapter.errorResponse(
        400,
        `No enabled Account Pooler account advertises service tier "${serviceTier}" for model "${model}". Refresh Codex's model catalog to update account capabilities.`,
      );

    const availability = this.accountAvailability(
      accounts,
      family,
      model,
      entitled,
    );

    const next =
      availability.kind === "blocked" ? availability.retryAt : undefined;

    const retryAfter = Math.max(
      1,
      Math.ceil(((next ?? now + 1_000) - now) / 1_000),
    );

    return adapter.errorResponse(
      429,
      next === undefined
        ? "No Account Pooler account is currently eligible."
        : `No Account Pooler account is currently eligible. Next account is expected to be available at ${new Date(next).toISOString()} (in ${retryAfter} seconds).`,
      { "retry-after": String(retryAfter) },
    );
  }

  private holdUpstreamRejection(
    accountId: string,
    accessToken: string,
    error: TransientOAuthRefreshError,
  ): void {
    this.refreshBackoffs.delete(accountId);
    this.refreshBackoffs.set(accountId, {
      kind: "upstream",
      accessToken,
      retryAt: this.options.now() + UPSTREAM_REJECTION_HOLD_MS,
      delayMs: UPSTREAM_REJECTION_HOLD_MS,
      error,
    });

    while (this.refreshBackoffs.size > MAX_REFRESH_BACKOFFS) {
      const oldest = this.refreshBackoffs.keys().next();

      if (!oldest.done) this.refreshBackoffs.delete(oldest.value);
    }
  }

  private setError(accountId: string, message: string | null): void {
    const quota = this.options.quotas.get(accountId);
    const error = message?.slice(0, 1_000) ?? null;

    if (quota.error === error) return;
    this.options.quotas.put({ ...quota, error });
    this.options.onAccountsChanged();
  }

  private releasePacing(accountId: string, pacing: PacingFlight): void {
    if (this.pacingByAccount.get(accountId) === pacing)
      this.pacingByAccount.delete(accountId);
  }

  private beginProviderTransportAttempt(provider: PoolProvider): {
    probe: TransportBackoff | null;
    retryAfterSeconds: number | null;
  } {
    const backoff = this.transportBackoffs.get(provider);

    if (backoff === undefined) return { probe: null, retryAfterSeconds: null };
    const now = this.options.now();

    if (now < backoff.retryAt) {
      return {
        probe: null,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((backoff.retryAt - now) / 1_000),
        ),
      };
    }

    if (backoff.probing) {
      return { probe: null, retryAfterSeconds: 1 };
    }

    backoff.probing = true;

    return { probe: backoff, retryAfterSeconds: null };
  }

  private releaseProviderTransportProbe(
    provider: PoolProvider,
    probe: TransportBackoff | null,
  ): void {
    if (probe !== null && this.transportBackoffs.get(provider) === probe) {
      probe.probing = false;
    }
  }

  private recordHostUnreachable(
    provider: PoolProvider,
    probe: TransportBackoff | null,
  ): number {
    const now = this.options.now();
    const existing = this.transportBackoffs.get(provider);

    if (
      existing !== undefined &&
      existing !== probe &&
      !existing.probing &&
      now < existing.retryAt
    ) {
      return Math.max(1, Math.ceil((existing.retryAt - now) / 1_000));
    }

    const delayMs =
      existing === undefined
        ? TRANSPORT_BACKOFF_INITIAL_MS
        : Math.min(existing.delayMs * 2, TRANSPORT_BACKOFF_MAX_MS);

    this.transportBackoffs.set(provider, {
      retryAt: now + delayMs,
      delayMs,
      probing: false,
    });

    return Math.max(1, Math.ceil(delayMs / 1_000));
  }

  private clearProviderTransportBackoff(provider: PoolProvider): void {
    this.transportBackoffs.delete(provider);
  }

  private adapter(provider: PoolProvider): ProviderAdapter {
    const adapter = this.options.adapters.get(provider);

    if (adapter === undefined)
      throw new Error(`Missing ${provider} Account Pooler adapter.`);

    return adapter;
  }

  private increment(accountId: string): void {
    this.inFlightByAccount.set(
      accountId,
      (this.inFlightByAccount.get(accountId) ?? 0) + 1,
    );
  }

  private decrement(accountId: string): void {
    const next = Math.max(0, (this.inFlightByAccount.get(accountId) ?? 1) - 1);

    if (next === 0) this.inFlightByAccount.delete(accountId);
    else this.inFlightByAccount.set(accountId, next);

    if (this.inFlightCount() !== 0) return;

    for (const resolve of this.drainWaiters) resolve();
    this.drainWaiters.clear();
  }

  private inFlightCount(): number {
    let total = 0;

    for (const count of this.inFlightByAccount.values()) total += count;

    return total;
  }
}

export function createHub(options: {
  traces?: RequestTraces;
  telemetry?: PoolTelemetry;
  onHandoffTiming?: HandoffReporter;
  accounts: AccountStore;
  quotas: QuotaStore;
  affinity: PoolAffinityStore;
  hubTokens: HubTokenStore;
  getSettings: () => AccountPoolConfig;
  fetch?: typeof fetch;
  now?: () => number;
  codexRefreshUrl?: string;
  codexUsageUrl?: string;
  drainTimeoutMs?: number;
  maxAffinityBindings?: number;
  getParentRoute?: () => ParentPool | null;
  isActorAuthorized?: HubOptions["isActorAuthorized"];
  resolveBotRoute?: HubOptions["resolveBotRoute"];
  onAccountsChanged?: () => void;
  onUpstreamError?: (provider: PoolProvider, error: unknown) => void;
  onUpstreamDiagnostic?: HubOptions["onUpstreamDiagnostic"];
  onOAuthRefresh?: HubOptions["onOAuthRefresh"];
}): AccountPoolHub {
  const adapters: ReadonlyMap<PoolProvider, ProviderAdapter> = new Map([
    ["claude", createClaudeAdapter()],
    [
      "codex",
      createCodexAdapter({
        refreshUrl: options.codexRefreshUrl ?? DEFAULT_CODEX_REFRESH_URL,
        usageUrl: options.codexUsageUrl ?? DEFAULT_CODEX_USAGE_URL,
        now: options.now,
      }),
    ],
  ]);

  return new AccountPoolHub({
    resolveBotRoute: options.resolveBotRoute,
    codexUsageUrl: options.codexUsageUrl ?? DEFAULT_CODEX_USAGE_URL,
    telemetry: options.telemetry,
    onHandoffTiming: options.onHandoffTiming,
    traces: options.traces,
    accounts: options.accounts,
    quotas: options.quotas,
    affinity: options.affinity,
    maxAffinityBindings: options.maxAffinityBindings ?? MAX_AFFINITY_BINDINGS,
    hubTokens: options.hubTokens,
    getSettings: options.getSettings,
    adapters,
    fetch: options.fetch ?? fetch,
    now: options.now ?? Date.now,
    drainTimeoutMs:
      options.drainTimeoutMs ?? DEFAULT_ACCOUNT_POOL_DRAIN_TIMEOUT_MS,
    getParentRoute: options.getParentRoute ?? (() => null),
    isActorAuthorized:
      options.isActorAuthorized ?? ((actor) => actor === "local-owner"),
    onAccountsChanged: options.onAccountsChanged ?? (() => {}),
    onUpstreamError: options.onUpstreamError ?? (() => {}),
    onUpstreamDiagnostic: options.onUpstreamDiagnostic ?? (() => {}),
    onOAuthRefresh: options.onOAuthRefresh ?? (() => {}),
  });
}

function readBearer(value: string | null): string | null {
  if (value === null) return null;

  return /^Bearer\s+(.+)$/iu.exec(value)?.[1] ?? null;
}

function accessTokenUnexpired(
  secret: Extract<AccountSecret, { kind: "oauth" }>,
  now: number,
): boolean {
  return secret.expiresAt === null || secret.expiresAt > now;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requestedCodexServiceTier(tier: string | null): string | null {
  return tier === null || tier === "default" || tier === "auto"
    ? null
    : codexServiceTierId(tier);
}

function routingExclusions(
  accounts: readonly Account[],
  marked: ReadonlySet<string>,
): ReadonlySet<string> {
  return accounts.some((account) => account.enabled && !marked.has(account.id))
    ? marked
    : new Set();
}

function transientRetryDelay(
  retries: number,
  retryAfter: string | null,
  now: number,
): number | null {
  const backoffMs = TRANSIENT_RETRY_DELAYS_MS[retries];

  if (backoffMs === undefined) return null;

  const delayMs =
    retryAfter === null ? backoffMs : retryAfterMilliseconds(retryAfter, now);

  return delayMs <= MAX_INLINE_HOLD_MS ? delayMs : null;
}

function waitForDelay(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);

    timeout.unref();

    const abort = () => {
      clearTimeout(timeout);
      resolve();
    };

    signal.addEventListener("abort", abort, { once: true });
  });
}

function codexHistoryScope(request: Request, routePath: string): string | null {
  if (
    (routePath !== RESPONSES_ROUTE && routePath !== HISTORY_ROUTE) ||
    request.method !== "POST" ||
    (request.headers.get(HISTORY_HEADER) !== HISTORY_OFFER &&
      !(
        routePath === HISTORY_ROUTE &&
        [
          HISTORY_PACKED,
          HISTORY_IMAGES,
          HISTORY_IMAGES_PACKED,
          HISTORY_CHUNKS,
          HISTORY_CHUNKS_PACKED,
        ].includes(request.headers.get(HISTORY_HEADER) ?? "")
      )) ||
    request.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase() !== "application/json"
  )
    return null;

  const url = new URL(request.url);

  if (
    request.url.includes("?") ||
    (url.pathname !== routePath && url.pathname !== ROUTE + routePath)
  )
    return null;

  const token = readHubHeaderV1(request.headers);

  if (token.kind !== "credential") return null;

  const alternate = routePath === HISTORY_ROUTE;
  const contentEncoding = request.headers.get("content-encoding");

  if (alternate && contentEncoding !== null) return null;

  const encoding = alternate
    ? request.headers.get(HISTORY_ENCODING_HEADER)
    : contentEncoding;

  if (encoding !== null && !/^(identity|zstd)$/iu.test(encoding)) return null;

  const threadHint = isPooledCodexRunToken(token.token)
    ? (request.headers.get("thread-id") ??
      request.headers.get("session-id") ??
      request.headers.get("session_id"))
    : null;

  return historyScope(token.token, encoding, threadHint);
}

function historyMiss(): Response {
  return new Response(null, {
    status: 409,
    headers: { [HISTORY_HEADER]: HISTORY_MISS },
  });
}

async function readCatalogText(
  response: Response,
  signal: AbortSignal,
): Promise<string | null> {
  const body = await readBoundedBody(
    response.body,
    MAX_MODEL_CATALOG_BYTES,
    signal,
  );

  return body === null ? null : new TextDecoder().decode(body);
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const chunk = await abortable(reader.read(), signal);

      if (chunk.done) return Buffer.concat(chunks, size);
      size += chunk.value.byteLength;

      if (size > limit) {
        await reader.cancel().catch(() => undefined);

        return null;
      }

      chunks.push(chunk.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
