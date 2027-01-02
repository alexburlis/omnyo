import {
  deleteDaemonEventReceiptsForOtherInstances,
  getLatestSessionForHost,
  getHost,
  listRetiredLoadedEnvironmentIdsOnHost,
  openSession,
  upsertHost,
  updateHost,
} from "@omnyo/db";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  MACHINE_ROUTE_PROBE,
  MACHINE_ROUTE_RECEIPT,
  MACHINE_DIRECT_ORIGIN,
  hostDaemonProjectAttachmentContentQuerySchema,
  hostDaemonSessionOpenRequestSchema,
  SERVER_MOVED_ERROR_CODE,
  typedRoutes,
  type HostDaemonInternalSchema,
  type ServerMovedErrorDetails,
} from "@omnyo/host-daemon-contract";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { MACHINE_PING_MS, machineMetricsSchema } from "@omnyo/domain";
import type { AppDeps } from "../types.js";
import { HEARTBEAT_INTERVAL_MS, LEASE_TIMEOUT_MS } from "../constants.js";
import { ApiError } from "../errors.js";
import { audienceForHost } from "../ws/audience.js";
import { requirePublicThreadEnvironment } from "../services/lib/entity-lookup.js";
import {
  assertAuthenticatedHostMatches,
  getAuthenticatedDaemon,
} from "./auth.js";
import { requireAuthenticatedDaemonSession } from "./session-state.js";
import {
  offerMachineRoute,
  isDirectAccessHeld,
} from "../services/machines/direct-access-state.js";
import { offerLanEndpoint } from "../services/machines/lan-listener.js";
import {
  LAN_CAPABILITY,
  LAN_SESSION_HEADER,
} from "@omnyo/process-utils/lan-route";
import { isServerMachineHost } from "../services/hosts/primary-host.js";
import { issueImageTicket } from "../services/projects/submitted-images.js";
import { readAttachment } from "../services/projects/attachments.js";
import { handleHostSessionOpened } from "./session-owner-side-effects.js";
import { resolveReportedConnectMachineId } from "./hosts.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import { HostDiagnosticsPolicySync } from "../services/hosts/host-diagnostics-policy-sync.js";
import { HostEnvironmentSync } from "../services/hosts/host-environment-sync.js";
import { forgetDaemonEventReceiptsForOtherInstances } from "../services/hosts/event-receipt-watermarks.js";

const sessionOpenCompatibilitySchema = z
  .object({
    hostId: z.string().min(1),
    protocolVersion: z.number().int().positive(),
  })
  .passthrough();

export interface ServerMoveSessionGate {
  movedTo(): ServerMovedErrorDetails | null;
  pendingMoveId(): string | null;
  sessionOpened(hostId: string): Promise<void>;
}

function invalidSessionOpenRequest(message: string): ApiError {
  return new ApiError(400, "invalid_request", message);
}

function sessionOpenValidationMessage(error: z.ZodError): string {
  const issue = error.issues[0];

  if (issue?.code === "invalid_type" && issue.input === undefined) {
    return "Required";
  }

  return issue?.message ?? "Invalid request";
}

export function registerInternalSessionRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: PluginService,
  serverMove: ServerMoveSessionGate,
): void {
  const machineEnvironment = new HostEnvironmentSync(deps);
  const diagnosticsPolicy = new HostDiagnosticsPolicySync(deps);

  const { get } = typedRoutes<HostDaemonInternalSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const pingSchema = z.strictObject({
    instanceId: z.string().min(1).max(128),
    metrics: machineMetricsSchema.nullable(),
    ageMs: z
      .number()
      .int()
      .min(0)
      .max(2 * MACHINE_PING_MS)
      .default(0),
  });

  app.post("/machine-health", bodyLimit({ maxSize: 4096 }), async (context) => {
    const { hostId } = getAuthenticatedDaemon(context);

    const ping = pingSchema.safeParse(
      await context.req.json().catch(() => null),
    );

    if (!ping.success)
      throw new ApiError(400, "invalid_request", "Invalid machine sample");

    const latest = getLatestSessionForHost(deps.db, { hostId });

    if (!latest || latest.instanceId !== ping.data.instanceId)
      throw new ApiError(409, "inactive_instance", "Machine instance changed");
    deps.hub.machineHealth.ping(
      hostId,
      ping.data.metrics,
      Date.now(),
      ping.data.ageMs,
    );

    return context.body(null, 204);
  });

  app.get("/session/lan", async (context) => {
    const { hostId } = getAuthenticatedDaemon(context);
    const sessionId = context.req.header(LAN_SESSION_HEADER);

    if (
      !sessionId ||
      isDirectAccessHeld(deps, hostId) ||
      serverMove.pendingMoveId() ||
      serverMove.movedTo() ||
      getHost(deps.db, hostId)?.phase !== "active"
    )
      return context.body(null, 403);

    const session = requireAuthenticatedDaemonSession({
      context,
      db: deps.db,
      sessionId,
    });

    if (
      session.leaseExpiresAt <= Date.now() ||
      deps.hub.getDaemonSessionIdForHost(hostId) !== sessionId
    )
      return context.body(null, 403);
    context.header("cache-control", "no-store");

    return context.json(
      await offerLanEndpoint(deps, isServerMachineHost(deps, hostId)),
    );
  });

  app.post("/session/open", async (context) => {
    const pendingMoveId = serverMove.pendingMoveId();

    if (pendingMoveId !== null) {
      throw new ApiError(
        503,
        "server_move_pending",
        "This server is finishing a move and doesn't accept machines yet",
        { details: { moveId: pendingMoveId }, retryable: true },
      );
    }

    const movedTo = serverMove.movedTo();

    if (movedTo !== null) {
      throw new ApiError(
        410,
        SERVER_MOVED_ERROR_CODE,
        `This Omnyo server moved to ${movedTo.toHostName} (${movedTo.serverUrl})`,
        { details: movedTo, retryable: false },
      );
    }

    const input: unknown = await context.req.json().catch(() => {
      throw invalidSessionOpenRequest("Invalid JSON request body");
    });

    const compatibility = sessionOpenCompatibilitySchema.safeParse(input);

    if (!compatibility.success) {
      throw invalidSessionOpenRequest(
        sessionOpenValidationMessage(compatibility.error),
      );
    }

    const daemon = getAuthenticatedDaemon(context);
    assertAuthenticatedHostMatches(daemon, {
      hostId: compatibility.data.hostId,
    });

    if (compatibility.data.protocolVersion !== HOST_DAEMON_PROTOCOL_VERSION) {
      updateHost(deps.db, deps.hub, daemon.hostId, {
        lastRejectedProtocolVersion: compatibility.data.protocolVersion,
      });
      const retryUpdate = deps.hub.takeHostProtocolUpdateRetry(daemon.hostId);
      deps.hub.notifyHost(
        daemon.hostId,
        ["host-disconnected"],
        audienceForHost(deps.db, daemon.hostId),
      );
      deps.logger.error(
        {
          hostId: daemon.hostId,
          daemonProtocolVersion: compatibility.data.protocolVersion,
          serverProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        },
        "Rejecting daemon session: protocol version mismatch",
      );
      throw new ApiError(
        400,
        "protocol_version_mismatch",
        `Daemon protocol version ${compatibility.data.protocolVersion} does not match server protocol version ${HOST_DAEMON_PROTOCOL_VERSION}`,
        {
          details: {
            retryUpdate,
            serverProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
          },
        },
      );
    }

    const parsed = hostDaemonSessionOpenRequestSchema.safeParse(input);

    if (!parsed.success) {
      throw invalidSessionOpenRequest(
        sessionOpenValidationMessage(parsed.error),
      );
    }

    const payload = parsed.data;

    const host = getHost(deps.db, daemon.hostId);

    if (host?.phase === "suspending" || host?.phase === "suspended") {
      throw new ApiError(
        409,
        "machine_suspended",
        "Machine daemon sessions are disabled while the machine is suspending or suspended",
      );
    }

    if (!plugins.isHostArtifactReconciliationReady()) {
      throw new ApiError(
        503,
        "plugin_generations_initializing",
        "Plugin generation reconciliation is still initializing",
        { retryable: true },
      );
    }

    const previousSession = getLatestSessionForHost(deps.db, {
      hostId: daemon.hostId,
    });

    const connectMachineId = resolveReportedConnectMachineId(context);
    upsertHost(deps.db, deps.hub, {
      ...(connectMachineId !== undefined ? { connectMachineId } : {}),
      id: daemon.hostId,
      name: payload.hostName,
      platform: payload.platform,
    });
    updateHost(deps.db, deps.hub, daemon.hostId, {
      lastRejectedProtocolVersion: null,
    });

    const session = openSession(deps.db, {
      hostId: daemon.hostId,
      instanceId: payload.instanceId,
      hostName: payload.hostName,
      dataDir: payload.dataDir,
      protocolVersion: payload.protocolVersion,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      leaseTimeoutMs: LEASE_TIMEOUT_MS,
    });

    if (previousSession && previousSession.instanceId !== payload.instanceId)
      deps.hub.machineHealth.replaced(daemon.hostId);

    const receiptKey = {
      hostId: daemon.hostId,
      instanceId: payload.instanceId,
    };

    if (payload.undeliveredEventThreadIds.length === 0) {
      deleteDaemonEventReceiptsForOtherInstances(deps.db, receiptKey);
    }

    forgetDaemonEventReceiptsForOtherInstances(deps.db, receiptKey);

    deps.hub.recordDaemonSessionPlatform(session.id, payload.platform);

    if (
      payload.platform === "darwin" &&
      context.req.header("x-omnyo-managed-files") === "1"
    )
      deps.hub.recordManagedFileSupport(session.id);

    if (
      payload.platform === "darwin" &&
      payload.isolationReport?.backend === "darwin-seatbelt" &&
      payload.isolationReport.verified
    ) {
      deps.hub.recordDaemonSeatbeltVerification(session.id);
    }

    if (payload.supportsAntigravityLogin) {
      deps.hub.recordAntigravityLoginSupport(session.id);
    }

    if (payload.supportsManagedCommands) {
      deps.hub.recordManagedCommandSupport(
        session.id,
        payload.managedCommandBootId,
      );
    }

    if (payload.supportsForcedUpdateStop) {
      deps.hub.recordForcedUpdateStopSupport(session.id);
    }

    if (payload.supportsCatalogRevision === true) {
      deps.hub.recordDaemonCatalogRevisionSupport(session.id);
    }

    deps.hub.recordDaemonSessionLocalApiPort(session.id, payload.localApiPort);
    deps.hub.recordDaemonSessionRuntimeUpdate(session.id, {
      runtimeVersion: payload.runtimeVersion,
      automaticUpdates: payload.automaticUpdates,
    });

    if (payload.contentSearchVersion === 1)
      deps.hub.recordContentSearchSupport(session.id);
    deps.hub.recordDaemonSessionReportsOpenWork(
      session.id,
      payload.openThreadWork !== undefined,
    );
    deps.sharedPorts.recordHostConnectCapability({
      hostId: daemon.hostId,
      sessionId: session.id,
      hasMachineCredential: payload.hasMachineCredential,
    });

    const { endedInteractiveRequests } = await handleHostSessionOpened(deps, {
      activeThreads: payload.activeThreads,
      openThreadWork: payload.openThreadWork ?? null,
      hostId: daemon.hostId,
      undeliveredEventThreadIds: payload.undeliveredEventThreadIds,
      openedSession: session,
      previousSession,
    });

    await serverMove.sessionOpened(daemon.hostId);

    const retiredEnvironmentIds = listRetiredLoadedEnvironmentIdsOnHost(
      deps.db,
      {
        hostId: daemon.hostId,
        environmentIds: (payload.loadedEnvironments ?? []).map(
          (environment) => environment.environmentId,
        ),
      },
    );

    if (
      context.req.header(LAN_CAPABILITY) === "1" &&
      process.platform === "darwin" &&
      process.env.OMNYO_DISABLE_LAN !== "1"
    )
      context.header(LAN_CAPABILITY, "1");

    if (
      connectMachineId !== undefined &&
      payload.hasMachineCredential &&
      context.req.header(MACHINE_ROUTE_PROBE) === "1"
    ) {
      const offer = offerMachineRoute(deps, daemon.hostId, session.id);

      if (offer) {
        context.header(MACHINE_DIRECT_ORIGIN, offer.origin);
        context.header(MACHINE_ROUTE_PROBE, offer.challenge);
        context.header(MACHINE_ROUTE_RECEIPT, offer.receipt);
        context.header("cache-control", "no-store");
      }
    }

    return context.json(
      {
        sessionId: session.id,
        heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
        leaseTimeoutMs: LEASE_TIMEOUT_MS,
        watchSet: deps.watchInterests.reconcileWatchSetForHost(daemon.hostId),
        connectShares: deps.sharedPorts.reconcileSharedPortsForHost(
          daemon.hostId,
        ),
        pluginHostGenerations: plugins.listHostArtifactGenerations(),
        retiredEnvironmentIds,
        ...(payload.openThreadWork === undefined
          ? {}
          : { endedInteractiveRequests }),
        machineEnvironment: await machineEnvironment.snapshot(daemon.hostId),
        diagnosticsPolicy: diagnosticsPolicy.snapshot(),
      },
      201,
    );
  });

  get(
    "/session/project-attachment-content",
    hostDaemonProjectAttachmentContentQuerySchema,
    async (context, query) => {
      const session = requireAuthenticatedDaemonSession({
        context,
        db: deps.db,
        sessionId: query.sessionId,
      });

      const { environment, thread } = requirePublicThreadEnvironment(
        deps.db,
        query.threadId,
      );

      if (thread.projectId !== query.projectId) {
        throw new ApiError(
          403,
          "forbidden",
          "Thread does not belong to project",
        );
      }

      if (environment.hostId !== session.hostId) {
        throw new ApiError(
          403,
          "forbidden",
          "Host is not assigned to thread environment",
        );
      }

      const attachment = await readAttachment(
        deps.config.dataDir,
        query.projectId,
        query.path,
      );

      const ticket =
        attachment.mimeType?.startsWith("image/") &&
        attachment.content.length >= 48 * 1024 &&
        plugins.getHttpRoute("account-pool", "POST", "/v1/responses/history")
          .outcome === "found"
          ? issueImageTicket(
              deps.db,
              session.hostId,
              query.threadId,
              query.projectId,
              query.path,
            )
          : undefined;

      return new Response(new Uint8Array(attachment.content), {
        status: 200,
        headers: {
          ...(ticket ? { "x-omnyo-image-ticket": ticket } : {}),
          "content-type": attachment.mimeType ?? "application/octet-stream",
        },
      });
    },
  );
}
