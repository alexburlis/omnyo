import { readdir, readFile, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { type IncomingMessage, type Server, createServer } from "node:http";
import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type SecureContext, TLSSocket, createSecureContext } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RequestError, getRequestListener } from "@hono/node-server";
import {
  CERTIFICATE_DIRECTORY,
  type CertificateIssuer,
  type CertificateIssuerSetup,
  type CertificateManager,
  type CertificateMaterial,
  type CertificateStore,
  type StoredCertificate,
  certificateDomains,
  createCertificateManager,
  createFileCertificateStore,
} from "./acme.js";
import { createCloudflareAcmeIssuer } from "./acme-issuer.js";
import { startCertificateRenewal } from "./acme-renewal.js";
import { createAccountApp } from "./account/routes.js";
import { createRelayAuth } from "./auth/index.js";
import { BACKUP_DIRECTORY, startBackupSchedule } from "./backup.js";
import { findLabelViolations, runRelayCommand } from "./cli.js";
import { type RelayConfig, parseRelayConfig } from "./config.js";
import {
  type ClientIpSource,
  RELAY_RESTART_CLOSE_CODE,
  RELAY_RESTART_CLOSE_REASON,
  type RelayDeps,
  type RelayLogger,
} from "./contracts.js";
import { openRelayDatabase } from "./db.js";
import { EGRESS_FLUSH_INTERVAL_MS, createEgressCounter } from "./egress.js";
import { type Gate, createGate } from "./gate/gate.js";
import { AUTHORIZE_PATH } from "./gate/handshake.js";
import { classifyHost } from "./gate/host.js";
import { type GateNodeHandlers, createGateNodeHandlers } from "./gate/node.js";
import { gateErrorPage } from "./gate/pages.js";
import { createPublicAssetStore } from "./gate/public-asset-store.js";
import {
  createRevocationJournal,
  replayRevocationJournal,
  revocationJournalPath,
  startJournalMaintenance,
} from "./gate/revocation.js";

import { createJsonLogger } from "./log.js";
import {
  type MigrationDirectories,
  bundledMigrationDirectories,
} from "./migrations.js";
import {
  createClientIpSource,
  prepareIncomingClientIp,
} from "./net/client-ip.js";
import {
  type ConnectionBounds,
  DEFAULT_CONNECTION_BOUNDS,
  boundHttpConnections,
  boundTlsHandshake,
  createClientConnectionLimit,
  throttledCount,
} from "./net/connection-bounds.js";
import {
  type EdgeRequest,
  type PlainResponse,
  RelayServerResponse,
  badRequestResponse,
  writeBadRequest,
} from "./net/edge-responses.js";
import { EDGE_ALPN_PROTOCOLS, createHttp2Edge } from "./net/http2.js";
import {
  bindProxiedClient,
  createProxyProtocolServer,
} from "./net/proxy-protocol.js";
import { startPruneJob } from "./prune.js";
import { createRelayRateLimiters } from "./rate-limit.js";
import { createTunnelRegistry } from "./tunnel/registry.js";
import { reportUsage } from "./usage/report.js";
import { createUsageCollector } from "./usage/collector.js";

export { REVOCATION_JOURNAL_FILE } from "./gate/revocation.js";

export { RelayServerResponse } from "./net/edge-responses.js";

export const HEALTH_PATH = "/healthz";

export const LOCK_FILE = "relay.lock";

export const SHUTDOWN_GRACE_MS = 2_000;

const CONNECTION_REFUSAL_LOG_INTERVAL_MS = 60_000;

const HEALTH_HOST = "127.0.0.1";

const IN_MEMORY_DATABASE = ":memory:";

const USAGE_DATABASE_FILE = "usage-collector.db";

const USAGE_MAINTAIN_INTERVAL_MS = 60 * 60 * 1_000;

const RELAY_PQ_ECDH_CURVE = "X25519MLKEM768:X25519:P-256:P-384";

const RELAY_CLASSICAL_ECDH_CURVE = "X25519:P-256:P-384";

let resolvedRelayEcdhCurve: string | null = null;

export function resolveRelayEcdhCurve(): string {
  if (resolvedRelayEcdhCurve !== null) {
    return resolvedRelayEcdhCurve;
  }

  try {
    createSecureContext({
      minVersion: "TLSv1.2",
      ecdhCurve: RELAY_PQ_ECDH_CURVE,
    });

    resolvedRelayEcdhCurve = RELAY_PQ_ECDH_CURVE;
  } catch {
    resolvedRelayEcdhCurve = RELAY_CLASSICAL_ECDH_CURVE;
  }

  return resolvedRelayEcdhCurve;
}

export function createRelaySecureContext(
  material: CertificateMaterial,
): SecureContext {
  return createSecureContext({
    ...material,
    minVersion: "TLSv1.2",
    ecdhCurve: resolveRelayEcdhCurve(),
  });
}

export type RelayHealthState = "starting" | "live" | "stopping";

export interface SingleWriterLock {
  verify(): Promise<void>;
}

export class RelayStartupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RelayStartupError";
  }
}

export function flockSingleWriterLock(
  lockPath: string,
  procSelf = "/proc/self",
): SingleWriterLock {
  return {
    async verify() {
      try {
        const lock = await stat(lockPath, { bigint: true });
        const descriptors = join(procSelf, "fd");

        for (const fd of await readdir(descriptors)) {
          try {
            const file = await stat(join(descriptors, fd), { bigint: true });

            if (file.dev !== lock.dev || file.ino !== lock.ino) continue;
            const info = await readFile(join(procSelf, "fdinfo", fd), "utf8");

            for (const match of info.matchAll(
              /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+(\d+)\s+\S+\s+0\s+EOF$/gmu,
            )) {
              if (Number(match[1]) === process.pid) return;
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
      } catch (error) {
        throw new RelayStartupError(
          `Cannot verify the inherited single-writer lock ${lockPath}`,
          { cause: error },
        );
      }

      throw new RelayStartupError(
        `This process does not own ${lockPath}. Start the relay as: flock -F -n ${lockPath} node dist/main.js`,
      );
    },
  };
}

export interface StartRelayOptions {
  env: Readonly<Record<string, string | undefined>>;
  migrations: MigrationDirectories;
  lock(lockPath: string): SingleWriterLock;
  certificates(directory: string): CertificateStore;
  certificateIssuer?(setup: CertificateIssuerSetup): CertificateIssuer;
  log: RelayLogger;
  now?: () => number;
  connectionBounds?: Readonly<ConnectionBounds>;
}

export interface RunningRelay {
  config: RelayConfig;
  publicPort: number;
  healthPort: number;
  state(): RelayHealthState;
  setCertificate(material: CertificateMaterial): void;
  shutdown(): Promise<void>;
}

function listen(
  server: NetServer,
  port: number,
  host?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen({ port, host }, () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function closeServer(server: NetServer): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();

      return;
    }

    server.close(() => resolve());
  });
}

function pathOf(rawTarget: string | undefined): string {
  const target = rawTarget ?? "/";
  const query = target.indexOf("?");

  return query === -1 ? target : target.slice(0, query);
}

function healthBody(state: RelayHealthState): { status: number; body: string } {
  return state === "live"
    ? { status: 200, body: "live\n" }
    : { status: 503, body: `${state}\n` };
}

function writeHealth(
  request: Pick<IncomingMessage, "method">,
  response: PlainResponse,
  state: RelayHealthState,
): void {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD", connection: "close" });
    response.end();

    return;
  }

  const { status, body } = healthBody(state);
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });

  if (request.method === "HEAD") response.end();
  else response.end(body);
}

function createHealthServer(state: () => RelayHealthState): Server {
  return createServer((request, response) => {
    if (pathOf(request.url) !== HEALTH_PATH) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found\n");

      return;
    }

    writeHealth(request, response, state());
  });
}

export function signInUrlFor(appUrl: string, returnTo: string): string {
  const origin = new URL(appUrl).origin;
  const target = new URL(returnTo);

  if (target.origin !== origin) {
    throw new RelayStartupError("Sign-in can only return to the relay apex");
  }

  return `${origin}/sign-in?next=${encodeURIComponent(`${target.pathname}${target.search}`)}`;
}

function createPublicHandlers(input: {
  config: RelayConfig;
  gate: Gate;
  accountFetch: (request: Request) => Response | Promise<Response>;
  usageCollector: ReturnType<typeof createUsageCollector>;
  clientIp: ClientIpSource;
  log: RelayLogger;
  state: () => RelayHealthState;
}): GateNodeHandlers {
  const { config, clientIp, log } = input;
  const gateHandlers = createGateNodeHandlers(input.gate, clientIp, log);

  const accountListener = getRequestListener(
    (request) => input.accountFetch(request),
    {
      errorHandler: (error) => {
        if (error instanceof RequestError) return badRequestResponse();

        log.error("apex.failure", {
          error: error instanceof Error ? error.name : "unknown",
        });

        return gateErrorPage();
      },
    },
  );

  function isApex(incoming: EdgeRequest): boolean {
    return (
      classifyHost(incoming.headers.host ?? "", {
        baseDomain: config.baseDomain,
        appUrl: config.appUrl,
      }).kind === "apex"
    );
  }

  return {
    request(incoming, outgoing) {
      const path = pathOf(incoming.url);

      if (!isApex(incoming) || path === AUTHORIZE_PATH) {
        gateHandlers.request(incoming, outgoing);

        return;
      }

      if (path === HEALTH_PATH) {
        writeHealth(incoming, outgoing, input.state());

        return;
      }

      if (path.startsWith("/metrics/")) {
        void input.usageCollector.respond(incoming, outgoing);

        return;
      }

      if (prepareIncomingClientIp(incoming, clientIp) === null) {
        log.warn("apex.client_ip_missing", { mode: clientIp.mode });
        writeBadRequest(outgoing);

        return;
      }

      void accountListener(incoming, outgoing);
    },
    upgrade: gateHandlers.upgrade,
  };
}

function trackSockets(server: NetServer, sockets: Set<Socket>): void {
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
}

async function drainSockets(
  sockets: Set<Socket>,
  graceMs: number,
): Promise<void> {
  const deadline = Date.now() + graceMs;

  while (sockets.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  for (const socket of sockets) socket.destroy();
}

export async function unwindRelay(
  cleanup: Array<() => void | Promise<void>>,
): Promise<void> {
  const errors: unknown[] = [];

  while (cleanup.length > 0) {
    const step = cleanup.pop()!;

    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 1) throw errors[0];

  if (errors.length > 1)
    throw new AggregateError(
      errors,
      "Multiple errors while stopping the relay",
      { cause: errors[0] },
    );
}

export async function startRelay(
  options: StartRelayOptions,
): Promise<RunningRelay> {
  const { log } = options;
  const now = options.now ?? Date.now;
  const bounds = options.connectionBounds ?? DEFAULT_CONNECTION_BOUNDS;
  const config = parseRelayConfig(options.env);

  if (config.databasePath === IN_MEMORY_DATABASE) {
    throw new RelayStartupError(
      "DATABASE_PATH must name a file on the data volume",
    );
  }

  const dataDirectory = dirname(config.databasePath);
  let state: RelayHealthState = "starting";
  const health = createHealthServer(() => state);
  const healthPort = await listen(health, config.healthPort, HEALTH_HOST);

  const cleanup: Array<() => void | Promise<void>> = [
    () => closeServer(health),
  ];

  try {
    await options.lock(join(dataDirectory, LOCK_FILE)).verify();

    const database = openRelayDatabase(
      config.databasePath,
      options.migrations,
      now,
    );

    cleanup.push(() => database.close());

    const usageDatabase = new DatabaseSync(
      join(dataDirectory, USAGE_DATABASE_FILE),
    );

    cleanup.push(() => usageDatabase.close());
    const usageCollector = createUsageCollector(usageDatabase, now);
    usageCollector.maintain();

    const excludedUserId = options.env.OMNYO_USAGE_EXCLUDED_USER_ID?.trim();

    const report = () =>
      reportUsage(
        options.env.OMNYO_USAGE_POSTHOG_TOKEN,
        usageDatabase,
        database.sqlite,
        now(),
        log,
        excludedUserId,
      );

    const usageMaintainTimer = setInterval(() => {
      usageCollector.maintain();
      void report();
    }, USAGE_MAINTAIN_INTERVAL_MS);

    usageMaintainTimer.unref();
    cleanup.push(() => clearInterval(usageMaintainTimer));
    log.info("relay.migrations_applied", {
      connectDb: database.applied.connectDb.length,
      relayLocal: database.applied.relayLocal.length,
    });

    const journal = createRevocationJournal(
      revocationJournalPath(config.databasePath),
    );

    const replay = replayRevocationJournal(database.db, journal);

    log.info("relay.journal_replayed", { ...replay });
    cleanup.push(
      startJournalMaintenance({ db: database.db, journal, log, now }),
    );

    const unanswered = findLabelViolations(database.sqlite).filter(
      (violation) => !violation.answers,
    );

    if (unanswered.length > 0) {
      log.warn("relay.reserved_labels_held", {
        count: unanswered.length,
        labels: unanswered.map((violation) => violation.label).join(","),
      });
    }

    cleanup.push(startPruneJob({ db: database.db, log, now }));
    cleanup.push(
      startBackupSchedule({
        sqlite: database.sqlite,
        directory: join(dataDirectory, BACKUP_DIRECTORY),
        pushUrl: config.backupPushUrl,
        log,
        now,
      }),
    );

    let secureContext: SecureContext | null = null;

    let certificates: {
      manager: CertificateManager;
      current: StoredCertificate;
    } | null = null;

    if (config.edge.clientIpSource === "proxy-protocol") {
      const store = options.certificates(
        join(dataDirectory, CERTIFICATE_DIRECTORY),
      );

      const issuer = (options.certificateIssuer ?? createCloudflareAcmeIssuer)({
        store,
        acme: config.edge.acme,
        log,
      });

      const manager = createCertificateManager({
        store,
        domains: certificateDomains(config.baseDomain),
        directoryUrl: config.edge.acme.directoryUrl,
        issuer,
        log,
        now,
        redactions: [config.edge.acme.cloudflareDnsToken],
      });

      const current = await manager.ensure();
      secureContext = createRelaySecureContext(current.material);
      certificates = { manager, current };
    }

    const swapCertificate = (material: CertificateMaterial) => {
      secureContext = createRelaySecureContext(material);
    };

    const tunnels = createTunnelRegistry({
      database,
      log,
      maxBufferedBytes: config.maxBufferedBytes,
      now,
    });

    const egress = createEgressCounter({
      sqlite: database.sqlite,
      capBytes: config.userEgressBytesPerMonth,
      adminUserId: config.egressAdminUserId,
      now,
    });

    const egressTimer = setInterval(
      () => egress.flush(),
      EGRESS_FLUSH_INTERVAL_MS,
    );

    egressTimer.unref();
    cleanup.push(() => {
      clearInterval(egressTimer);
      egress.flush();
    });

    const relayAuth = createRelayAuth(config, database);
    const clientIp = createClientIpSource(config.edge);
    const rateLimits = createRelayRateLimiters(now);

    const deps: RelayDeps = {
      config,
      database,
      tunnels,
      clientIp,
      rateLimits,
      egress,
      auth: relayAuth.service,
      log,
      now,
    };

    const publicAssets = createPublicAssetStore({
      bundleDir: join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "public-assets",
      ),
      dataDir: join(dataDirectory, "public-assets"),
    });

    const gate = createGate({
      ...(excludedUserId &&
      options.env.OMNYO_USAGE_POSTHOG_TOKEN?.trim() &&
      database.sqlite
        .prepare("SELECT 1 FROM user WHERE id=?")
        .get(excludedUserId)
        ? {
            connectUsage: {
              excludedUserId,
              record: usageCollector.recordConnectSession,
            },
          }
        : {}),
      deps,
      journal,
      publicAssets,
      signInUrl: (returnTo) => signInUrlFor(config.appUrl, returnTo),
    });

    const account = createAccountApp({
      recordShareRevocation: (entry) => journal.append(entry),
      config,
      database,
      tunnels,
      revocations: {
        async record(revocation) {
          await journal.append({ ...revocation, at: now() });
          gate.sweep();
        },
      },
      rateLimits,
      auth: relayAuth.service,
      log,
      now,
      publicAssets,
    });

    const handlers = createPublicHandlers({
      config,
      gate,
      accountFetch: (request) => account.fetch(request),
      usageCollector,
      clientIp,
      log,
      state: () => state,
    });

    const sockets = new Set<Socket>();

    const publicServer = createServer(
      { ServerResponse: RelayServerResponse },
      handlers.request,
    );

    publicServer.on("upgrade", handlers.upgrade);
    const activity = boundHttpConnections(publicServer, bounds);
    trackSockets(publicServer, sockets);
    const http2Edge = createHttp2Edge({ request: handlers.request, bounds });

    const reportRefusals = (reason: string) =>
      throttledCount({
        now,
        intervalMs: CONNECTION_REFUSAL_LOG_INTERVAL_MS,
        report: (refused) =>
          log.warn("edge.connection_rejected", { reason, refused }),
      });

    let listener: NetServer = publicServer;
    let listenerCapacity = bounds.maxConnections;
    const refusedOverall = reportRefusals("connection-limit");

    if (config.edge.clientIpSource === "proxy-protocol") {
      const perClient = createClientConnectionLimit(
        bounds.maxConnectionsPerClient,
        bounds.maxConnections,
      );

      listenerCapacity = bounds.maxConnections + bounds.maxConnectionsPerClient;
      const refusedPerClient = reportRefusals("client-connection-limit");
      listener = createProxyProtocolServer({
        proxyCidr: config.edge.proxyCidr,
        onSocket(socket, client) {
          if (secureContext === null) {
            socket.destroy();

            return;
          }

          let wrapped: TLSSocket | null = null;

          const admission = perClient.admit(
            socket,
            client.address,
            () =>
              wrapped === null ||
              (activity.idle(wrapped) && http2Edge.idle(wrapped)),
          );

          if (admission !== "admitted") {
            if (admission === "client-limit") refusedPerClient();
            else refusedOverall();
            socket.destroy();

            return;
          }

          const secure = new TLSSocket(socket, {
            isServer: true,
            secureContext,
            ALPNProtocols: [...EDGE_ALPN_PROTOCOLS],
          });

          wrapped = secure;
          bindProxiedClient(secure, client);
          secure.on("error", () => secure.destroy());
          boundTlsHandshake(secure, bounds.tlsHandshakeTimeoutMs);
          secure.once("secure", () => {
            if (secure.alpnProtocol === "h2") http2Edge.attach(secure, client);
            else publicServer.emit("connection", secure);
          });
        },
        onReject(reason, peer) {
          log.warn("edge.connection_rejected", { reason, peer });
        },
      });
      trackSockets(listener, sockets);
    }

    listener.maxConnections = listenerCapacity;
    listener.on("drop", () => refusedOverall());

    const publicPort = await listen(listener, config.port);
    const stopSweep = gate.startRevocationSweep();
    state = "live";
    void report();
    log.info("relay.live", {
      clientIpSource: config.edge.clientIpSource,
      publicPort,
      healthPort,
    });

    if (certificates !== null) {
      const { manager } = certificates;

      const renewal = startCertificateRenewal({
        current: certificates.current,
        renew: () => manager.renew(),
        apply: swapCertificate,
        log,
        now,
      });

      cleanup.push(() => renewal.stop());
      void renewal.check();
    }

    let stopping: Promise<void> | null = null;

    async function shutdown(): Promise<void> {
      state = "stopping";
      stopSweep();
      tunnels.closeAll(RELAY_RESTART_CLOSE_CODE, RELAY_RESTART_CLOSE_REASON);
      listener.close();

      if (listener !== publicServer) publicServer.close();
      publicServer.closeIdleConnections();
      http2Edge.close();
      await drainSockets(sockets, SHUTDOWN_GRACE_MS);
      await unwindRelay(cleanup);
      log.info("relay.stopped", {});
    }

    return {
      config,
      publicPort,
      healthPort,
      state: () => state,
      setCertificate: swapCertificate,
      shutdown() {
        stopping ??= shutdown();

        return stopping;
      },
    };
  } catch (error) {
    try {
      await unwindRelay(cleanup);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Relay startup and cleanup failed",
        { cause: error },
      );
    }

    throw error;
  }
}

function isEntryPoint(moduleUrl: string): boolean {
  const script = process.argv[1];

  if (script === undefined) return false;

  try {
    return pathToFileURL(realpathSync(script)).href === moduleUrl;
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  const log = createJsonLogger((line) => process.stdout.write(line));
  let relay: RunningRelay;

  try {
    relay = await startRelay({
      env: process.env,
      migrations: bundledMigrationDirectories(import.meta.url),
      lock: flockSingleWriterLock,
      certificates: createFileCertificateStore,
      log,
    });
  } catch (error) {
    log.error("relay.startup_failed", {
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }

  const stop = (signal: string) => {
    log.info("relay.stopping", { signal });
    relay.shutdown().then(
      () => process.exit(0),
      (error: unknown) => {
        log.error("relay.shutdown_failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        process.exit(1);
      },
    );
  };

  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));
}

if (isEntryPoint(import.meta.url)) {
  const commandExitCode = await runRelayCommand(process.argv.slice(2), {
    env: process.env,
    stdin: process.stdin,
    stdinIsTerminal: process.stdin.isTTY === true,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    migrations: bundledMigrationDirectories(import.meta.url),
  });

  if (commandExitCode === null) await runCli();
  else process.exitCode = commandExitCode;
}
