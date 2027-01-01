import { onHostReconnected } from "../services/inbox/waits.js";
import { recoverHostReconnectThreads } from "../services/threads/auto-recovery.js";
import { isDirectAccessHeld } from "../services/machines/direct-access-state.js";
import { reportEnvironmentHookProgress } from "../services/environments/environment-hooks.js";
import { syncDesktopBrowserTabs } from "../services/desktop-browsers.js";
import { emitDaemonPreviewStatusChanged } from "../services/previews/managed-previews.js";
import { heartbeatSession } from "@omnyo/db";
import { beginProviderCliStartup } from "../services/system/provider-cli-startup.js";
import {
  hasHostDaemonWebSocketProtocol,
  decodeDaemonWirePayload,
  isDaemonBulkPayload,
  type HostDaemonDaemonWsMessage,
} from "@omnyo/host-daemon-contract";
import { ApiError } from "../errors.js";
import { audienceForHost } from "./audience.js";
import { verifyAuthenticatedDaemon } from "../internal/auth.js";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
  WorkSessionDeps,
} from "../types.js";
import { runtimeErrorLogFields } from "../services/lib/error-log-fields.js";
import {
  getInactiveSessionLogFields,
  requireAuthorizedOpenSession,
} from "../internal/session-state.js";
import {
  handleDaemonSessionSilent,
  handleDaemonSocketClosed,
  handleDaemonSocketOpened,
} from "../internal/session-owner-side-effects.js";
import { HEARTBEAT_INTERVAL_MS, LEASE_TIMEOUT_MS } from "../constants.js";
import {
  notifyDaemonEnvironmentChange,
  recordDaemonEnvironmentMetadataChange,
} from "../internal/environment-changes.js";
import { requestQueuedMessageDispatch } from "../services/threads/queued-message-dispatch.js";
import { runEventLoopWorkSync } from "../services/system/event-loop-work.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import type { ServerMoveCoordinator } from "../services/server-move/coordinator.js";
import {
  isServerMoveFrozen,
  isMaintenanceFrozen,
  isServerMoveSnapshotFenced,
} from "../services/server-move/freeze-state.js";
import { resumeEnvironmentProvisioningForHost } from "../services/environments/environment-engine.js";
import { waitForEventsThrough } from "../services/hosts/event-receipt-watermarks.js";
import { syncRetainedExplicitWaitTerminals } from "../services/terminals/terminal-retention.js";

interface DaemonSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

interface DaemonSocketMessageArgs {
  hostId: string;
  raw: unknown;
  sessionId: string;
  socket: DaemonSocket;
}

export async function validateDaemonWebSocket(
  deps: Pick<AppDeps, "db" | "machineAuth">,
  args: {
    authorizationHeader: string | undefined;
    protocolHeader: string | undefined;
    sessionId: string | null;
  },
): Promise<{ hostId: string; sessionId: string }> {
  const sessionId = args.sessionId;

  if (!sessionId) {
    throw new ApiError(401, "unauthorized", "Unauthorized");
  }

  if (!hasHostDaemonWebSocketProtocol(args.protocolHeader)) {
    throw new ApiError(
      400,
      "invalid_request",
      "Unsupported host daemon websocket protocol",
    );
  }

  const verified = await verifyAuthenticatedDaemon(
    deps,
    args.authorizationHeader,
  );

  const session = requireAuthorizedOpenSession(deps.db, {
    hostId: verified.hostId,
    sessionId,
  });

  return {
    sessionId: session.id,
    hostId: session.hostId,
  };
}

const HEARTBEAT_ACK_PAYLOAD = JSON.stringify({ type: "heartbeat-ack" });

const LEASE_RENEWAL_INTERVAL_MS = LEASE_TIMEOUT_MS - 2 * HEARTBEAT_INTERVAL_MS;

export const SERVER_MOVE_FENCED_DAEMON_MESSAGE_TYPES: ReadonlySet<
  HostDaemonDaemonWsMessage["type"]
> = new Set([
  "environment-metadata-change",
  "desktop-browser.changed",
  "plugin-host.signal",
  "plugin-host.worker-exited",
  "preview.status-changed",
  "terminal.opened",
  "terminal.exited",
]);

export function onDaemonSocketOpen(
  deps: LoggedPendingInteractionWorkSessionDeps &
    Pick<AppDeps, "hub" | "logger" | "sharedPorts" | "terminalSessions">,
  args: { hostId: string; sessionId: string; socket: DaemonSocket },
): void {
  deps.logger.info(
    { sessionId: args.sessionId, hostId: args.hostId },
    "Daemon WebSocket opened",
  );

  const startup =
    isServerMoveFrozen(deps.db) || isDirectAccessHeld(deps, args.hostId)
      ? Promise.resolve()
      : beginProviderCliStartup(deps, args.hostId, args.sessionId);

  deps.hub.registerDaemon(
    args.sessionId,
    args.hostId,
    args.socket,
    audienceForHost(deps.db, args.hostId),
  );
  handleDaemonSocketOpened(deps, { hostId: args.hostId });
  deps.sharedPorts.pushCurrentSharedPortsForHost(args.hostId);
  syncRetainedExplicitWaitTerminals(deps, [args.hostId]);

  if (
    !isServerMoveSnapshotFenced(deps.db) &&
    !isMaintenanceFrozen(deps.db) &&
    !isDirectAccessHeld(deps, args.hostId)
  ) {
    deps.terminalSessions.reconcileDisconnectedHostTerminals({
      daemonSessionId: args.sessionId,
      hostId: args.hostId,
    });
  }

  if (isServerMoveFrozen(deps.db) || isDirectAccessHeld(deps, args.hostId)) {
    return;
  }

  void startup
    .then(() => {
      requestQueuedMessageDispatch(deps, {
        hostId: args.hostId,
        kind: "host-connected",
      });
      void onHostReconnected(deps, {
        sessionId: args.sessionId,
        hostId: args.hostId,
        now: Date.now(),
      }).catch((error) => {
        deps.logger.warn(
          { err: error, hostId: args.hostId },
          "Inbox host reconnect wake failed",
        );
      });
      void recoverHostReconnectThreads(deps, args.hostId).catch((error) => {
        deps.logger.warn(
          { err: error, hostId: args.hostId },
          "Automatic host reconnect recovery failed",
        );
      });

      return resumeEnvironmentProvisioningForHost(deps, {
        hostId: args.hostId,
      });
    })
    .catch((error) => {
      deps.logger.warn(
        {
          err: error,
          hostId: args.hostId,
          sessionId: args.sessionId,
        },
        "Environment provisioning reconnect resume failed",
      );
    });
}

export function onDaemonSocketMessage(
  deps: WorkSessionDeps &
    Pick<
      AppDeps,
      | "sharedPorts"
      | "terminalSessions"
      | "providerNativeRoots"
      | "commandCatalogs"
    >,
  args: DaemonSocketMessageArgs,
  plugins?: Pick<PluginService, "handleHostSignal" | "handleHostWorkerExit">,
  serverMove?: Pick<ServerMoveCoordinator, "handleProgress">,
): void {
  deps.hub.recordDaemonActivity(args.sessionId);

  const decoded = decodeDaemonWirePayload(args.raw);

  if (decoded === null) {
    args.socket.close(1008, "invalid-message");

    return;
  }

  const { message } = decoded;

  const ownsSocket =
    deps.hub.getDaemonSessionSocket(args.sessionId) === args.socket;

  const acknowledged = message.type === "heartbeat" && ownsSocket;

  if (acknowledged) {
    args.socket.send(HEARTBEAT_ACK_PAYLOAD);
  }

  const leaseRenewalDue = deps.hub.takeDaemonLeaseRenewal(
    args.sessionId,
    Date.now(),
    LEASE_RENEWAL_INTERVAL_MS,
  );

  if (acknowledged && !leaseRenewalDue) {
    return;
  }

  try {
    runEventLoopWorkSync(`ws:daemon ${message.type}`, () => {
      const session = requireAuthorizedOpenSession(deps.db, {
        hostId: args.hostId,
        sessionId: args.sessionId,
      });

      if (leaseRenewalDue) {
        heartbeatSession(
          deps.db,
          session.id,
          Math.max(
            Date.now() + session.leaseTimeoutMs,
            session.leaseExpiresAt + 1,
          ),
        );
      }

      if (ownsSocket) {
        const wireBytes =
          typeof args.raw === "string"
            ? Buffer.byteLength(args.raw)
            : decoded.wireBytes;

        if (isDaemonBulkPayload(message, wireBytes)) {
          args.socket.send(
            JSON.stringify({
              type: "transport.bulk-ack",
              bytes: wireBytes,
            }),
          );
        }
      }

      if (
        (isServerMoveSnapshotFenced(deps.db) || isMaintenanceFrozen(deps.db)) &&
        SERVER_MOVE_FENCED_DAEMON_MESSAGE_TYPES.has(message.type)
      ) {
        if (message.type === "terminal.opened") {
          deps.terminalSessions.refuseDaemonTerminalOpen({
            message,
            sessionId: args.sessionId,
          });
        }

        if (
          message.type === "terminal.exited" &&
          ownsSocket &&
          !isServerMoveSnapshotFenced(deps.db)
        ) {
          deps.terminalSessions.deferMaintenanceTerminalExit({
            hostId: args.hostId,
            sessionId: args.sessionId,
            message,
          });

          return;
        }

        deps.logger.debug(
          {
            hostId: args.hostId,
            messageType: message.type,
            sessionId: args.sessionId,
          },
          "Ignoring a daemon change while the server is moving",
        );

        return;
      }

      if (message.type === "command-catalog-change") {
        deps.providerNativeRoots.invalidateForHost(args.hostId, message.scopes);
        deps.commandCatalogs.invalidateHost(args.hostId, message.scopes);

        return;
      }

      if (message.type === "environment-change") {
        notifyDaemonEnvironmentChange(deps, {
          hostId: args.hostId,
          environmentId: message.environmentId,
          change: message.change,
        });

        return;
      }

      if (message.type === "environment-metadata-change") {
        recordDaemonEnvironmentMetadataChange(deps, {
          hostId: args.hostId,
          environmentId: message.environmentId,
          workspace: message.workspace,
        });

        return;
      }

      if (message.type === "host-rpc.response") {
        const eventsThrough = message.eventsThrough;

        const disposition = deps.hub.recordHostOnlineRpcResponse({
          message,
          sessionId: args.sessionId,
          ...(eventsThrough === undefined
            ? {}
            : {
                deliverAfter: async () => {
                  const outcome = await waitForEventsThrough(deps.db, {
                    eventsThrough,
                    key: {
                      hostId: session.hostId,
                      instanceId: session.instanceId,
                    },
                  });

                  if (outcome === "timed_out") {
                    deps.logger.warn(
                      {
                        commandType: message.commandType,
                        eventsThrough,
                        requestId: message.requestId,
                        sessionId: args.sessionId,
                      },
                      "Settled a host RPC response before its events were applied",
                    );
                  }
                },
              }),
        });

        if (!disposition.handled && disposition.reason === "session_mismatch") {
          deps.logger.warn(
            {
              commandType: message.commandType,
              expectedSessionId: disposition.expectedSessionId,
              requestId: message.requestId,
              sessionId: args.sessionId,
            },
            "Ignoring host RPC response from mismatched daemon session",
          );
        } else if (!disposition.handled) {
          deps.logger.debug(
            {
              commandType: message.commandType,
              requestId: message.requestId,
              sessionId: args.sessionId,
            },
            "Ignoring stale host RPC response",
          );
        }

        return;
      }

      if (message.type === "connect-tunnel.identity") {
        deps.sharedPorts.recordTunnelIdentity(args.hostId, message.identity);

        return;
      }

      if (message.type === "desktop-browser.changed") {
        const scope = {
          hostId: args.hostId,
          instanceId: message.instanceId,
          generation: message.generation,
          threadId: message.threadId,
        };

        const logDropped = (error: unknown) => {
          deps.logger.warn(
            {
              sessionId: args.sessionId,
              ...scope,
              ...runtimeErrorLogFields(deps.config, error),
            },
            "Dropping desktop browser snapshot the server cannot apply",
          );
        };

        void syncDesktopBrowserTabs(deps, scope, message.tabs).catch(
          logDropped,
        );

        return;
      }

      if (message.type === "plugin-host.worker-exited") {
        plugins?.handleHostWorkerExit({
          authenticatedHostId: args.hostId,
          pluginId: message.pluginId,
          generation: message.generation,
        });

        return;
      }

      if (message.type === "preview.status-changed") {
        emitDaemonPreviewStatusChanged(
          deps,
          args.hostId,
          message.previewId,
          message.status,
        );

        return;
      }

      if (message.type === "environment.hook.progress") {
        reportEnvironmentHookProgress(deps, args.hostId, message);

        return;
      }

      if (message.type === "server_move.progress") {
        serverMove?.handleProgress(args.hostId, message);

        return;
      }

      if (message.type === "plugin-host.signal") {
        plugins?.handleHostSignal({
          authenticatedHostId: args.hostId,
          pluginId: message.pluginId,
          generation: message.generation,
          signal: message.signal,
          payload: message.payload,
        });

        return;
      }

      if (message.type === "heartbeat") {
        if (!acknowledged) {
          args.socket.send(HEARTBEAT_ACK_PAYLOAD);
        }

        return;
      }

      if (message.type === "machine.shutdown-ack") {
        return;
      }

      if (message.type === "terminal.exited" && !ownsSocket) return;

      const delivery = deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: args.hostId,
        message,
        sessionId: args.sessionId,
      });

      if (
        message.type === "terminal.exited" &&
        delivery === "exit-ack" &&
        !deps.db.$client.inTransaction
      )
        args.socket.send(
          JSON.stringify({
            type: "terminal.exit-ack",
            terminalId: message.terminalId,
          }),
        );
    });
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "inactive_session") {
      deps.logger.info(
        getInactiveSessionLogFields(deps.db, {
          authenticatedHostId: args.hostId,
          now: Date.now(),
          sessionId: args.sessionId,
        }),
        "Daemon heartbeat for inactive session, closing socket",
      );
      args.socket.close(1008, "inactive-session");

      return;
    }

    if (error instanceof ApiError && error.status === 403) {
      deps.logger.warn(
        {
          sessionId: args.sessionId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Daemon heartbeat for unauthorized session, closing socket",
      );
      args.socket.close(1008, "unauthorized-session");

      return;
    }

    deps.logger.warn(
      {
        sessionId: args.sessionId,
        messageType: message.type,
        ...runtimeErrorLogFields(deps.config, error),
      },
      "Daemon message rejected, closing socket",
    );
    args.socket.close(1008, "inactive-session");
  }
}

const DAEMON_LIVENESS_CHECK_INTERVAL_MS = HEARTBEAT_INTERVAL_MS;

const DAEMON_LIVENESS_MAX_QUIET_CHECKS = Math.ceil(
  LEASE_TIMEOUT_MS / DAEMON_LIVENESS_CHECK_INTERVAL_MS,
);

export function startDaemonLivenessChecks(
  deps: LoggedPendingInteractionWorkSessionDeps & Pick<AppDeps, "sharedPorts">,
): () => void {
  const interval = setInterval(() => {
    for (const sessionId of deps.hub.takeSilentDaemonSessionIds(
      DAEMON_LIVENESS_MAX_QUIET_CHECKS,
    )) {
      handleDaemonSessionSilent(deps, { sessionId });
    }
  }, DAEMON_LIVENESS_CHECK_INTERVAL_MS);

  interval.unref();

  return () => clearInterval(interval);
}

export function onDaemonSocketClose(
  deps: LoggedPendingInteractionWorkSessionDeps & Pick<AppDeps, "sharedPorts">,
  sessionId: string,
): void {
  handleDaemonSocketClosed(deps, {
    sessionId,
  });
}
