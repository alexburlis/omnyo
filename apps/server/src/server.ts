import { enableExplicitYield } from "./services/inbox/yield-boundary.js";
import { registerExplicitYield } from "./services/inbox/explicit-dispatch.js";
import { onCommandTerminalExited } from "./services/inbox/waits.js";
import { isPrivateBotThread } from "@omnyo/db";
import {
  createBotOwnerDialog,
  type BotOwnerDialog,
} from "@omnyo/config/bot-owner-dialog";
import { createBotAccess } from "./services/system/bot-access.js";
import { authenticateSharedRunRequest } from "./services/threads/shared-run-request.js";
import {
  resourceAccessAllowed,
  recordAuditEvent,
} from "./services/authz/index.js";
import {
  productFeatureSchema,
  productOperationSchema,
  usageRequestEligible,
} from "@omnyo/domain/usage-telemetry";
import { promisify } from "node:util";
import {
  brotliCompress,
  constants as zlibConstants,
  gzip as gzipCompress,
} from "node:zlib";
import { ALL_USERS_AUDIENCE, OWNER_AUDIENCE } from "./ws/audience.js";
import { registerPreviewTransport } from "./services/previews/preview-transport.js";
import {
  previewStatus,
  requirePreview,
} from "./services/previews/managed-previews.js";
import { requireConnectedHostSession } from "./services/lib/entity-lookup.js";
import { registerBrokerRoutes } from "./routes/broker.js";
import { registerGitHubAppRoutes } from "./routes/github-app.js";
import { DAEMON_HOST_KEY_PREFIX } from "./services/machine-auth.js";
import { registerMachineGitProvider } from "./services/machines/git-credentials.js";
import { createServerGitHubAppIntegration } from "./services/github-app/provider.js";
import { registerPreviewRoutes } from "./routes/previews.js";
import { registerInboxRoutes } from "./routes/inbox.js";
import { sweepWebCommit } from "./services/inbox/waits.js";
import {
  registerThreadWorkRevisions,
  setThreadWorkContributorStates,
} from "./services/threads/thread-work.js";
import { WebUpdateService } from "./services/system/web-update.js";
import { registerWebUpdateRoutes } from "./routes/web-update.js";
import { isServerRestartDraining } from "./services/system/server-update-drain.js";
import { z } from "zod";
import {
  observeDirectProof,
  takeMachineRouteReceipt,
  confirmDirectPrimary,
} from "./services/machines/direct-access-state.js";
import { getAuthenticatedDaemon } from "./internal/auth.js";
import {
  type ServerMaintenance,
  createServerMaintenance,
} from "./services/maintenance/server-maintenance.js";
import { registerServerMaintenanceRoutes } from "./routes/server-maintenance.js";
import { createPluginUpdateJobs } from "./services/plugins/plugin-update-jobs.js";
import { registerPluginUpdateJobRoutes } from "./routes/plugin-update-jobs.js";
import { recheckEnvironmentProvisioning } from "./services/threads/thread-environment-providers.js";
import {
  enrolledInstallerScript,
  enrolledWindowsInstallerScript,
  windowsInstallerFailureScript,
} from "./services/machines/manual-enrollment-command.js";
import { reconnectBootstrapForCredential } from "./services/machines/reconnect.js";
import { readEnrollmentHeaderV1 } from "./services/machines/enrollment-header-v1.js";
import { getMachineEnrollmentService } from "./services/machines/machine-services.js";
import { withManualMachineProvider } from "./services/machines/manual-provider.js";
import { registerDesktopBrowserRoutes } from "./routes/desktop-browsers.js";
import {
  INSTALL_MACHINE_SCRIPT_PATH,
  INSTALL_MACHINE_WINDOWS_SCRIPT_PATH,
} from "./install-machine-asset.js";
import { createNodeWebSocket } from "@hono/node-ws";
import { IncomingMessage } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { extname, join, resolve, sep } from "node:path";
import { and, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import {
  ensureLocalOwnerTeamMember,
  getEnvironment,
  getHost,
  getMembershipGeneration,
  getTeamMember,
  getTeamMemberRemoval,
  getThread,
  hosts,
} from "@omnyo/db";
import { terminalWebSocketQuerySchema } from "@omnyo/server-contract";
import {
  assertTeamMembershipAccess,
  registerTeamRoutes,
} from "./routes/team.js";
import { trackTeamMemberSocket } from "./services/team/member-sockets.js";
import { compress } from "hono/compress";
import { matchedRoutes } from "hono/route";
import { cors } from "hono/cors";
import type { ServerAppDeps } from "./types.js";
import { ApiError, createServerErrorHandler } from "./errors.js";
import { registerRepositoryMemberRoutes } from "./routes/repository-members.js";
import { registerEnvironmentRoutes } from "./routes/environments.js";
import { registerGrantRoutes } from "./routes/grants.js";
import { registerFileRoutes } from "./routes/files.js";
import { registerPrivateUpdateFeedRoutes } from "./routes/private-update-feed.js";
import { registerShortEnrollmentRoutes } from "./routes/short-enrollment.js";
import { registerMachineAccessRoutes } from "./routes/machine-access.js";
import { registerHostRoutes } from "./routes/hosts.js";
import { registerManagedAttachmentRoutes } from "./routes/managed-attachments.js";
import { managedStreamResponse } from "./services/projects/managed-files.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerThreadSectionRoutes } from "./routes/thread-sections.js";
import { registerThreadGroupRoutes } from "./routes/thread-groups.js";
import { registerSystemRoutes } from "./routes/system.js";
import { registerWebErrorReportingRoutes } from "./routes/web-error-reporting.js";
import { registerBootRoutes } from "./routes/boot.js";
import { registerUiPreferenceRoutes } from "./routes/ui-preferences.js";
import { registerTerminalRoutes } from "./routes/terminals.js";
import { registerThreadRoutes } from "./routes/threads/index.js";
import { registerQueueRoutes } from "./routes/queue.js";
import { registerPluginRoutes } from "./routes/plugins.js";
import { authorizeCopyHandoff } from "./services/plugins/temporary-copy-handoff.js";
import { registerPluginCatalogRoutes } from "./routes/plugin-catalog.js";
import { registerPluginInstallJobRoutes } from "./routes/plugin-install-jobs.js";
import { createPluginInstallJobs } from "./services/plugins/plugin-install-jobs.js";
import { registerPromptHistoryRoutes } from "./routes/prompt-history.js";
import { registerSkillsRegistryRoutes } from "./routes/skills-registry.js";
import {
  createPluginService,
  type PluginService,
} from "./services/plugins/plugin-service.js";
import { setPluginAgentContributions } from "./services/plugins/plugin-agent-contributions.js";
import {
  emitPluginHostConnected,
  emitPluginHostDisconnected,
  setPluginThreadEventEmitter,
} from "./services/plugins/plugin-thread-events.js";
import {
  setEnvironmentProviderRecheckHandler,
  setEnvironmentProvisioningRecheckHandler,
  setPluginEnvironmentProviderBridge,
  setPluginEventSourceBridge,
  setPluginHookProvider,
  setPluginMachineProviderBridge,
  setServerAccessBridge,
  setServerAccessRecheckHandler,
} from "./services/plugins/plugin-extension-bridge.js";
import { recheckEnvironmentProviderCreations } from "./services/threads/thread-environment-providers.js";
import { invalidateEnvironmentProviderMachineAvailability } from "./services/environments/provider-machine-availability.js";
import { requestQueuedMessageDispatch } from "./services/threads/queued-message-dispatch.js";
import { registerInternalEventRoutes } from "./internal/events.js";
import { registerInternalHostRoutes } from "./internal/hosts.js";
import { registerInternalInteractiveRequestRoutes } from "./internal/interactive-requests.js";
import { registerInternalPluginHostArtifactRoutes } from "./internal/plugin-host-artifacts.js";
import { registerInternalSessionRoutes } from "./internal/session.js";
import { registerInternalSkillRoutes } from "./internal/skills.js";
import { registerInternalToolCallRoutes } from "./internal/tool-calls.js";
import {
  setAuthenticatedDaemon,
  verifyAuthenticatedDaemon,
} from "./internal/auth.js";
import { registerBrowserApproval } from "./browser-approval.js";
import { isLoopbackAddress } from "@omnyo/config/loopback";
import {
  deriveLocalSessionCookieValue,
  deriveLocalCliAuthToken,
  LOCAL_AUTH_COOKIE_NAME,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import {
  assertHostAllowedForCaller,
  captureTrustedRemoteAddress,
  getGateAuthKind,
  getGateMachineId,
  gatePrincipal,
  getOptionalRequestPrincipal,
  getRequestAuthSource,
  getRequestPrincipal,
  getTrustedRemoteAddress,
  getTunnelProofHeader,
  getVerifiedCallerThreadId,
  setPluginLauncher,
  guardAnonymousGateRequests,
  hasAnyGateHeader,
  isAutomationCallerHeaderStripped,
  isMachineCredentialRequest,
  isPermittedWorkspacePath,
  isWorkspaceOwner,
  isThreadCallerHeaderStripped,
  LOCAL_OWNER_USER_ID,
  markStrippedCallerHeaders,
  requireOwnerRole,
  setCallerHostScope,
  setRequestAuthSource,
  setRequestPrincipal,
  verifyLocalAuthToken,
  verifyLocalSessionCookie,
  browserCookieName,
  readCookieValue,
  verifyTunnelProof,
  type RequestPrincipal,
} from "./request-context.js";
import {
  isCrossHostCallerOptedIn,
  runWithCallerHostScope,
  type CallerHostScope,
} from "./services/hosts/caller-host-scope.js";
import { setAuthenticatedCallerSurface } from "./caller-surface.js";
import { PLUGIN_RPC_CALLER_HEADER } from "./services/plugins/plugin-rpc-caller.js";
import { runWithInboxActorVerification } from "./services/inbox/actor.js";
import { runEventLoopWork } from "./services/system/event-loop-work.js";
import { runWithUsageRequest } from "./services/system/telemetry.js";
import {
  onClientSocketClose,
  onClientSocketMessage,
  onClientSocketOpen,
} from "./ws/client-protocol.js";
import {
  onDaemonSocketClose,
  onDaemonSocketMessage,
  onDaemonSocketOpen,
  validateDaemonWebSocket,
} from "./ws/daemon-protocol.js";
import { roundDurationMs } from "@omnyo/process-utils";
import type { ProcessQosState } from "./services/system/stall-resource-trace.js";
import {
  onTerminalSocketClose,
  onTerminalSocketMessage,
  onTerminalSocketOpen,
} from "./ws/terminal-protocol.js";
import {
  createHostArtifactSignatureReader,
  createOmnyoAppArtifactService,
  type OmnyoAppArtifactService,
} from "./services/install/omnyo-app-artifact.js";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  MACHINE_ROUTE_PROBE,
  MACHINE_ROUTE_RECEIPT,
  hostDaemonEnrollRequestSchema,
} from "@omnyo/host-daemon-contract";
import {
  createPluginCatalogService,
  type PluginCatalogService,
} from "./services/plugin-catalog/plugin-catalog-service.js";
import {
  callHostOnlineRpc,
  callHostRetryableOnlineRpcForWork,
} from "./services/hosts/online-rpc.js";
import { requestMatchesEntityTag } from "./services/hosts/daemon-file-response.js";
import {
  allowedAppOrigins,
  browserRequestProblem,
  requestHostProblem,
} from "./browser-request-guard.js";
import {
  callPluginHostRpc,
  disposePluginHostWorkers,
} from "./services/plugins/plugin-host-rpc.js";

const TEAM_AUDIT_ACTIONS = new Map([
  ["POST /api/v1/team/members/role", "team.member.role"],
  ["POST /api/v1/team/members/revoke", "team.member.revoke"],
  ["POST /api/v1/team/invites", "team.invite.create"],
  ["POST /api/v1/team/invites/revoke", "team.invite.revoke"],
  ["PUT /api/v1/team/workspace", "team.workspace.rename"],
]);

const PLUGIN_WIRE_HTTP_PATH = /^\/api\/v1\/plugins\/[^/]+\/http(?:\/|$)/u;

import { rankAcceptedAssetEncodings } from "./asset-content-encoding.js";
import { apiJsonCompression } from "./api-response-compression.js";
import {
  APP_SURFACE_HEADER_NAME,
  APP_SURFACE_WEB,
  parseRequestAppSurface,
  type AppSurface,
} from "@omnyo/config/app-surface";
import type { ServerBindHost } from "@omnyo/config/server";
import { registerServerMoveRoutes } from "./routes/server-move.js";
import {
  INTERNAL_SERVER_MOVE_PENDING_PATH,
  registerInternalServerMoveRoutes,
} from "./internal/server-move.js";
import {
  createServerMoveCoordinator,
  type ServerMoveCoordinator,
} from "./services/server-move/coordinator.js";
import { createDefaultServerMoveEnvironment } from "./services/server-move/environment.js";
import { readServerMoveHealth } from "./services/server-move/health.js";
import type { RestoredServerMoveRun } from "./services/server-move/reconcile.js";
import {
  serverMoveFreezeMiddleware,
  serverMoveWriteFreezeMiddleware,
} from "./services/server-move/freeze.js";
import { isServerMoveSnapshotFenced } from "./services/server-move/freeze-state.js";
import { serverMovingError } from "./services/server-move/freeze-state.js";
import {
  createManualServerImportCompletion,
  type PendingServerMove,
} from "./services/server-move/pending-boot.js";
import { buildThreadListEntry } from "./services/threads/thread-runtime-display.js";

type CloseWebSockets = () => Promise<void>;

type NodeWebSocketServer = ReturnType<typeof createNodeWebSocket>["wss"];

type WebSocketCloseError = Error | undefined;

interface ServerApp {
  app: Hono;
  closeWebSockets: CloseWebSockets;
  injectWebSocket: ReturnType<typeof createNodeWebSocket>["injectWebSocket"];
  localAuthToken: string;
  pluginService: PluginService;
  pluginCatalogService: PluginCatalogService;
  serverMove: ServerMoveCoordinator;
  maintenance: ServerMaintenance;
  tunnelProofToken: string;
  webUpdate: WebUpdateService;
}

interface CloseWebSocketServerArgs {
  forceCloseAfterMs: number;
  reason: string;
  server: NodeWebSocketServer;
}

function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({ code: "unauthorized", message: "Unauthorized" }),
    {
      status: 401,
      headers: { "content-type": "application/json" },
    },
  );
}

function normalizeInternalAuthPath(path: string): string {
  if (path === "/") {
    return path;
  }

  return path.replace(/\/+$/u, "");
}

export interface ServerMoveAppOptions {
  appSurface: AppSurface;
  bindHost: ServerBindHost | null;
  manualImportPending: boolean;
  pending: PendingServerMove | null;
  restoredRun: RestoredServerMoveRun | null;
  retireProcess(): void;
}

interface CreateAppOptions {
  teamBotExecution?: import("./services/threads/team-bot-coordinator.js").TeamBotExecution;
  botOwnerDialog?: BotOwnerDialog | null;
  appArtifactService?: OmnyoAppArtifactService;
  localAuthToken?: string;
  onActivity?: () => void;
  readProcessQos?: () => ProcessQosState | null;
  serverMove?: ServerMoveAppOptions;
  listenerHost?: ServerBindHost;
  slowApiRequestLogThresholdMs?: number;
  performanceDiagnosticsEnabled?: () => boolean;
  staticDir?: string;
  retainedStaticDirs?: string[];
  tunnelProofToken?: string;
}

interface StaticResponseHeadersArgs {
  contentEncoding?: string;
  contentLength?: number;
  contentType: string;
  etag?: string;
  urlPath: string;
}

const STATIC_INDEX_CACHE_CONTROL = "no-cache";

const STATIC_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

const STATIC_PUBLIC_FILE_CACHE_CONTROL = "public, max-age=86400";

const WEB_SOCKET_SHUTDOWN_CODE = 1001;

const WEB_SOCKET_SHUTDOWN_FORCE_CLOSE_MS = 1_000;

const WEB_SOCKET_SHUTDOWN_REASON = "server-shutdown";

const SLOW_API_REQUEST_LOG_THRESHOLD_MS = 300;

const THREAD_EVENT_WAIT_PATH_PATTERN =
  /^\/api\/v1\/threads\/[^/]+\/events\/wait$/u;

const ACCOUNT_POOL_HTTP_PATH_PATTERN =
  /^\/api\/v1\/plugins\/account-pool\/http(?:\/|$)/u;

const OMNYO_ACCOUNT_WAIT_STATUS_RPC_PATH_PATTERN =
  /^\/api\/v1\/plugins\/omnyo-account\/rpc\/omnyo-account\.v1\.waitForStatusChange$/u;

const PLUGIN_CLI_PATH_PATTERN = /^\/api\/v1\/plugins\/[^/]+\/cli$/u;

const PLUGIN_API_PATH_PATTERN =
  /^\/api\/v1\/plugins\/([^/]+)(?:\/(rpc|http|cli)(?:\/([^/?#]+))?)?(?:\/|$)/u;

const PLUGIN_APP_ASSET_PATH_PATTERN =
  /^\/api\/v1\/(?:plugins\/[^/]+\/assets|plugin-app-assets\/[a-f0-9]{16})\/app\.(?:js|css)$/u;

const PRECOMPRESSED_STATIC_FILES = [
  { encoding: "br", extension: ".br" },
  { encoding: "gzip", extension: ".gz" },
] as const;

interface ShouldLogSlowApiRequestArgs {
  durationMs: number;
  method?: string;
  path: string;
  thresholdMs: number;
}

export function shouldLogSlowApiRequest(
  args: ShouldLogSlowApiRequestArgs,
): boolean {
  if (args.durationMs < args.thresholdMs) {
    return false;
  }

  if (
    PLUGIN_CLI_PATH_PATTERN.test(args.path) &&
    (args.method === undefined || args.method === "POST")
  ) {
    return false;
  }

  return (
    !THREAD_EVENT_WAIT_PATH_PATTERN.test(args.path) &&
    !ACCOUNT_POOL_HTTP_PATH_PATTERN.test(args.path) &&
    !OMNYO_ACCOUNT_WAIT_STATUS_RPC_PATH_PATTERN.test(args.path)
  );
}

function decodePluginPathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function resolveSlowApiRequestPluginFields(path: string): {
  pluginId?: string;
  rpcMethod?: string;
} {
  const match = PLUGIN_API_PATH_PATTERN.exec(path);

  if (!match?.[1]) return {};

  const fields: { pluginId?: string; rpcMethod?: string } = {
    pluginId: decodePluginPathSegment(match[1]),
  };

  if (match[2] === "rpc" && match[3]) {
    fields.rpcMethod = decodePluginPathSegment(match[3]);
  }

  return fields;
}

export function shouldVerifyDaemonBearerForRequest(
  reqPath: string,
  bearerToken: string,
): boolean {
  if (PLUGIN_WIRE_HTTP_PATH.test(reqPath)) {
    return false;
  }

  const allowsDaemonBearer =
    reqPath.startsWith("/api/v1/") ||
    reqPath === "/ws" ||
    reqPath.startsWith("/ws/");

  return (
    allowsDaemonBearer &&
    (bearerToken.startsWith(DAEMON_HOST_KEY_PREFIX) ||
      bearerToken.startsWith("bbdh_"))
  );
}

export function resolveSlowApiRequestRoutePath(
  routes: ReadonlyArray<{ method: string; path: string }>,
  method: string,
): string {
  const reversed = [...routes].reverse();

  const exactMatch = reversed.find(
    (route) => route.method === method && !route.path.endsWith("/*"),
  );

  if (exactMatch !== undefined) {
    return exactMatch.path;
  }

  const pluginHttpMatch = reversed.find(
    (route) =>
      (route.method === method || route.method === "ALL") &&
      route.path.endsWith("/plugins/:id/http/*"),
  );

  if (pluginHttpMatch !== undefined) {
    return pluginHttpMatch.path;
  }

  return "unmatched";
}

function staticCacheControlForPath(urlPath: string): string {
  if (urlPath.startsWith("/assets/")) {
    return STATIC_ASSET_CACHE_CONTROL;
  }

  if (urlPath.endsWith(".html")) {
    return STATIC_INDEX_CACHE_CONTROL;
  }

  return STATIC_PUBLIC_FILE_CACHE_CONTROL;
}

const APP_SHELL_FRAME_ANCESTORS = "frame-ancestors 'self'";

function createStaticResponseHeaders(args: StaticResponseHeadersArgs): Headers {
  const headers = new Headers();
  headers.set("content-type", args.contentType);
  headers.set("cache-control", staticCacheControlForPath(args.urlPath));

  if (args.contentType.startsWith("text/html")) {
    headers.set("content-security-policy", APP_SHELL_FRAME_ANCESTORS);
    headers.set("x-frame-options", "SAMEORIGIN");
  }

  if (args.etag !== undefined) {
    headers.set("etag", args.etag);
  }

  if (args.contentEncoding !== undefined) {
    headers.set("content-encoding", args.contentEncoding);
    headers.set("vary", "Accept-Encoding");
  }

  if (args.contentLength !== undefined) {
    headers.set("content-length", String(args.contentLength));
  }

  return headers;
}

const shellEtagCache = new Map<
  string,
  { etag: string; mtimeMs: number; size: number }
>();

async function shellEtag(filePath: string): Promise<string | undefined> {
  try {
    const fileStat = await stat(filePath);
    const cached = shellEtagCache.get(filePath);

    if (
      cached !== undefined &&
      cached.size === fileStat.size &&
      cached.mtimeMs === fileStat.mtimeMs
    ) {
      return cached.etag;
    }

    const digest = createHash("sha256")
      .update(await readFile(filePath))
      .digest("hex");

    const etag = `W/"${digest.slice(0, 32)}"`;
    shellEtagCache.set(filePath, {
      etag,
      mtimeMs: fileStat.mtimeMs,
      size: fileStat.size,
    });

    return etag;
  } catch {
    return undefined;
  }
}

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".map": "application/json",
};

const STATIC_FILE_CACHE_MAX_ENTRIES = 64;

const RETIRED_ENROLLED_SHELL_WORKER_SCRIPT = [
  'self.addEventListener("install", () => {',
  "  self.skipWaiting();",
  "});",
  "",
  'self.addEventListener("activate", (event) => {',
  "  event.waitUntil(",
  "    (async () => {",
  "      try {",
  "        const names = await caches.keys();",
  "        await Promise.all(",
  "          names",
  '            .filter((name) => name.startsWith("omnyo-enrolled-shell-"))',
  "            .map((name) => caches.delete(name)),",
  "        );",
  "      } catch {}",
  "      const clients = await self.clients.matchAll({",
  '        type: "window",',
  "        includeUncontrolled: true,",
  "      });",
  "      try {",
  "        await self.registration.unregister();",
  "      } catch {}",
  "      await Promise.allSettled(",
  "        clients.map((client) =>",
  '          typeof client.navigate === "function"',
  "            ? client.navigate(client.url)",
  "            : Promise.resolve(),",
  "        ),",
  "      );",
  "    })(),",
  "  );",
  "});",
  "",
].join("\n");

const STATIC_FILE_CACHE_MAX_BYTES = 2 * 1024 * 1024;

const STATIC_FILE_CACHE_MAX_TOTAL_BYTES = 24 * 1024 * 1024;

const staticFileBodyCache = new Map<
  string,
  { body: Buffer; mtimeMs: number; size: number }
>();

let staticFileBodyCacheBytes = 0;

async function readCachedStaticFile(
  filePath: string,
  knownStat?: { mtimeMs: number; size: number },
): Promise<Buffer> {
  const fileStat = knownStat ?? (await stat(filePath));
  const cached = staticFileBodyCache.get(filePath);

  if (
    cached !== undefined &&
    cached.mtimeMs === fileStat.mtimeMs &&
    cached.size === fileStat.size
  ) {
    staticFileBodyCache.delete(filePath);
    staticFileBodyCache.set(filePath, cached);

    return cached.body;
  }

  const body = await readFile(filePath);

  if (body.length <= STATIC_FILE_CACHE_MAX_BYTES) {
    const previous = staticFileBodyCache.get(filePath);

    if (previous !== undefined) {
      staticFileBodyCacheBytes = Math.max(
        0,
        staticFileBodyCacheBytes - previous.body.byteLength,
      );
      staticFileBodyCache.delete(filePath);
    }

    staticFileBodyCache.set(filePath, {
      body,
      mtimeMs: fileStat.mtimeMs,
      size: fileStat.size,
    });
    staticFileBodyCacheBytes += body.byteLength;

    while (
      staticFileBodyCache.size > STATIC_FILE_CACHE_MAX_ENTRIES ||
      staticFileBodyCacheBytes > STATIC_FILE_CACHE_MAX_TOTAL_BYTES
    ) {
      const oldest = staticFileBodyCache.entries().next().value;

      if (oldest === undefined) break;
      staticFileBodyCacheBytes = Math.max(
        0,
        staticFileBodyCacheBytes - oldest[1].body.byteLength,
      );
      staticFileBodyCache.delete(oldest[0]);
    }
  }

  return body;
}

export function registerStaticAppRoutes(
  app: Hono,
  staticDir: string,
  retainedStaticDirs: string[] = [],
  webUpdate?: WebUpdateService,
  threadBootstrapAssetUrls?: () => readonly string[],
): void {
  const root = resolve(staticDir);

  const serveStaticAppFile = async (args: {
    acceptEncodingHeader: string | undefined;
    contentType: string;
    filePath: string;
    ifNoneMatchHeader: string | undefined;
    urlPath: string;
  }): Promise<Response> => {
    const etag =
      args.contentType === "text/html"
        ? await shellEtag(args.filePath)
        : undefined;

    if (
      etag !== undefined &&
      requestMatchesEntityTag(args.ifNoneMatchHeader, etag)
    ) {
      const headers = new Headers();
      headers.set("cache-control", staticCacheControlForPath(args.urlPath));
      headers.set("etag", etag);

      return new Response(null, { status: 304, headers });
    }

    const precompressedFile = await findPrecompressedStaticFile({
      acceptEncodingHeader: args.acceptEncodingHeader,
      contentType: args.contentType,
      filePath: args.filePath,
    });

    if (precompressedFile !== null) {
      const content = await readCachedStaticFile(precompressedFile.filePath, {
        mtimeMs: precompressedFile.mtimeMs,
        size: precompressedFile.contentLength,
      });

      return new Response(new Uint8Array(content), {
        headers: createStaticResponseHeaders({
          contentEncoding: precompressedFile.encoding,
          contentLength: precompressedFile.contentLength,
          contentType: args.contentType,
          etag,
          urlPath: args.urlPath,
        }),
      });
    }

    const content = await readCachedStaticFile(args.filePath);

    return new Response(new Uint8Array(content), {
      headers: createStaticResponseHeaders({
        contentType: args.contentType,
        etag,
        urlPath: args.urlPath,
      }),
    });
  };

  if (webUpdate)
    app.get("/_omnyo/web-generation.json", async (context) => {
      context.header("Cache-Control", "no-store");

      return context.json({
        sourceCommit: await webUpdate.activeSourceCommit(),
      });
    });

  if (webUpdate)
    app.post("/_omnyo/web-client/:id/release", async (context) => {
      await webUpdate.releaseClient(context.req.param("id"));

      return new Response(null, {
        status: 204,
        headers: { "cache-control": "no-store" },
      });
    });

  const compressHtmlBrotliAsync = promisify(brotliCompress);

  const compressHtmlGzipAsync = promisify(gzipCompress);

  const LEASED_HTML_ENCODINGS = [
    {
      encoding: "br",
      compress: (bytes: Buffer) =>
        compressHtmlBrotliAsync(bytes, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
          },
        }),
    },
    {
      encoding: "gzip",
      compress: (bytes: Buffer) => compressHtmlGzipAsync(bytes),
    },
  ] as const;

  const bindClient = async (
    response: Response,
    lease: string | null | undefined,
    acceptEncodingHeader: string | undefined,
  ): Promise<Response> => {
    if (!lease) return response;

    if (!(response.headers.get("content-type") ?? "").startsWith("text/html")) {
      await webUpdate?.releaseClient(lease);

      return response;
    }

    const content = await response.text();
    const script = `<script>addEventListener("pagehide",function(e){if(!e.persisted)navigator.sendBeacon("/_omnyo/web-client/${lease}/release","")})</script>`;
    const rawBytes = Buffer.from(content + script, "utf8");
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("etag");
    headers.set("cache-control", "private, no-store");
    headers.append("vary", "Accept-Encoding");

    const encoding = rankAcceptedAssetEncodings(
      acceptEncodingHeader,
      LEASED_HTML_ENCODINGS,
    )[0];

    if (encoding !== undefined) {
      const compressed = await encoding.compress(rawBytes);
      headers.set("content-encoding", encoding.encoding);
      headers.set("content-length", String(compressed.byteLength));

      return new Response(new Uint8Array(compressed), {
        status: response.status,
        headers,
      });
    }

    headers.set("content-length", String(rawBytes.byteLength));

    return new Response(new Uint8Array(rawBytes), {
      status: response.status,
      headers,
    });
  };

  app.get(
    "/enrolled-shell-worker.js",
    () =>
      new Response(RETIRED_ENROLLED_SHELL_WORKER_SCRIPT, {
        status: 200,
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
          "service-worker-allowed": "/",
          "x-content-type-options": "nosniff",
        },
      }),
  );

  app.get("*", async (context) => {
    const urlPath = context.req.path === "/" ? "/index.html" : context.req.path;

    const web = await webUpdate?.roots(
      !urlPath.startsWith("/assets/") &&
        (extname(urlPath) === ".html" || extname(urlPath) === ""),
    );

    const shellRoot = web?.shell ?? root;

    const roots = urlPath.startsWith("/assets/")
      ? [
          shellRoot,
          ...(web ? [web.assets] : []),
          root,
          ...retainedStaticDirs.map((directory) => resolve(directory)),
        ]
      : [shellRoot];

    for (const assetRoot of roots) {
      const filePath = join(assetRoot, urlPath);

      if (!filePath.startsWith(`${assetRoot}${sep}`)) return context.notFound();

      try {
        const fileStat = await stat(filePath);

        if (fileStat.isFile()) {
          const response = await serveStaticAppFile({
            acceptEncodingHeader: web?.clientLease
              ? undefined
              : context.req.header("accept-encoding"),
            contentType:
              STATIC_MIME_TYPES[extname(filePath)] ??
              "application/octet-stream",
            filePath,
            ifNoneMatchHeader: web?.clientLease
              ? undefined
              : context.req.header("if-none-match"),
            urlPath,
          });

          if (web?.sourceCommit && extname(filePath) === ".html")
            response.headers.set("x-omnyo-web-source", web.sourceCommit);

          return bindClient(
            response,
            web?.clientLease,
            context.req.header("accept-encoding"),
          );
        }
      } catch (cause) {
        if (
          !z.object({ code: z.enum(["ENOENT", "ENOTDIR"]) }).safeParse(cause)
            .success
        )
          throw cause;
      }
    }

    if (urlPath.startsWith("/assets/")) {
      return context.notFound();
    }

    const response = await serveStaticAppFile({
      acceptEncodingHeader: web?.clientLease
        ? undefined
        : context.req.header("accept-encoding"),
      contentType: "text/html",
      filePath: join(shellRoot, "index.html"),
      ifNoneMatchHeader: web?.clientLease
        ? undefined
        : context.req.header("if-none-match"),
      urlPath: "/index.html",
    });

    if (web?.sourceCommit)
      response.headers.set("x-omnyo-web-source", web.sourceCommit);

    if (/^\/(?:projects\/[^/]+\/)?threads\/[^/]+\/?$/u.test(context.req.path)) {
      for (const url of threadBootstrapAssetUrls?.() ?? []) {
        response.headers.append(
          "link",
          `<${url}>; rel=modulepreload; crossorigin=anonymous`,
        );
      }
    }

    return bindClient(
      response,
      web?.clientLease,
      context.req.header("accept-encoding"),
    );
  });
}

function canServePrecompressedStaticFile(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType === "application/javascript" ||
    contentType === "application/json" ||
    contentType === "application/manifest+json" ||
    contentType === "application/wasm" ||
    contentType === "application/xml" ||
    contentType === "image/svg+xml"
  );
}

async function findPrecompressedStaticFile(args: {
  acceptEncodingHeader: string | undefined;
  contentType: string;
  filePath: string;
}): Promise<{
  contentLength: number;
  encoding: string;
  filePath: string;
  mtimeMs: number;
} | null> {
  if (!canServePrecompressedStaticFile(args.contentType)) {
    return null;
  }

  for (const candidate of rankAcceptedAssetEncodings(
    args.acceptEncodingHeader,
    PRECOMPRESSED_STATIC_FILES,
  )) {
    const encodedFilePath = `${args.filePath}${candidate.extension}`;

    try {
      const encodedStat = await stat(encodedFilePath);

      if (encodedStat.isFile()) {
        return {
          contentLength: encodedStat.size,
          encoding: candidate.encoding,
          filePath: encodedFilePath,
          mtimeMs: encodedStat.mtimeMs,
        };
      }
    } catch {}
  }

  return null;
}

function closeWebSocketServer(args: CloseWebSocketServerArgs): Promise<void> {
  for (const client of args.server.clients) {
    client.close(WEB_SOCKET_SHUTDOWN_CODE, args.reason);
  }

  return new Promise<void>((resolvePromise, reject) => {
    const forceCloseTimeout = setTimeout(() => {
      for (const client of args.server.clients) {
        client.terminate();
      }
    }, args.forceCloseAfterMs);

    forceCloseTimeout.unref();

    args.server.close((error: WebSocketCloseError) => {
      clearTimeout(forceCloseTimeout);

      if (error) {
        reject(error);

        return;
      }

      resolvePromise();
    });
  });
}

export function createApp(
  deps: ServerAppDeps,
  options?: CreateAppOptions,
): ServerApp {
  const app = new Hono();

  const tunnelProofToken =
    options?.tunnelProofToken ?? randomBytes(32).toString("hex");

  const localAuthToken =
    options?.localAuthToken ?? `omnyolt_${randomBytes(32).toString("hex")}`;

  const localSessionCookieValue = deriveLocalSessionCookieValue(localAuthToken);
  const localCliAuthToken = deriveLocalCliAuthToken(localAuthToken);

  const botAccess = createBotAccess(
    deps,
    options?.botOwnerDialog === undefined
      ? createBotOwnerDialog()
      : options.botOwnerDialog,
    localSessionCookieValue,
  );

  const localAuthFailures = new Map<
    string,
    { count: number; resetAt: number }
  >();

  const LOCAL_AUTH_FAILURE_LIMIT = 10;

  const LOCAL_AUTH_FAILURE_WINDOW_MS = 60_000;

  const isLocalAuthRateLimited = (remoteAddress: string): boolean => {
    const now = Date.now();
    const record = localAuthFailures.get(remoteAddress);

    if (record === undefined) {
      return false;
    }

    if (now >= record.resetAt) {
      localAuthFailures.delete(remoteAddress);

      return false;
    }

    return record.count >= LOCAL_AUTH_FAILURE_LIMIT;
  };

  const recordLocalAuthFailure = (remoteAddress: string): void => {
    const now = Date.now();

    if (localAuthFailures.size >= 1024) {
      for (const [key, entry] of localAuthFailures) {
        if (now >= entry.resetAt) {
          localAuthFailures.delete(key);
        }
      }
    }

    const existing = localAuthFailures.get(remoteAddress);

    if (existing === undefined || now >= existing.resetAt) {
      localAuthFailures.set(remoteAddress, {
        count: 1,
        resetAt: now + LOCAL_AUTH_FAILURE_WINDOW_MS,
      });

      return;
    }

    existing.count += 1;
  };

  const buildLocalSessionCookieHeader = (
    context: Parameters<typeof requestHostProblem>[0],
    value: string,
    maxAgeSeconds: number,
    name = LOCAL_AUTH_COOKIE_NAME,
  ): string => {
    const forwardedProto = context.req
      .header("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();

    const isHttps =
      new URL(context.req.url).protocol === "https:" ||
      forwardedProto === "https";

    return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${isHttps ? "; Secure" : ""}`;
  };

  registerThreadWorkRevisions(deps.db, deps.hub);

  deps.hub.setPrivateThreadResolver((id) => isPrivateBotThread(deps.db, id));
  deps.hub.setResourceAccessResolver(
    (principal, kind, id) =>
      resourceAccessAllowed(deps.db, { principal, kind, id, action: "view" }),
    (id) => getThread(deps.db, id)?.ownerUserId,
  );

  deps.hub.setThreadListEntryResolver((threadId) =>
    buildThreadListEntry(deps, threadId),
  );

  const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({
    app,
  });

  const memberUpgrades = new WeakMap<
    IncomingMessage,
    { userId: string; generation: number | undefined }
  >();

  const bindMemberUpgrade = (context: Context, userId: string) => {
    if (context.req.header("upgrade")?.toLowerCase() !== "websocket") return;
    const request: unknown = context.env?.incoming;

    if (request instanceof IncomingMessage) {
      memberUpgrades.set(request, {
        userId,
        generation: getMembershipGeneration(deps.db, userId),
      });
    }
  };

  wss.on("connection", (socket, request) => {
    const member = memberUpgrades.get(request);

    if (member) trackTeamMemberSocket(deps.db, member, socket);
  });

  const requireDaemonHostAccess = (context: Context, hostId: string) => {
    const owner = getHost(deps.db, hostId)?.ownerUserId;

    if (
      getGateAuthKind(context) !== null &&
      owner !== getRequestPrincipal(context).userId
    ) {
      throw new ApiError(
        403,
        "host_ownership_mismatch",
        "Daemon host belongs to a different user",
      );
    }

    if (owner && owner !== LOCAL_OWNER_USER_ID) {
      if (getTeamMemberRemoval(deps.db, owner)) {
        throw new ApiError(
          403,
          "membership_revoked",
          "This team membership has been removed.",
        );
      }

      bindMemberUpgrade(context, owner);
    }
  };

  const slowApiRequestLogThresholdMs =
    options?.slowApiRequestLogThresholdMs ?? SLOW_API_REQUEST_LOG_THRESHOLD_MS;

  const omnyoAppArtifactService =
    options?.appArtifactService ??
    createOmnyoAppArtifactService({
      dataDir: deps.config.dataDir,
      serverEntryUrl: import.meta.url,
    });

  const hostArtifactSignatures = createHostArtifactSignatureReader({
    dataDir: deps.config.dataDir,
    logger: deps.logger,
    serverEntryUrl: import.meta.url,
  });

  const serverMoveOptions: ServerMoveAppOptions = options?.serverMove ?? {
    appSurface: APP_SURFACE_WEB,
    bindHost: null,
    manualImportPending: false,
    pending: null,
    restoredRun: null,
    retireProcess: () => {
      deps.logger.warn(
        {},
        "Server move finished, but this server has no process retire hook",
      );
    },
  };

  const pendingServerMove = serverMoveOptions.pending;

  app.post("/api/v1/threads/:id/shelve", async (context, next) => {
    const startedAt = performance.now();
    await next();

    if (context.res.ok) {
      const durationMs = roundDurationMs(performance.now() - startedAt);
      context.res.headers.append(
        "server-timing",
        `omnyo_shelve;dur=${durationMs};desc="${randomUUID()}"`,
      );
    }
  });

  app.on(
    ["GET", "HEAD", "PUT", "DELETE"],
    "/internal/managed-files/:id",
    (context) =>
      managedStreamResponse(deps, context.req.raw, context.req.param("id")),
  );
  app.use("*", async (context, next) => {
    captureTrustedRemoteAddress(context);
    const signal = context.req.raw.signal;

    if (
      context.req.path !== "/health" &&
      context.req.path !== "/internal/machine-health"
    ) {
      options?.onActivity?.();
    }

    await next();

    if (signal.aborted) await context.res.body?.cancel(signal.reason);
  });
  app.use("*", async (context, next) => {
    let callerHostScope: CallerHostScope | undefined;

    if (
      context.req.header("x-omnyo-run-id") !== undefined ||
      context.req.header("x-omnyo-run-principal-id") !== undefined
    ) {
      if (
        hasAnyGateHeader(context) &&
        !verifyTunnelProof(getTunnelProofHeader(context), tunnelProofToken)
      )
        throw new ApiError(403, "forbidden", "Missing or invalid tunnel proof");
      setRequestPrincipal(
        context,
        await authenticateSharedRunRequest(context, deps),
      );
      setRequestAuthSource(context, "daemon-run");
      setAuthenticatedCallerSurface(context, "cli");
      markStrippedCallerHeaders(context, {
        stripThread: false,
        stripAutomation: true,
      });

      return next();
    }

    if (hasAnyGateHeader(context)) {
      if (!verifyTunnelProof(getTunnelProofHeader(context), tunnelProofToken)) {
        throw new ApiError(403, "forbidden", "Missing or invalid tunnel proof");
      }

      const gateAuth = getGateAuthKind(context);

      if (gateAuth === null)
        throw new ApiError(403, "forbidden", "Invalid gate identity");

      if (gateAuth !== "anonymous") {
        const principal = gatePrincipal(context);
        setRequestPrincipal(context, principal);

        if (isWorkspaceOwner(principal) && principal.relayUserId) {
          if (context.req.path === "/api/v1/system/bot-access") {
            const linked = getTeamMember(
              deps.db,
              LOCAL_OWNER_USER_ID,
            )?.relayUserId;

            if (linked && linked !== principal.relayUserId)
              throw new ApiError(
                403,
                "bot_owner_changed",
                "Sign in with the account that owns this server.",
              );
          }

          ensureLocalOwnerTeamMember(deps.db, {
            relayUserId: principal.relayUserId,
          });
        }
      }

      setAuthenticatedCallerSurface(
        context,
        gateAuth === "session" &&
          context.req.header("x-omnyo-gate-caller-surface") === "app"
          ? "app"
          : "cli",
      );
      setRequestAuthSource(
        context,
        gateAuth === "machine"
          ? "gate-machine"
          : gateAuth === "session"
            ? "gate-session"
            : "gate-anonymous",
      );

      if (gateAuth === "machine") {
        markStrippedCallerHeaders(context, {
          stripThread: false,
          stripAutomation: true,
        });
        const gateMachineId = getGateMachineId(context);
        const { userId } = getRequestPrincipal(context);
        const threadId = context.req.header(INBOX_CALLER_THREAD_HEADER)?.trim();

        if (threadId) {
          const thread = getThread(deps.db, threadId);

          const environment = thread?.environmentId
            ? getEnvironment(deps.db, thread.environmentId)
            : undefined;

          const host = environment?.hostId
            ? getHost(deps.db, environment.hostId)
            : undefined;

          if (
            thread == null ||
            thread.ownerUserId !== userId ||
            gateMachineId === null ||
            host == null ||
            host.ownerUserId !== userId ||
            host.connectMachineId !== gateMachineId
          ) {
            throw new ApiError(
              403,
              "invalid_thread_caller",
              "Thread caller identity does not match authenticated machine and user",
            );
          }

          const allowedHostIds =
            host.destroyedAt === null ? new Set([host.id]) : new Set<string>();

          if (
            !isCrossHostCallerOptedIn(
              allowedHostIds,
              deps.config.crossHostAllowedCallerHosts,
            )
          ) {
            callerHostScope = { source: "machine", allowedHostIds };
          }
        } else if (gateMachineId !== null) {
          const machineHosts = deps.db
            .select({ id: hosts.id, destroyedAt: hosts.destroyedAt })
            .from(hosts)
            .where(
              and(
                eq(hosts.ownerUserId, userId),
                eq(hosts.connectMachineId, gateMachineId),
              ),
            )
            .all();

          if (machineHosts.length > 0) {
            const activeHostIds = new Set(
              machineHosts
                .filter((row) => row.destroyedAt === null)
                .map((row) => row.id),
            );

            if (
              !isCrossHostCallerOptedIn(
                activeHostIds,
                deps.config.crossHostAllowedCallerHosts,
              )
            ) {
              callerHostScope = {
                source: "machine",
                allowedHostIds: activeHostIds,
              };
            }
          }
        }
      } else {
        markStrippedCallerHeaders(context, {
          stripThread: true,
          stripAutomation: true,
        });
      }
    } else if (
      verifyLocalAuthToken(
        context.req.header(LOCAL_AUTH_TOKEN_HEADER),
        localAuthToken,
      ) ||
      verifyLocalSessionCookie(
        context.req.header("cookie"),
        localSessionCookieValue,
        deps.config.serverPort,
      ) ||
      verifyLocalAuthToken(
        context.req.header(LOCAL_AUTH_TOKEN_HEADER),
        localCliAuthToken,
      )
    ) {
      setRequestPrincipal(context, {
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
      });
      setRequestAuthSource(context, "local-owner");
      setAuthenticatedCallerSurface(
        context,
        !context.req.header(LOCAL_AUTH_TOKEN_HEADER) &&
          verifyLocalSessionCookie(
            context.req.header("cookie"),
            localSessionCookieValue,
            deps.config.serverPort,
          )
          ? "app"
          : "cli",
      );

      const localCallerThreadId = context.req
        .header(INBOX_CALLER_THREAD_HEADER)
        ?.trim();

      if (localCallerThreadId) {
        const callerThread = getThread(deps.db, localCallerThreadId);

        const callerEnvironment = callerThread?.environmentId
          ? getEnvironment(deps.db, callerThread.environmentId)
          : undefined;

        const allowedHostIds =
          callerEnvironment?.hostId !== undefined
            ? new Set([callerEnvironment.hostId])
            : new Set<string>();

        if (
          !isCrossHostCallerOptedIn(
            allowedHostIds,
            deps.config.crossHostAllowedCallerHosts,
          )
        ) {
          callerHostScope = { source: "thread", allowedHostIds };
        }
      }
    } else {
      const authorization = context.req.header("authorization");
      const reqPath = context.req.path;

      if (authorization?.startsWith("Bearer ")) {
        const bearerToken = authorization.slice("Bearer ".length).trim();

        if (shouldVerifyDaemonBearerForRequest(reqPath, bearerToken)) {
          const verified =
            await deps.machineAuth.verifyDaemonHostKey(bearerToken);

          if (verified !== null) {
            const host = getHost(deps.db, verified.metadata.hostId);

            if (host == null) {
              throw new ApiError(403, "forbidden", "Unknown host credential");
            }

            const principal: RequestPrincipal =
              host.ownerUserId === LOCAL_OWNER_USER_ID
                ? { userId: LOCAL_OWNER_USER_ID, role: "owner" }
                : {
                    userId: host.ownerUserId,
                    role: "member",
                    relayUserId: host.ownerUserId,
                  };

            setRequestPrincipal(context, principal);
            setRequestAuthSource(context, "daemon-machine");
            setAuthenticatedCallerSurface(context, "cli");
            markStrippedCallerHeaders(context, {
              stripThread: false,
              stripAutomation: true,
            });

            const threadId = context.req
              .header(INBOX_CALLER_THREAD_HEADER)
              ?.trim();

            if (threadId) {
              const thread = getThread(deps.db, threadId);

              const environment = thread?.environmentId
                ? getEnvironment(deps.db, thread.environmentId)
                : undefined;

              const threadHost = environment?.hostId
                ? getHost(deps.db, environment.hostId)
                : undefined;

              if (
                thread == null ||
                thread.ownerUserId !== principal.userId ||
                threadHost == null ||
                threadHost.ownerUserId !== principal.userId ||
                threadHost.id !== host.id
              ) {
                throw new ApiError(
                  403,
                  "invalid_thread_caller",
                  "Thread caller identity does not match authenticated machine and user",
                );
              }
            }

            const allowedHostIds =
              host.destroyedAt === null
                ? new Set([host.id])
                : new Set<string>();

            if (
              !isCrossHostCallerOptedIn(
                allowedHostIds,
                deps.config.crossHostAllowedCallerHosts,
              )
            ) {
              callerHostScope = { source: "machine", allowedHostIds };
            }
          }
        }
      }
    }

    const principal = getOptionalRequestPrincipal(context);

    if (principal && !isWorkspaceOwner(principal)) {
      await assertTeamMembershipAccess(deps, pluginService, principal);
      bindMemberUpgrade(context, principal.userId);
    }

    const pluginCallerToken = context.req.header(PLUGIN_RPC_CALLER_HEADER);

    if (pluginCallerToken !== undefined) {
      const caller = pluginService.resolveRpcCaller(pluginCallerToken);

      if (!caller.ok)
        throw new ApiError(
          403,
          "invalid_plugin_caller",
          "Invalid plugin caller credential",
        );
      setAuthenticatedCallerSurface(context, "plugin");

      if (caller.launchingThreadId)
        setPluginLauncher(context, caller.launchingThreadId);

      if (callerHostScope?.source === "thread") {
        callerHostScope = undefined;
      }
    }

    setCallerHostScope(context, callerHostScope);

    return callerHostScope !== undefined
      ? runWithCallerHostScope(callerHostScope, () => next())
      : next();
  });
  app.use("*", guardAnonymousGateRequests);
  app.use("*", async (context, next) => {
    const problem = requestHostProblem(context, deps);

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_host", problem.error);
    }

    return next();
  });
  app.use("*", async (context, next) => {
    const rawSurface = context.req.header(APP_SURFACE_HEADER_NAME)?.trim();
    const parsedSurface = parseRequestAppSurface(rawSurface);

    const surface: "desktop" | "web" | "mobile" | "cli" | "unknown" =
      parsedSurface === "desktop" ||
      parsedSurface === "web" ||
      parsedSurface === "mobile"
        ? parsedSurface
        : parsedSurface === "api" || rawSurface === "cli"
          ? "cli"
          : "unknown";

    return runWithUsageRequest(
      {
        proof: context.req.header("x-omnyo-analytics-consent"),
        surface,
        activity:
          context.req.method === "POST" &&
          (context.req.path === "/api/v1/threads" ||
            context.req.path === "/api/v1/submissions" ||
            /^\/api\/v1\/threads\/[^/]+\/(send|queued-messages)$/.test(
              context.req.path,
            ) ||
            /^\/api\/v1\/threads\/[^/]+\/queued-messages\/[^/]+\/send$/.test(
              context.req.path,
            )),
        interactive:
          usageRequestEligible(context.req.path, context.req.method) &&
          context.req.header("x-omnyo-user-activity") === "1" &&
          !getVerifiedCallerThreadId(context) &&
          (isAutomationCallerHeaderStripped(context) ||
            (!context.req.header("x-omnyo-automation-id") &&
              !context.req.header("x-omnyo-automation-run-id"))) &&
          !context.req.header("x-omnyo-caller-plugin") &&
          !isMachineCredentialRequest(context),
      },
      async () => {
        const method = context.req.method;
        const path = context.req.path;

        const operation: z.infer<typeof productOperationSchema> | null =
          method !== "POST"
            ? null
            : path === "/api/v1/threads"
              ? "new_chat"
              : /^\/api\/v1\/threads\/[^/]+\/(send|queued-messages)$/.test(
                    path,
                  ) ||
                  /^\/api\/v1\/threads\/[^/]+\/queued-messages\/[^/]+\/send$/.test(
                    path,
                  )
                ? "message"
                : path === "/api/v1/threads/fork"
                  ? "thread_fork"
                  : path === "/api/v1/threads/import"
                    ? "native_import"
                    : path === "/api/v1/terminals"
                      ? "terminal_create"
                      : path === "/api/v1/projects"
                        ? "project_create"
                        : path === "/api/v1/system/voice-transcription"
                          ? "voice_transcribe"
                          : path === "/api/v1/plugins/install"
                            ? "plugin_install"
                            : /^\/api\/v1\/hosts\/[^/]+\/provider-clis\/install$/.test(
                                  path,
                                )
                              ? "provider_cli_install"
                              : null;

        const startedAt = performance.now();

        try {
          await next();
        } finally {
          if (operation) {
            const elapsed = performance.now() - startedAt;
            deps.telemetry.capture({
              name: "operation_finished",
              properties: {
                operation,
                outcome: context.res.status < 400 ? "accepted" : "failed",
                latency:
                  elapsed < 1000
                    ? "under_1s"
                    : elapsed < 5000
                      ? "1_to_5s"
                      : elapsed < 30000
                        ? "5_to_30s"
                        : "over_30s",
              },
            });
          }

          if (context.res.status < 400) {
            let feature: z.infer<typeof productFeatureSchema> | null = null;

            if (method === "POST") {
              if (path === "/api/v1/threads/fork") feature = "thread_fork";
              else if (path === "/api/v1/threads/import")
                feature = "native_import";
              else if (/^\/api\/v1\/threads\/[^/]+\/stop$/.test(path))
                feature = "thread_stop";
              else if (/^\/api\/v1\/threads\/[^/]+\/compact$/.test(path))
                feature = "thread_compact";
              else if (/^\/api\/v1\/threads\/[^/]+\/context\/clear$/.test(path))
                feature = "thread_clear_context";
              else if (/^\/api\/v1\/threads\/[^/]+\/retry$/.test(path))
                feature = "thread_retry";
              else if (/^\/api\/v1\/threads\/[^/]+\/edit-message$/.test(path))
                feature = "thread_edit_message";
              else if (/^\/api\/v1\/threads\/[^/]+\/pin$/.test(path))
                feature = "thread_pin";
              else if (/^\/api\/v1\/threads\/[^/]+\/shelve$/.test(path))
                feature = "thread_shelve";
              else if (
                /^\/api\/v1\/threads\/[^/]+\/(archive-all|archive-ready)$/.test(
                  path,
                )
              )
                feature = "thread_archive";
              else if (
                /^\/api\/v1\/threads\/[^/]+\/interactions\/[^/]+\/(resolve|respond)$/.test(
                  path,
                )
              )
                feature = "interaction_respond";
              else if (path === "/api/v1/terminals") feature = "terminal";
              else if (path === "/api/v1/projects") feature = "project_create";
              else if (/^\/api\/v1\/projects\/[^/]+\/attachments$/.test(path))
                feature = "file_attachment";
              else if (
                /^\/api\/v1\/environments\/[^/]+\/diff\/patch$/.test(path)
              )
                feature = "diff_patch";
              else if (
                path === "/api/v1/hosts" ||
                path === "/api/v1/hosts/join-codes"
              )
                feature = "machine_add";
              else if (path === "/api/v1/system/voice-transcription")
                feature = "voice_input";
              else if (path === "/api/v1/team/invites") feature = "team_invite";
            } else if (method === "PUT") {
              if (path === "/api/v1/settings/keyboard") {
                feature = "keybinding_customize";
                deps.telemetry.capture({
                  name: "preference_changed",
                  properties: { kind: "keybinding", value: "updated" },
                });
              } else if (path === "/api/v1/settings/general") {
                feature = "settings_update";
                deps.telemetry.capture({
                  name: "preference_changed",
                  properties: { kind: "general_setting", value: "updated" },
                });
              }
            }

            if (feature !== null) {
              deps.telemetry.capture({
                name: "feature_used",
                properties: { feature },
              });
            }
          }
        }
      },
    );
  });
  app.use("*", async (context, next) => {
    const path = context.req.path;

    if (!path.startsWith("/api/v1/") && !path.startsWith("/internal/")) {
      return next();
    }

    return runEventLoopWork(`${context.req.method} ${path}`, next);
  });

  const appCors = cors({
    origin: (origin, context) => {
      if (context.req.path === "/health") {
        return "*";
      }

      const allowedCorsOrigins = allowedAppOrigins(deps);
      const requestOrigin = new URL(context.req.url).origin;

      if (origin === requestOrigin || allowedCorsOrigins.has(origin)) {
        return origin;
      }

      return null;
    },
  });

  const assetCors = cors({ origin: "*", allowMethods: ["GET", "HEAD"] });

  app.use("*", (context, next) => {
    if (context.req.path.startsWith("/preview-content/")) return next();

    return (context.req.path.startsWith("/assets/") ? assetCors : appCors)(
      context,
      next,
    );
  });
  const compressResponse = compress();
  const compressApiJson = apiJsonCompression();
  app.use("*", (context, next) => {
    if (PLUGIN_APP_ASSET_PATH_PATTERN.test(context.req.path)) {
      return next();
    }

    return compressResponse(context, async () => {
      await compressApiJson(context, next);
    });
  });
  app.onError(createServerErrorHandler(deps.logger));
  app.get("/health", async (context) => {
    const probe = context.req.header(MACHINE_ROUTE_PROBE);

    if (probe && getGateAuthKind(context) === null) {
      const receipt = takeMachineRouteReceipt(
        deps,
        probe,
        context.req.header("host"),
      );

      if (receipt) {
        context.header("cache-control", "no-store");
        context.header(MACHINE_ROUTE_RECEIPT, receipt);
      }
    }

    const serverMove = await readServerMoveHealth({
      dataDir: deps.config.dataDir,
      pending: pendingServerMove,
    });

    const processQos = options?.readProcessQos?.() ?? null;

    return context.json({
      ok: true,
      ...(deps.config.launchId === undefined
        ? {}
        : { launchId: deps.config.launchId }),
      ...(serverMove === null ? {} : { serverMove }),
      ...(processQos === null ? {} : { processQos }),
    });
  });

  registerBrowserApproval(app, {
    port: () => deps.config.serverPort,
    localOnly:
      (options?.listenerHost ?? serverMoveOptions.bindHost) === "127.0.0.1",
    token: localAuthToken,
    session: localSessionCookieValue,
    cookie: (c, name, value, age) =>
      buildLocalSessionCookieHeader(c, value, age, name),
  });

  app.get("/_omnyo/auth/local", (context) => {
    if (getGateAuthKind(context) !== null) {
      throw new ApiError(
        403,
        "forbidden",
        "Local access token exchange is unavailable via Omnyo Connect",
      );
    }

    context.header("cache-control", "no-store");
    context.header("referrer-policy", "no-referrer");

    const remoteAddress = getTrustedRemoteAddress(context) ?? "unknown";

    if (isLocalAuthRateLimited(remoteAddress)) {
      return context.json(
        {
          code: "rate_limited",
          message: "Too many invalid local access attempts; try again shortly",
        },
        429,
      );
    }

    const presented = context.req.query("token");

    if (!verifyLocalAuthToken(presented, localAuthToken)) {
      recordLocalAuthFailure(remoteAddress);

      return context.json(
        {
          code: "invalid_local_auth_token",
          message: "Invalid local access token",
        },
        401,
      );
    }

    localAuthFailures.delete(remoteAddress);
    context.header(
      "set-cookie",
      buildLocalSessionCookieHeader(
        context,
        localSessionCookieValue,
        31_536_000,
      ),
    );
    const name = browserCookieName(deps.config.serverPort);

    for (const key of [name, name + "_out"]) {
      if (readCookieValue(context.req.header("cookie"), key) !== null)
        context.header(
          "set-cookie",
          buildLocalSessionCookieHeader(context, "", 0, key),
          { append: true },
        );
    }

    return context.redirect("/", 302);
  });

  app.post("/_omnyo/auth/local", async (context) => {
    if (getGateAuthKind(context) !== null) {
      throw new ApiError(
        403,
        "forbidden",
        "Local access token exchange is unavailable via Omnyo Connect",
      );
    }

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    context.header("cache-control", "no-store");
    const remoteAddress = getTrustedRemoteAddress(context) ?? "unknown";

    if (isLocalAuthRateLimited(remoteAddress)) {
      return context.json(
        {
          code: "rate_limited",
          message: "Too many invalid local access attempts; try again shortly",
        },
        429,
      );
    }

    const body = z
      .object({ token: z.string().min(1) })
      .strict()
      .safeParse(await context.req.json().catch(() => null));

    if (!body.success) {
      throw new ApiError(400, "invalid_request", "Expected a non-empty token");
    }

    if (!verifyLocalAuthToken(body.data.token, localAuthToken)) {
      recordLocalAuthFailure(remoteAddress);

      return context.json(
        {
          code: "invalid_local_auth_token",
          message: "Invalid local access token",
        },
        401,
      );
    }

    localAuthFailures.delete(remoteAddress);
    context.header(
      "set-cookie",
      buildLocalSessionCookieHeader(
        context,
        localSessionCookieValue,
        31_536_000,
      ),
    );
    const name = browserCookieName(deps.config.serverPort);

    for (const key of [name, name + "_out"]) {
      if (readCookieValue(context.req.header("cookie"), key) !== null)
        context.header(
          "set-cookie",
          buildLocalSessionCookieHeader(context, "", 0, key),
          { append: true },
        );
    }

    return context.json({ ok: true });
  });

  app.post("/_omnyo/auth/logout", (context) => {
    if (getGateAuthKind(context) !== null) {
      throw new ApiError(
        403,
        "forbidden",
        "Local logout is unavailable via Omnyo Connect",
      );
    }

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem !== null) {
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    }

    context.header("cache-control", "no-store");
    const current = context.req.header("cookie");
    const portCookie = browserCookieName(deps.config.serverPort);

    const clear = (name: string) =>
      context.header(
        "set-cookie",
        buildLocalSessionCookieHeader(context, "", 0, name),
        { append: true },
      );

    if (!current || verifyLocalSessionCookie(current, localSessionCookieValue))
      clear(LOCAL_AUTH_COOKIE_NAME);

    if (readCookieValue(current, portCookie) !== null) clear(portCookie);

    if (
      verifyLocalSessionCookie(
        current,
        localSessionCookieValue,
        deps.config.serverPort,
      )
    )
      context.header(
        "set-cookie",
        buildLocalSessionCookieHeader(
          context,
          "1",
          31536000,
          portCookie + "_out",
        ),
        { append: true },
      );
    botAccess.logout(context);

    return context.json({ ok: true });
  });
  app.get("/install.sh", async (context) => {
    const enrollment = readEnrollmentHeaderV1(context.req.raw.headers);

    if (enrollment.kind === "invalid") {
      return new Response(
        "echo 'This enrollment command has already been used, replaced, or expired. Generate a new command in Omnyo.' >&2\nexit 1\n",
        {
          status: 403,
          headers: {
            "cache-control": "no-store",
            "content-type": "text/x-shellscript; charset=utf-8",
          },
        },
      );
    }

    const script = await readFile(INSTALL_MACHINE_SCRIPT_PATH, "utf8");

    const credential =
      enrollment.kind === "credential" ? enrollment.credential : undefined;

    let bootstrap =
      credential === undefined
        ? null
        : await getMachineEnrollmentService(deps).pendingBootstrapForCredential(
            credential,
          );

    if (credential !== undefined && bootstrap === null) {
      try {
        bootstrap = await reconnectBootstrapForCredential(deps, credential);
      } catch (error) {
        deps.logger.warn({ error }, "Could not refresh machine access");

        return new Response(
          "echo 'Could not refresh machine access. Run the command again, or generate a new one in Omnyo.' >&2\nexit 1\n",
          {
            status: 503,
            headers: {
              "cache-control": "no-store",
              "content-type": "text/x-shellscript; charset=utf-8",
            },
          },
        );
      }
    }

    if (credential !== undefined && bootstrap === null) {
      return new Response(
        "echo 'This enrollment command has already been used, replaced, or expired. Generate a new command in Omnyo.' >&2\nexit 1\n",
        {
          status: 403,
          headers: {
            "cache-control": "no-store",
            "content-type": "text/x-shellscript; charset=utf-8",
          },
        },
      );
    }

    return new Response(
      bootstrap === null ? script : enrolledInstallerScript(script, bootstrap),
      {
        headers: {
          "cache-control": "no-store",
          "content-type": "text/x-shellscript; charset=utf-8",
        },
      },
    );
  });
  app.get("/install.ps1", async (context) => {
    const headers = {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
    };

    const enrollment = readEnrollmentHeaderV1(context.req.raw.headers);

    if (enrollment.kind === "invalid") {
      return new Response(
        windowsInstallerFailureScript(
          "This enrollment command has already been used, replaced, or expired. Generate a new command in Omnyo.",
        ),
        { headers },
      );
    }

    const credential =
      enrollment.kind === "credential" ? enrollment.credential : undefined;

    if (credential === undefined) {
      return new Response(
        windowsInstallerFailureScript(
          "This installer needs an enrollment command. Generate one in Omnyo under Settings, Machines.",
        ),
        { headers },
      );
    }

    let bootstrap =
      await getMachineEnrollmentService(deps).pendingBootstrapForCredential(
        credential,
      );

    if (bootstrap === null) {
      try {
        bootstrap = await reconnectBootstrapForCredential(deps, credential);
      } catch (error) {
        deps.logger.warn({ error }, "Could not refresh machine access");

        return new Response(
          windowsInstallerFailureScript(
            "Could not refresh machine access. Run the command again, or generate a new one in Omnyo.",
          ),
          { headers },
        );
      }
    }

    if (bootstrap === null) {
      return new Response(
        windowsInstallerFailureScript(
          "This enrollment command has already been used, replaced, or expired. Generate a new command in Omnyo.",
        ),
        { headers },
      );
    }

    return new Response(
      enrolledWindowsInstallerScript(
        await readFile(INSTALL_MACHINE_WINDOWS_SCRIPT_PATH, "utf8"),
        bootstrap,
        context.req.query("startup"),
      ),
      { headers },
    );
  });
  registerShortEnrollmentRoutes(app, deps, {
    shell: () => readFile(INSTALL_MACHINE_SCRIPT_PATH, "utf8"),
    windows: () => readFile(INSTALL_MACHINE_WINDOWS_SCRIPT_PATH, "utf8"),
  });
  registerPrivateUpdateFeedRoutes(app, deps.config.dataDir, deps.logger);
  app.get("/install/version", async (context) => {
    const [version, artifact] = await Promise.all([
      omnyoAppArtifactService.getVersion(),
      omnyoAppArtifactService.getArtifact(),
    ]);

    const signature = await hostArtifactSignatures.read({
      version,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      digest: artifact.digest,
    });

    return context.json({
      version,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      artifactDigest: artifact.digest,
      artifactSignature: signature?.signature ?? null,
      artifactSignatureKeyId: signature?.keyId ?? null,
    });
  });
  app.get("/install/omnyo-app.tgz", async (context) => {
    try {
      const [version, artifact] = await Promise.all([
        omnyoAppArtifactService.getVersion(),
        omnyoAppArtifactService.getArtifact(),
      ]);

      const signature = await hostArtifactSignatures.read({
        version,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        digest: artifact.digest,
      });

      const etag = `"sha256-${artifact.digest}"`;

      const headers = {
        "cache-control": "public, max-age=300",
        "content-type": "application/gzip",
        etag,
        "x-omnyo-artifact-protocol-version": String(
          HOST_DAEMON_PROTOCOL_VERSION,
        ),
        "x-omnyo-artifact-sha256": artifact.digest,
        ...(signature === null
          ? {}
          : {
              "x-omnyo-artifact-signature": signature.signature,
              "x-omnyo-artifact-signature-key-id": signature.keyId,
            }),
      };

      if (context.req.header("if-none-match") === etag) {
        return new Response(null, { headers, status: 304 });
      }

      const tarball = await readFile(artifact.path);

      return new Response(tarball, {
        headers: { ...headers, "content-length": String(artifact.size) },
      });
    } catch (error) {
      const diagnosticId = randomUUID();

      const code =
        error instanceof Error && "code" in error ? error.code : undefined;

      const reason =
        code === "ENOENT"
          ? "A required server package file or packaging tool is missing."
          : code === "EACCES" || code === "EPERM"
            ? "The server lacks permission to prepare or read the host package."
            : code === "ENOSPC"
              ? "The server ran out of disk space while preparing the host package."
              : "The server could not build or read its host package.";

      deps.logger.error(
        { err: error, diagnosticId },
        "Host package download failed",
      );

      return context.json(
        {
          code: "host_package_unavailable",
          message: `${reason} Check the server logs for diagnostic ID ${diagnosticId}, then retry installation.`,
          diagnosticId,
        },
        500,
        { "cache-control": "no-store" },
      );
    }
  });
  app.get("/install/*", (context) =>
    context.json(
      {
        code: "install_route_not_served",
        message:
          "This Omnyo server does not serve this install path. Machines download /install/omnyo-app.tgz.",
      },
      410,
      { "cache-control": "no-store" },
    ),
  );
  app.use("/api/v1/*", async (context, next) => {
    const startedAt = performance.now();
    await next();
    const durationMs = performance.now() - startedAt;
    const path = context.req.path;

    const diagnosticsEnabled =
      options?.performanceDiagnosticsEnabled?.() ?? false;

    if (
      shouldLogSlowApiRequest({
        durationMs,
        method: context.req.method,
        path,
        thresholdMs: diagnosticsEnabled ? 100 : slowApiRequestLogThresholdMs,
      })
    ) {
      const log =
        diagnosticsEnabled || durationMs > SLOW_API_REQUEST_LOG_THRESHOLD_MS
          ? deps.logger.info.bind(deps.logger)
          : deps.logger.debug.bind(deps.logger);

      log(
        {
          durationMs: roundDurationMs(durationMs),
          method: context.req.method,
          path: resolveSlowApiRequestRoutePath(
            matchedRoutes(context),
            context.req.method,
          ),
          ...resolveSlowApiRequestPluginFields(path),
          status: context.res.status,
        },
        "Slow API request",
      );
    }
  });
  app.use("/internal/*", async (context, next) => {
    if (getGateAuthKind(context) === "session") {
      throw new ApiError(
        403,
        "forbidden",
        "Session credentials cannot access internal daemon routes",
      );
    }

    const normalizedPath = normalizeInternalAuthPath(context.req.path);
    const optionalPrincipal = getOptionalRequestPrincipal(context);

    const isOwnerOnlyInternalRoute =
      normalizedPath === "/internal/hosts/enroll-key" ||
      normalizedPath === INTERNAL_SERVER_MOVE_PENDING_PATH;

    if (
      optionalPrincipal !== null &&
      !isWorkspaceOwner(optionalPrincipal) &&
      (isOwnerOnlyInternalRoute ||
        normalizedPath.startsWith("/internal/server-move"))
    ) {
      throw new ApiError(
        403,
        "forbidden",
        "Internal route is restricted to the workspace owner",
      );
    }

    if (isOwnerOnlyInternalRoute) {
      requireOwnerRole(context, "access this internal owner route");

      return next();
    }

    if (normalizedPath === "/internal/hosts/enroll") {
      return next();
    }

    if (normalizedPath === "/internal/ws") {
      return next();
    }

    let daemon;

    try {
      daemon = await verifyAuthenticatedDaemon(
        deps,
        context.req.header("authorization"),
      );
    } catch {
      return unauthorizedResponse();
    }

    requireDaemonHostAccess(context, daemon.hostId);

    setAuthenticatedDaemon(context, daemon);

    return next();
  });

  const githubApp = createServerGitHubAppIntegration(deps);
  registerMachineGitProvider(deps.db, githubApp);

  const pluginService = createPluginService({
    privateAskDeps: deps,
    botWorkspace: botAccess.ownerKey,
    ...(options?.teamBotExecution && {
      teamBotExecution: options.teamBotExecution,
    }),
    githubApp,
    machineEnrollments: getMachineEnrollmentService(deps),
    db: deps.db,
    hub: deps.hub,
    logger: deps.logger,
    telemetry: deps.telemetry,
    pendingInteractions: deps.pendingInteractions,
    dataDir: deps.config.dataDir,
    vault: deps.vault,
    appVersion: deps.config.appVersion,
    appCommit: deps.config.appCommit ?? null,
    getAppUrl: () => deps.config.appUrl ?? null,
    localAuthToken,
    sharedPorts: deps.sharedPorts,
    providerRegistry: deps.providerRegistry,
    pluginHostArtifacts: deps.pluginHostArtifacts,
    aiServices: deps.aiServices,
    ensureSharedPortTunnel: (hostId) =>
      deps.sharedPorts.ensureTunnelIdentity(hostId, () =>
        callHostRetryableOnlineRpcForWork(deps, {
          command: { type: "connect-tunnel.ensure-identity" },
          hostId,
          timeoutMs: 30_000,
        }),
      ),
    callPluginHost: (args) => callPluginHostRpc(deps, args),
    disposePluginHost: (args) => disposePluginHostWorkers(deps, args),
    onSettingsChanged: (pluginId) => {
      deps.providerNativeRoots.invalidate(pluginId);
      deps.providerRegistry.forgetAllInstalled();
    },
    onPluginUnregistered: (pluginId) => {
      requestQueuedMessageDispatch(deps, {
        kind: "plugin-unregistered",
        pluginId,
      });
    },

    requestQueueDrain: () => {
      requestQueuedMessageDispatch(deps, { kind: "plugin-recheck" });
    },
    watchBuiltinPluginSources:
      process.env.OMNYO_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD === "1",
  });

  if (deps.config.featureFlags.explicitWaits) {
    enableExplicitYield(deps.db, (tx, evidence, input) =>
      registerExplicitYield(tx, deps, evidence, input),
    );
  }

  deps.terminalSessions.setCommandExitListener((terminal) => {
    void onCommandTerminalExited(deps, terminal, Date.now()).catch((error) => {
      deps.logger.warn(
        { err: error, terminalId: terminal.id },
        "Inbox terminal completion wake failed",
      );
    });
  });

  deps.pendingInteractions.setThreadInteractionSettledListener((threadId) => {
    requestQueuedMessageDispatch(deps, {
      kind: "interaction-settled",
      threadId,
    });
  });
  setThreadWorkContributorStates(deps.db, () =>
    pluginService.getThreadWorkContributorStates(),
  );

  setPluginThreadEventEmitter(pluginService.events);

  setPluginHookProvider(pluginService.hooks);
  setPluginEnvironmentProviderBridge(pluginService.environmentProviders);
  setEnvironmentProvisioningRecheckHandler((threadId) =>
    recheckEnvironmentProvisioning(deps, threadId),
  );
  setPluginMachineProviderBridge(
    withManualMachineProvider(
      pluginService.machineProviders,
      getMachineEnrollmentService(deps),
    ),
  );
  setServerAccessBridge(pluginService.serverAccessProviders);
  setPluginEventSourceBridge(pluginService.eventSources);
  setServerAccessRecheckHandler(() => {
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);
  });
  setEnvironmentProviderRecheckHandler((pluginId) => {
    invalidateEnvironmentProviderMachineAvailability();
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);
    void recheckEnvironmentProviderCreations(deps, pluginId);
  });

  setPluginAgentContributions(pluginService);

  deps.hub.onChangedMessage((message) => {
    if (
      message.entity === "host" &&
      (message.changes.includes("host-connected") ||
        message.changes.includes("host-disconnected"))
    ) {
      deps.providerRegistry.forgetInstalledForHost(message.id);
      deps.lifecycleDedupers.providerModelCatalogs.clearFailuresForHost(
        message.id,
      );

      if (message.changes.includes("host-connected")) {
        emitPluginHostConnected(message.id);
      } else if (message.changes.includes("host-disconnected")) {
        emitPluginHostDisconnected(message.id);
      }
    }
  });

  const serverMove = createServerMoveCoordinator(
    createDefaultServerMoveEnvironment({
      appSurface: serverMoveOptions.appSurface,
      bindHost: serverMoveOptions.bindHost,
      deps,
      env: process.env,
      pluginService,
      retireProcess: serverMoveOptions.retireProcess,
      serverEntryUrl: import.meta.url,
    }),
  );

  if (serverMoveOptions.restoredRun !== null) {
    serverMove.restore(serverMoveOptions.restoredRun);
  }

  const maintenance = createServerMaintenance(deps, pluginService);

  if (
    pendingServerMove !== null ||
    serverMoveOptions.manualImportPending ||
    serverMove.isFrozen() ||
    maintenance.isHeld()
  ) {
    pluginService.reconcileFrozenBoot();
  }

  const serverMoveFreezeState = {
    isFrozen: () =>
      pendingServerMove !== null ||
      serverMove.isFrozen() ||
      maintenance.isHeld(),
  };

  const daemonWriteFreezeState = {
    isFrozen: () =>
      pendingServerMove !== null ||
      isServerMoveSnapshotFenced(deps.db) ||
      maintenance.isHeld(),
  };

  app.use("/api/v1/*", serverMoveFreezeMiddleware(serverMoveFreezeState));

  app.use(
    "/internal/hosts/enroll-key",
    serverMoveWriteFreezeMiddleware(serverMoveFreezeState),
  );
  app.use("/internal/hosts/enroll", async (context, next) => {
    if (!serverMoveFreezeState.isFrozen()) return next();

    const payload = hostDaemonEnrollRequestSchema.safeParse(
      await context.req.raw
        .clone()
        .json()
        .catch(() => null),
    );

    if (
      pendingServerMove !== null ||
      !payload.success ||
      !maintenance.canEnrollStartupTarget(payload.data.hostId)
    )
      throw serverMovingError();

    const releaseAdmission = maintenance.reserveStartupEnrollment(
      payload.data.hostId,
    );

    try {
      await next();
    } finally {
      releaseAdmission();
    }
  });

  for (const path of [
    "/internal/session/events",
    "/internal/session/tool-call",
    "/internal/session/interactive-request",
    "/internal/session/interactive-request/interrupt",
  ]) {
    app.use(path, serverMoveWriteFreezeMiddleware(daemonWriteFreezeState));
  }

  const publicApi = new Hono();
  publicApi.use("/team/*", async (context, next) => {
    const action = TEAM_AUDIT_ACTIONS.get(
      `${context.req.method} ${context.req.path}`,
    );

    const principal = getOptionalRequestPrincipal(context);
    await next();

    if (action !== undefined && principal !== null) {
      const status = context.res.status;
      recordAuditEvent(deps.db, {
        principal,
        kind: "workspace",
        id: "default",
        action,
        outcome: status < 400 ? "allow" : status < 500 ? "deny" : "error",
      });
    }
  });
  publicApi.use("*", async (context, next) => {
    const isPluginWire = PLUGIN_WIRE_HTTP_PATH.test(context.req.path);

    if (!isPluginWire) {
      const problem = browserRequestProblem(context, deps);

      if (problem !== null) {
        throw new ApiError(problem.status, "forbidden_origin", problem.error);
      }
    }

    const principal = isPluginWire
      ? getOptionalRequestPrincipal(context)
      : getRequestPrincipal(context);

    if (
      principal !== null &&
      getRequestAuthSource(context) !== "daemon-run" &&
      !context.req.path.startsWith("/api/v1/grants/") &&
      !isPermittedWorkspacePath(
        principal,
        context.req.method,
        context.req.path,
        pluginService,
      )
    ) {
      throw new ApiError(
        403,
        "forbidden",
        "Your workspace role cannot access this endpoint",
      );
    }

    const remoteAddress = getTrustedRemoteAddress(context);

    const allowUnverifiedLocalPluginHeader =
      getRequestAuthSource(context) === "local-owner" &&
      context.req.header("origin") === undefined &&
      context.req.header("sec-fetch-site") === undefined &&
      remoteAddress !== undefined &&
      isLoopbackAddress(remoteAddress);

    return runWithInboxActorVerification(
      {
        resolvePluginCaller: (token) => pluginService.resolveRpcCaller(token),
        allowUnverifiedLocalPluginHeader,
        stripThreadHeaders: isThreadCallerHeaderStripped(context),
        stripAutomationHeaders: isAutomationCallerHeaderStripped(context),
      },
      () => next(),
    );
  });

  const pluginCatalogService = createPluginCatalogService({
    db: deps.db,
    appVersion: deps.config.appVersion,
    dataDir: deps.config.dataDir,
    plugins: pluginService,
    consolidatedInto: (id) => pluginService.consolidatedInto(id),
    notifyCatalogChanged: () =>
      deps.hub.notifySystem(["plugins-changed"], ALL_USERS_AUDIENCE),
    warn: (message) => deps.logger.warn(message),
  });

  publicApi.post("/system/bot-access", botAccess.handle);
  publicApi.use("/plugins/*", botAccess.plugins);
  publicApi.use("/plugins/automations/rpc/:method", botAccess.scriptApproval);
  publicApi.use("/threads/:id/attention", botAccess.plugins);
  publicApi.use("/thread-attention", botAccess.plugins);
  registerManagedAttachmentRoutes(publicApi, deps);
  registerProjectRoutes(publicApi, deps);
  registerPromptHistoryRoutes(publicApi, deps);
  registerThreadSectionRoutes(publicApi, deps);
  registerThreadGroupRoutes(publicApi, deps);
  registerFileRoutes(publicApi, deps);
  registerGrantRoutes(publicApi, deps);
  registerMachineAccessRoutes(publicApi, deps);
  registerHostRoutes(publicApi, deps, pluginService);
  registerDesktopBrowserRoutes(publicApi, deps);
  registerTerminalRoutes(publicApi, deps);
  registerPreviewRoutes(publicApi, deps);
  registerEnvironmentRoutes(publicApi, deps);
  registerRepositoryMemberRoutes(publicApi, deps);

  let routeDepsRef: ServerAppDeps | null = null;

  const webUpdate = new WebUpdateService(
    deps.config.dataDir,
    options?.staticDir,
    () => isServerRestartDraining(deps.db),
    () => {
      deps.hub.notifySystem(["web-generation-changed"], ALL_USERS_AUDIENCE);

      if (routeDepsRef !== null) {
        void sweepWebCommit(routeDepsRef, Date.now()).catch(
          (error: unknown) => {
            deps.logger.warn(
              { error: error instanceof Error ? error.message : String(error) },
              "Failed to sweep web-commit waits after generation change",
            );
          },
        );
      }
    },
  );

  const routeDeps: ServerAppDeps = {
    ...deps,
    getRunningCoordinatorCommit: () =>
      deps.getRunningCoordinatorCommit?.() ??
      deps.appUpdate.getCurrentCommit() ??
      deps.config.appCommit ??
      null,
    getLiveWebCommit: async () =>
      deps.getLiveWebCommit !== undefined
        ? deps.getLiveWebCommit()
        : webUpdate.activeSourceCommit(),
    get checkCommitAncestor() {
      return deps.checkCommitAncestor;
    },
  };

  routeDepsRef = routeDeps;

  registerThreadRoutes(publicApi, routeDeps, maintenance, pluginService);
  registerQueueRoutes(publicApi, deps);
  registerInboxRoutes(publicApi, routeDeps);
  registerSystemRoutes(publicApi, deps, pluginService);
  registerTeamRoutes(publicApi, deps, pluginService);
  registerGitHubAppRoutes(publicApi, githubApp);
  registerBrokerRoutes(publicApi, deps, githubApp);
  registerWebErrorReportingRoutes(publicApi, deps);
  registerBootRoutes(publicApi, {
    dataDir: deps.config.dataDir,
    dispatch: (request, env) => app.fetch(request, env),
    getRealtimeSeq: () => deps.hub.getRealtimeSeq(),
  });

  registerWebUpdateRoutes(publicApi, webUpdate);
  registerUiPreferenceRoutes(publicApi, deps);

  const pluginInstallJobs = createPluginInstallJobs({
    notifyChanged: () =>
      deps.hub.notifySystem(["plugin-install-jobs-changed"], OWNER_AUDIENCE),
  });

  const pluginUpdateJobs = createPluginUpdateJobs({
    notifyChanged: () =>
      deps.hub.notifySystem(["plugin-update-jobs-changed"], OWNER_AUDIENCE),
  });

  registerPluginUpdateJobRoutes(publicApi, pluginUpdateJobs);
  registerPluginInstallJobRoutes(publicApi, pluginInstallJobs);
  registerPluginCatalogRoutes(
    publicApi,
    pluginCatalogService,
    pluginInstallJobs,
  );
  registerPluginRoutes(
    publicApi,
    deps,
    pluginService,
    pluginInstallJobs,
    pluginUpdateJobs,
    upgradeWebSocket,
    authorizeCopyHandoff.bind(null, deps),
  );
  registerSkillsRegistryRoutes(publicApi);
  registerServerMoveRoutes(publicApi, deps, serverMove);
  registerServerMaintenanceRoutes(publicApi, maintenance);

  const previewTransport = registerPreviewTransport(
    app,
    {
      logger: deps.logger,
      resolveOwnerUserId: (context) => getRequestPrincipal(context).userId,
      resolveBinding: async (id, ownerUserId) => {
        const row = requirePreview(deps, id, ownerUserId);
        const state = await previewStatus(deps, id);

        if (state.state !== "online" || state.runId === null) {
          deps.logger.warn(
            {
              previewId: id,
              hostId: row.hostId,
              runId: state.runId,
              state: state.state,
              detailCategory:
                state.detail ===
                "Server process ownership could not be checked."
                  ? "ownership"
                  : state.detail ===
                      "Could not check the preview on its computer"
                    ? "host-rpc"
                    : state.state,
            },
            "Preview binding not ready",
          );
          throw new ApiError(
            503,
            "preview_not_ready",
            state.detail ?? "The preview is not running",
          );
        }

        return {
          id: row.id,
          hostId: row.hostId,
          sessionId: requireConnectedHostSession(deps, row.hostId).id,
          runId: state.runId,
          localUrl: row.url,
        };
      },
      validateBinding: async (expected, ownerUserId) => {
        const row = requirePreview(deps, expected.id, ownerUserId);

        const session = requireConnectedHostSession(
          deps,
          row.hostId,
          ownerUserId,
        );

        if (
          row.hostId !== expected.hostId ||
          session.id !== expected.sessionId ||
          new URL(row.url).origin !== new URL(expected.localUrl).origin
        )
          throw new ApiError(
            409,
            "preview_run_changed",
            "The preview server changed. Reopen the preview from Omnyo.",
            false,
          );
      },
      call: async (binding, command, timeoutMs) => {
        const startedAt = performance.now();

        try {
          return await callHostOnlineRpc(deps, {
            hostId: binding.hostId,
            command,
            timeoutMs,
          });
        } catch (error) {
          deps.logger.warn(
            {
              previewId: binding.id,
              runId: binding.runId,
              hostId: binding.hostId,
              expectedSessionId: binding.sessionId,
              liveSessionId: deps.hub.getDaemonSessionIdForHost(binding.hostId),
              commandType: command.type,
              connectionId:
                "connectionId" in command ? command.connectionId : null,
              elapsedMs: Math.round(performance.now() - startedAt),
              errorCode:
                error instanceof ApiError ? error.body.code : "unexpected",
            },
            "Preview host RPC failed",
          );
          throw error;
        }
      },
      browserProblem: (context) =>
        browserRequestProblem(context, deps, { requireJsonForMutation: true }),
    },
    upgradeWebSocket,
  );

  app.route("/api/v1", publicApi);
  app.use("/api/v1/*", () => {
    throw new ApiError(404, "not_found", "Not found");
  });

  const internalApi = new Hono();
  registerInternalHostRoutes(internalApi, deps);
  registerInternalSessionRoutes(internalApi, deps, pluginService, {
    movedTo: () => serverMove.movedTo(),
    pendingMoveId: () => pendingServerMove?.moveId ?? null,
    sessionOpened: createManualServerImportCompletion({
      deps,
      pending: serverMoveOptions.manualImportPending,
    }),
  });
  registerInternalServerMoveRoutes(internalApi, deps, {
    pending: pendingServerMove,
    serverMove,
  });
  registerInternalSkillRoutes(internalApi, deps);
  registerInternalPluginHostArtifactRoutes(internalApi, deps);
  registerInternalEventRoutes(internalApi, deps);
  registerInternalToolCallRoutes(internalApi, deps);
  registerInternalInteractiveRequestRoutes(internalApi, deps);
  app.route("/internal", internalApi);

  const assertBrowserWebSocketAllowed = (
    context: Parameters<typeof browserRequestProblem>[0],
  ): void => {
    const problem = browserRequestProblem(context, deps);

    if (problem !== null) {
      throw new ApiError(
        problem.status,
        "forbidden_origin",
        problem.error,
        false,
      );
    }
  };

  app.get(
    "/ws",
    upgradeWebSocket((context) => {
      assertBrowserWebSocketAllowed(context);
      const principal = getRequestPrincipal(context);

      return {
        onOpen: (_event, socket) => {
          onClientSocketOpen(deps.hub, socket, principal);

          try {
            socket.send(
              JSON.stringify({
                type: "pong",
                realtimeSeq: deps.hub.getRealtimeSeq(),
              }),
            );
          } catch {}
        },
        onMessage: (event, socket) => {
          return onClientSocketMessage(
            deps,
            socket,
            event.data,
            options?.onActivity,
          );
        },
        onClose: (_event, socket) => onClientSocketClose(deps, socket),
      };
    }),
  );

  app.get(
    "/ws/terminals/:terminalId",
    upgradeWebSocket((context) => {
      assertBrowserWebSocketAllowed(context);
      const terminalId = z.string().parse(context.req.param("terminalId"));

      const terminal = deps.terminalSessions.getTerminal({
        ownerUserId: getRequestPrincipal(context).userId,
        terminalId,
      });

      assertHostAllowedForCaller(
        context,
        terminal.hostId,
        "attach to terminals",
      );

      const query = terminalWebSocketQuerySchema.safeParse({
        outputAcks: context.req.query("outputAcks"),
        sinceSeq: context.req.query("sinceSeq"),
      });

      if (!query.success) {
        throw new ApiError(
          400,
          "invalid_terminal_socket_query",
          "Terminal websocket sinceSeq must be a non-negative integer and outputAcks must be 0 or 1",
        );
      }

      return {
        onOpen: (_event, socket) =>
          onTerminalSocketOpen(deps, {
            outputAcks: query.data.outputAcks,
            socket,
            sinceSeq: query.data.sinceSeq,
            terminalId,
          }),
        onMessage: (event, socket) =>
          onTerminalSocketMessage(deps, {
            raw: event.data,
            socket,
            terminalId,
          }),
        onClose: (_event, socket) =>
          onTerminalSocketClose(deps, {
            socket,
            terminalId,
          }),
      };
    }),
  );

  app.post("/internal/server-access/direct-proof", async (context) => {
    const input = z
      .object({ challenge: z.string().min(1), instanceId: z.string().min(1) })
      .strict()
      .parse(await context.req.json());

    return context.json(
      observeDirectProof(
        deps,
        {
          ...getAuthenticatedDaemon(context),
          challenge: input.challenge,
          instanceId: input.instanceId,
        },
        "http",
      ),
    );
  });
  app.get(
    "/internal/server-access/direct-proof/ws",
    upgradeWebSocket((context) => {
      const input = {
        ...getAuthenticatedDaemon(context),
        challenge: context.req.query("challenge") ?? "",
        instanceId: context.req.query("instanceId") ?? "",
      };

      return {
        onOpen: (_event, socket) => {
          try {
            const receipt = observeDirectProof(deps, input, "ws");
            socket.send(JSON.stringify(receipt));
            socket.close(1000);
          } catch {
            socket.close(1008, "direct-proof-refused");
          }
        },
      };
    }),
  );

  app.get(
    "/internal/ws",
    upgradeWebSocket(async (context) => {
      const websocketContext = await validateDaemonWebSocket(deps, {
        authorizationHeader: context.req.header("authorization"),
        protocolHeader: context.req.header("sec-websocket-protocol"),
        sessionId: context.req.query("sessionId") ?? null,
      });

      requireDaemonHostAccess(context, websocketContext.hostId);

      return {
        onOpen: (_event, socket) => {
          confirmDirectPrimary(
            deps,
            websocketContext.hostId,
            websocketContext.sessionId,
            context.req.header("x-omnyo-direct-proof"),
          );
          onDaemonSocketOpen(deps, { ...websocketContext, socket });
        },
        onMessage: (event, socket) =>
          onDaemonSocketMessage(
            deps,
            {
              hostId: websocketContext.hostId,
              raw: event.data,
              sessionId: websocketContext.sessionId,
              socket,
            },
            pluginService,
            serverMove,
          ),
        onClose: () => onDaemonSocketClose(deps, websocketContext.sessionId),
      };
    }),
  );

  if (options?.staticDir) {
    registerStaticAppRoutes(
      app,
      options.staticDir,
      options.retainedStaticDirs,
      webUpdate,
      () => pluginService.getThreadBootstrapAssetUrls(),
    );
  } else {
    app.get("/", (context) => context.text("Omnyo server"));
  }

  return {
    app,
    closeWebSockets: async () => {
      await previewTransport.dispose();
      await closeWebSocketServer({
        forceCloseAfterMs: WEB_SOCKET_SHUTDOWN_FORCE_CLOSE_MS,
        reason: WEB_SOCKET_SHUTDOWN_REASON,
        server: wss,
      });
    },
    injectWebSocket,
    localAuthToken,
    pluginService,
    maintenance,
    pluginCatalogService,
    serverMove,
    tunnelProofToken,
    webUpdate,
  };
}
