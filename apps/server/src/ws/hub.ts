import { emitPluginThreadEvents } from "../services/plugins/plugin-thread-events.js";
import { afterCommit } from "../services/lib/after-commit.js";
import {
  isRequestPrincipal,
  type RequestPrincipal,
} from "../request-context.js";
import type { ResourceKind } from "../services/authz/index.js";
import { MachineHealthStore } from "../services/machines/health.js";
import { ApiError } from "../errors.js";
import { OWNER_AUDIENCE } from "./audience.js";
import { Buffer } from "node:buffer";
import {
  realtimeSubscriptionTargetKey as subscriptionKey,
  type RealtimeSubscriptionTarget,
  type ChangedMessage,
  type EnvironmentChangeKind,
  type HostChangeKind,
  type ProjectChangeKind,
  type SystemChangeKind,
  type ThreadChangeKind,
  type ThreadChangeMetadata,
  type ThreadEventType,
  type ThreadListEntry,
} from "@omnyo/domain";
import type { DbNotifier, NotificationAudience } from "@omnyo/db";
import type {
  HostPlatform,
  HostDaemonOnlineRpcRequestMessage,
  HostDaemonOnlineRpcResponseMessage,
  HostDaemonServerWsMessage,
  HostDaemonSessionCloseReason,
} from "@omnyo/host-daemon-contract";
import {
  pluginSignalSchema,
  serverMessageSchema,
  sharingRevokedSignalSchema,
  threadCommentsChangedSignalSchema,
  terminalServerMessageSchema,
  threadOpenSignalSchema,
  threadPaneActionSignalSchema,
  type ThreadPaneAction,
  type ThreadOpenFile,
  type ThreadOpenSplit,
  type TerminalServerMessage,
} from "@omnyo/server-contract";

const TERMINAL_SOCKET_HIGH_WATER_BYTES = 1024 * 1024;

const TERMINAL_SOCKET_MAX_QUEUE_BYTES = 32 * 1024 * 1024;

const TERMINAL_SOCKET_DRAIN_POLL_MS = 10;

const CLIENT_SOCKET_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

const THREAD_LIST_EVENTS_APPENDED_COALESCE_MS = 5_000;

const THREAD_DETAIL_USAGE_COALESCE_MS = 150;

const THREAD_BACKGROUND_ACTIVITY_COALESCE_MS = 500;

const LIST_RELEVANT_THREAD_EVENT_TYPES: ReadonlySet<ThreadEventType> =
  new Set<ThreadEventType>(["client/turn/requested", "turn/completed"]);

const COALESCED_DETAIL_THREAD_EVENT_TYPES: ReadonlySet<ThreadEventType> =
  new Set<ThreadEventType>([
    "thread/tokenUsage/updated",
    "thread/contextWindowUsage/updated",
  ]);

const FLUSH_DETAIL_THREAD_EVENT_TYPES: ReadonlySet<ThreadEventType> =
  new Set<ThreadEventType>([
    "turn/completed",
    "turn/started",
    "client/turn/requested",
  ]);

const FLUSH_THREAD_CHANGE_KINDS: ReadonlySet<ThreadChangeKind> =
  new Set<ThreadChangeKind>([
    "status-changed",
    "interactions-changed",
    "work-changed",
  ]);

const LIST_ENTRY_THREAD_CHANGE_KINDS: ReadonlySet<ThreadChangeKind> =
  new Set<ThreadChangeKind>([
    "title-changed",
    "queue-changed",
    "work-changed",
    "execution-changed",
    "status-changed",
    "interactions-changed",
    "environment-changed",
    "read-state-changed",
  ]);

type ThreadListEntryResolver = (threadId: string) => ThreadListEntry | null;

function carriesThreadListEntry(
  changes: readonly ThreadChangeKind[],
  metadata: ThreadChangeMetadata | undefined,
): boolean {
  return (
    changes.some((change) => LIST_ENTRY_THREAD_CHANGE_KINDS.has(change)) ||
    metadata?.backgroundActivityChanged === true
  );
}

interface HubSocket {
  close(code?: number, reason?: string): void;
  raw?: { bufferedAmount: number };
  send(data: string): void;
}

interface TerminalSocketSendQueue {
  bytes: number;
  payloads: string[];
  timeout: ReturnType<typeof setTimeout> | null;
}

export type ServerChangedMessage =
  | (Extract<
      ChangedMessage,
      { entity: "thread" | "project" | "environment" | "host" }
    > & { id: string })
  | Extract<ChangedMessage, { entity: "system" }>;

type ChangedMessageListener = (message: ServerChangedMessage) => void;

interface PendingThreadListEventsAppended {
  audience: NotificationAudience;
  timelineSequence: number | undefined;
  eventTypes: Set<ThreadEventType>;
  merged: boolean;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingThreadEventBurst {
  audience: NotificationAudience;
  timelineSequence: number | undefined;
  eventSequenceRange: { from: number; to: number } | undefined;
  hasEventSequenceRange: boolean;
  eventTypes: Set<ThreadEventType>;
  merged: boolean;
  timeout: ReturnType<typeof setTimeout>;
}

type ThreadChangedMessage = Extract<ServerChangedMessage, { entity: "thread" }>;

function sameNotificationAudience(
  left: NotificationAudience,
  right: NotificationAudience,
): boolean {
  if (left.kind !== right.kind) return false;

  switch (left.kind) {
    case "owner":
    case "all":
      return true;
    case "user":
      return right.kind === "user" && left.userId === right.userId;
    case "users":
      return (
        right.kind === "users" &&
        left.userIds.length === right.userIds.length &&
        left.userIds.every((id, index) => id === right.userIds[index])
      );
    case "resource":
      return (
        right.kind === "resource" &&
        left.resourceKind === right.resourceKind &&
        left.resourceId === right.resourceId
      );
  }
}

function mergeEventSequenceRange(
  current: { from: number; to: number } | undefined,
  next: { from: number; to: number } | undefined,
): { from: number; to: number } | undefined {
  if (current === undefined || next === undefined) {
    return undefined;
  }

  if (next.from <= current.to + 1 && current.from <= next.to + 1) {
    return {
      from: Math.min(current.from, next.from),
      to: Math.max(current.to, next.to),
    };
  }

  return undefined;
}

function isPureEventsAppended(changes: readonly ThreadChangeKind[]): boolean {
  return changes.length === 1 && changes[0] === "events-appended";
}

function isNoisyDetailUsageOnlyChange(
  message: Pick<ThreadChangedMessage, "changes" | "metadata">,
): boolean {
  const metadata = message.metadata;

  return (
    isPureEventsAppended(message.changes) &&
    metadata !== undefined &&
    metadata.backgroundActivityChanged !== true &&
    metadata.hasPendingInteraction === undefined &&
    metadata.projectId === undefined &&
    metadata.listEntry === undefined &&
    metadata.statusChange === undefined &&
    metadata.eventTypes !== undefined &&
    metadata.eventTypes.length > 0 &&
    metadata.eventTypes.every((eventType) =>
      COALESCED_DETAIL_THREAD_EVENT_TYPES.has(eventType),
    )
  );
}

function isCoalescableBackgroundActivityChange(
  message: Pick<ThreadChangedMessage, "changes" | "metadata">,
): boolean {
  const metadata = message.metadata;

  return (
    isPureEventsAppended(message.changes) &&
    metadata?.backgroundActivityChanged === true &&
    metadata.hasPendingInteraction === undefined &&
    metadata.projectId === undefined &&
    metadata.listEntry === undefined &&
    metadata.statusChange === undefined &&
    !(
      metadata.eventTypes?.some((eventType) =>
        FLUSH_DETAIL_THREAD_EVENT_TYPES.has(eventType),
      ) ?? false
    )
  );
}

function shouldFlushCoalescedThreadEvents(
  changes: readonly ThreadChangeKind[],
  metadata: ThreadChangeMetadata | undefined,
): boolean {
  return (
    changes.some((change) => FLUSH_THREAD_CHANGE_KINDS.has(change)) ||
    metadata?.hasPendingInteraction !== undefined ||
    (metadata?.eventTypes?.some((eventType) =>
      FLUSH_DETAIL_THREAD_EVENT_TYPES.has(eventType),
    ) ??
      false)
  );
}

function buildMergedThreadMetadata(
  pending: PendingThreadEventBurst,
  extra?: Partial<ThreadChangeMetadata>,
): ThreadChangeMetadata | undefined {
  const metadata: ThreadChangeMetadata = {
    ...(pending.eventTypes.size > 0
      ? { eventTypes: [...pending.eventTypes] }
      : {}),
    ...(pending.timelineSequence !== undefined
      ? { timelineSequence: pending.timelineSequence }
      : {}),
    ...(pending.hasEventSequenceRange &&
    pending.eventSequenceRange !== undefined
      ? { eventSequenceRange: pending.eventSequenceRange }
      : {}),
    ...extra,
  };

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function mergeIntoPendingBurst(
  pending: PendingThreadEventBurst,
  metadata: ThreadChangeMetadata | undefined,
): void {
  for (const eventType of metadata?.eventTypes ?? []) {
    pending.eventTypes.add(eventType);
  }

  if (metadata?.timelineSequence !== undefined) {
    pending.timelineSequence = Math.max(
      pending.timelineSequence ?? 0,
      metadata.timelineSequence,
    );
  }

  if (pending.hasEventSequenceRange) {
    const mergedRange = mergeEventSequenceRange(
      pending.eventSequenceRange,
      metadata?.eventSequenceRange,
    );

    if (mergedRange === undefined) {
      pending.hasEventSequenceRange = false;
      pending.eventSequenceRange = undefined;
    } else {
      pending.eventSequenceRange = mergedRange;
    }
  }

  pending.merged = true;
}

function isThreadDetailOnlyChange(
  message: Pick<ThreadChangedMessage, "changes">,
): boolean {
  return (
    message.changes.length > 0 &&
    message.changes.every((change) => change === "history-compacted")
  );
}

export function isThreadListRelevantChange(
  message: Pick<ThreadChangedMessage, "changes" | "metadata">,
): boolean {
  if (
    message.changes.some(
      (change) =>
        change !== "events-appended" && change !== "history-compacted",
    )
  ) {
    return true;
  }

  const metadata = message.metadata;

  if (metadata === undefined) {
    return false;
  }

  return (
    metadata.backgroundActivityChanged === true ||
    metadata.hasPendingInteraction !== undefined ||
    metadata.projectId !== undefined ||
    (metadata.eventTypes?.some((eventType) =>
      LIST_RELEVANT_THREAD_EVENT_TYPES.has(eventType),
    ) ??
      false)
  );
}

function subscriptionKeysForMessage(message: ServerChangedMessage): string[] {
  switch (message.entity) {
    case "thread":
      return [
        subscriptionKey({ kind: "thread-list" }),
        subscriptionKey({ kind: "thread-detail", threadId: message.id }),
      ];
    case "project":
      return [
        subscriptionKey({ kind: "project-list" }),
        subscriptionKey({ kind: "project-detail", projectId: message.id }),
      ];
    case "environment":
      return [
        subscriptionKey({ kind: "environment-list" }),
        subscriptionKey({
          kind: "environment-detail",
          environmentId: message.id,
        }),
      ];
    case "host":
      return [
        subscriptionKey({ kind: "host-list" }),
        subscriptionKey({ kind: "host-detail", hostId: message.id }),
      ];
    case "system":
      return [subscriptionKey({ kind: "system" })];
  }
}

function serializeServerMessage(message: ServerChangedMessage): string | null {
  const parseResult = serverMessageSchema.safeParse(message);

  if (!parseResult.success) {
    console.error("Skipping invalid realtime broadcast", parseResult.error);

    return null;
  }

  return JSON.stringify(parseResult.data);
}

function encodeTerminalServerMessage(message: TerminalServerMessage): string {
  return JSON.stringify(
    message.type === "output"
      ? message
      : terminalServerMessageSchema.parse(message),
  );
}

type SessionTimers = Map<string, ReturnType<typeof setTimeout>>;

function cancelTimer(timers: SessionTimers, sessionId: string): void {
  const timeout = timers.get(sessionId);

  if (!timeout) {
    return;
  }

  clearTimeout(timeout);
  timers.delete(sessionId);
}

function scheduleTimer(
  timers: SessionTimers,
  sessionId: string,
  delayMs: number,
  callback: () => void,
): void {
  cancelTimer(timers, sessionId);

  const timeout = setTimeout(() => {
    timers.delete(sessionId);
    callback();
  }, delayMs);

  timers.set(sessionId, timeout);
}

interface ThreadEventWaiter {
  resolve: (changes: readonly ThreadChangeKind[] | null) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface DaemonRuntimeUpdate {
  runtimeVersion: string | null;
  automaticUpdates: boolean;
}

interface DaemonRegistrationWaiter {
  resolve: (registered: boolean) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface DaemonSessionCloseWaiter {
  resolve: (closed: boolean) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export const OUTSTANDING_HOST_RPC_GRACE_MS = 10 * 60_000;

interface HostOnlineRpcWaiter {
  onTransport?:
    | ((span: "rpc.encode" | "rpc.encoded" | "rpc.sent" | "rpc.reply") => void)
    | undefined;
  reject: (reason?: unknown) => void;
  removeAbortListener: () => void;
  resolve: (message: HostDaemonOnlineRpcResponseMessage) => void;
  sessionId: string;
  timeout: ReturnType<typeof setTimeout>;
}

interface RecordHostOnlineRpcResponseArgs {
  deliverAfter?: () => Promise<unknown>;
  message: HostDaemonOnlineRpcResponseMessage;
  sessionId: string;
}

type HostOnlineRpcResponseDisposition =
  | { handled: true }
  | { handled: false; reason: "stale" }
  | {
      expectedSessionId: string;
      handled: false;
      reason: "session_mismatch";
    };

export class HostOnlineRpcTimeoutError extends Error {
  constructor() {
    super("Timed out waiting for host RPC response");
    this.name = "HostOnlineRpcTimeoutError";
  }
}

export class HostOnlineRpcUnavailableError extends Error {
  constructor() {
    super("Host daemon is not connected");
    this.name = "HostOnlineRpcUnavailableError";
  }
}

type ThreadChangeListener = (
  threadId: string,
  changes: readonly ThreadChangeKind[],
  metadata: ThreadChangeMetadata | undefined,
) => void;

export class NotificationHub implements DbNotifier {
  readonly machineHealth = new MachineHealthStore();
  readonly startedAt = Date.now();

  private realtimeSeq = 0;

  private readonly threadChangeListeners = new Set<ThreadChangeListener>();

  getRealtimeSeq(): number {
    return this.realtimeSeq;
  }

  private privateThread?: (id: string) => boolean;
  setPrivateThreadResolver(resolve: (id: string) => boolean) {
    this.privateThread = resolve;
  }
  private threadListEntryResolver: ThreadListEntryResolver | null = null;

  private resourceAccessResolver:
    | ((principal: RequestPrincipal, kind: ResourceKind, id: string) => boolean)
    | null = null;

  private threadOwnerResolver?: (id: string) => string | undefined;
  private onResourceUnsubscribed?: (
    socket: HubSocket,
    target: RealtimeSubscriptionTarget,
  ) => void;

  setResourceUnsubscribeListener(
    listener: (socket: HubSocket, target: RealtimeSubscriptionTarget) => void,
  ): void {
    this.onResourceUnsubscribed = listener;
  }

  setResourceAccessResolver(
    resolver: (
      principal: RequestPrincipal,
      kind: ResourceKind,
      id: string,
    ) => boolean,
    resolveThreadOwner?: (id: string) => string | undefined,
  ): void {
    this.threadOwnerResolver = resolveThreadOwner;
    this.resourceAccessResolver = resolver;
  }

  setThreadListEntryResolver(resolver: ThreadListEntryResolver): void {
    this.threadListEntryResolver = resolver;
  }

  onThreadChanged(listener: ThreadChangeListener): () => void {
    this.threadChangeListeners.add(listener);

    return () => {
      this.threadChangeListeners.delete(listener);
    };
  }
  private readonly clientKeysBySocket = new Map<HubSocket, Set<string>>();
  private readonly clientSocketsByKey = new Map<string, Set<HubSocket>>();
  private readonly clientPrincipalsBySocket = new Map<
    HubSocket,
    RequestPrincipal
  >();
  private readonly daemonSessions = new Map<
    string,
    {
      connectedAt: number;
      heardSinceLivenessCheck: boolean;
      hostId: string;
      lastHeardAt: number;
      leaseRenewedAt: number;
      localApiPort: number | null;
      platform: HostPlatform;
      quietLivenessChecks: number;
      socket: HubSocket;
    }
  >();
  private readonly daemonSessionLocalApiPortsBySessionId = new Map<
    string,
    number | null
  >();
  private readonly daemonSessionPlatformsBySessionId = new Map<
    string,
    HostPlatform
  >();
  private readonly daemonSessionRuntimeUpdatesBySessionId = new Map<
    string,
    DaemonRuntimeUpdate
  >();
  private readonly contentSearchSessions = new Set<string>();

  recordContentSearchSupport(sessionId: string): void {
    this.contentSearchSessions.add(sessionId);
  }

  supportsContentSearch(sessionId: string): boolean {
    return this.contentSearchSessions.has(sessionId);
  }

  private readonly daemonSessionIdsReportingOpenWork = new Set<string>();
  private readonly daemonRegistrationWaiters = new Map<
    string,
    Set<DaemonRegistrationWaiter>
  >();
  private readonly daemonSessionCloseWaiters = new Map<
    string,
    Set<DaemonSessionCloseWaiter>
  >();
  private readonly daemonSessionIdsByHost = new Map<string, string>();
  private readonly hostOnlineRpcWaiters = new Map<
    string,
    HostOnlineRpcWaiter
  >();
  private readonly outstandingHostRpcs = new Map<
    string,
    {
      hostId: string;
      sessionId: string;
      commandType: string;
      startedAt: number;
      expiresAt: number;
    }
  >();
  countPendingHostRpcs(hostId?: string): number {
    this.pruneExpiredOutstandingHostRpcs();

    if (hostId === undefined) return this.outstandingHostRpcs.size;

    return [...this.outstandingHostRpcs.values()].filter(
      (operation) => operation.hostId === hostId,
    ).length;
  }

  forgetOutstandingHostRpcs(hostId: string): void {
    for (const [requestId, operation] of this.outstandingHostRpcs) {
      if (operation.hostId === hostId)
        this.outstandingHostRpcs.delete(requestId);
    }
  }

  private pruneExpiredOutstandingHostRpcs(): void {
    const now = Date.now();

    for (const [requestId, operation] of this.outstandingHostRpcs) {
      if (
        operation.expiresAt <= now &&
        !this.hostOnlineRpcWaiters.has(requestId)
      )
        this.outstandingHostRpcs.delete(requestId);
    }
  }
  private readonly hostProtocolUpdateRetryRequests = new Set<string>();
  private readonly changedMessageListeners = new Set<ChangedMessageListener>();
  private readonly pendingDaemonDisconnects = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly terminalClientSocketsById = new Map<
    string,
    Set<HubSocket>
  >();
  private readonly terminalSocketSendQueues = new Map<
    HubSocket,
    TerminalSocketSendQueue
  >();
  private readonly terminalIdsByClientSocket = new Map<
    HubSocket,
    Set<string>
  >();
  private readonly terminalResizeOwnerById = new Map<string, HubSocket>();
  private readonly threadEventWaiters = new Map<
    string,
    Set<ThreadEventWaiter>
  >();
  private readonly pendingThreadListEventsAppendedByThread = new Map<
    string,
    PendingThreadListEventsAppended
  >();
  private readonly pendingThreadDetailUsageByThread = new Map<
    string,
    PendingThreadEventBurst
  >();
  private readonly pendingBackgroundActivityByThread = new Map<
    string,
    PendingThreadEventBurst
  >();

  registerClient(socket: HubSocket, principal: RequestPrincipal): void {
    if (!isRequestPrincipal(principal)) {
      this.unregisterClient(socket);
      socket.close(1008, "authentication-required");

      return;
    }

    if (!this.clientKeysBySocket.has(socket)) {
      this.clientKeysBySocket.set(socket, new Set());
    }

    this.clientPrincipalsBySocket.set(socket, principal);
  }

  getClientPrincipal(socket: HubSocket): RequestPrincipal {
    const principal = this.clientPrincipalsBySocket.get(socket);

    if (!principal)
      throw new ApiError(401, "local_auth_required", "Authentication required");

    return principal;
  }

  getOptionalClientPrincipal(socket: HubSocket): RequestPrincipal | null {
    return this.clientPrincipalsBySocket.get(socket) ?? null;
  }

  getOnlineUserIds(): string[] {
    const userIds = new Set<string>();

    for (const principal of this.clientPrincipalsBySocket.values()) {
      userIds.add(principal.userId);
    }

    return [...userIds];
  }

  disconnectUser(
    userId: string,
    code = 4003,
    reason = "membership_revoked",
  ): number {
    let closed = 0;

    for (const [socket, principal] of [...this.clientPrincipalsBySocket]) {
      if (principal.userId !== userId) {
        continue;
      }

      this.unregisterClient(socket);

      try {
        socket.close(code, reason);
      } catch {}

      closed += 1;
    }

    return closed;
  }

  disconnectHostIds(
    hostIds: readonly string[],
    code = 4003,
    reason = "membership_revoked",
  ): number {
    let closed = 0;

    for (const hostId of hostIds) {
      const sessionId = this.daemonSessionIdsByHost.get(hostId);

      if (sessionId === undefined) {
        continue;
      }

      const entry = this.daemonSessions.get(sessionId);

      if (entry === undefined) {
        continue;
      }

      this.cancelPendingDaemonDisconnect(sessionId);

      try {
        entry.socket.close(code, reason);
      } catch {}

      this.unregisterDaemon(sessionId);
      closed += 1;
    }

    return closed;
  }

  getClientCount(): number {
    return this.clientKeysBySocket.size;
  }

  unregisterClient(socket: HubSocket): void {
    this.unregisterTerminalClientSocket(socket);
    this.clientPrincipalsBySocket.delete(socket);
    const keys = this.clientKeysBySocket.get(socket);

    if (!keys) {
      return;
    }

    for (const key of keys) {
      const sockets = this.clientSocketsByKey.get(key);

      if (!sockets) {
        continue;
      }

      sockets.delete(socket);

      if (sockets.size === 0) {
        this.clientSocketsByKey.delete(key);
      }
    }

    this.clientKeysBySocket.delete(socket);
  }

  sendClientPayload(socket: HubSocket, payload: string): boolean {
    if (!this.clientKeysBySocket.has(socket)) return false;

    if (
      (socket.raw?.bufferedAmount ?? 0) + Buffer.byteLength(payload, "utf8") >
      CLIENT_SOCKET_MAX_BUFFER_BYTES
    ) {
      this.dropClientSocket(socket, "client-backpressure");

      return false;
    }

    try {
      socket.send(payload);

      return true;
    } catch {
      this.dropClientSocket(socket, "client-send-failed");

      return false;
    }
  }

  private dropClientSocket(socket: HubSocket, reason: string): void {
    this.unregisterClient(socket);

    try {
      socket.close(1013, reason);
    } catch {}
  }

  onChangedMessage(listener: ChangedMessageListener): () => void {
    this.changedMessageListeners.add(listener);

    return () => {
      this.changedMessageListeners.delete(listener);
    };
  }

  registerTerminalClient(terminalId: string, socket: HubSocket): void {
    const sockets =
      this.terminalClientSocketsById.get(terminalId) ?? new Set<HubSocket>();

    sockets.add(socket);
    this.terminalClientSocketsById.set(terminalId, sockets);

    const terminalIds =
      this.terminalIdsByClientSocket.get(socket) ?? new Set<string>();

    terminalIds.add(terminalId);
    this.terminalIdsByClientSocket.set(socket, terminalIds);
  }

  claimTerminalResizeOwnership(terminalId: string, socket: HubSocket): void {
    this.terminalResizeOwnerById.set(terminalId, socket);
  }

  isTerminalResizeOwner(terminalId: string, socket: HubSocket): boolean {
    return this.terminalResizeOwnerById.get(terminalId) === socket;
  }

  unregisterTerminalClient(terminalId: string, socket: HubSocket): void {
    const sockets = this.terminalClientSocketsById.get(terminalId);

    if (sockets) {
      sockets.delete(socket);

      if (sockets.size === 0) {
        this.terminalClientSocketsById.delete(terminalId);
      }
    }

    this.releaseTerminalResizeOwnership(terminalId, socket, sockets);

    const terminalIds = this.terminalIdsByClientSocket.get(socket);

    if (!terminalIds) {
      return;
    }

    terminalIds.delete(terminalId);

    if (terminalIds.size === 0) {
      this.terminalIdsByClientSocket.delete(socket);
      this.clearTerminalSocketSendQueue(socket);
    }
  }

  unregisterTerminalClientSocket(socket: HubSocket): void {
    const terminalIds = this.terminalIdsByClientSocket.get(socket);

    if (!terminalIds) {
      return;
    }

    for (const terminalId of terminalIds) {
      const sockets = this.terminalClientSocketsById.get(terminalId);

      if (!sockets) {
        continue;
      }

      sockets.delete(socket);

      if (sockets.size === 0) {
        this.terminalClientSocketsById.delete(terminalId);
      }

      this.releaseTerminalResizeOwnership(terminalId, socket, sockets);
    }

    this.terminalIdsByClientSocket.delete(socket);
    this.clearTerminalSocketSendQueue(socket);
  }

  private releaseTerminalResizeOwnership(
    terminalId: string,
    socket: HubSocket,
    sockets: Set<HubSocket> | undefined,
  ): void {
    if (this.terminalResizeOwnerById.get(terminalId) !== socket) {
      return;
    }

    let replacement: HubSocket | undefined;

    for (const candidate of sockets ?? []) {
      replacement = candidate;
    }

    if (replacement === undefined) {
      this.terminalResizeOwnerById.delete(terminalId);
    } else {
      this.terminalResizeOwnerById.set(terminalId, replacement);
    }
  }

  sendTerminalSocketMessage(
    socket: HubSocket,
    message: TerminalServerMessage,
  ): void {
    this.sendOrQueueTerminalPayload(
      socket,
      encodeTerminalServerMessage(message),
    );
  }

  hasTerminalClients(terminalId: string): boolean {
    return (this.terminalClientSocketsById.get(terminalId)?.size ?? 0) > 0;
  }

  sendTerminalClientMessage(
    terminalId: string,
    message: TerminalServerMessage,
  ): void {
    const sockets = this.terminalClientSocketsById.get(terminalId);

    if (!sockets) {
      return;
    }

    const payload = encodeTerminalServerMessage(message);

    for (const socket of [...sockets]) {
      this.sendOrQueueTerminalPayload(socket, payload);
    }
  }

  private sendOrQueueTerminalPayload(socket: HubSocket, payload: string): void {
    const existingQueue = this.terminalSocketSendQueues.get(socket);

    if (
      !existingQueue &&
      (socket.raw?.bufferedAmount ?? 0) <= TERMINAL_SOCKET_HIGH_WATER_BYTES
    ) {
      try {
        socket.send(payload);

        return;
      } catch {
        this.dropTerminalSocket(socket, "terminal-send-failed");

        return;
      }
    }

    const queue = existingQueue ?? {
      bytes: 0,
      payloads: [],
      timeout: null,
    };

    const payloadBytes = Buffer.byteLength(payload, "utf8");

    if (queue.bytes + payloadBytes > TERMINAL_SOCKET_MAX_QUEUE_BYTES) {
      this.dropTerminalSocket(socket, "terminal-backpressure");

      return;
    }

    queue.payloads.push(payload);
    queue.bytes += payloadBytes;
    this.terminalSocketSendQueues.set(socket, queue);
    this.scheduleTerminalSocketDrain(socket, queue);
  }

  private scheduleTerminalSocketDrain(
    socket: HubSocket,
    queue: TerminalSocketSendQueue,
  ): void {
    if (queue.timeout !== null) {
      return;
    }

    queue.timeout = setTimeout(() => {
      queue.timeout = null;
      this.flushTerminalSocketQueue(socket, queue);
    }, TERMINAL_SOCKET_DRAIN_POLL_MS);
  }

  private flushTerminalSocketQueue(
    socket: HubSocket,
    queue: TerminalSocketSendQueue,
  ): void {
    if (this.terminalSocketSendQueues.get(socket) !== queue) {
      return;
    }

    while (
      queue.payloads.length > 0 &&
      (socket.raw?.bufferedAmount ?? 0) <= TERMINAL_SOCKET_HIGH_WATER_BYTES
    ) {
      const payload = queue.payloads[0];

      if (payload === undefined) {
        break;
      }

      try {
        socket.send(payload);
      } catch {
        this.dropTerminalSocket(socket, "terminal-send-failed");

        return;
      }

      queue.payloads.shift();
      queue.bytes -= Buffer.byteLength(payload, "utf8");
    }

    if (queue.payloads.length === 0) {
      this.clearTerminalSocketSendQueue(socket);

      return;
    }

    this.scheduleTerminalSocketDrain(socket, queue);
  }

  private dropTerminalSocket(socket: HubSocket, reason: string): void {
    this.unregisterTerminalClientSocket(socket);

    try {
      socket.close(1013, reason);
    } catch {}
  }

  private clearTerminalSocketSendQueue(socket: HubSocket): void {
    const queue = this.terminalSocketSendQueues.get(socket);

    if (!queue) {
      return;
    }

    if (queue.timeout !== null) {
      clearTimeout(queue.timeout);
    }

    this.terminalSocketSendQueues.delete(socket);
  }

  evictResourceSubscribers(kind: ResourceKind, id: string): void {
    const targets = {
      thread: { kind: "thread-detail", threadId: id },
      project: { kind: "project-detail", projectId: id },
      host: { kind: "host-detail", hostId: id },
      environment: { kind: "environment-detail", environmentId: id },
    } satisfies Record<ResourceKind, RealtimeSubscriptionTarget>;

    const target = targets[kind];
    const sockets = this.clientSocketsByKey.get(subscriptionKey(target));

    if (!sockets) return;

    const payload = JSON.stringify(
      sharingRevokedSignalSchema.parse({
        type: "plugin-signal",
        pluginId: "thread-sharing",
        channel: "access-revoked",
        payload: { resourceKind: kind, resourceId: id },
      }),
    );

    for (const socket of [...sockets]) {
      if (
        this.socketMatchesAudience(socket, {
          kind: "resource",
          resourceKind: kind,
          resourceId: id,
        })
      )
        continue;
      this.unsubscribe(socket, target);
      this.onResourceUnsubscribed?.(socket, target);

      if (
        this.sendClientPayload(socket, payload) &&
        this.clientKeysBySocket.get(socket)?.size === 0
      ) {
        this.unregisterClient(socket);

        try {
          socket.close(4003, "resource_access_revoked");
        } catch {}
      }
    }
  }

  notifyThreadCommentsChanged(threadId: string): void {
    const payload = JSON.stringify(
      threadCommentsChangedSignalSchema.parse({
        type: "plugin-signal",
        pluginId: "thread-sharing",
        channel: "comments-changed",
        payload: { threadId },
      }),
    );

    const sockets = this.clientSocketsByKey.get(
      subscriptionKey({ kind: "thread-detail", threadId }),
    );

    for (const socket of sockets ?? []) {
      if (
        this.socketMatchesAudience(socket, {
          kind: "resource",
          resourceKind: "thread",
          resourceId: threadId,
        })
      ) {
        this.sendClientPayload(socket, payload);
      }
    }
  }

  subscribe(socket: HubSocket, target: RealtimeSubscriptionTarget): void {
    this.getClientPrincipal(socket);
    const key = subscriptionKey(target);
    this.clientKeysBySocket.get(socket)?.add(key);

    const sockets = this.clientSocketsByKey.get(key) ?? new Set<HubSocket>();
    sockets.add(socket);
    this.clientSocketsByKey.set(key, sockets);
  }

  unsubscribe(socket: HubSocket, target: RealtimeSubscriptionTarget): void {
    const key = subscriptionKey(target);
    this.clientKeysBySocket.get(socket)?.delete(key);

    const sockets = this.clientSocketsByKey.get(key);

    if (!sockets) {
      return;
    }

    sockets.delete(socket);

    if (sockets.size === 0) {
      this.clientSocketsByKey.delete(key);
    }
  }

  private readonly seatbeltSessions = new Set<string>();

  private readonly catalogRevisionSessions = new Set<string>();
  private readonly managedFileSessions = new Set<string>();

  recordManagedFileSupport(sessionId: string): void {
    this.managedFileSessions.add(sessionId);
  }

  supportsManagedFiles(sessionId: string): boolean {
    return this.managedFileSessions.has(sessionId);
  }
  private readonly managedCommandSessions = new Map<string, string | null>();

  recordManagedCommandSupport(sessionId: string, bootId?: string): void {
    this.managedCommandSessions.set(sessionId, bootId ?? null);
  }

  managedCommandBoot(sessionId: string): string | null | undefined {
    return this.managedCommandSessions.get(sessionId);
  }

  private readonly forcedUpdateStopSessions = new Set<string>();
  private readonly antigravityLoginSessions = new Set<string>();

  recordAntigravityLoginSupport(sessionId: string): void {
    this.antigravityLoginSessions.add(sessionId);
  }

  supportsAntigravityLogin(hostId: string): boolean {
    const sessionId = this.getDaemonSessionIdForHost(hostId);

    return sessionId !== null && this.antigravityLoginSessions.has(sessionId);
  }

  recordForcedUpdateStopSupport(sessionId: string): void {
    this.forcedUpdateStopSessions.add(sessionId);
  }

  supportsForcedUpdateStop(hostId: string): boolean {
    const sessionId = this.getDaemonSessionIdForHost(hostId);

    return sessionId !== null && this.forcedUpdateStopSessions.has(sessionId);
  }

  recordDaemonSeatbeltVerification(sessionId: string): void {
    this.seatbeltSessions.add(sessionId);
  }

  getVerifiedDaemonIsolation(sessionId: string): "sandboxed" | null {
    return this.seatbeltSessions.has(sessionId) ? "sandboxed" : null;
  }

  recordDaemonCatalogRevisionSupport(sessionId: string): void {
    this.catalogRevisionSessions.add(sessionId);
  }

  daemonSupportsCatalogRevision(sessionId: string): boolean {
    return this.catalogRevisionSessions.has(sessionId);
  }

  recordDaemonSessionPlatform(sessionId: string, platform: HostPlatform): void {
    this.daemonSessionPlatformsBySessionId.set(sessionId, platform);
  }

  recordDaemonSessionRuntimeUpdate(
    sessionId: string,
    runtimeUpdate: DaemonRuntimeUpdate,
  ): void {
    this.daemonSessionRuntimeUpdatesBySessionId.set(sessionId, runtimeUpdate);
  }

  recordDaemonSessionReportsOpenWork(
    sessionId: string,
    reportsOpenWork: boolean,
  ): void {
    if (reportsOpenWork) {
      this.daemonSessionIdsReportingOpenWork.add(sessionId);
    } else {
      this.daemonSessionIdsReportingOpenWork.delete(sessionId);
    }
  }

  daemonReportsOpenWorkForHost(hostId: string): boolean {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    return (
      sessionId !== undefined &&
      this.daemonSessionIdsReportingOpenWork.has(sessionId)
    );
  }

  getDaemonSessionAutomaticUpdates(sessionId: string): boolean | null {
    return (
      this.daemonSessionRuntimeUpdatesBySessionId.get(sessionId)
        ?.automaticUpdates ?? null
    );
  }

  getDaemonSessionRuntimeVersion(sessionId: string): string | null {
    return (
      this.daemonSessionRuntimeUpdatesBySessionId.get(sessionId)
        ?.runtimeVersion ?? null
    );
  }

  recordDaemonSessionLocalApiPort(
    sessionId: string,
    localApiPort: number | null,
  ): void {
    this.daemonSessionLocalApiPortsBySessionId.set(sessionId, localApiPort);
  }

  registerDaemon(
    sessionId: string,
    hostId: string,
    socket: HubSocket,
    audience: NotificationAudience = OWNER_AUDIENCE,
  ): void {
    this.cancelPendingDaemonDisconnect(sessionId);
    const existingSessionId = this.daemonSessionIdsByHost.get(hostId);

    if (existingSessionId && existingSessionId !== sessionId) {
      this.cancelPendingDaemonDisconnect(existingSessionId);
      this.unregisterDaemon(existingSessionId);
    }

    const connectedAt = Date.now();

    this.daemonSessions.set(sessionId, {
      connectedAt,
      heardSinceLivenessCheck: true,
      hostId,
      lastHeardAt: connectedAt,
      leaseRenewedAt: connectedAt,
      localApiPort:
        this.daemonSessionLocalApiPortsBySessionId.get(sessionId) ?? null,
      platform:
        this.daemonSessionPlatformsBySessionId.get(sessionId) ?? "unknown",
      quietLivenessChecks: 0,
      socket,
    });
    this.daemonSessionIdsByHost.set(hostId, sessionId);
    this.resolveDaemonRegistrationWaiters(hostId);
    this.notifyHost(hostId, ["host-connected"], audience);
  }

  unregisterDaemon(sessionId: string): void {
    this.contentSearchSessions.delete(sessionId);
    this.seatbeltSessions.delete(sessionId);
    this.catalogRevisionSessions.delete(sessionId);
    this.managedFileSessions.delete(sessionId);
    this.managedCommandSessions.delete(sessionId);
    this.forcedUpdateStopSessions.delete(sessionId);
    this.antigravityLoginSessions.delete(sessionId);
    this.daemonSessionLocalApiPortsBySessionId.delete(sessionId);
    this.daemonSessionPlatformsBySessionId.delete(sessionId);
    this.daemonSessionRuntimeUpdatesBySessionId.delete(sessionId);
    this.daemonSessionIdsReportingOpenWork.delete(sessionId);
    const entry = this.daemonSessions.get(sessionId);

    if (!entry) {
      return;
    }

    this.machineHealth.disconnected(entry.hostId, entry.lastHeardAt);
    this.daemonSessions.delete(sessionId);
    this.rejectHostOnlineRpcWaitersForSession(sessionId);

    if (this.daemonSessionIdsByHost.get(entry.hostId) === sessionId) {
      this.daemonSessionIdsByHost.delete(entry.hostId);
    }

    const waiters = this.daemonSessionCloseWaiters.get(sessionId);

    if (waiters !== undefined) {
      this.daemonSessionCloseWaiters.delete(sessionId);

      for (const waiter of waiters) {
        clearTimeout(waiter.timeout);
        waiter.resolve(true);
      }
    }
  }

  recordDaemonActivity(sessionId: string): void {
    const entry = this.daemonSessions.get(sessionId);

    if (entry) {
      entry.heardSinceLivenessCheck = true;
      entry.lastHeardAt = Date.now();
    }
  }

  getDaemonSessionSocket(sessionId: string): HubSocket | null {
    return this.daemonSessions.get(sessionId)?.socket ?? null;
  }

  getDaemonLastHeardAt(sessionId: string): number | null {
    return this.daemonSessions.get(sessionId)?.lastHeardAt ?? null;
  }

  takeDaemonLeaseRenewal(
    sessionId: string,
    now: number,
    renewalIntervalMs: number,
  ): boolean {
    const entry = this.daemonSessions.get(sessionId);

    if (
      entry === undefined ||
      (now >= entry.leaseRenewedAt &&
        now - entry.leaseRenewedAt < renewalIntervalMs)
    ) {
      return false;
    }

    entry.leaseRenewedAt = now;

    return true;
  }

  takeSilentDaemonSessionIds(maxQuietChecks: number): string[] {
    const silentSessionIds: string[] = [];

    for (const [sessionId, entry] of this.daemonSessions) {
      if (entry.heardSinceLivenessCheck) {
        entry.heardSinceLivenessCheck = false;
        entry.quietLivenessChecks = 0;
        continue;
      }

      entry.quietLivenessChecks += 1;

      if (entry.quietLivenessChecks >= maxQuietChecks) {
        silentSessionIds.push(sessionId);
      }
    }

    return silentSessionIds;
  }

  hasDaemonForHost(hostId: string): boolean {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    return sessionId !== undefined && this.daemonSessions.has(sessionId);
  }

  getDaemonConnectedAtForHost(hostId: string): number | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    if (sessionId === undefined) {
      return null;
    }

    return this.daemonSessions.get(sessionId)?.connectedAt ?? null;
  }

  getDaemonSessionIdForHost(hostId: string): string | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    if (!sessionId || !this.daemonSessions.has(sessionId)) {
      return null;
    }

    return sessionId;
  }

  getDaemonPlatformForHost(hostId: string): HostPlatform | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    if (!sessionId) {
      return null;
    }

    return this.daemonSessions.get(sessionId)?.platform ?? null;
  }

  listDaemonLocalApiPorts(): number[] {
    const ports = new Set<number>();

    for (const session of this.daemonSessions.values()) {
      if (session.localApiPort !== null) {
        ports.add(session.localApiPort);
      }
    }

    return [...ports].sort((left, right) => left - right);
  }

  listConnectedHostIds(): string[] {
    return [...this.daemonSessionIdsByHost.keys()];
  }

  async waitForDaemonForHost(
    hostId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (this.hasDaemonForHost(hostId)) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const waiter: DaemonRegistrationWaiter = {
        resolve,
        timeout: setTimeout(() => {
          this.deleteDaemonRegistrationWaiter(hostId, waiter);
          resolve(false);
        }, timeoutMs),
      };

      const waiters =
        this.daemonRegistrationWaiters.get(hostId) ??
        new Set<DaemonRegistrationWaiter>();

      waiters.add(waiter);
      this.daemonRegistrationWaiters.set(hostId, waiters);
    });
  }

  async waitForDaemonSessionClose(
    sessionId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (!this.daemonSessions.has(sessionId)) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const waiter: DaemonSessionCloseWaiter = {
        resolve,
        timeout: setTimeout(() => {
          const waiters = this.daemonSessionCloseWaiters.get(sessionId);
          waiters?.delete(waiter);

          if (waiters?.size === 0) {
            this.daemonSessionCloseWaiters.delete(sessionId);
          }

          resolve(false);
        }, timeoutMs),
      };

      const waiters =
        this.daemonSessionCloseWaiters.get(sessionId) ??
        new Set<DaemonSessionCloseWaiter>();

      waiters.add(waiter);
      this.daemonSessionCloseWaiters.set(sessionId, waiters);
    });
  }

  requestDaemonShutdown(sessionId: string): boolean {
    const entry = this.daemonSessions.get(sessionId);

    if (entry === undefined) {
      return false;
    }

    entry.socket.send(JSON.stringify({ type: "machine.shutdown" }));

    return true;
  }

  closeDaemonSession(
    sessionId: string,
    reason: HostDaemonSessionCloseReason,
  ): void {
    const entry = this.daemonSessions.get(sessionId);

    if (entry) {
      entry.socket.send(JSON.stringify({ type: "session-close", reason }));
    }

    this.closeDaemonSessionSocket(sessionId, reason);
  }

  closeDaemonSessionSocket(
    sessionId: string,
    reason: HostDaemonSessionCloseReason,
  ): void {
    this.cancelPendingDaemonDisconnect(sessionId);
    this.daemonSessions.get(sessionId)?.socket.close(1000, reason);
    this.unregisterDaemon(sessionId);
  }

  scheduleDaemonDisconnect(
    sessionId: string,
    delayMs: number,
    callback: () => void,
  ): void {
    scheduleTimer(this.pendingDaemonDisconnects, sessionId, delayMs, callback);
  }

  cancelPendingDaemonDisconnect(sessionId: string): void {
    cancelTimer(this.pendingDaemonDisconnects, sessionId);
  }

  requestHostOnlineRpc(args: {
    hostId: string;
    onTransport?: HostOnlineRpcWaiter["onTransport"];
    expectedSessionId?: string;
    message: HostDaemonOnlineRpcRequestMessage;
    signal?: AbortSignal;
    timeoutMs: number;
  }): Promise<HostDaemonOnlineRpcResponseMessage> {
    if (args.signal?.aborted) return Promise.reject(args.signal.reason);
    const sessionId = this.daemonSessionIdsByHost.get(args.hostId);

    if (
      !sessionId ||
      (args.expectedSessionId !== undefined &&
        sessionId !== args.expectedSessionId)
    ) {
      return Promise.reject(new HostOnlineRpcUnavailableError());
    }

    const session = this.daemonSessions.get(sessionId);

    if (!session) {
      return Promise.reject(new HostOnlineRpcUnavailableError());
    }

    return new Promise<HostDaemonOnlineRpcResponseMessage>(
      (resolve, reject) => {
        const onAbort = () => {
          this.deleteHostOnlineRpcWaiter(args.message.requestId, waiter);
          reject(args.signal?.reason);
        };

        const waiter: HostOnlineRpcWaiter = {
          onTransport: args.onTransport,
          reject,
          removeAbortListener: () =>
            args.signal?.removeEventListener("abort", onAbort),
          resolve,
          sessionId,
          timeout: setTimeout(() => {
            this.deleteHostOnlineRpcWaiter(args.message.requestId, waiter);
            this.machineHealth.command(args.hostId, "timeout");
            reject(new HostOnlineRpcTimeoutError());
          }, args.timeoutMs),
        };

        args.signal?.addEventListener("abort", onAbort, { once: true });
        this.hostOnlineRpcWaiters.set(args.message.requestId, waiter);
        const startedAt = Date.now();

        this.outstandingHostRpcs.set(args.message.requestId, {
          hostId: args.hostId,
          sessionId,
          commandType: args.message.command.type,
          startedAt,
          expiresAt: startedAt + args.timeoutMs + OUTSTANDING_HOST_RPC_GRACE_MS,
        });

        try {
          args.onTransport?.("rpc.encode");
          const payload = JSON.stringify(args.message);
          args.onTransport?.("rpc.encoded");
          session.socket.send(payload);
          args.onTransport?.("rpc.sent");
        } catch (error) {
          this.deleteHostOnlineRpcWaiter(args.message.requestId, waiter);
          this.outstandingHostRpcs.delete(args.message.requestId);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
    );
  }

  recordHostOnlineRpcResponse(
    args: RecordHostOnlineRpcResponseArgs,
  ): HostOnlineRpcResponseDisposition {
    this.pruneExpiredOutstandingHostRpcs();
    const operation = this.outstandingHostRpcs.get(args.message.requestId);
    const session = this.daemonSessions.get(args.sessionId);

    if (operation === undefined || session === undefined) {
      return { handled: false, reason: "stale" };
    }

    const waiter = this.hostOnlineRpcWaiters.get(args.message.requestId);

    if (
      operation.sessionId !== args.sessionId &&
      (session.hostId !== operation.hostId ||
        this.daemonSessions.has(operation.sessionId) ||
        waiter !== undefined ||
        operation.commandType !== args.message.commandType)
    ) {
      return {
        expectedSessionId: operation.sessionId,
        handled: false,
        reason: "session_mismatch",
      };
    }

    if (operation.commandType === args.message.commandType)
      this.outstandingHostRpcs.delete(args.message.requestId);
    else if (waiter === undefined) return { handled: false, reason: "stale" };

    if (waiter !== undefined) {
      const failedToRespond =
        !args.message.ok &&
        (args.message.errorCode === "command_timeout" ||
          args.message.errorCode === "workspace_read_timeout" ||
          args.message.errorCode === "windows_job_timeout");

      this.machineHealth.command(
        operation.hostId,
        failedToRespond ? "timeout" : "reply",
      );
      waiter.onTransport?.("rpc.reply");
      this.deleteHostOnlineRpcWaiter(args.message.requestId, waiter);

      if (args.deliverAfter === undefined) {
        waiter.resolve(args.message);
      } else {
        const message = args.message;
        void args.deliverAfter().then(
          () => waiter.resolve(message),
          () => waiter.resolve(message),
        );
      }
    }

    return { handled: true };
  }

  registerThreadEventWaiter(
    threadId: string,
    timeoutMs: number,
  ): {
    promise: Promise<readonly ThreadChangeKind[] | null>;
    cancel: () => void;
  } {
    let waiter: ThreadEventWaiter;

    const promise = new Promise<readonly ThreadChangeKind[] | null>(
      (resolve) => {
        waiter = {
          resolve,
          timeout: setTimeout(() => {
            this.deleteThreadEventWaiter(threadId, waiter);
            resolve(null);
          }, timeoutMs),
        };

        const waiters =
          this.threadEventWaiters.get(threadId) ?? new Set<ThreadEventWaiter>();

        waiters.add(waiter);
        this.threadEventWaiters.set(threadId, waiters);
      },
    );

    const cancel = () => {
      this.deleteThreadEventWaiter(threadId, waiter!);
    };

    return { promise, cancel };
  }

  notifyThread(
    threadId: string,
    changes: ThreadChangeKind[],
    audience: NotificationAudience,
    metadata?: ThreadChangeMetadata,
  ): void {
    const deliveredChanges = [...changes];

    afterCommit(() =>
      this.deliverThreadChange(threadId, deliveredChanges, audience, metadata),
    );
  }

  private hasThreadListOrDetailSubscriber(
    threadId: string,
    audience: NotificationAudience,
  ): boolean {
    if (audience.kind === "users" && audience.userIds.length === 0) {
      return false;
    }

    for (const key of [
      subscriptionKey({ kind: "thread-list" }),
      subscriptionKey({ kind: "thread-detail", threadId }),
    ]) {
      const sockets = this.clientSocketsByKey.get(key);

      if (!sockets) continue;

      for (const socket of sockets) {
        if (this.socketMatchesAudience(socket, audience)) {
          return true;
        }
      }
    }

    return false;
  }

  private deliverThreadChange(
    threadId: string,
    changes: ThreadChangeKind[],
    audience: NotificationAudience,
    metadata?: ThreadChangeMetadata,
  ): void {
    for (const listener of this.threadChangeListeners)
      listener(threadId, changes, metadata);

    if (this.privateThread?.(threadId)) return;

    if (changes.includes("events-appended"))
      emitPluginThreadEvents(threadId, metadata);

    const resolveListEntry = (): ThreadListEntry | null => {
      const needsListEntry =
        this.threadListEntryResolver !== null &&
        carriesThreadListEntry(changes, metadata) &&
        (this.changedMessageListeners.size > 0 ||
          this.hasThreadListOrDetailSubscriber(threadId, audience));

      return needsListEntry ? this.threadListEntryResolver!(threadId) : null;
    };

    if (isNoisyDetailUsageOnlyChange({ changes, metadata })) {
      this.queueThreadDetailUsage(threadId, metadata, audience);
      this.resolveThreadEventWaiters(threadId, changes);

      return;
    }

    if (shouldFlushCoalescedThreadEvents(changes, metadata)) {
      this.flushPendingThreadDetailUsage(threadId);
      this.flushPendingBackgroundActivity(
        threadId,
        !carriesThreadListEntry(changes, metadata),
      );
    } else {
      this.flushPendingThreadDetailUsage(threadId);
    }

    if (isCoalescableBackgroundActivityChange({ changes, metadata })) {
      const existingBurst =
        this.pendingBackgroundActivityByThread.get(threadId);

      if (
        existingBurst !== undefined &&
        sameNotificationAudience(existingBurst.audience, audience)
      ) {
        mergeIntoPendingBurst(existingBurst, metadata);

        const detailMessage: ThreadChangedMessage = {
          type: "changed",
          entity: "thread",
          id: threadId,
          ...(metadata ? { metadata } : {}),
          changes,
        };

        this.notifyThreadDetailSubscribers(threadId, detailMessage, audience);
        this.resolveThreadEventWaiters(threadId, changes);

        return;
      }

      if (existingBurst !== undefined) {
        this.flushPendingBackgroundActivity(threadId, true);
      }

      const listEntry = resolveListEntry();

      const messageMetadata =
        listEntry === null ? metadata : { ...metadata, listEntry };

      const message: ThreadChangedMessage = {
        type: "changed",
        entity: "thread",
        id: threadId,
        ...(messageMetadata ? { metadata: messageMetadata } : {}),
        changes,
      };

      this.notifyClients(message, audience);

      const timeout = setTimeout(() => {
        this.flushPendingBackgroundActivity(threadId, true);
      }, THREAD_BACKGROUND_ACTIVITY_COALESCE_MS);

      timeout.unref?.();
      this.pendingBackgroundActivityByThread.set(threadId, {
        audience,
        eventTypes: new Set(metadata?.eventTypes ?? []),
        timelineSequence: metadata?.timelineSequence,
        eventSequenceRange: metadata?.eventSequenceRange,
        hasEventSequenceRange: metadata?.eventSequenceRange !== undefined,
        merged: false,
        timeout,
      });

      this.resolveThreadEventWaiters(threadId, changes);

      return;
    }

    const listEntry = resolveListEntry();

    const messageMetadata =
      listEntry === null ? metadata : { ...metadata, listEntry };

    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(messageMetadata ? { metadata: messageMetadata } : {}),
      changes,
    };

    if (isThreadDetailOnlyChange(message)) {
      this.notifyThreadDetailSubscribers(threadId, message, audience);
    } else if (isThreadListRelevantChange(message)) {
      this.notifyClients(message, audience);
    } else {
      this.notifyThreadEventsAppendedCoalesced(threadId, message, audience);
    }

    this.resolveThreadEventWaiters(threadId, changes);
  }

  private resolveThreadEventWaiters(
    threadId: string,
    changes: ThreadChangeKind[],
  ): void {
    const threadEventWaiters = this.threadEventWaiters.get(threadId);

    if (threadEventWaiters) {
      for (const waiter of threadEventWaiters) {
        clearTimeout(waiter.timeout);
        waiter.resolve(changes);
      }

      this.threadEventWaiters.delete(threadId);
    }
  }

  notifyThreadOpen(
    thread: { projectId: string; threadId: string },
    request: { split: ThreadOpenSplit; file: ThreadOpenFile | null },
    audience: NotificationAudience,
  ): number {
    return this.sendPayloadToAudience(
      JSON.stringify(
        threadOpenSignalSchema.parse({
          type: "thread-open",
          projectId: thread.projectId,
          threadId: thread.threadId,
          split: request.split,
          file: request.file,
        }),
      ),
      audience,
    );
  }

  notifyThreadPaneAction(
    thread: { projectId: string; threadId: string },
    action: ThreadPaneAction,
    audience: NotificationAudience,
  ): number {
    return this.sendPayloadToAudience(
      JSON.stringify(
        threadPaneActionSignalSchema.parse({
          type: "thread-pane-action",
          projectId: thread.projectId,
          threadId: thread.threadId,
          action,
        }),
      ),
      audience,
    );
  }

  notifyPluginSignal(
    pluginId: string,
    channel: string,
    payload: unknown,
    audience: NotificationAudience,
  ): number {
    const serialized = JSON.stringify(
      pluginSignalSchema.parse({
        type: "plugin-signal",
        pluginId,
        channel,
        payload,
      }),
    );

    return this.sendPayloadToAudience(serialized, audience);
  }

  private socketMatchesAudience(
    socket: HubSocket,
    audience: NotificationAudience,
  ): boolean {
    const principal = this.clientPrincipalsBySocket.get(socket);

    if (!principal) return false;

    switch (audience.kind) {
      case "owner":
        return principal.role === "owner";
      case "user":
        return principal.userId === audience.userId;
      case "users":
        return audience.userIds.includes(principal.userId);
      case "all":
        return true;
      case "resource":
        return (
          this.resourceAccessResolver?.(
            principal,
            audience.resourceKind,
            audience.resourceId,
          ) ?? false
        );
    }
  }

  private sendPayloadToAudience(
    payload: string,
    audience: NotificationAudience,
  ): number {
    if (audience.kind === "users" && audience.userIds.length === 0) {
      return 0;
    }

    let delivered = 0;

    for (const socket of this.clientKeysBySocket.keys()) {
      if (!this.socketMatchesAudience(socket, audience)) {
        continue;
      }

      if (this.sendClientPayload(socket, payload)) delivered += 1;
    }

    return delivered;
  }

  notifyProject(
    projectId: string,
    changes: ProjectChangeKind[],
    audience: NotificationAudience,
  ): void {
    const deliveredChanges = [...changes];

    afterCommit(() =>
      this.notifyClients(
        {
          type: "changed",
          entity: "project",
          id: projectId,
          changes: deliveredChanges,
        },
        audience,
      ),
    );
  }

  notifyEnvironment(
    environmentId: string,
    changes: EnvironmentChangeKind[],
    audience: NotificationAudience,
  ): void {
    const deliveredChanges = [...changes];

    afterCommit(() =>
      this.notifyClients(
        {
          type: "changed",
          entity: "environment",
          id: environmentId,
          changes: deliveredChanges,
        },
        audience,
      ),
    );
  }

  notifyHost(
    hostId: string,
    changes: HostChangeKind[],
    audience: NotificationAudience,
  ): void {
    const deliveredChanges = [...changes];

    afterCommit(() =>
      this.notifyClients(
        {
          type: "changed",
          entity: "host",
          id: hostId,
          changes: deliveredChanges,
        },
        audience,
      ),
    );
  }

  requestHostProtocolUpdateRetry(hostId: string): void {
    this.hostProtocolUpdateRetryRequests.add(hostId);
  }

  takeHostProtocolUpdateRetry(hostId: string): boolean {
    if (!this.hostProtocolUpdateRetryRequests.has(hostId)) {
      return false;
    }

    this.hostProtocolUpdateRetryRequests.delete(hostId);

    return true;
  }

  notifySystem(
    changes: SystemChangeKind[],
    audience: NotificationAudience,
  ): void {
    const deliveredChanges = [...changes];

    afterCommit(() =>
      this.notifyClients(
        {
          type: "changed",
          entity: "system",
          changes: deliveredChanges,
        },
        audience,
      ),
    );
  }

  private deleteThreadEventWaiter(
    threadId: string,
    waiter: ThreadEventWaiter,
  ): void {
    const waiters = this.threadEventWaiters.get(threadId);

    if (!waiters) {
      return;
    }

    clearTimeout(waiter.timeout);
    waiters.delete(waiter);

    if (waiters.size === 0) {
      this.threadEventWaiters.delete(threadId);
    }
  }

  private deleteHostOnlineRpcWaiter(
    requestId: string,
    waiter: HostOnlineRpcWaiter,
  ): void {
    clearTimeout(waiter.timeout);
    waiter.removeAbortListener();

    if (this.hostOnlineRpcWaiters.get(requestId) === waiter) {
      this.hostOnlineRpcWaiters.delete(requestId);
    }
  }

  private rejectHostOnlineRpcWaitersForSession(sessionId: string): void {
    for (const [requestId, waiter] of this.hostOnlineRpcWaiters) {
      if (waiter.sessionId !== sessionId) {
        continue;
      }

      this.deleteHostOnlineRpcWaiter(requestId, waiter);
      waiter.reject(new HostOnlineRpcUnavailableError());
    }
  }

  private deleteDaemonRegistrationWaiter(
    hostId: string,
    waiter: DaemonRegistrationWaiter,
  ): void {
    clearTimeout(waiter.timeout);
    const waiters = this.daemonRegistrationWaiters.get(hostId);

    if (!waiters) {
      return;
    }

    waiters.delete(waiter);

    if (waiters.size === 0) {
      this.daemonRegistrationWaiters.delete(hostId);
    }
  }

  private resolveDaemonRegistrationWaiters(hostId: string): void {
    const waiters = this.daemonRegistrationWaiters.get(hostId);

    if (!waiters) {
      return;
    }

    for (const waiter of waiters) {
      clearTimeout(waiter.timeout);
      waiter.resolve(true);
    }

    this.daemonRegistrationWaiters.delete(hostId);
  }

  private notifyThreadDetailSubscribers(
    threadId: string,
    message: ThreadChangedMessage,
    audience: NotificationAudience,
  ): string | null {
    this.realtimeSeq += 1;
    const payload = serializeServerMessage(message);

    if (payload === null) {
      return null;
    }

    const detailSockets = this.clientSocketsByKey.get(
      subscriptionKey({ kind: "thread-detail", threadId }),
    );

    if (detailSockets) {
      const matchingSockets: HubSocket[] = [];

      for (const socket of detailSockets) {
        if (this.socketMatchesAudience(socket, audience)) {
          matchingSockets.push(socket);
        }
      }

      this.notifyClientsByKeySet(matchingSockets, payload, message);
    }

    this.notifyChangedMessageListeners(message);

    return payload;
  }

  private queueThreadDetailUsage(
    threadId: string,
    metadata: ThreadChangeMetadata | undefined,
    audience: NotificationAudience,
  ): void {
    const existing = this.pendingThreadDetailUsageByThread.get(threadId);

    if (existing !== undefined) {
      if (sameNotificationAudience(existing.audience, audience)) {
        mergeIntoPendingBurst(existing, metadata);

        return;
      }

      this.flushPendingThreadDetailUsage(threadId);
    }

    const timeout = setTimeout(() => {
      this.flushPendingThreadDetailUsage(threadId);
    }, THREAD_DETAIL_USAGE_COALESCE_MS);

    timeout.unref?.();
    this.pendingThreadDetailUsageByThread.set(threadId, {
      audience,
      eventTypes: new Set(metadata?.eventTypes ?? []),
      timelineSequence: metadata?.timelineSequence,
      eventSequenceRange: metadata?.eventSequenceRange,
      hasEventSequenceRange: metadata?.eventSequenceRange !== undefined,
      merged: true,
      timeout,
    });
  }

  private flushPendingThreadDetailUsage(threadId: string): void {
    const pending = this.pendingThreadDetailUsageByThread.get(threadId);

    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingThreadDetailUsageByThread.delete(threadId);

    const metadata = buildMergedThreadMetadata(pending);

    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(metadata ? { metadata } : {}),
      changes: ["events-appended"],
    };

    this.notifyThreadEventsAppendedCoalesced(
      threadId,
      message,
      pending.audience,
    );
  }

  private flushPendingBackgroundActivity(
    threadId: string,
    emitIfMerged: boolean,
  ): void {
    const pending = this.pendingBackgroundActivityByThread.get(threadId);

    if (!pending) {
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingBackgroundActivityByThread.delete(threadId);

    if (!pending.merged || !emitIfMerged) {
      return;
    }

    const needsListEntry =
      this.threadListEntryResolver !== null &&
      (this.changedMessageListeners.size > 0 ||
        this.hasThreadListOrDetailSubscriber(threadId, pending.audience));

    const listEntry = needsListEntry
      ? this.threadListEntryResolver!(threadId)
      : null;

    const metadata = buildMergedThreadMetadata(pending, {
      backgroundActivityChanged: true,
      ...(listEntry === null ? {} : { listEntry }),
    });

    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(metadata ? { metadata } : {}),
      changes: ["events-appended"],
    };

    this.notifyClients(message, pending.audience);
  }

  private notifyThreadEventsAppendedCoalesced(
    threadId: string,
    message: ThreadChangedMessage,
    audience: NotificationAudience,
  ): void {
    const payload = this.notifyThreadDetailSubscribers(
      threadId,
      message,
      audience,
    );

    if (payload === null) {
      return;
    }

    const eventTypes = message.metadata?.eventTypes ?? [];
    const pending = this.pendingThreadListEventsAppendedByThread.get(threadId);

    if (pending) {
      for (const eventType of eventTypes) {
        pending.eventTypes.add(eventType);
      }

      if (message.metadata?.timelineSequence !== undefined) {
        pending.timelineSequence = Math.max(
          pending.timelineSequence ?? 0,
          message.metadata.timelineSequence,
        );
      }

      pending.merged = true;

      return;
    }

    this.notifyThreadListOnlySockets(threadId, payload, audience, message);

    const timeout = setTimeout(() => {
      this.flushPendingThreadListEventsAppended(threadId);
    }, THREAD_LIST_EVENTS_APPENDED_COALESCE_MS);

    timeout.unref?.();
    this.pendingThreadListEventsAppendedByThread.set(threadId, {
      audience,
      eventTypes: new Set(eventTypes),
      timelineSequence: message.metadata?.timelineSequence,
      merged: false,
      timeout,
    });
  }

  private flushPendingThreadListEventsAppended(threadId: string): void {
    const pending = this.pendingThreadListEventsAppendedByThread.get(threadId);

    if (!pending) {
      return;
    }

    this.pendingThreadListEventsAppendedByThread.delete(threadId);

    if (!pending.merged) {
      return;
    }

    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(pending.eventTypes.size > 0 || pending.timelineSequence !== undefined
        ? {
            metadata: {
              ...(pending.eventTypes.size > 0
                ? { eventTypes: [...pending.eventTypes] }
                : {}),
              ...(pending.timelineSequence !== undefined
                ? { timelineSequence: pending.timelineSequence }
                : {}),
            },
          }
        : {}),
      changes: ["events-appended"],
    };

    const payload = serializeServerMessage(message);

    if (payload === null) {
      return;
    }

    this.notifyThreadListOnlySockets(
      threadId,
      payload,
      pending.audience,
      message,
    );
  }

  private notifyThreadListOnlySockets(
    threadId: string,
    payload: string,
    audience: NotificationAudience,
    message: ThreadChangedMessage,
  ): void {
    const listSockets = this.clientSocketsByKey.get(
      subscriptionKey({ kind: "thread-list" }),
    );

    if (!listSockets) {
      return;
    }

    const detailKey = subscriptionKey({ kind: "thread-detail", threadId });

    for (const socket of listSockets) {
      if (this.clientKeysBySocket.get(socket)?.has(detailKey)) {
        continue;
      }

      if (!this.socketMatchesAudience(socket, audience)) {
        continue;
      }

      this.notifyClientsByKeySet([socket], payload, message);
    }
  }

  private notifyClients(
    message: ServerChangedMessage,
    audience: NotificationAudience,
  ): void {
    this.realtimeSeq += 1;

    if (audience.kind === "users" && audience.userIds.length === 0) {
      this.notifyChangedMessageListeners(message);

      return;
    }

    const sockets = new Set<HubSocket>();

    for (const key of subscriptionKeysForMessage(message)) {
      const specificSockets = this.clientSocketsByKey.get(key);

      if (!specificSockets) {
        continue;
      }

      for (const socket of specificSockets) {
        if (!this.socketMatchesAudience(socket, audience)) {
          continue;
        }

        sockets.add(socket);
      }
    }

    if (sockets.size === 0) {
      this.notifyChangedMessageListeners(message);

      return;
    }

    const payload = serializeServerMessage(message);

    if (payload === null) {
      return;
    }

    this.notifyClientsByKeySet(sockets, payload, message);
    this.notifyChangedMessageListeners(message);
  }

  private notifyClientsByKeySet(
    sockets: Iterable<HubSocket>,
    payload: string,
    message?: ServerChangedMessage,
  ): void {
    const isThreadWithMetadata =
      message?.entity === "thread" && message.metadata !== undefined;

    const listEntry =
      message?.entity === "thread" ? message.metadata?.listEntry : undefined;

    const threadOwnerId =
      isThreadWithMetadata && this.threadOwnerResolver
        ? this.threadOwnerResolver(message.id)
        : undefined;

    let strippedPayload: string | undefined;
    let redactedPayload: string | null | undefined;

    for (const socket of sockets) {
      const principal = this.clientPrincipalsBySocket.get(socket);

      if (
        isThreadWithMetadata &&
        principal &&
        threadOwnerId !== undefined &&
        threadOwnerId !== principal.userId
      ) {
        if (strippedPayload === undefined) {
          strippedPayload = JSON.stringify({
            type: "changed",
            entity: "thread",
            id: message.id,
            changes: message.changes,
          });
        }

        this.sendClientPayload(socket, strippedPayload);
        continue;
      }

      if (
        message?.entity === "thread" &&
        listEntry?.environmentId &&
        principal &&
        this.resourceAccessResolver &&
        !this.resourceAccessResolver(
          principal,
          "environment",
          listEntry.environmentId,
        )
      ) {
        if (redactedPayload === undefined) {
          redactedPayload = JSON.stringify({
            ...message,
            metadata: {
              ...message.metadata,
              listEntry: {
                ...listEntry,
                environmentHostId: null,
                environmentName: null,
                environmentBranchName: null,
                environmentPath: null,
                environmentProviderId: null,
                environmentIsWorktree: null,
                environmentWorkspaceDisplayKind: "other",
              },
            },
          });
        }

        if (redactedPayload !== null) {
          this.sendClientPayload(socket, redactedPayload);
        }
      } else {
        this.sendClientPayload(socket, payload);
      }
    }
  }

  private notifyChangedMessageListeners(message: ServerChangedMessage): void {
    for (const listener of this.changedMessageListeners) {
      listener(message);
    }
  }

  sendDaemonMessage(
    hostId: string,
    message: HostDaemonServerWsMessage,
  ): boolean {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);

    if (!sessionId) {
      return false;
    }

    return this.sendDaemonSessionMessage(sessionId, message);
  }

  sendDaemonSessionMessage(
    sessionId: string,
    message: HostDaemonServerWsMessage,
  ): boolean {
    const session = this.daemonSessions.get(sessionId);

    if (!session) {
      return false;
    }

    session.socket.send(JSON.stringify(message));

    return true;
  }
}
