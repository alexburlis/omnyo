import { z } from "zod";
import { poolTrafficContext } from "../services/plugins/pool-traffic.js";
import { submittedImageResolver } from "../services/projects/submitted-images.js";
import { humanActionContext } from "../services/system/bot-access.js";
import { BOOT_COMPACT_HEADER_NAME } from "@omnyo/config/app-surface";
import { clearPluginHomeThreads } from "@omnyo/db";
import type { PluginUpdateJobs } from "../services/plugins/plugin-update-jobs.js";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { WSContext, WSMessageReceive, WSEvents } from "hono/ws";
import {
  OMNYO_HTTP_CALLER_USER_CONTEXT_KEY,
  OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY,
  OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY,
  type PluginCliContext,
  type ExperimentalPluginWebSocket,
  type ExperimentalPluginWebSocketHandlers,
  type PluginCliExecutionResult,
} from "@omnyo/plugin-sdk";
import type { ServerRuntimeConfig } from "../types.js";
import { ApiError } from "../errors.js";
import {
  assertNotMachineGate,
  isMachineCredentialRequest,
  assertNotThreadCaller,
  getGateAuthKind,
  getOptionalRequestPrincipal,
  getLaunchingThreadId,
  getRequestAuthSource,
  getRequestPrincipal,
  requireOwnerRole,
  isWorkspaceOwner,
} from "../request-context.js";
import { getRequestCallerSurface } from "../caller-surface.js";
import {
  browserRequestProblem,
  type BrowserRequestProblem,
} from "../browser-request-guard.js";
import { formatWireLookupFailure } from "../services/plugins/plugin-service-internal.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import type { LoadedPlugin } from "../services/plugins/plugin-service-internal.js";
import type {
  PluginMentionTrigger,
  PluginWebSocketRouteRecord,
} from "../services/plugins/plugin-api.js";
import { PluginSettingsValidationError } from "../services/plugins/plugin-settings.js";
import { PLUGIN_RPC_CALLER_HEADER } from "../services/plugins/plugin-rpc-caller.js";
import type { PluginInstallJobs } from "../services/plugins/plugin-install-jobs.js";
import {
  prefersRespondAsync,
  respondWithInstallJob,
} from "./plugin-install-jobs.js";
import { normalizeOfficialPluginId } from "@omnyo/domain/usage-telemetry";
import type { TelemetryService } from "../services/system/telemetry.js";
import {
  createPluginAppAssetCompressionCache,
  type AppAssetCompressionCache,
} from "../services/plugins/app-asset-compression-cache.js";
import { rankAcceptedAssetEncodings } from "../asset-content-encoding.js";
import { pluginRestartConflict } from "../services/plugins/plugin-activation.js";
import {
  hashedAssetCacheControl,
  parseJsonRequest,
  pluginImageResponse,
} from "./route-helpers.js";
import {
  MAX_BUNDLED_PLUGIN_REQUEST_BYTES,
  pluginApplyUpdateRequestSchema,
  pluginCachePruneRequestSchema,
  pluginPathRelocationRequestSchema,
  pluginRpcDiscoveryQuerySchema,
  pluginInstallRequestSchema,
  pluginSafeModeRequestSchema,
  pluginSettingsUpdateRequestSchema,
  pluginTokenRequestSchema,
  pluginUpdateCheckRequestSchema,
  type InstalledPlugin,
} from "@omnyo/server-contract";

const COMPACT_EMPTY_HANDLER_STATS: InstalledPlugin["handlerStats"] = {
  count: 0,
  totalMs: 0,
  maxMs: 0,
  errorCount: 0,
};

const COMPACT_EMPTY_UPDATE_STATE: InstalledPlugin["updateState"] = {};

export function compactInstalledPlugin(
  plugin: InstalledPlugin,
): InstalledPlugin {
  return {
    id: plugin.id,
    source: "",
    rootDir: "",
    version: plugin.version,
    provenance: plugin.provenance,
    isOrphanedBuiltin: plugin.isOrphanedBuiltin,
    removable: plugin.removable,
    publisherLabel: null,
    official: plugin.official,
    author: null,
    repositoryUrl: null,
    sourceDisplay: "",
    updateState: COMPACT_EMPTY_UPDATE_STATE,
    enabled: plugin.enabled,
    ...(plugin.consolidatedInto === undefined
      ? {}
      : { consolidatedInto: plugin.consolidatedInto }),
    description: null,
    name: plugin.name,
    shortName: plugin.shortName,
    screenshots: [],
    collections: [],
    icon: plugin.icon,
    iconUrl: plugin.iconUrl,
    status: plugin.status,
    statusDetail: plugin.statusDetail,
    handlerStats: COMPACT_EMPTY_HANDLER_STATS,
    services: [],
    schedules: [],
    cliCommand: null,
    capabilities: [],
    hasSettings: plugin.hasSettings,
    app: plugin.app,
    logoUrl: plugin.logoUrl,
    logoDarkUrl: plugin.logoDarkUrl,
    providerIds: plugin.providerIds,
    icons: plugin.icons,
  };
}

interface PluginRoutesDeps {
  config: Pick<ServerRuntimeConfig, "serverPort" | "appUrl" | "devAppPort"> &
    Partial<Pick<ServerRuntimeConfig, "dataDir">>;
  db: import("@omnyo/db").DbConnection;
  hub: Pick<import("@omnyo/db").DbNotifier, "notifyThread">;
  telemetry?: Pick<TelemetryService, "capture">;
}

type WireAuthProblem = BrowserRequestProblem | { status: 401; error: string };

type UpgradeWebSocket = ReturnType<
  typeof createNodeWebSocket
>["upgradeWebSocket"];

const PLUGIN_CLI_KEEPALIVE_MS = 10_000;

const PLUGIN_CLI_KEEPALIVE_BYTES = new TextEncoder().encode("\n");

export async function pluginCliResponse(
  result: Promise<PluginCliExecutionResult>,
  keepaliveMs: number,
): Promise<Response> {
  const settled = result.then(
    (value) => value,
    (error: unknown): PluginCliExecutionResult => ({
      exitCode: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;

  const early = await Promise.race([
    settled,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), keepaliveMs);
    }),
  ]);

  clearTimeout(timer);

  if (early !== null) {
    return Response.json(early);
  }

  let interval: ReturnType<typeof setInterval> | undefined;
  let cancelled = false;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(PLUGIN_CLI_KEEPALIVE_BYTES);
      interval = setInterval(() => {
        controller.enqueue(PLUGIN_CLI_KEEPALIVE_BYTES);
      }, keepaliveMs);
      void settled.then((value) => {
        clearInterval(interval);

        if (cancelled) return;
        controller.enqueue(
          new TextEncoder().encode(`${JSON.stringify(value)}\n`),
        );
        controller.close();
      });
    },
    cancel() {
      cancelled = true;
      clearInterval(interval);
    },
  });

  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

const compressBrotli = promisify(brotliCompress);

const compressGzip = promisify(gzip);

const MIN_COMPRESSED_APP_ASSET_BYTES = 1_024;

const APP_ASSET_ENCODINGS = [
  {
    encoding: "br",
    compress: (bytes: Buffer) =>
      compressBrotli(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
        },
      }),
  },
  {
    encoding: "gzip",
    compress: (bytes: Buffer) => compressGzip(bytes),
  },
] as const;

async function appAssetResponse(
  context: Context,
  readBytes: () => Promise<Buffer>,
  args: {
    assetKey: string;
    cache: AppAssetCompressionCache;
    cacheControl: string;
    contentHash: string;
    contentType: string;
  },
): Promise<Response> {
  const responseHeaders: Record<string, string> = {
    "cache-control": args.cacheControl,
    "content-type": args.contentType,
  };

  const candidate = rankAcceptedAssetEncodings(
    context.req.header("accept-encoding"),
    APP_ASSET_ENCODINGS,
  )[0];

  if (candidate !== undefined) {
    const cachedPromise = args.cache.getCached({
      assetKey: args.assetKey,
      encoding: candidate.encoding,
      hash: args.contentHash,
    });

    if (cachedPromise !== undefined) {
      try {
        const compressed = await cachedPromise;
        responseHeaders.vary = "Accept-Encoding";
        responseHeaders["content-encoding"] = candidate.encoding;
        responseHeaders["content-length"] = String(compressed.length);

        return context.body(new Uint8Array(compressed), 200, responseHeaders);
      } catch {}
    }
  }

  let bytes: Buffer;

  try {
    bytes = await readBytes();
  } catch {
    return context.json({ ok: false, error: "bundle file missing" }, 404);
  }

  responseHeaders["content-length"] = String(bytes.length);

  if (bytes.length < MIN_COMPRESSED_APP_ASSET_BYTES) {
    return context.body(new Uint8Array(bytes), 200, responseHeaders);
  }

  responseHeaders.vary = "Accept-Encoding";

  if (candidate === undefined) {
    return context.body(new Uint8Array(bytes), 200, responseHeaders);
  }

  const compressed = await args.cache.getOrCreate({
    assetKey: args.assetKey,
    compress: () => candidate.compress(bytes),
    encoding: candidate.encoding,
    hash: args.contentHash,
  });

  responseHeaders["content-encoding"] = candidate.encoding;
  responseHeaders["content-length"] = String(compressed.length);

  return context.body(new Uint8Array(compressed), 200, responseHeaders);
}

function parsePluginMentionTrigger(
  value: string | undefined,
): PluginMentionTrigger | null {
  if (value === undefined) {
    return "@";
  }

  switch (value) {
    case "@":
    case "#":
    case "$":
    case "!":
    case "~":
      return value;
    default:
      return null;
  }
}

const MACHINE_FORBIDDEN_PLUGIN_RPCS: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  [
    "connect",
    new Set([
      "setRemoteAccess",
      "expose",
      "unexpose",
      "unexposeAll",
      "createDesktopSession",
      "createMachineCode",
      "revokeMachine",
    ]),
  ],
  [
    "account-pool",
    new Set([
      "account.add",
      "account.remove",
      "account.enable",
      "account.disable",
      "account.setPriority",
      "account.reorder",
      "account.refreshUsage",
      "routing.set",
      "config.get",
      "config.set",
      "login.start",
      "login.complete",
      "codexLogin.start",
      "codexLogin.poll",
      "codexLogin.cancel",
      "token.rotate",
      "bypass.set",
      "experimental_codex-resets.v1.redeem",
    ]),
  ],
  [
    "omnyo-account",
    new Set([
      "login.start",
      "login.poll",
      "login.cancel",
      "redeemCode",
      "signOut",
      "omnyo-account.v1.fetch",
      "omnyo-account.v1.adoptConnectCredential",
      "omnyo-account.v1.connectCredential",
      "omnyo-account.v1.confirmRefusedCredential",
    ]),
  ],
  ["memory", new Set(["updateMemory", "deleteMemory"])],
  ["monaco-editor", new Set(["write"])],
  [
    "team-chat",
    new Set([
      "slackImport.getState",
      "slackImport.prescan",
      "slackImport.start",
      "slackImport.cancel",
      "slackImport.dismiss",
      "slackImport.recordInvites",
      "slackImport.claimIdentity",
      "slackImport.exportSkippedCsv",
      "slackExport.create",
    ]),
  ],
]);

function assertInteractiveOwnerForSlackImport(
  context: Context,
  action: string,
): void {
  assertNotMachineGate(context, action);
  assertNotThreadCaller(context, action);
  requireOwnerRole(context, action);
}

function localAuthProblem(
  context: Context,
  deps: PluginRoutesDeps,
): WireAuthProblem | null {
  if (getOptionalRequestPrincipal(context) === null) {
    return { status: 401, error: "Authentication required" };
  }

  return browserRequestProblem(context, deps, {
    requireJsonForMutation: true,
  });
}

function localBinaryAuthProblem(
  context: Context,
  deps: PluginRoutesDeps,
): WireAuthProblem | null {
  if (getOptionalRequestPrincipal(context) === null) {
    return { status: 401, error: "Authentication required" };
  }

  return browserRequestProblem(context, deps, {
    requireJsonForMutation: false,
    requireUploadHeader: true,
  });
}

function assertMultiUserPluginForMember(
  context: Context,
  owner: LoadedPlugin,
): void {
  const principal = getOptionalRequestPrincipal(context);

  if (
    principal !== null &&
    !isWorkspaceOwner(principal) &&
    !owner.manifest.multiUser &&
    !(
      owner.pluginId === "account-pool" &&
      getRequestAuthSource(context) === "daemon-run"
    )
  ) {
    throw new ApiError(
      403,
      "forbidden",
      `Plugin "${owner.pluginId}" is restricted to the workspace owner`,
    );
  }
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, "utf8");
  const bufferB = Buffer.from(b, "utf8");

  return bufferA.length === bufferB.length && timingSafeEqual(bufferA, bufferB);
}

async function tokenAuthProblem(
  context: Context,
  plugins: PluginService,
  id: string,
): Promise<WireAuthProblem | null> {
  const presented =
    context.req.header("x-omnyo-plugin-token") ?? context.req.query("token");

  const expected = await plugins.httpToken(id);

  if (
    expected === undefined ||
    presented === undefined ||
    !timingSafeEqualStrings(presented, expected)
  ) {
    return {
      status: 401,
      error:
        'missing or invalid plugin token — send it as the "x-omnyo-plugin-token" header ' +
        "or ?token=; print it with `omnyo plugin token " +
        `${id}\``,
    };
  }

  return null;
}

function pluginHttpSubPath(context: Context, id: string): string {
  const prefix = `/api/v1/plugins/${id}/http`;
  const requestPath = context.req.path;

  return requestPath.startsWith(prefix)
    ? requestPath.slice(prefix.length) || "/"
    : "/";
}

function pluginWebSocket(socket: WSContext): ExperimentalPluginWebSocket {
  return {
    send(data) {
      if (typeof data === "string") {
        socket.send(data);

        return;
      }

      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      socket.send(copy.buffer);
    },
    close(code, reason) {
      socket.close(code, reason);
    },
    get readyState() {
      return socket.readyState;
    },
  };
}

async function pluginWebSocketMessage(
  data: WSMessageReceive,
): Promise<string | Uint8Array> {
  if (typeof data === "string") return data;

  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());

  return new Uint8Array(data);
}

function pluginWebSocketError(event: Event): Error {
  if ("error" in event && event.error instanceof Error) return event.error;

  return new Error("WebSocket transport error");
}

function pluginWebSocketEvents(args: {
  handlers: ExperimentalPluginWebSocketHandlers;
  owner: LoadedPlugin;
  plugins: PluginService;
  route: PluginWebSocketRouteRecord;
}): WSEvents {
  const exposedSockets = new WeakMap<WSContext, ExperimentalPluginWebSocket>();
  const eventQueues = new WeakMap<WSContext, Promise<void>>();

  const expose = (socket: WSContext): ExperimentalPluginWebSocket => {
    const existing = exposedSockets.get(socket);

    if (existing !== undefined) return existing;
    const created = pluginWebSocket(socket);
    exposedSockets.set(socket, created);

    return created;
  };

  const invoke = (
    socket: WSContext,
    event: "open" | "message" | "close" | "error",
    run: () => void | Promise<void>,
  ): void => {
    const previous = eventQueues.get(socket) ?? Promise.resolve();

    const current = args.plugins.invokeWebSocketEvent(
      args.owner,
      args.route,
      event,
      async () => {
        await previous;
        await run();
      },
    );

    eventQueues.set(socket, current);
    void current.finally(() => {
      if (eventQueues.get(socket) === current) eventQueues.delete(socket);
    });
  };

  return {
    onOpen(_event, socket) {
      const exposed = expose(socket);

      if (!args.route.active) {
        exposed.close(1012, "Plugin reloaded or disabled");

        return;
      }

      args.route.sockets.add(exposed);

      if (args.handlers.onOpen !== undefined) {
        invoke(socket, "open", () => args.handlers.onOpen?.(exposed));
      }
    },
    onMessage(event, socket) {
      const exposed = expose(socket);

      if (
        !args.route.active ||
        !args.route.sockets.has(exposed) ||
        args.handlers.onMessage === undefined
      ) {
        return;
      }

      invoke(socket, "message", async () =>
        args.handlers.onMessage?.(
          exposed,
          await pluginWebSocketMessage(event.data),
        ),
      );
    },
    onClose(event, socket) {
      const exposed = expose(socket);

      if (!args.route.sockets.delete(exposed)) return;

      if (args.handlers.onClose !== undefined) {
        invoke(socket, "close", () =>
          args.handlers.onClose?.(exposed, {
            code: event.code,
            reason: event.reason,
          }),
        );
      }
    },
    onError(event, socket) {
      if (args.handlers.onError === undefined) return;
      const exposed = expose(socket);
      invoke(socket, "error", () =>
        args.handlers.onError?.(exposed, pluginWebSocketError(event)),
      );
    },
  };
}

export function registerPluginRoutes(
  app: Hono,
  deps: PluginRoutesDeps,
  plugins: PluginService,
  installJobs: PluginInstallJobs,
  updateJobs: PluginUpdateJobs,
  upgradeWebSocket?: UpgradeWebSocket,
  authorizeHandoff?: (
    context: Context,
    argv: string[],
    caller: { threadId?: unknown; projectId?: unknown },
  ) => Required<Pick<PluginCliContext, "threadId" | "projectId">> &
    Pick<
      PluginCliContext,
      "experimental_copyHandoff" | "experimental_returnTemporaryCopy"
    >,
  returnTemporaryCopy?: (
    input: { threadId: string; continuePrompt?: string },
    ownerUserId: string,
  ) => ReturnType<
    NonNullable<PluginCliContext["experimental_returnTemporaryCopy"]>
  >,
): void {
  const appAssetCompressionCache = createPluginAppAssetCompressionCache();

  const upgradePluginWebSocket = upgradeWebSocket?.(async (context) => {
    const id = z.string().parse(context.req.param("id"));
    const subPath = pluginHttpSubPath(context, id);
    const lookup = plugins.getWebSocketRoute(id, subPath);

    if (lookup.outcome !== "found") {
      const failure = formatWireLookupFailure(
        lookup,
        id,
        `plugin "${id}" has no websocket route for "${subPath}"`,
      );

      const code =
        lookup.outcome === "unknown-plugin"
          ? "unknown_plugin"
          : lookup.outcome === "not-running"
            ? "plugin_not_running"
            : "unknown_plugin_websocket";

      throw new ApiError(failure.status, code, failure.error);
    }

    assertMultiUserPluginForMember(context, lookup.owner);

    const auth = lookup.value.auth;

    let problem: WireAuthProblem | null;

    switch (auth) {
      case "local":
        problem = localAuthProblem(context, deps);
        break;
      case "token":
        problem = await tokenAuthProblem(context, plugins, id);
        break;
      case "none":
        problem = null;
        break;
      default: {
        const _exhaustive: never = auth;
        throw new ApiError(
          403,
          "plugin_websocket_unauthorized",
          `Unsupported websocket auth mode: ${String(_exhaustive)}`,
        );
      }
    }

    if (problem) {
      throw new ApiError(
        problem.status,
        "plugin_websocket_unauthorized",
        problem.error,
      );
    }

    const fresh = plugins.getWebSocketRoute(id, subPath);

    if (fresh.outcome !== "found" || fresh.value.auth !== auth) {
      throw new ApiError(
        503,
        "plugin_reloaded",
        `plugin "${id}" reloaded during the request — retry`,
      );
    }

    const result = await plugins.invokeWebSocketRoute(
      fresh.owner,
      fresh.value,
      {
        request: context.req.raw,
        url: new URL(context.req.url),
        headers: context.req.raw.headers,
        experimental_callerUser: getOptionalRequestPrincipal(context),
        callerSurface: getRequestCallerSurface(context),
      },
      getLaunchingThreadId(context),
    );

    if (!result.ok) {
      throw new ApiError(
        500,
        "plugin_websocket_failed",
        `plugin websocket failed: ${result.error}`,
      );
    }

    return pluginWebSocketEvents({
      handlers: result.handlers,
      owner: fresh.owner,
      plugins,
      route: fresh.value,
    });
  });

  app.get("/plugins/rpc", (context) => {
    const query = pluginRpcDiscoveryQuerySchema.safeParse(context.req.query());

    if (!query.success)
      return context.json({ error: "Invalid RPC discovery query" }, 400);

    return context.json(plugins.discoverRpc(query.data));
  });

  app.get("/plugins", (context) => {
    const principal = getRequestPrincipal(context);
    const list = plugins.list();

    const visible = !isWorkspaceOwner(principal)
      ? list.filter((entry) => plugins.isMultiUser(entry.id))
      : list;

    if (context.req.header(BOOT_COMPACT_HEADER_NAME) === "1") {
      return context.json({
        plugins: visible.map(compactInstalledPlugin),
        compact: true as const,
      });
    }

    return context.json({ plugins: visible });
  });

  app.get("/plugins/contributions", (context) => {
    const principal = getRequestPrincipal(context);
    const cliCommands = plugins.listCliContributions();
    const mentionProviders = plugins.listMentionProviderContributions();

    if (!isWorkspaceOwner(principal)) {
      return context.json({
        cliCommands: cliCommands.filter((entry) =>
          plugins.isMultiUser(entry.pluginId),
        ),
        mentionProviders: mentionProviders.filter((entry) =>
          plugins.isMultiUser(entry.pluginId),
        ),
      });
    }

    return context.json({
      cliCommands,
      mentionProviders,
    });
  });

  app.get("/plugins/mentions/search", async (context) => {
    const problem = localAuthProblem(context, deps);

    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }

    const query = (context.req.query("q") ?? "").trim();

    if (query.length === 0) {
      return context.json({ ok: true, groups: [] });
    }

    const projectId = context.req.query("projectId") ?? null;
    const threadId = context.req.query("threadId") ?? null;
    const trigger = parsePluginMentionTrigger(context.req.query("trigger"));

    if (trigger === null) {
      return context.json(
        {
          ok: false,
          error: `invalid plugin mention trigger ${JSON.stringify(context.req.query("trigger"))}`,
        },
        400,
      );
    }

    const groups = await plugins.searchMentions({
      trigger,
      query,
      projectId: projectId !== null && projectId.length > 0 ? projectId : null,
      threadId: threadId !== null && threadId.length > 0 ? threadId : null,
    });

    return context.json({ ok: true, groups });
  });

  app.post("/plugins/:id/cli", async (context) => {
    const machine = isMachineCredentialRequest(context);

    const handoff =
      machine && context.req.param("id") === "environment-temporary-copy"
        ? authorizeHandoff
        : undefined;

    if (!handoff) assertNotMachineGate(context, "run plugin CLI commands");
    const authProblem = localAuthProblem(context, deps);

    if (authProblem) {
      return context.json(
        { ok: false, error: authProblem.error },
        authProblem.status,
      );
    }

    const id = context.req.param("id");
    const principal = getRequestPrincipal(context);

    if (!isWorkspaceOwner(principal) && !plugins.isMultiUser(id)) {
      return context.json(
        {
          ok: false,
          error: `Plugin "${id}" is restricted to the workspace owner`,
        },
        403,
      );
    }

    const body = (await context.req.json().catch(() => null)) as {
      argv?: unknown;
      cwd?: unknown;
      threadId?: unknown;
      projectId?: unknown;
    } | null;

    const argv = body?.argv;

    if (!isStringArray(argv)) {
      return context.json(
        { ok: false, error: "expected { argv: string[] }" },
        400,
      );
    }

    const callerSurface = getRequestCallerSurface(context);

    const ctx: PluginCliContext = {
      callerSurface: callerSurface === "app" ? "cli" : callerSurface,
      experimental_callerUser: principal,
      signal: context.req.raw.signal,
      ...(handoff ? handoff(context, argv, body ?? {}) : {}),
      ...(!machine &&
      id === "environment-temporary-copy" &&
      isWorkspaceOwner(principal) &&
      returnTemporaryCopy
        ? {
            experimental_returnTemporaryCopy: (input: {
              threadId: string;
              continuePrompt?: string;
            }) => returnTemporaryCopy(input, principal.userId),
          }
        : {}),
    };

    if (!machine) {
      if (typeof body?.cwd === "string") ctx.cwd = body.cwd;

      if (typeof body?.threadId === "string") ctx.threadId = body.threadId;

      if (typeof body?.projectId === "string") ctx.projectId = body.projectId;
    }

    return pluginCliResponse(
      plugins.runCliCommand(
        context.req.param("id"),
        argv,
        ctx,
        getLaunchingThreadId(context),
      ),
      PLUGIN_CLI_KEEPALIVE_MS,
    );
  });

  const APP_ASSET_CONTENT_TYPES = {
    "app.js": { kind: "js", contentType: "text/javascript; charset=utf-8" },
    "app.css": { kind: "css", contentType: "text/css; charset=utf-8" },
  } as const;

  app.get("/plugin-app-assets/:hash/:file", async (context) => {
    const file = context.req.param("file");

    const spec =
      file === "app.js" || file === "app.css"
        ? APP_ASSET_CONTENT_TYPES[file]
        : undefined;

    if (!spec) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }

    const hash = context.req.param("hash");

    if (!/^[a-f0-9]{16}$/u.test(hash)) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }

    const asset = plugins.getAppAssetByHash(hash, spec.kind);

    if (!asset) {
      return context.json(
        { ok: false, error: "plugin has no loadable frontend bundle" },
        404,
      );
    }

    if (
      !isWorkspaceOwner(getRequestPrincipal(context)) &&
      !plugins.isMultiUser(asset.pluginId)
    ) {
      return context.json(
        {
          ok: false,
          error: `Plugin "${asset.pluginId}" assets are restricted to the workspace owner`,
        },
        403,
      );
    }

    return appAssetResponse(context, () => readFile(asset.path), {
      assetKey: `${asset.pluginId}:${spec.kind}`,
      cache: appAssetCompressionCache,
      contentType: spec.contentType,
      cacheControl: "public, max-age=31536000, immutable",
      contentHash: asset.hash,
    });
  });

  app.get("/plugins/:id/assets/icons/:file", (context) => {
    const pluginId = context.req.param("id");

    if (
      !isWorkspaceOwner(getRequestPrincipal(context)) &&
      !plugins.isMultiUser(pluginId)
    ) {
      return context.json(
        {
          ok: false,
          error: `Plugin "${pluginId}" assets are restricted to the workspace owner`,
        },
        403,
      );
    }

    const file = context.req.param("file");
    const name = file.endsWith(".svg") ? file.slice(0, -".svg".length) : null;

    const asset =
      name === null || name.length === 0
        ? undefined
        : plugins.getIconAsset(pluginId, name);

    if (!asset) {
      return context.json({ ok: false, error: "plugin has no such icon" }, 404);
    }

    return pluginImageResponse(
      context,
      asset,
      hashedAssetCacheControl(context.req.query("h"), asset.hash),
    );
  });

  app.get("/plugins/:id/assets/:file", async (context) => {
    const pluginId = context.req.param("id");

    if (
      !isWorkspaceOwner(getRequestPrincipal(context)) &&
      !plugins.isMultiUser(pluginId)
    ) {
      return context.json(
        {
          ok: false,
          error: `Plugin "${pluginId}" assets are restricted to the workspace owner`,
        },
        403,
      );
    }

    const file = context.req.param("file");

    if (file === "icon" || file === "logo" || file === "logo-dark") {
      const asset = plugins.getBrandingAsset(pluginId, file);

      if (!asset) {
        return context.json(
          { ok: false, error: "plugin has no requested branding asset" },
          404,
        );
      }

      return pluginImageResponse(
        context,
        asset,
        hashedAssetCacheControl(context.req.query("h"), asset.hash),
      );
    }

    const spec =
      file === "app.js" || file === "app.css"
        ? APP_ASSET_CONTENT_TYPES[file]
        : undefined;

    if (!spec) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }

    const asset = plugins.getAppAsset(context.req.param("id"), spec.kind);

    if (!asset) {
      return context.json(
        { ok: false, error: "plugin has no loadable frontend bundle" },
        404,
      );
    }

    const cacheControl = hashedAssetCacheControl(
      context.req.query("h"),
      asset.hash,
    );

    return appAssetResponse(context, () => readFile(asset.path), {
      assetKey: `${context.req.param("id")}:${spec.kind}`,
      cache: appAssetCompressionCache,
      contentType: spec.contentType,
      cacheControl,
      contentHash: asset.hash,
    });
  });

  app.get("/plugins/:id/logs", async (context) => {
    const rawTail = Number(context.req.query("tail") ?? "100");

    const tail = Number.isFinite(rawTail)
      ? Math.min(Math.max(Math.trunc(rawTail), 1), 10_000)
      : 100;

    const lines = await plugins.readLogTail(context.req.param("id"), tail);

    if (lines === undefined) {
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    }

    return context.json({ ok: true, lines });
  });

  app.post("/plugins/updates/check", async (context) => {
    const body = await parseJsonRequest(
      context,
      pluginUpdateCheckRequestSchema,
    );

    if (!body.success) {
      return context.json({ error: 'expected { "id"?: string }' }, 400);
    }

    try {
      const results = await plugins.checkForUpdates(body.data.id);

      return context.json({ results });
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        422,
      );
    }
  });

  app.get("/plugins/updates", (context) => {
    try {
      return context.json({ results: plugins.listUpdateResults() });
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        422,
      );
    }
  });

  app.post("/plugins/cache/prune", async (context) => {
    assertNotMachineGate(context, "prune the plugin cache");
    const body = await parseJsonRequest(context, pluginCachePruneRequestSchema);

    if (!body.success) {
      return context.json(
        { error: "Expected dryRun and optional positive maxItems/maxBytes." },
        400,
      );
    }

    return context.json(await plugins.pruneCache(body.data));
  });

  app.post("/plugins/relocate", async (context) => {
    assertNotMachineGate(context, "relocate plugin paths");
    const problem = localAuthProblem(context, deps);

    if (problem) {
      return context.json({ error: problem.error }, problem.status);
    }

    const body = await parseJsonRequest(
      context,
      pluginPathRelocationRequestSchema,
    );

    if (!body.success) {
      return context.json(
        {
          error:
            'expected { "from": string, "to": string, "dryRun"?: boolean }',
        },
        400,
      );
    }

    try {
      return context.json(await plugins.relocatePathSources(body.data));
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        422,
      );
    }
  });

  app.post("/plugins/:id/update", async (context) => {
    assertNotMachineGate(context, "update plugins");
    const problem = localAuthProblem(context, deps);

    if (problem) return context.json({ error: problem.error }, problem.status);

    const conflict = pluginRestartConflict(deps.db);

    if (conflict) throw conflict;
    const reader = context.req.raw.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;

    if (reader) {
      try {
        while (true) {
          const chunk = await reader.read();

          if (chunk.done) break;
          size += chunk.value.byteLength;

          if (size > MAX_BUNDLED_PLUGIN_REQUEST_BYTES) {
            await reader.cancel();

            return context.json(
              { error: "Plugin update payload is too large" },
              413,
            );
          }

          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
    }

    let json: unknown = null;

    try {
      json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {}

    const body = pluginApplyUpdateRequestSchema.safeParse(json);

    if (!body.success) {
      return context.json({ error: "expected a plugin update request" }, 400);
    }

    const pluginId = context.req.param("id");

    const job = updateJobs.start({
      pluginId,
      displayName: plugins.getDisplayName(pluginId),
      run: async () => {
        const outcome = await plugins.applyUpdate(pluginId, body.data);

        if (!outcome.ok) throw new Error(outcome.error);

        return outcome.result;
      },
    });

    if (prefersRespondAsync(context)) return context.json({ job }, 202);
    const settled = (await updateJobs.settled(job.id)) ?? job;

    return settled.state === "completed"
      ? context.json(settled.result)
      : context.json(
          {
            error:
              settled.state === "failed"
                ? settled.error
                : "update did not complete",
          },
          422,
        );
  });

  app.post("/plugins/install", async (context) => {
    assertNotMachineGate(context, "install plugins");
    const problem = localAuthProblem(context, deps);

    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }

    const conflict = pluginRestartConflict(deps.db);

    if (conflict) throw conflict;

    const parsed = await parseJsonRequest(context, pluginInstallRequestSchema);

    if (!parsed.success) {
      return context.json(
        {
          ok: false,
          error:
            'expected { "source": string, "selection"?: { "kind": "root" } | { "kind": "subdirectory", "path": string } | { "kind": "entry", "name": string } }',
        },
        422,
      );
    }

    const { source, selection } = parsed.data;

    const job = installJobs.start({
      target: { kind: "source", source, selection },
      displayName: source,
      run: () => plugins.install(source, selection),
    });

    return respondWithInstallJob(context, installJobs, job, (error) => ({
      ok: false,
      error,
    }));
  });

  app.get("/plugins/:id/source", async (context) => {
    const source = await plugins.getSource(context.req.param("id"));

    if (source === undefined) {
      return context.json({ error: "unknown plugin" }, 404);
    }

    return context.json(source);
  });

  app.post("/plugins/reload", async (context) => {
    assertNotMachineGate(context, "reload plugins");

    const conflict = pluginRestartConflict(deps.db);

    if (conflict) throw conflict;

    const id = context.req.query("id") ?? undefined;
    const outcome = await plugins.reload(id);

    if (!outcome.ok) return context.json(outcome, 422);

    return context.json(outcome);
  });

  app.get("/plugins/safe-mode", (context) =>
    context.json({ enabled: plugins.getSafeMode() }),
  );

  app.put("/plugins/safe-mode", async (context) => {
    assertNotMachineGate(context, "change plugin safe mode");
    const body = await parseJsonRequest(context, pluginSafeModeRequestSchema);

    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { enabled: boolean }" },
        400,
      );
    }

    return context.json(await plugins.setSafeMode(body.data.enabled));
  });

  app.post("/plugins/:id/enable", async (context) => {
    assertNotMachineGate(context, "enable plugins");
    const plugin = await plugins.setEnabled(context.req.param("id"), true);

    if (!plugin)
      return context.json({ ok: false, error: "unknown plugin" }, 404);

    deps.telemetry?.capture({
      name: "feature_used",
      properties: { feature: "plugin_enable" },
    });
    deps.telemetry?.capture({
      name: "plugin_lifecycle",
      properties: {
        plugin: normalizeOfficialPluginId(plugin.id),
        action: "enabled",
      },
    });

    return context.json({ ok: true, plugin });
  });

  app.post("/plugins/:id/disable", async (context) => {
    assertNotMachineGate(context, "disable plugins");
    const plugin = await plugins.setEnabled(context.req.param("id"), false);

    if (!plugin)
      return context.json({ ok: false, error: "unknown plugin" }, 404);

    clearPluginHomeThreads(deps.db, deps.hub, context.req.param("id"));

    deps.telemetry?.capture({
      name: "feature_used",
      properties: { feature: "plugin_disable" },
    });
    deps.telemetry?.capture({
      name: "plugin_lifecycle",
      properties: {
        plugin: normalizeOfficialPluginId(plugin.id),
        action: "disabled",
      },
    });

    return context.json({ ok: true, plugin });
  });

  const NOT_RUNNING = {
    ok: false as const,
    error:
      "unknown plugin, or plugin is not running — settings exist once its factory has run",
  };

  app.get("/plugins/:id/settings", async (context) => {
    const view = await plugins.getSettings(context.req.param("id"));

    if (!view) return context.json(NOT_RUNNING, 404);

    return context.json({ ok: true, ...view });
  });

  app.put("/plugins/:id/settings", async (context) => {
    assertNotMachineGate(context, "update plugin settings");

    const body = await parseJsonRequest(
      context,
      pluginSettingsUpdateRequestSchema,
    );

    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { values: Record<string, unknown> }" },
        400,
      );
    }

    try {
      const view = await plugins.updateSettings(
        context.req.param("id"),
        body.data.values,
      );

      if (!view) return context.json(NOT_RUNNING, 404);

      return context.json({ ok: true, ...view });
    } catch (error) {
      if (error instanceof PluginSettingsValidationError) {
        return context.json({ ok: false, error: error.message }, 400);
      }

      throw error;
    }
  });

  app.delete("/plugins/:id", async (context) => {
    assertNotMachineGate(context, "remove plugins");
    const id = context.req.param("id");

    const refusal = plugins.removalRefusal(id);

    if (refusal !== null) {
      return context.json({ ok: false, error: refusal }, 409);
    }

    const removed = await plugins.remove(id);

    if (!removed)
      return context.json({ ok: false, error: "unknown plugin" }, 404);

    clearPluginHomeThreads(deps.db, deps.hub, id);

    return context.json({ ok: true });
  });

  app.post("/plugins/:id/token", async (context) => {
    assertNotMachineGate(context, "manage plugin tokens");
    const authProblem = localAuthProblem(context, deps);

    if (authProblem) {
      return context.json(
        { ok: false, error: authProblem.error },
        authProblem.status,
      );
    }

    requireOwnerRole(context, "manage plugin tokens");
    const rawBody = await context.req.text();
    let json: unknown = {};

    if (rawBody.trim() !== "") {
      try {
        json = JSON.parse(rawBody);
      } catch {
        json = null;
      }
    }

    const body = pluginTokenRequestSchema.safeParse(json);

    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { rotate?: boolean }" },
        400,
      );
    }

    const token = await plugins.httpToken(context.req.param("id"), {
      rotate: body.data.rotate,
    });

    if (token === undefined) {
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    }

    return context.json({ ok: true, token });
  });

  if (upgradePluginWebSocket !== undefined) {
    app.get("/plugins/:id/http/*", (context, next) =>
      context.req.header("upgrade")?.toLowerCase() === "websocket"
        ? upgradePluginWebSocket(context, next)
        : next(),
    );
  }

  app.all("/plugins/:id/http/*", async (context) => {
    const id = context.req.param("id");
    const subPath = pluginHttpSubPath(context, id);
    const lookup = plugins.getHttpRoute(id, context.req.method, subPath);

    if (lookup.outcome !== "found") {
      const failure = formatWireLookupFailure(
        lookup,
        id,
        `plugin "${id}" has no ${context.req.method} route for "${subPath}"`,
      );

      return context.json({ ok: false, error: failure.error }, failure.status);
    }

    assertMultiUserPluginForMember(context, lookup.owner);

    const auth = lookup.value.auth;

    let problem: WireAuthProblem | null;

    switch (auth) {
      case "local":
        problem = localAuthProblem(context, deps);
        break;
      case "local-binary":
        problem = localBinaryAuthProblem(context, deps);
        break;
      case "token":
        problem = await tokenAuthProblem(context, plugins, id);
        break;
      case "none":
        problem = null;
        break;
      default: {
        const _exhaustive: never = auth;

        return context.json(
          {
            ok: false,
            error: `Unsupported HTTP auth mode: ${String(_exhaustive)}`,
          },
          403,
        );
      }
    }

    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }

    if (
      id === "team-chat" &&
      (subPath.startsWith("/slack-import/upload-") ||
        subPath.startsWith("/slack-export/"))
    ) {
      assertInteractiveOwnerForSlackImport(
        context,
        subPath.startsWith("/slack-export/")
          ? "export Slack workspace archives"
          : "upload Slack import archives",
      );
    }

    const fresh = plugins.getHttpRoute(id, context.req.method, subPath);

    if (fresh.outcome !== "found" || fresh.value.auth !== auth) {
      return context.json(
        {
          ok: false,
          error: `plugin "${id}" reloaded during the request — retry`,
        },
        503,
      );
    }

    const callerPrincipal = getOptionalRequestPrincipal(context);

    if (callerPrincipal !== null) {
      context.set(
        OMNYO_HTTP_CALLER_USER_CONTEXT_KEY as never,
        callerPrincipal as never,
      );
    }

    const callerResolution = plugins.resolveRpcCaller(
      context.req.header(PLUGIN_RPC_CALLER_HEADER),
    );

    if (!callerResolution.ok)
      return context.json(
        { ok: false, error: "Invalid plugin caller credential" },
        403,
      );
    context.set(
      OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY as never,
      getRequestCallerSurface(context, callerResolution.caller) as never,
    );

    if (
      callerResolution.caller.kind === "client" &&
      (auth === "local" || auth === "local-binary")
    ) {
      context.set(
        OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY as never,
        (() => humanActionContext(context)) as never,
      );
    }

    if (id === "account-pool" && context.req.method === "POST") {
      context.set(
        "omnyoPoolTraffic" as never,
        poolTrafficContext(
          deps.db,
          getGateAuthKind(context) === "machine",
        ) as never,
      );
    }

    if (
      id === "account-pool" &&
      subPath === "/v1/responses/history" &&
      deps.config.dataDir
    ) {
      context.set(
        "omnyoSubmittedImage" as never,
        submittedImageResolver(deps.db, deps.config.dataDir) as never,
      );
    }

    return plugins.invokeHttpRoute(fresh.owner, fresh.value, context);
  });

  app.post("/plugins/:id/rpc/:method", async (context) => {
    const id = context.req.param("id");
    const method = context.req.param("method");
    context.header("Cache-Control", "no-store");

    if (
      getGateAuthKind(context) === "machine" &&
      MACHINE_FORBIDDEN_PLUGIN_RPCS.get(id)?.has(method) === true
    ) {
      throw new ApiError(
        403,
        "machine_host_management_forbidden",
        `Machine credentials cannot invoke ${id}/${method}`,
      );
    }

    if (
      id === "team-chat" &&
      MACHINE_FORBIDDEN_PLUGIN_RPCS.get("team-chat")?.has(method) === true
    ) {
      assertInteractiveOwnerForSlackImport(context, `invoke ${id}/${method}`);
    }

    const problem = localAuthProblem(context, deps);

    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }

    const callerResolution = plugins.resolveRpcCaller(
      context.req.header(PLUGIN_RPC_CALLER_HEADER),
    );

    if (!callerResolution.ok) {
      return context.json(
        {
          ok: false,
          error: `the ${PLUGIN_RPC_CALLER_HEADER} token isn't a running plugin's caller token`,
        },
        403,
      );
    }

    const rawBody = await context.req.text();
    let input: unknown;

    if (rawBody.length > 0) {
      try {
        input = JSON.parse(rawBody);
      } catch {
        return context.json(
          {
            ok: false,
            error: {
              code: "invalid_json",
              message: "request body must be JSON (the rpc input)",
            },
          },
          400,
        );
      }
    }

    let lookup = plugins.getRpcHandler(id, method);

    if (
      ((id === "team-chat" &&
        (method === "bootstrap" || method === "attention.list")) ||
        (id === "canvas" && method === "project.actions") ||
        (id === "omnyo--chat-importer" &&
          (method === "live" || method === "readLive"))) &&
      callerResolution.caller.kind === "client" &&
      lookup.outcome === "not-running" &&
      lookup.status === "starting"
    ) {
      const signal = AbortSignal.any([
        context.req.raw.signal,
        AbortSignal.timeout(id === "team-chat" ? 8_000 : 3_000),
      ]);

      await plugins.waitForPluginStartup(id, signal);

      if (
        !signal.aborted ||
        (id === "team-chat" && !context.req.raw.signal.aborted)
      ) {
        lookup = plugins.getRpcHandler(id, method);
      }

      if (
        id === "team-chat" &&
        lookup.outcome === "not-running" &&
        lookup.status === "starting"
      ) {
        return context.json(
          {
            ok: false,
            error: {
              code: "plugin_starting",
              message: "Team Chat is starting",
            },
          },
          503,
        );
      }
    }

    if (lookup.outcome !== "found") {
      const failure = formatWireLookupFailure(
        lookup,
        id,
        `plugin "${id}" has no rpc method "${method}"`,
      );

      return context.json(
        {
          ok: false,
          error:
            lookup.outcome === "not-found"
              ? { code: "unknown_method", message: failure.error }
              : failure.error,
        },
        failure.status,
      );
    }

    assertMultiUserPluginForMember(context, lookup.owner);

    const outcome = await plugins.invokeRpcHandler(
      lookup.owner,
      method,
      lookup.value,
      input,
      callerResolution.caller,
      context.req.raw.signal,
      getRequestPrincipal(context),
      getRequestCallerSurface(context, callerResolution.caller),
      () => humanActionContext(context),
      getLaunchingThreadId(context),
    );

    if (!outcome.ok) {
      return context.json(
        { ok: false, error: outcome.error },
        outcome.error.code === "invalid_input" ? 400 : 500,
      );
    }

    deps.telemetry?.capture({
      name: "feature_used",
      properties: { feature: "plugin_rpc" },
    });
    deps.telemetry?.capture({
      name: "plugin_lifecycle",
      properties: {
        plugin: normalizeOfficialPluginId(id),
        action: "used",
      },
    });

    return context.json({ ok: true, result: outcome.result });
  });
}
