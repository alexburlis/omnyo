import fs from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { serve } from "@hono/node-server";
import {
  buildLocalAppOrigins,
  type BuildLocalAppOriginsArgs,
} from "@omnyo/config/local-app-origins";
import {
  formatClientConfigPath,
  normalizeClientServerOrigin,
  parseClientConfig,
  resolveClientSshAuthority,
  type ClientConfig,
} from "@omnyo/config/client-config";
import { assignIfDefined } from "@omnyo/config/objects";
import { RELEASE_VERSION_PATTERN } from "@omnyo/config/release-version";
import {
  healthResponseSchema,
  HOST_DAEMON_PROTOCOL_VERSION,
  openInTargetRequestSchema,
  typedRoutes,
  workspaceOpenTargetsQuerySchema,
  type HostDaemonLocalSchema,
  type OpenInTargetRequest,
  type WorkspaceOpenTarget,
  type WorkspaceOpenTargetsQuery,
} from "@omnyo/host-daemon-contract";
import {
  createWorkspaceOpenTargetRuntime,
  listWorkspaceOpenTargetsWithRuntime,
  openPathInTargetWithRuntime,
  type OpenPathInTargetArgs,
  WorkspaceOpenTargetError,
} from "./local-open-targets/index.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { isFsErrorWithCode } from "./fs-errors.js";
import type { HostDaemonLocalApiConfig } from "./local-api-config.js";
import { resolveHostPlatform } from "./host-platform.js";
import { userExecutableProcessOptions } from "./user-executable-env.js";
import type {
  ProtocolSelfUpdateStatus,
  ProtocolSelfUpdateTarget,
} from "./protocol-self-update.js";
import type { ServerMoveService } from "./server-move/service.js";
import type { PluginHostManager } from "./plugin-host-manager.js";

export interface WorkerManagementStatus {
  managementVersion: 1;
  hostId: string;
  instanceId: string;
  runtimeVersion: string | null;
  protocolVersion: number;
  serverUrl: string;
  connected: boolean;
  automaticUpdates: boolean;
  admission: ReturnType<ServerMoveService["runtimeUpdateStatus"]>;
  pluginBlockers: ReturnType<PluginHostManager["getRuntimeUpdateBlockers"]>;
  update: ProtocolSelfUpdateStatus;
}

const workerUpdateRequestSchema = z
  .object({
    expectedHostId: z.string().min(1).max(200),
    expectedInstanceId: z.string().min(1).max(200),
    target: z
      .object({
        version: z.string().regex(RELEASE_VERSION_PATTERN),
        protocolVersion: z.number().int().positive(),
        artifactDigest: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict(),
  })
  .strict();

type WorkspaceOpenTargetListHandler = (
  query: WorkspaceOpenTargetsQuery,
) => Promise<WorkspaceOpenTarget[]>;

type OpenInTargetHandler = (request: OpenPathInTargetArgs) => Promise<void>;

interface StartLocalApiServerOptions {
  dataDir?: string;
  hostId: string;
  localApiConfig: HostDaemonLocalApiConfig;
  serverUrl: string;
  serverPort: number;
  devAppPort?: number;
  appUrl?: string;
  getConnected: () => boolean;
  management?: {
    hostKey: string;
    getStatus: () => WorkerManagementStatus;
    requestUpdate: (
      target: ProtocolSelfUpdateTarget,
    ) => Promise<"failed" | "skipped" | "updated">;
  };
  listWorkspaceOpenTargets?: WorkspaceOpenTargetListHandler;
  openInTarget?: OpenInTargetHandler;
  shellEnv?: () => NodeJS.ProcessEnv;
}

export interface LocalApiServer {
  bindHost: string;
  port: number;
  close(): Promise<void>;
}

interface ClientConfigLoader {
  load(): Promise<ClientConfig>;
}

interface ResolveOpenPathInTargetArgs {
  configLoader: ClientConfigLoader;
  request: OpenInTargetRequest;
}

const CLIENT_CONFIG_CACHE_TTL_MS = 1_000;

const EMPTY_CLIENT_CONFIG: ClientConfig = { servers: {} };

function isLoopbackIpv4(hostname: string): boolean {
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname);

  if (match === null) {
    return false;
  }

  return match.slice(1).every((octet) => Number(octet) <= 255);
}

function isSelfEvidentLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true;
  }

  if (isLoopbackIpv4(normalized)) {
    return true;
  }

  const unbracketed =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;

  if (unbracketed === "::1" || unbracketed === "0:0:0:0:0:0:0:1") {
    return true;
  }

  if (unbracketed.startsWith("::ffff:")) {
    const mapped = unbracketed.slice("::ffff:".length);

    return (
      isLoopbackIpv4(mapped) || /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/u.test(mapped)
    );
  }

  return false;
}

function parseHostHeaderHostname(hostHeader: string): string | null {
  const trimmed = hostHeader.trim();

  if (trimmed.length === 0 || /[\s/@\\]/u.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(`http://${trimmed}`);

    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }

    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedRequestHost(
  hostHeader: string | undefined,
  bindHost: string,
): boolean {
  if (hostHeader === undefined) {
    return false;
  }

  const hostname = parseHostHeaderHostname(hostHeader);

  if (hostname === null) {
    return false;
  }

  return (
    isSelfEvidentLocalHostname(hostname) || hostname === bindHost.toLowerCase()
  );
}

function hasValidManagementBearerToken(
  authorizationHeader: string | undefined,
  hostKey: string,
): boolean {
  const supplied = Buffer.from(authorizationHeader ?? "");
  const expected = Buffer.from(`Bearer ${hostKey}`);

  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

function createClientConfigLoader(
  dataDir: string | undefined,
  nowMs: () => number = Date.now,
): ClientConfigLoader {
  let cache: {
    expiresAtMs: number;
    promise: Promise<ClientConfig>;
  } | null = null;

  return {
    async load(): Promise<ClientConfig> {
      if (dataDir === undefined) {
        return EMPTY_CLIENT_CONFIG;
      }

      const now = nowMs();

      if (cache !== null && cache.expiresAtMs > now) {
        return cache.promise;
      }

      cache = {
        expiresAtMs: now + CLIENT_CONFIG_CACHE_TTL_MS,
        promise: readClientConfig(dataDir),
      };

      return cache.promise;
    },
  };
}

async function readClientConfig(dataDir: string): Promise<ClientConfig> {
  try {
    return parseClientConfig(
      JSON.parse(await fs.readFile(formatClientConfigPath(dataDir), "utf8")),
    );
  } catch (error) {
    if (!isFsErrorWithCode(error, "ENOENT")) {
      throw error;
    }

    return EMPTY_CLIENT_CONFIG;
  }
}

async function isConfiguredClientOrigin(
  origin: string,
  configLoader: ClientConfigLoader,
): Promise<boolean> {
  try {
    const serverOrigin = normalizeClientServerOrigin(origin);
    const config = await configLoader.load();

    return config.servers[serverOrigin] !== undefined;
  } catch {
    return false;
  }
}

async function resolveOpenPathInTargetArgs({
  configLoader,
  request,
}: ResolveOpenPathInTargetArgs): Promise<OpenPathInTargetArgs> {
  if (request.context.kind === "local") {
    return {
      columnNumber: request.columnNumber,
      context: { kind: "local" },
      lineNumber: request.lineNumber,
      path: request.path,
      targetId: request.targetId,
    };
  }

  const serverOrigin = normalizeClientServerOrigin(
    request.context.serverOrigin,
  );

  const config = await configLoader.load();

  const sshAuthority = resolveClientSshAuthority(config, {
    serverOrigin,
    hostId: request.context.hostId,
  });

  if (sshAuthority === null) {
    throw new WorkspaceOpenTargetError({
      code: "remote_mapping_missing",
      message: `No SSH target configured for host ${request.context.hostId} on ${serverOrigin}. Run: omnyo-app client ssh-target set ${serverOrigin} <ssh-target> --host-id ${request.context.hostId}`,
    });
  }

  return {
    columnNumber: request.columnNumber,
    context: {
      kind: "remote-ssh",
      sshAuthority,
    },
    lineNumber: request.lineNumber,
    path: request.path,
    targetId: request.targetId,
  };
}

function workspaceOpenTargetRuntime(options: StartLocalApiServerOptions) {
  return createWorkspaceOpenTargetRuntime({
    ...userExecutableProcessOptions(options.shellEnv?.() ?? {}),
  });
}

export async function startLocalApiServer(
  options: StartLocalApiServerOptions,
): Promise<LocalApiServer> {
  if (
    options.management &&
    !["127.0.0.1", "::1", "localhost"].includes(options.localApiConfig.bindHost)
  ) {
    throw new Error("Worker management requires a loopback local API");
  }

  const app = new Hono();
  const clientConfigLoader = createClientConfigLoader(options.dataDir);

  const originArgs: BuildLocalAppOriginsArgs = {
    serverPort: options.serverPort,
  };

  assignIfDefined({
    key: "appUrl",
    target: originArgs,
    value: options.appUrl,
  });
  assignIfDefined({
    key: "devAppPort",
    target: originArgs,
    value: options.devAppPort,
  });
  const allowedCorsOrigins = new Set<string>(buildLocalAppOrigins(originArgs));

  try {
    allowedCorsOrigins.add(new URL(options.serverUrl).origin);
  } catch {}

  const isAllowedAppOrigin = async (
    origin: string,
    requestUrl: string,
  ): Promise<boolean> => {
    if (
      allowedCorsOrigins.has(origin) ||
      (await isConfiguredClientOrigin(origin, clientConfigLoader))
    ) {
      return true;
    }

    let originUrl: URL;

    try {
      originUrl = new URL(origin);
    } catch {
      return false;
    }

    return (
      isSelfEvidentLocalHostname(originUrl.hostname) &&
      origin === new URL(requestUrl).origin
    );
  };

  app.use("*", async (c, next) => {
    const hostHeader = c.req.header("host");

    if (!isAllowedRequestHost(hostHeader, options.localApiConfig.bindHost)) {
      return c.json(
        { error: `host "${hostHeader ?? ""}" is not a local Omnyo host` },
        403,
      );
    }

    await next();
  });

  app.use(
    "*",
    cors({
      origin: async (origin, context) =>
        (await isAllowedAppOrigin(origin, context.req.url)) ? origin : null,
    }),
  );

  app.get(options.localApiConfig.healthPath, (c) =>
    c.text(healthResponseSchema.parse(options.localApiConfig.healthValue)),
  );
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");

    if (origin !== undefined) {
      if (!(await isAllowedAppOrigin(origin, c.req.url))) {
        return c.json(
          { error: `origin "${origin}" is not a local Omnyo app origin` },
          403,
        );
      }
    } else {
      const referer = c.req.header("referer");

      if (referer !== undefined) {
        let refererOrigin: string | null = null;

        try {
          refererOrigin = new URL(referer).origin;
        } catch {
          refererOrigin = null;
        }

        if (
          refererOrigin === null ||
          !(await isAllowedAppOrigin(refererOrigin, c.req.url))
        ) {
          return c.json(
            { error: `referer "${referer}" is not a local Omnyo app origin` },
            403,
          );
        }
      }
    }

    await next();
  });

  app.use("/management/v1/*", async (c, next) => {
    const management = options.management;

    if (!management)
      return c.json({ error: "Worker management is unavailable" }, 503);

    if (
      !hasValidManagementBearerToken(
        c.req.header("authorization"),
        management.hostKey,
      )
    ) {
      return c.json({ error: "Worker authentication required" }, 401);
    }

    await next();
  });

  app.use("/open-in-target", async (c, next) => {
    if (c.req.method === "POST") {
      const fetchMode = c.req.header("sec-fetch-mode")?.toLowerCase();
      const fetchSite = c.req.header("sec-fetch-site")?.toLowerCase();

      if (
        fetchMode === "no-cors" ||
        (fetchSite === "cross-site" && c.req.header("origin") === undefined)
      ) {
        return c.json(
          {
            error: "Cross-site request to local open-in-target is not allowed",
          },
          403,
        );
      }

      const contentType = c.req.header("content-type")?.toLowerCase() ?? "";

      if (
        contentType !== "application/json" &&
        !contentType.startsWith("application/json;")
      ) {
        return c.json({ error: "Content-Type must be application/json" }, 415);
      }

      const authorization = c.req.header("authorization");

      if (
        authorization !== undefined &&
        options.management !== undefined &&
        !hasValidManagementBearerToken(
          authorization,
          options.management.hostKey,
        )
      ) {
        return c.json({ error: "Worker authentication required" }, 401);
      }
    }

    await next();
  });

  app.get("/management/v1/status", (c) =>
    c.json(options.management!.getStatus()),
  );
  app.post("/management/v1/update", async (c) => {
    const payload = workerUpdateRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );

    if (!payload.success)
      return c.json({ error: "Invalid worker update request" }, 400);
    const management = options.management!;
    const current = management.getStatus();

    if (
      payload.data.expectedHostId !== options.hostId ||
      payload.data.expectedInstanceId !== current.instanceId
    ) {
      return c.json({ error: "Worker instance changed" }, 409);
    }

    const result = await management.requestUpdate(payload.data.target);

    return c.json({ result, status: management.getStatus() });
  });

  const { get, post } = typedRoutes<HostDaemonLocalSchema>(app);
  const platform = resolveHostPlatform();

  get("/status", (c) =>
    c.json({
      hostId: options.hostId,
      connected: options.getConnected(),
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      serverUrl: options.serverUrl,
      supportsNativeFolderPicker: platform === "darwin",
      platform,
    }),
  );

  get(
    "/workspace-open-targets",
    workspaceOpenTargetsQuerySchema,
    async (c, query) =>
      c.json({
        targets: await (
          options.listWorkspaceOpenTargets ??
          ((query) =>
            listWorkspaceOpenTargetsWithRuntime(
              workspaceOpenTargetRuntime(options),
              query,
            ))
        )(query),
      }),
  );

  post("/open-in-target", openInTargetRequestSchema, async (c, payload) => {
    try {
      await (
        options.openInTarget ??
        ((args) =>
          openPathInTargetWithRuntime(
            args,
            workspaceOpenTargetRuntime(options),
          ))
      )(
        await resolveOpenPathInTargetArgs({
          configLoader: clientConfigLoader,
          request: payload,
        }),
      );
    } catch (error) {
      if (error instanceof WorkspaceOpenTargetError) {
        throw new HTTPException(400, { message: error.message });
      }

      throw error;
    }

    return c.json({});
  });

  let boundServer: {
    server: ReturnType<typeof serve>;
    port: number;
  };

  try {
    boundServer = await new Promise<{
      server: ReturnType<typeof serve>;
      port: number;
    }>((resolve, reject) => {
      const s = serve(
        {
          fetch: app.fetch,
          port: options.localApiConfig.port,
          hostname: options.localApiConfig.bindHost,
        },
        (info) => resolve({ server: s, port: info.port }),
      );

      s.on("error", reject);
    });
  } catch (error) {
    if (isFsErrorWithCode(error, "EADDRINUSE")) {
      throw new Error(
        `Host daemon local API port ${options.localApiConfig.port} is already in use on ${options.localApiConfig.bindHost}. Choose another port with --host-daemon-port <port>.`,
        { cause: error },
      );
    }

    throw error;
  }

  const { server, port: boundPort } = boundServer;

  return {
    bindHost: options.localApiConfig.bindHost,
    port: boundPort,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);

            return;
          }

          resolve();
        });
      });
    },
  };
}
