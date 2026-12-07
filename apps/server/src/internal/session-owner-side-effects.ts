import { eq } from "drizzle-orm";
import {
  closeSession,
  getHost,
  getSessionById,
  hostDaemonSessions,
  listActiveHostThreads,
  listHostThreadIdsWithInterruptiblePendingInteractions,
  listRuntimeHostThreadIds,
  type HostDaemonSessionRow,
} from "@omnyo/db";
import type {
  HostDaemonActiveThread,
  HostDaemonInteractiveRequestKey,
  HostDaemonOpenThreadWork,
  HostDaemonSessionCloseReason,
} from "@omnyo/host-daemon-contract";
import { HOST_RECONNECT_GRACE_MS, LEASE_TIMEOUT_MS } from "../constants.js";
import { audienceForHost, OWNER_AUDIENCE } from "../ws/audience.js";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../types.js";
import {
  interruptActiveThreadsForHost,
  reconcileDaemonReportedThreads,
  resendStopsAwaitingDaemon,
} from "../services/threads/thread-lifecycle.js";
import { buildThreadStatusChangeMetadataByThreadId } from "../services/threads/thread-runtime-display.js";
import { settleDanglingBackgroundTasks } from "../services/threads/background-task-reconciliation.js";
import {
  reconcileDaemonReportedOpenWork,
  redeliverSavedAnswersToUnreportingDaemon,
} from "../services/threads/open-work-reconciliation.js";
import { interruptEnvironmentProvisioningForHost } from "../services/environments/environment-engine.js";
import { enforceHostAway } from "../services/hosts/availability.js";
import { notifyHostPreviewsChanged } from "../services/previews/managed-previews.js";

const DAEMON_RESTARTED_PENDING_INTERACTION_REASON =
  "Host daemon restarted while awaiting user interaction; retry the thread to continue";

const DAEMON_DISCONNECTED_PENDING_INTERACTION_REASON =
  "Host daemon disconnected while awaiting user interaction; retry the thread to continue";

const DAEMON_RESTARTED_ENVIRONMENT_PROVISIONING_REASON =
  "Host daemon restarted while preparing the workspace. Retry provisioning to continue.";

const DAEMON_DISCONNECTED_ENVIRONMENT_PROVISIONING_REASON =
  "The connection to the host was lost while preparing the workspace. Retry provisioning to continue.";

type HostSessionOpenedDeps = LoggedPendingInteractionWorkSessionDeps;

type DaemonSocketClosedDeps = LoggedPendingInteractionWorkSessionDeps &
  Pick<AppDeps, "sharedPorts">;

type LostHostWorkDeps = LoggedPendingInteractionWorkSessionDeps;

interface HandleHostSessionOpenedArgs {
  activeThreads: HostDaemonActiveThread[];
  openThreadWork: HostDaemonOpenThreadWork[] | null;
  hostId: string;
  openedSession: HostDaemonSessionRow;
  previousSession: HostDaemonSessionRow | null;
  undeliveredEventThreadIds: string[];
}

interface HandleDaemonSocketClosedArgs {
  sessionId: string;
}

interface HandleDaemonSessionLostArgs {
  reason: Extract<
    HostDaemonSessionCloseReason,
    "daemon-disconnect" | "expired"
  >;
  sessionId: string;
}

interface HandleHostRemovedArgs {
  hostId: string;
  sessionId: string;
}

export async function handleHostSessionOpened(
  deps: HostSessionOpenedDeps,
  args: HandleHostSessionOpenedArgs,
): Promise<{ endedInteractiveRequests: HostDaemonInteractiveRequestKey[] }> {
  deps.logger.info(
    {
      sessionId: args.openedSession.id,
      hostId: args.hostId,
      replacedSessionId: args.previousSession?.id ?? null,
    },
    "Session opened",
  );

  const sameDaemonInstance =
    args.previousSession?.instanceId === args.openedSession.instanceId;

  if (
    args.previousSession &&
    args.previousSession.id !== args.openedSession.id
  ) {
    deps.hub.cancelPendingDaemonDisconnect(args.previousSession.id);

    if (args.previousSession.status === "active") {
      if (sameDaemonInstance) {
        deps.hub.closeDaemonSessionSocket(args.previousSession.id, "replaced");
      } else {
        deps.hub.closeDaemonSession(args.previousSession.id, "replaced");
      }

      deps.terminalSessions.handleDaemonSessionClosed({
        sessionId: args.previousSession.id,
      });
    }

    if (!sameDaemonInstance) {
      deps.hub.forgetOutstandingHostRpcs(args.hostId);
      interruptEnvironmentProvisioningForHost(deps, {
        hostId: args.hostId,
        reason: DAEMON_RESTARTED_ENVIRONMENT_PROVISIONING_REASON,
      });
      settleDanglingBackgroundTasks(deps, { hostId: args.hostId });
    }
  }

  await reconcileDaemonReportedThreads(deps, {
    activeThreadIds: args.activeThreads.map((thread) => thread.threadId),
    hostId: args.hostId,
    sameDaemonInstance,
    undeliveredEventThreadIds: args.undeliveredEventThreadIds,
  });

  if (getHost(deps.db, args.hostId)?.availability === "away") {
    void enforceHostAway(deps, args.hostId).catch((error: unknown) => {
      deps.logger.warn(
        { error, hostId: args.hostId },
        "Could not keep a reconnected machine Away",
      );
    });
  }

  const daemonRestarted = args.previousSession !== null && !sameDaemonInstance;

  if (daemonRestarted) {
    interruptPendingInteractionsForHostThreads(deps, {
      hostId: args.hostId,
      reason: DAEMON_RESTARTED_PENDING_INTERACTION_REASON,
    });
  }

  const openThreadWork = args.openThreadWork ?? (daemonRestarted ? [] : null);

  if (openThreadWork === null) {
    redeliverSavedAnswersToUnreportingDaemon(deps, { hostId: args.hostId });

    return { endedInteractiveRequests: [] };
  }

  return {
    endedInteractiveRequests: reconcileDaemonReportedOpenWork(deps, {
      hostId: args.hostId,
      openThreadWork,
      undeliveredEventThreadIds: args.undeliveredEventThreadIds,
    }),
  };
}

export function handleDaemonSocketClosed(
  deps: DaemonSocketClosedDeps,
  args: HandleDaemonSocketClosedArgs,
): void {
  deps.logger.info({ sessionId: args.sessionId }, "Daemon WebSocket closed");
  handleDaemonSessionLost(deps, {
    reason: "daemon-disconnect",
    sessionId: args.sessionId,
  });
}

export function handleDaemonSocketOpened(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: { hostId: string },
): void {
  notifyHostThreadRuntimeStatusChanged(deps, args.hostId);
  notifyHostPreviewsChanged(deps, args.hostId, "online");
  deps.pendingInteractions.redeliverAnswersAwaitingDaemon(args.hostId);
  resendStopsAwaitingDaemon(deps, args.hostId);
}

export function handleDaemonSessionSilent(
  deps: DaemonSocketClosedDeps,
  args: HandleDaemonSocketClosedArgs,
): void {
  const session = getSessionById(deps.db, { sessionId: args.sessionId });
  const lastHeardAt = deps.hub.getDaemonLastHeardAt(args.sessionId);
  const now = Date.now();

  deps.logger.warn(
    {
      leaseTimeoutMs: session?.leaseTimeoutMs ?? LEASE_TIMEOUT_MS,
      sessionId: args.sessionId,
      hostId: session?.hostId ?? null,
      instanceId: session?.instanceId ?? null,
      runtimeVersion: deps.hub.getDaemonSessionRuntimeVersion(args.sessionId),
      automaticUpdates: deps.hub.getDaemonSessionAutomaticUpdates(
        args.sessionId,
      ),
      lastSessionActivityAt: lastHeardAt,
      sessionActivityAgeMs:
        lastHeardAt === null ? null : Math.max(0, now - lastHeardAt),
      leaseExpiresAt: session?.leaseExpiresAt ?? null,
      leaseStaleByMs:
        session === null ? null : Math.max(0, now - session.leaseExpiresAt),
      reason: "no-session-traffic",
    },
    "Daemon sent nothing within its lease; closing its socket",
  );
  deps.hub.closeDaemonSession(args.sessionId, "expired");
  handleDaemonSessionLost(deps, {
    reason: "expired",
    sessionId: args.sessionId,
  });
}

function handleDaemonSessionLost(
  deps: DaemonSocketClosedDeps,
  args: HandleDaemonSessionLostArgs,
): void {
  deps.hub.unregisterDaemon(args.sessionId);
  deps.sharedPorts.clearHostConnectCapability(args.sessionId);

  const session = deps.db
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, args.sessionId))
    .get();

  if (!session || session.status !== "active") {
    return;
  }

  deps.terminalSessions.handleDaemonSessionClosed({
    sessionId: args.sessionId,
  });

  closeSession(deps.db, deps.hub, args.sessionId, args.reason);

  notifyHostThreadRuntimeStatusChanged(deps, session.hostId);

  if (args.reason === "expired") {
    return;
  }

  deps.hub.scheduleDaemonDisconnect(
    args.sessionId,
    HOST_RECONNECT_GRACE_MS,
    () => {
      if (deps.hub.hasDaemonForHost(session.hostId)) {
        return;
      }

      notifyHostPreviewsChanged(deps, session.hostId, "offline");
      deps.hub.notifyHost(
        session.hostId,
        ["host-disconnected"],
        audienceForHost(deps.db, session.hostId),
      );
      notifyHostThreadRuntimeStatusChanged(deps, session.hostId);
    },
  );
}

export function handleHostRemoved(
  deps: Omit<DaemonSocketClosedDeps, "sharedPorts">,
  args: HandleHostRemovedArgs,
): void {
  const session = deps.db
    .select()
    .from(hostDaemonSessions)
    .where(eq(hostDaemonSessions.id, args.sessionId))
    .get();

  if (
    !session ||
    session.status !== "active" ||
    session.hostId !== args.hostId
  ) {
    return;
  }

  closeSession(deps.db, deps.hub, args.sessionId, "expired");
  deps.hub.closeDaemonSession(args.sessionId, "expired");
  deps.terminalSessions.handleDaemonSessionClosed({
    sessionId: args.sessionId,
  });
  settleRemovedHostWork(deps, { hostId: args.hostId });
}

export function settleRemovedHostWork(
  deps: Omit<DaemonSocketClosedDeps, "sharedPorts">,
  args: { hostId: string },
): void {
  deps.hub.forgetOutstandingHostRpcs(args.hostId);
  interruptPendingInteractionsForHostThreads(deps, {
    hostId: args.hostId,
    reason: "The machine was removed",
  });
  interruptEnvironmentProvisioningForHost(deps, {
    hostId: args.hostId,
    reason: DAEMON_RESTARTED_ENVIRONMENT_PROVISIONING_REASON,
  });
  interruptActiveThreadsForHost(deps, {
    includeStopping: true,
    hostId: args.hostId,
    reason: "host-removed",
  });
  settleDanglingBackgroundTasks(deps, { hostId: args.hostId });

  const hostAudience = audienceForHost(deps.db, args.hostId);

  for (const threadId of listRuntimeHostThreadIds(deps.db, {
    hostId: args.hostId,
  })) {
    deps.hub.notifyThread(threadId, ["environment-changed"], hostAudience);
  }
}

interface DisconnectImportedDaemonSessionsArgs {
  sessions: ReadonlyArray<{ hostId: string; id: string }>;
}

export function disconnectImportedDaemonSessions(
  deps: LostHostWorkDeps,
  args: DisconnectImportedDaemonSessionsArgs,
): void {
  if (args.sessions.length === 0) {
    return;
  }

  const hostIds = new Set<string>();

  for (const session of args.sessions) {
    deps.terminalSessions.handleDaemonSessionClosed({ sessionId: session.id });
    closeSession(deps.db, deps.hub, session.id, "daemon-disconnect");
    hostIds.add(session.hostId);
  }

  for (const hostId of hostIds) {
    settleLostHostWork(deps, { hostId });
  }

  deps.logger.info(
    { hosts: hostIds.size, sessions: args.sessions.length },
    "Closed the daemon sessions an imported server snapshot left active",
  );
}

function settleLostHostWork(
  deps: LostHostWorkDeps,
  args: { hostId: string },
): void {
  interruptPendingInteractionsForHostThreads(deps, {
    hostId: args.hostId,
    reason: DAEMON_DISCONNECTED_PENDING_INTERACTION_REASON,
  });
  settleDanglingBackgroundTasks(deps, { hostId: args.hostId });
  notifyHostThreadRuntimeStatusChanged(deps, args.hostId);
  interruptActiveThreadsForHost(deps, {
    includeStopping: false,
    hostId: args.hostId,
    reason: "host-daemon-restarted",
    cause: "host-connection-lost",
  });
  interruptEnvironmentProvisioningForHost(deps, {
    hostId: args.hostId,
    reason: DAEMON_DISCONNECTED_ENVIRONMENT_PROVISIONING_REASON,
  });
}

function notifyHostThreadRuntimeStatusChanged(
  deps: Pick<AppDeps, "db" | "hub" | "providerRegistry">,
  hostId: string,
): void {
  const activeThreads = listActiveHostThreads(deps.db, { hostId });

  const metadataByThreadId = buildThreadStatusChangeMetadataByThreadId(deps, {
    environmentHostId: hostId,
    threads: activeThreads,
  });

  const hostAudience = audienceForHost(deps.db, hostId);

  for (const [threadId, metadata] of metadataByThreadId) {
    deps.hub.notifyThread(threadId, ["status-changed"], hostAudience, metadata);
  }

  deps.hub.notifySystem(["app-update-changed"], OWNER_AUDIENCE);
}

function interruptPendingInteractionsForHostThreads(
  deps: Pick<AppDeps, "db" | "pendingInteractions">,
  args: { hostId: string; reason: string },
): void {
  deps.pendingInteractions.interruptPendingInteractionsForThreadIds({
    threadIds: listHostThreadIdsWithInterruptiblePendingInteractions(deps.db, {
      hostId: args.hostId,
    }),
    reason: args.reason,
  });
}
