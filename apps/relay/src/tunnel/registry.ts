import { and, eq, isNull } from "drizzle-orm";
import { WebSocket, type RawData } from "ws";
import { machine, server } from "../connect-db/index.js";
import {
  ControlFrameTooLargeError,
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  HTTP_REQUEST_TOO_LARGE,
  InvalidFrameError,
  MAX_CHUNK_BYTES,
  TUNNEL_REPLACED_CLOSE_REASON,
  decodeFrame,
  encodeFrame,
  sanitizeWsCloseCode,
  truncateWsCloseReason,
  type Frame,
  type HeaderPair,
} from "@omnyo/tunnel-client/contract";
import {
  MAX_STREAMS_PER_TUNNEL,
  RETURN_GRACE_MS,
  STREAM_BUFFER_LIMIT_BYTES,
  USER_BUFFER_LIMIT_BYTES,
  TUNNEL_SILENCE_LIMIT_MS,
  type RelayLogger,
  type TunnelAttachment,
  type TunnelHttpRequest,
  type TunnelOwner,
  type TunnelRegistry,
  type TunnelWsOpenResult,
  type TunnelWsRequest,
  type VisitorGrant,
  type VisitorStreamHandle,
} from "../contracts.js";
import type { RelayDatabase } from "../db.js";
import {
  relayTextResponse,
  teamServerUpdateRequiredResponse,
  tunnelOfflineResponse,
} from "./offline.js";
import { withoutHopHeaders } from "../gate/protocol-headers.js";
import {
  RESP_HEAD_TIMEOUT_MS,
  responseHeadTimeoutMs,
} from "./response-head-timeout.js";

export const TUNNEL_REVOKED_CLOSE_REASON = "revoked by owner";

export const STREAM_OVERFLOW_MESSAGE = "relay buffer limit exceeded";

export const STREAM_OVERFLOW_CLOSE_CODE = 1009;

export const INVALID_FRAME_MESSAGE = "the server sent an invalid tunnel frame";

export const TUNNEL_BACKLOG_LIMIT_BYTES = 4 * STREAM_BUFFER_LIMIT_BYTES;

export const GRACEFUL_RETIRE_BACKLOG_BYTES = 64 * 1024;

export const MAX_INVALID_FRAMES_PER_TUNNEL = 50;

export const REQUEST_HEADERS_TOO_LARGE_MESSAGE =
  "the request headers are too large for this address";

export const PORT_SHARE_TOO_OLD =
  "this Omnyo connect plugin is too old for port sharing; update Omnyo and reconnect";

const CLEAN_CLOSE_CODE = 1000;

const GOING_AWAY_CLOSE_CODE = 1001;

const ABNORMAL_CLOSE_CODE = 1006;

const POLICY_CLOSE_CODE = 1008;

const INTERNAL_ERROR_CLOSE_CODE = 1011;

const VISITOR_CANCELED_STATUS = 499;

const SILENCE_SWEEP_INTERVAL_MS = 5_000;

const PRESENCE_INTERVAL_MIN_MS = 25 * 60_000;

const PRESENCE_INTERVAL_JITTER_MS = 10 * 60_000;

const OVERFLOW_TERMINATE_AFTER_MS = 5_000;

const MAX_STREAM_ID = 0xffffffff;

const HTTP_UPLOAD_WINDOW_FRAMES = 16;

const HTTP_UPLOAD_WINDOW_BYTES = 256 * 1024;

const REQUEST_HEADERS_TOO_LARGE_STATUS = 431;

const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

export interface TunnelRegistryOptions {
  database: RelayDatabase;
  log: RelayLogger;
  maxBufferedBytes: number;
  now?: () => number;
  random?: () => number;
  streamBufferLimitBytes?: number;
  returnGraceMs?: number;
  silenceLimitMs?: number;
  tunnelBacklogLimitBytes?: number;
  userBufferLimitBytes?: number;
}

type TunnelEntryLifecycle =
  | {
      kind: "active";
      presenceTimer: ReturnType<typeof setTimeout> | null;
      backlogBytes: number;
      backlogByUser: Map<string, number>;
      pausedUploads: Set<WsStream>;
    }
  | {
      kind: "retiring";
      backlogBytes: number;
      backlogByUser: Map<string, number>;
    }
  | { kind: "closed" };

interface TunnelEntry {
  routingKey: string;
  owner: TunnelOwner;
  protocolVersion: number;
  socket: WebSocket;
  nextStreamId: number;
  streams: Map<number, Stream>;
  lastInboundAt: number;
  lifecycle: TunnelEntryLifecycle;
  invalidFrames: number;
  heartbeatPending: boolean;
}

function getBacklogBytes(entry: TunnelEntry): number {
  return entry.lifecycle.kind === "closed" ? 0 : entry.lifecycle.backlogBytes;
}

function getBacklogByUser(entry: TunnelEntry, userId: string): number {
  return entry.lifecycle.kind === "closed"
    ? 0
    : (entry.lifecycle.backlogByUser.get(userId) ?? 0);
}

interface StreamEnd {
  message: string;
  status: number;
  wsCode: number;
  tellTunnel: boolean;
  tunnelCode?: number;
  offline?: boolean;
}

interface StreamBase {
  id: number;
  entry: TunnelEntry;
  ownerUserId: string;
  grant: VisitorGrant;
  requestHeaders: HeaderPair[];
  bufferedBytes: number;
  detachSignal: () => void;
}

type HttpStreamPhase =
  | {
      kind: "awaiting-head";
      resolve: (response: Response) => void;
      headTimer: ReturnType<typeof setTimeout> | null;
    }
  | {
      kind: "streaming";
      controller: ReadableStreamDefaultController<Uint8Array>;
      queue: Uint8Array[];
      handedBytes: number;
      bodyEnded: boolean;
      wantsData: boolean;
    }
  | { kind: "closed"; end: StreamEnd | null };

interface HttpStream extends StreamBase {
  kind: "http";
  headTimeoutMs: number;
  phase: HttpStreamPhase;
  cancelUpload?: () => void;
}

interface PendingWsMessage {
  data: Uint8Array;
  isBinary: boolean;
}

type WsStreamPhase =
  | {
      kind: "awaiting-ack";
      settle: (result: TunnelWsOpenResult) => void;
      ackTimer: ReturnType<typeof setTimeout> | null;
    }
  | { kind: "accepted"; preBind: PendingWsMessage[] }
  | { kind: "bound"; visitor: WebSocket }
  | { kind: "closed"; end: StreamEnd | null };

interface WsStream extends StreamBase {
  kind: "ws";
  phase: WsStreamPhase;
  uploadPendingBytes: number;
  visitorPendingBytes: number;
}

type Stream = HttpStream | WsStream;

type Admission =
  | { kind: "admitted"; entry: TunnelEntry }
  | { kind: "refused"; response: Response };

interface LostTunnel {
  timer: ReturnType<typeof setTimeout>;
  waiters: Set<() => void>;
}

function safeCloseCode(code: number): number {
  return sanitizeWsCloseCode(code, [STREAM_OVERFLOW_CLOSE_CODE]);
}

function ownerKey(owner: TunnelOwner): string {
  return owner.kind === "server"
    ? `server:${owner.serverId}`
    : `machine:${owner.machineId}`;
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);

  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

function closeSocket(socket: WebSocket, code: number, reason: string): void {
  if (
    socket.readyState !== WebSocket.OPEN &&
    socket.readyState !== WebSocket.CONNECTING
  ) {
    return;
  }

  try {
    socket.close(code, truncateWsCloseReason(reason));
  } catch {
    socket.terminate();
  }
}

function unref(timer: ReturnType<typeof setTimeout>): void {
  timer.unref?.();
}

export function createTunnelRegistry(
  options: TunnelRegistryOptions,
): TunnelRegistry {
  const { database, log, maxBufferedBytes } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;

  const streamLimit =
    options.streamBufferLimitBytes ?? STREAM_BUFFER_LIMIT_BYTES;

  const returnGraceMs = options.returnGraceMs ?? RETURN_GRACE_MS;
  const silenceLimitMs = options.silenceLimitMs ?? TUNNEL_SILENCE_LIMIT_MS;

  const tunnelBacklogLimit =
    options.tunnelBacklogLimitBytes ?? TUNNEL_BACKLOG_LIMIT_BYTES;

  const userBufferLimit =
    options.userBufferLimitBytes ?? USER_BUFFER_LIMIT_BYTES;

  if (!Number.isInteger(maxBufferedBytes) || maxBufferedBytes <= 0) {
    throw new Error("The tunnel buffer budget must be a positive byte count");
  }

  const entries = new Map<string, TunnelEntry>();
  const lost = new Map<string, LostTunnel>();
  let bufferedTotal = 0;
  let backlogTotal = 0;
  let sheddingOverBudget = false;
  const bufferedByUser = new Map<string, number>();
  const backlogByUser = new Map<string, number>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  function addBuffered(stream: Stream, delta: number): void {
    stream.bufferedBytes += delta;
    bufferedTotal += delta;
    addUserBuffered(stream.ownerUserId, delta);
  }

  function addUserBuffered(userId: string, delta: number): void {
    addToUser(bufferedByUser, userId, delta);
  }

  function addToUser(
    counts: Map<string, number>,
    userId: string,
    delta: number,
  ): void {
    const next = (counts.get(userId) ?? 0) + delta;

    if (next > 0) counts.set(userId, next);
    else counts.delete(userId);
  }

  function ownerLoad(userId: string): number {
    return (bufferedByUser.get(userId) ?? 0) + (backlogByUser.get(userId) ?? 0);
  }

  function markPresence(owner: TunnelOwner): void {
    const at = new Date(now());

    try {
      if (owner.kind === "machine") {
        database.db
          .update(machine)
          .set({ lastSeenAt: at })
          .where(
            and(eq(machine.id, owner.machineId), isNull(machine.revokedAt)),
          )
          .run();
      } else {
        database.db
          .update(server)
          .set({ lastSeenAt: at })
          .where(eq(server.id, owner.serverId))
          .run();
      }
    } catch (error) {
      log.warn("tunnel.presence_failed", {
        ownerKind: owner.kind,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  function schedulePresence(entry: TunnelEntry): void {
    if (entry.lifecycle.kind !== "active") return;

    const delay =
      PRESENCE_INTERVAL_MIN_MS +
      Math.floor(random() * PRESENCE_INTERVAL_JITTER_MS);

    const timer = setTimeout(() => {
      if (
        entries.get(entry.routingKey) !== entry ||
        entry.lifecycle.kind !== "active"
      )
        return;
      markPresence(entry.owner);
      schedulePresence(entry);
    }, delay);

    entry.lifecycle.presenceTimer = timer;
    unref(timer);
  }

  function stopPresence(entry: TunnelEntry): void {
    if (entry.lifecycle.kind !== "active") return;

    if (entry.lifecycle.presenceTimer !== null) {
      clearTimeout(entry.lifecycle.presenceTimer);
      entry.lifecycle.presenceTimer = null;
    }
  }

  function ensureSweep(): void {
    if (sweepTimer !== null) return;
    sweepTimer = setInterval(
      sweepSilentTunnels,
      Math.min(SILENCE_SWEEP_INTERVAL_MS, silenceLimitMs),
    );
    unref(sweepTimer);
  }

  function stopSweepWhenIdle(): void {
    if (entries.size > 0 || sweepTimer === null) return;
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  function sweepSilentTunnels(): void {
    const at = now();

    for (const entry of entries.values()) {
      if (at - entry.lastInboundAt <= silenceLimitMs) continue;
      log.warn("tunnel.silent", {
        routingKey: entry.routingKey,
        silentMs: at - entry.lastInboundAt,
      });
      entry.socket.terminate();
    }
  }

  function wakeWaiters(routingKey: string): void {
    const record = lost.get(routingKey);

    if (record === undefined) return;
    lost.delete(routingKey);
    clearTimeout(record.timer);

    for (const waiter of [...record.waiters]) waiter();
  }

  function recordLoss(routingKey: string): void {
    wakeWaiters(routingKey);
    const timer = setTimeout(() => wakeWaiters(routingKey), returnGraceMs);
    unref(timer);
    lost.set(routingKey, { timer, waiters: new Set() });
  }

  function awaitReturn(
    routingKey: string,
    signal: AbortSignal,
  ): Promise<TunnelEntry | null> {
    const record = lost.get(routingKey);

    if (record === undefined || signal.aborted) return Promise.resolve(null);

    return new Promise((resolve) => {
      const settle = () => {
        record.waiters.delete(settle);
        signal.removeEventListener("abort", settle);
        resolve(signal.aborted ? null : (entries.get(routingKey) ?? null));
      };

      record.waiters.add(settle);
      signal.addEventListener("abort", settle, { once: true });
    });
  }

  function sendHeartbeatResponse(entry: TunnelEntry): void {
    if (entry.socket.readyState !== WebSocket.OPEN) return;

    if (entry.socket.bufferedAmount > tunnelBacklogLimit) {
      dropStalledTunnel(entry, "tunnel");

      return;
    }

    if (entry.heartbeatPending) return;
    entry.heartbeatPending = true;
    entry.socket.send(HEARTBEAT_RESPONSE, () => {
      entry.heartbeatPending = false;
    });
  }

  function sendCounted(
    entry: TunnelEntry,
    userId: string,
    data: Uint8Array,
    onWritten?: (error?: Error) => void,
  ): boolean {
    if (
      entry.lifecycle.kind === "closed" ||
      entry.socket.readyState !== WebSocket.OPEN
    )
      return false;
    const bytes = data.byteLength;
    entry.lifecycle.backlogBytes += bytes;
    backlogTotal += bytes;
    addToUser(entry.lifecycle.backlogByUser, userId, bytes);
    addToUser(backlogByUser, userId, bytes);

    entry.socket.send(data, (error) => {
      if (entry.lifecycle.kind !== "closed") {
        entry.lifecycle.backlogBytes -= bytes;
        backlogTotal -= bytes;
        addToUser(entry.lifecycle.backlogByUser, userId, -bytes);
        addToUser(backlogByUser, userId, -bytes);
      }

      onWritten?.(error);
    });
    enforceBacklog(entry);

    return true;
  }

  function sendControl(stream: Stream, data: Uint8Array): boolean {
    return sendCounted(stream.entry, stream.ownerUserId, data);
  }

  function releaseBacklog(entry: TunnelEntry): void {
    if (entry.lifecycle.kind === "closed") return;
    const lifecycle = entry.lifecycle;
    stopPresence(entry);
    backlogTotal -= lifecycle.backlogBytes;

    for (const [userId, bytes] of lifecycle.backlogByUser) {
      addToUser(backlogByUser, userId, -bytes);
    }

    lifecycle.backlogByUser.clear();

    if (lifecycle.kind === "active") {
      lifecycle.pausedUploads.clear();
    }

    entry.lifecycle = { kind: "closed" };
  }

  function closeTunnelEntry(
    entry: TunnelEntry,
    closeOptions: {
      clean: boolean;
      abandonReason: string;
      wsCode: number;
      offline: boolean;
      closeSocketArgs?: { code: number; reason: string };
      terminateSocket?: boolean;
      logClosedCode?: number;
      recordPresence?: boolean;
      stopSweep?: boolean;
    },
  ): void {
    const wasTracked = entries.get(entry.routingKey) === entry;

    if (entry.lifecycle.kind === "closed") {
      if (wasTracked) entries.delete(entry.routingKey);

      return;
    }

    if (wasTracked) {
      entries.delete(entry.routingKey);
    }

    releaseBacklog(entry);
    abandonStreams(
      entry,
      closeOptions.abandonReason,
      closeOptions.wsCode,
      closeOptions.offline,
    );

    if (closeOptions.terminateSocket) {
      entry.socket.terminate();
    } else if (closeOptions.closeSocketArgs !== undefined) {
      closeSocket(
        entry.socket,
        closeOptions.closeSocketArgs.code,
        closeOptions.closeSocketArgs.reason,
      );
    }

    if (wasTracked) {
      if (closeOptions.recordPresence !== false) {
        markPresence(entry.owner);
      }

      if (!closeOptions.clean) recordLoss(entry.routingKey);

      if (closeOptions.logClosedCode !== undefined) {
        log.info("tunnel.closed", {
          routingKey: entry.routingKey,
          ownerKind: entry.owner.kind,
          code: closeOptions.logClosedCode,
          clean: closeOptions.clean,
        });
      }

      if (closeOptions.stopSweep !== false) {
        stopSweepWhenIdle();
      }
    }
  }

  function dropStalledTunnel(
    entry: TunnelEntry,
    cause: "tunnel" | "budget" | "share" | "retired",
  ) {
    log.warn("tunnel.write_backlog", {
      routingKey: entry.routingKey,
      cause,
      backlogBytes: getBacklogBytes(entry),
    });
    closeTunnelEntry(entry, {
      clean: true,
      abandonReason: "tunnel disconnected mid-request",
      wsCode: GOING_AWAY_CLOSE_CODE,
      offline: false,
      terminateSocket: true,
      logClosedCode: ABNORMAL_CLOSE_CODE,
    });
  }

  function enforceBacklog(entry: TunnelEntry): void {
    if (entry.lifecycle.kind === "closed") return;

    if (entry.lifecycle.backlogBytes > tunnelBacklogLimit) {
      dropStalledTunnel(entry, "tunnel");

      return;
    }

    if (bufferedTotal + backlogTotal <= maxBufferedBytes) return;
    let largest = entry;

    for (const candidate of entries.values()) {
      if (getBacklogBytes(candidate) > getBacklogBytes(largest)) {
        largest = candidate;
      }
    }

    if (getBacklogBytes(largest) > streamLimit)
      dropStalledTunnel(largest, "budget");

    if (sheddingOverBudget) return;
    sheddingOverBudget = true;

    try {
      while (bufferedTotal + backlogTotal > maxBufferedBytes) {
        if (loadedOwnerCount() < 2) return;
        const heaviest = heaviestLoadedOwner();

        if (heaviest === null || !shedLoadOf(heaviest)) return;
      }
    } finally {
      sheddingOverBudget = false;
    }
  }

  function resumeUploads(entry: TunnelEntry): void {
    if (
      entry.lifecycle.kind !== "active" ||
      entry.lifecycle.backlogBytes > streamLimit / 2
    )
      return;

    for (const stream of [...entry.lifecycle.pausedUploads]) {
      if (stream.phase.kind === "closed") {
        entry.lifecycle.pausedUploads.delete(stream);
      } else if (stream.uploadPendingBytes <= streamLimit / 2) {
        entry.lifecycle.pausedUploads.delete(stream);

        if (stream.phase.kind === "bound") {
          stream.phase.visitor.resume();
        }
      }
    }
  }

  function sendUpload(
    stream: Stream,
    data: Uint8Array,
    onWritten: (written: boolean) => void,
  ): boolean {
    return sendCounted(stream.entry, stream.ownerUserId, data, (error) =>
      onWritten(error === undefined || error === null),
    );
  }

  function isStreamClosed(stream: Stream): boolean {
    return stream.phase.kind === "closed";
  }

  function release(stream: Stream, end: StreamEnd | null = null): void {
    if (stream.phase.kind === "closed") return;
    const previousPhase = stream.phase;
    stream.phase = { kind: "closed", end };
    stream.entry.streams.delete(stream.id);
    const held = stream.kind === "ws" ? stream.visitorPendingBytes : 0;
    bufferedTotal -= stream.bufferedBytes - held;
    addUserBuffered(stream.ownerUserId, held - stream.bufferedBytes);
    stream.bufferedBytes = 0;
    stream.detachSignal();

    if (previousPhase.kind === "awaiting-head") {
      if (previousPhase.headTimer !== null) {
        clearTimeout(previousPhase.headTimer);
      }
    } else if (previousPhase.kind === "awaiting-ack") {
      if (previousPhase.ackTimer !== null) {
        clearTimeout(previousPhase.ackTimer);
      }
    }

    if (stream.kind === "ws") {
      if (stream.entry.lifecycle.kind === "active") {
        stream.entry.lifecycle.pausedUploads.delete(stream);
      }
    } else {
      stream.cancelUpload?.();
    }
  }

  function endStream(stream: Stream, end: StreamEnd): void {
    const previousPhase = stream.phase;

    if (previousPhase.kind === "closed") return;
    release(stream, end);

    if (end.tellTunnel) {
      sendControl(
        stream,
        encodeFrame({
          type: "close-stream",
          streamId: stream.id,
          code: end.tunnelCode ?? CLEAN_CLOSE_CODE,
          reason: truncateWsCloseReason(end.message),
        }),
      );
    }

    if (previousPhase.kind === "awaiting-head") {
      previousPhase.resolve(
        end.offline === true
          ? tunnelOfflineResponse(stream.requestHeaders)
          : relayTextResponse(end.message, end.status),
      );

      return;
    }

    if (previousPhase.kind === "streaming") {
      try {
        previousPhase.controller.error(new Error(end.message));
      } catch {}

      return;
    }

    if (previousPhase.kind === "awaiting-ack") {
      previousPhase.settle({
        kind: "refused",
        response:
          end.offline === true
            ? tunnelOfflineResponse(stream.requestHeaders)
            : relayTextResponse(end.message, end.status),
      });

      return;
    }

    if (previousPhase.kind === "bound") {
      closeSocket(previousPhase.visitor, end.wsCode, end.message);
    }
  }

  function overflow(
    stream: Stream,
    cause: "stream" | "budget" | "user" | "share",
  ): void {
    log.warn("tunnel.stream_overflow", {
      routingKey: stream.entry.routingKey,
      kind: stream.kind,
      cause,
      bufferedBytes: stream.bufferedBytes,
    });

    const visitor =
      stream.kind === "ws" && stream.phase.kind === "bound"
        ? stream.phase.visitor
        : null;

    endStream(stream, {
      message: STREAM_OVERFLOW_MESSAGE,
      status: 502,
      wsCode: STREAM_OVERFLOW_CLOSE_CODE,
      tellTunnel: true,
      tunnelCode:
        stream.kind === "ws" ? STREAM_OVERFLOW_CLOSE_CODE : CLEAN_CLOSE_CODE,
    });

    if (visitor !== null) {
      const timer = setTimeout(
        () => visitor.terminate(),
        OVERFLOW_TERMINATE_AFTER_MS,
      );

      unref(timer);
      visitor.once("close", () => clearTimeout(timer));
    }
  }

  function allStreams(): Stream[] {
    const streams: Stream[] = [];

    for (const entry of entries.values())
      streams.push(...entry.streams.values());

    return streams;
  }

  function enforceLimits(stream: Stream): void {
    if (stream.phase.kind !== "closed" && stream.bufferedBytes > streamLimit) {
      overflow(stream, "stream");
    }

    if ((bufferedByUser.get(stream.ownerUserId) ?? 0) > userBufferLimit) {
      const ownLargestFirst = allStreams()
        .filter((candidate) => candidate.ownerUserId === stream.ownerUserId)
        .sort((a, b) => b.bufferedBytes - a.bufferedBytes);

      for (const candidate of ownLargestFirst) {
        if (
          (bufferedByUser.get(stream.ownerUserId) ?? 0) <= userBufferLimit ||
          candidate.bufferedBytes === 0
        ) {
          break;
        }

        overflow(candidate, "user");
      }
    }

    if (bufferedTotal <= maxBufferedBytes) return;
    log.warn("tunnel.buffer_budget_exceeded", {
      bufferedBytes: bufferedTotal,
      budgetBytes: maxBufferedBytes,
    });

    while (bufferedTotal > maxBufferedBytes) {
      const candidate = heaviestOwnersLargestStream();

      if (candidate === null) break;
      overflow(candidate, "budget");
    }
  }

  function heaviestOwnersLargestStream(): Stream | null {
    let heaviestUserId: string | null = null;
    let heaviestBytes = 0;

    for (const [userId, bytes] of bufferedByUser) {
      if (bytes > heaviestBytes) {
        heaviestUserId = userId;
        heaviestBytes = bytes;
      }
    }

    return heaviestUserId === null ? null : largestStreamOf(heaviestUserId);
  }

  function largestStreamOf(userId: string): Stream | null {
    let largest: Stream | null = null;

    for (const candidate of allStreams()) {
      if (
        candidate.ownerUserId === userId &&
        candidate.bufferedBytes > (largest?.bufferedBytes ?? 0)
      ) {
        largest = candidate;
      }
    }

    return largest;
  }

  function largestBacklogTunnelOf(userId: string): TunnelEntry | null {
    let largest: TunnelEntry | null = null;
    let largestBytes = 0;

    for (const candidate of entries.values()) {
      const bytes = getBacklogByUser(candidate, userId);

      if (bytes > largestBytes) {
        largest = candidate;
        largestBytes = bytes;
      }
    }

    return largest;
  }

  function loadedOwnerCount(): number {
    return new Set([...bufferedByUser.keys(), ...backlogByUser.keys()]).size;
  }

  function heaviestLoadedOwner(): string | null {
    let heaviestUserId: string | null = null;
    let heaviestBytes = 0;

    for (const userId of new Set([
      ...bufferedByUser.keys(),
      ...backlogByUser.keys(),
    ])) {
      const bytes = ownerLoad(userId);

      if (bytes > heaviestBytes) {
        heaviestUserId = userId;
        heaviestBytes = bytes;
      }
    }

    return heaviestUserId;
  }

  function shedLoadOf(userId: string): boolean {
    if ((backlogByUser.get(userId) ?? 0) > (bufferedByUser.get(userId) ?? 0)) {
      const tunnel = largestBacklogTunnelOf(userId);

      if (tunnel !== null) {
        dropStalledTunnel(tunnel, "share");

        return true;
      }
    }

    const stream = largestStreamOf(userId);

    if (stream === null) return false;
    overflow(stream, "share");

    return true;
  }

  function makeRoomFor(userId: string): boolean {
    const loaded = new Set([...bufferedByUser.keys(), ...backlogByUser.keys()]);
    const owners = loaded.size + (loaded.has(userId) ? 0 : 1);
    const fairShare = maxBufferedBytes / owners;

    if (ownerLoad(userId) >= fairShare) return false;

    while (bufferedTotal + backlogTotal >= maxBufferedBytes) {
      const heaviest = heaviestLoadedOwner();

      if (
        heaviest === null ||
        ownerLoad(heaviest) <= fairShare ||
        !shedLoadOf(heaviest)
      ) {
        return false;
      }
    }

    return true;
  }

  function abandonStreams(
    entry: TunnelEntry,
    message: string,
    wsCode: number,
    offline: boolean,
  ): void {
    for (const stream of [...entry.streams.values()]) {
      endStream(stream, {
        message,
        status: 502,
        wsCode,
        tellTunnel: false,
        offline,
      });
    }
  }

  function allocateStreamId(entry: TunnelEntry): number {
    for (;;) {
      const id = entry.nextStreamId;
      entry.nextStreamId = id >= MAX_STREAM_ID ? 1 : id + 1;

      if (!entry.streams.has(id)) return id;
    }
  }

  function makeHandle(stream: Stream): VisitorStreamHandle {
    return {
      routingKey: stream.entry.routingKey,
      grant: stream.grant,
      close: (reason) =>
        endStream(stream, {
          message: reason,
          status: 403,
          wsCode: POLICY_CLOSE_CODE,
          tellTunnel: true,
        }),
    };
  }

  function bindSignal(stream: Stream, signal: AbortSignal): void {
    const onAbort = () =>
      endStream(stream, {
        message: "visitor canceled the request",
        status: VISITOR_CANCELED_STATUS,
        wsCode: GOING_AWAY_CLOSE_CODE,
        tellTunnel: true,
      });

    signal.addEventListener("abort", onAbort, { once: true });
    stream.detachSignal = () => signal.removeEventListener("abort", onAbort);
  }

  async function admit(
    request: TunnelHttpRequest | TunnelWsRequest,
  ): Promise<Admission> {
    const entry =
      entries.get(request.routingKey) ??
      (await awaitReturn(request.routingKey, request.signal));

    if (request.signal.aborted) {
      return {
        kind: "refused",
        response: relayTextResponse(
          "visitor canceled the request",
          VISITOR_CANCELED_STATUS,
        ),
      };
    }

    if (
      entry === null ||
      (request.expectedOwner !== null &&
        ownerKey(request.expectedOwner) !== ownerKey(entry.owner))
    ) {
      return {
        kind: "refused",
        response: tunnelOfflineResponse(request.headers),
      };
    }

    if (request.target !== null && entry.protocolVersion < 1) {
      return {
        kind: "refused",
        response: relayTextResponse(PORT_SHARE_TOO_OLD, 502),
      };
    }

    if (
      request.minProtocolVersion !== undefined &&
      entry.protocolVersion < request.minProtocolVersion
    ) {
      return {
        kind: "refused",
        response: teamServerUpdateRequiredResponse(request.headers),
      };
    }

    if (entry.streams.size >= MAX_STREAMS_PER_TUNNEL) {
      return {
        kind: "refused",
        response: relayTextResponse(
          "too many open requests to this server",
          503,
        ),
      };
    }

    if ((bufferedByUser.get(request.ownerUserId) ?? 0) >= userBufferLimit) {
      return {
        kind: "refused",
        response: relayTextResponse(
          "this address has too many unread responses; try again shortly",
          503,
        ),
      };
    }

    if (
      bufferedTotal + backlogTotal >= maxBufferedBytes &&
      !makeRoomFor(request.ownerUserId)
    ) {
      return {
        kind: "refused",
        response: relayTextResponse(
          "the relay is busy; try again shortly",
          503,
        ),
      };
    }

    return { kind: "admitted", entry };
  }

  function deliverChunk(stream: HttpStream, data: Uint8Array): void {
    if (stream.phase.kind !== "streaming") return;
    addBuffered(stream, data.byteLength);

    if (stream.phase.wantsData && stream.phase.queue.length === 0) {
      stream.phase.wantsData = false;
      stream.phase.handedBytes = data.byteLength;
      stream.phase.controller.enqueue(data);
    } else {
      stream.phase.queue.push(data);
    }

    enforceLimits(stream);
  }

  function closeBodyIfDrained(stream: HttpStream): void {
    if (
      stream.phase.kind !== "streaming" ||
      !stream.phase.bodyEnded ||
      stream.phase.queue.length > 0 ||
      stream.phase.handedBytes > 0
    ) {
      return;
    }

    const { controller } = stream.phase;
    release(stream);

    try {
      controller.close();
    } catch {}
  }

  function pullBody(stream: HttpStream): void {
    if (stream.phase.kind !== "streaming") return;
    addBuffered(stream, -stream.phase.handedBytes);
    stream.phase.handedBytes = 0;
    const next = stream.phase.queue.shift();

    if (next !== undefined) {
      stream.phase.handedBytes = next.byteLength;
      stream.phase.controller.enqueue(next);
      closeBodyIfDrained(stream);

      return;
    }

    if (stream.phase.bodyEnded) {
      closeBodyIfDrained(stream);

      return;
    }

    stream.phase.wantsData = true;
  }

  function onResponseHead(
    stream: HttpStream,
    status: number,
    headers: HeaderPair[],
  ): void {
    if (stream.phase.kind !== "awaiting-head") return;

    if (stream.phase.headTimer !== null) clearTimeout(stream.phase.headTimer);
    stream.phase.headTimer = null;
    const { resolve } = stream.phase;
    const relayed = withoutHopHeaders(headers);
    const nullBody = NULL_BODY_STATUSES.has(status);

    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;

    let response: Response;

    try {
      response = new Response(
        nullBody
          ? null
          : new ReadableStream<Uint8Array>(
              {
                start: (controller) => {
                  streamController = controller;
                },
                pull: () => pullBody(stream),
                cancel: () =>
                  endStream(stream, {
                    message: "visitor canceled response body",
                    status: 502,
                    wsCode: GOING_AWAY_CLOSE_CODE,
                    tellTunnel: true,
                  }),
              },
              { highWaterMark: 0 },
            ),
        { status, headers: relayed },
      );
    } catch {
      endStream(stream, {
        message: `unrelayable origin response (status ${status})`,
        status: 502,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: true,
      });

      return;
    }

    if (nullBody || streamController === null) {
      release(stream);
    } else {
      stream.phase = {
        kind: "streaming",
        controller: streamController,
        queue: [],
        handedBytes: 0,
        bodyEnded: false,
        wantsData: false,
      };
    }

    resolve(response);
  }

  function sendToVisitor(
    stream: WsStream,
    visitor: WebSocket,
    message: PendingWsMessage,
  ): void {
    if (visitor.readyState !== WebSocket.OPEN) return;
    const bytes = message.data.byteLength;

    if (stream.bufferedBytes + bytes > streamLimit) {
      overflow(stream, "stream");

      return;
    }

    addBuffered(stream, bytes);
    stream.visitorPendingBytes += bytes;
    visitor.send(message.data, { binary: message.isBinary }, () =>
      settleVisitorBytes(stream, bytes),
    );
    enforceLimits(stream);
  }

  function settleVisitorBytes(stream: WsStream, bytes: number): void {
    const settled = Math.min(bytes, stream.visitorPendingBytes);

    if (settled <= 0) return;
    stream.visitorPendingBytes -= settled;

    if (stream.phase.kind === "closed") {
      bufferedTotal -= settled;
      addUserBuffered(stream.ownerUserId, -settled);
    } else {
      addBuffered(stream, -settled);
    }
  }

  function onTunnelFrame(entry: TunnelEntry, frame: Frame): void {
    const stream = entry.streams.get(frame.streamId);

    if (stream === undefined) return;

    switch (frame.type) {
      case "resp-head":
        if (stream.kind === "http") {
          onResponseHead(stream, frame.status, frame.headers);
        }

        return;
      case "body-chunk":
        if (stream.kind === "http") deliverChunk(stream, frame.data);

        return;
      case "body-end":
        if (stream.kind === "http" && stream.phase.kind === "streaming") {
          stream.phase.bodyEnded = true;
          closeBodyIfDrained(stream);
        }

        return;
      case "close-stream":
        if (stream.kind === "http") {
          endStream(stream, {
            message: `tunnel client aborted: ${frame.reason}`,
            status:
              frame.code === 1009 && frame.reason === HTTP_REQUEST_TOO_LARGE
                ? 413
                : 502,
            wsCode: INTERNAL_ERROR_CLOSE_CODE,
            tellTunnel: false,
          });
        } else if (stream.phase.kind === "awaiting-ack") {
          endStream(stream, {
            message: `the origin refused the WebSocket: ${frame.reason}`,
            status: 502,
            wsCode: INTERNAL_ERROR_CLOSE_CODE,
            tellTunnel: false,
          });
        } else if (stream.phase.kind !== "closed") {
          const visitor =
            stream.phase.kind === "bound" ? stream.phase.visitor : null;

          release(stream, {
            message: frame.reason,
            status: 502,
            wsCode: safeCloseCode(frame.code),
            tellTunnel: false,
          });

          if (visitor !== null) {
            closeSocket(visitor, safeCloseCode(frame.code), frame.reason);
          }
        }

        return;
      case "ws-open-ack":
        if (stream.kind === "ws" && stream.phase.kind === "awaiting-ack") {
          if (stream.phase.ackTimer !== null)
            clearTimeout(stream.phase.ackTimer);
          const { settle } = stream.phase;
          stream.phase = { kind: "accepted", preBind: [] };
          settle(acceptedWs(stream, frame.protocol));
        }

        return;
      case "ws-data":
        if (stream.kind !== "ws") return;

        if (stream.phase.kind === "accepted") {
          stream.phase.preBind.push({
            data: frame.data,
            isBinary: frame.isBinary,
          });
          addBuffered(stream, frame.data.byteLength);
          enforceLimits(stream);
        } else if (stream.phase.kind === "bound") {
          sendToVisitor(stream, stream.phase.visitor, {
            data: frame.data,
            isBinary: frame.isBinary,
          });
        }

        return;
      case "open-http":
      case "open-ws":
        return;
    }
  }

  function forwardVisitorMessage(
    stream: WsStream,
    visitor: WebSocket,
    data: RawData,
    isBinary: boolean,
  ): void {
    if (stream.phase.kind === "closed") return;

    const frame = encodeFrame({
      type: "ws-data",
      streamId: stream.id,
      isBinary,
      data: toBytes(data),
    });

    const bytes = frame.byteLength;
    const entry = stream.entry;
    stream.uploadPendingBytes += bytes;

    const sent = sendUpload(stream, frame, () => {
      stream.uploadPendingBytes -= bytes;
      resumeUploads(entry);
    });

    if (!sent) {
      endStream(stream, {
        message: "tunnel disconnected",
        status: 502,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: false,
      });

      return;
    }

    if (
      !isStreamClosed(stream) &&
      entry.lifecycle.kind === "active" &&
      (stream.uploadPendingBytes > streamLimit ||
        entry.lifecycle.backlogBytes > streamLimit)
    ) {
      entry.lifecycle.pausedUploads.add(stream);

      if (!visitor.isPaused) visitor.pause();
    }
  }

  function bindVisitor(stream: WsStream, visitor: WebSocket): void {
    visitor.on("error", () => {
      log.warn("tunnel.visitor_ws_error", {
        routingKey: stream.entry.routingKey,
      });
    });

    if (stream.phase.kind === "closed") {
      const { end } = stream.phase;
      closeSocket(
        visitor,
        end?.wsCode ?? GOING_AWAY_CLOSE_CODE,
        end?.message ?? "tunnel disconnected",
      );

      return;
    }

    if (stream.phase.kind !== "accepted") return;

    const pending = stream.phase.preBind;
    stream.phase = { kind: "bound", visitor };
    let pongPending = false;
    visitor.on("ping", (data) => {
      if (pongPending || visitor.readyState !== WebSocket.OPEN) return;
      pongPending = true;
      visitor.pong(data, false, () => {
        pongPending = false;
      });
    });
    visitor.on("message", (data, isBinary) =>
      forwardVisitorMessage(stream, visitor, data, isBinary),
    );
    visitor.on("close", (code, reason) => {
      const wasOpen = stream.phase.kind !== "closed";
      release(stream);
      settleVisitorBytes(stream, stream.visitorPendingBytes);

      if (!wasOpen) return;
      sendControl(
        stream,
        encodeFrame({
          type: "close-stream",
          streamId: stream.id,
          code: safeCloseCode(code),
          reason: truncateWsCloseReason(reason.toString()),
        }),
      );
    });

    for (const message of pending) {
      if (stream.phase.kind !== "bound") return;
      addBuffered(stream, -message.data.byteLength);
      sendToVisitor(stream, visitor, message);
    }
  }

  function acceptedWs(
    stream: WsStream,
    protocol: string | null,
  ): TunnelWsOpenResult {
    let bound = false;

    return {
      kind: "accepted",
      protocol,
      bind: (visitor) => {
        if (bound) throw new Error("A tunnel WebSocket stream binds once");
        bound = true;
        bindVisitor(stream, visitor);
      },
      cancel: (reason) =>
        endStream(stream, {
          message: reason,
          status: 502,
          wsCode: INTERNAL_ERROR_CLOSE_CODE,
          tellTunnel: true,
        }),
    };
  }

  async function pumpRequestBody(
    stream: HttpStream,
    body: ReadableStream<Uint8Array>,
  ): Promise<void> {
    function fail(error: unknown): void {
      if (isStreamClosed(stream)) return;

      log.warn("tunnel.request_body_failed", {
        routingKey: stream.entry.routingKey,
        error: error instanceof Error ? error.name : "unknown",
      });
      endStream(stream, {
        message: "request body error",
        status: 502,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: true,
        tunnelCode: INTERNAL_ERROR_CLOSE_CODE,
      });
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let pending = 0;
    let pendingBytes = 0;
    let wake: (() => void) | undefined;

    const waitForWrite = () =>
      new Promise<void>((resolve) => {
        wake = resolve;
      });

    try {
      reader = body.getReader();
      stream.cancelUpload = () => {
        wake?.();
        void reader?.cancel().catch(() => {
          log.warn("tunnel.request_cancel_failed", {
            routingKey: stream.entry.routingKey,
          });
        });
      };

      while (!isStreamClosed(stream)) {
        const { done, value } = await reader.read();

        if (done) break;

        for (
          let offset = 0;
          offset < value.byteLength;
          offset += MAX_CHUNK_BYTES
        ) {
          const data = value.subarray(offset, offset + MAX_CHUNK_BYTES);
          const size = data.byteLength;

          const frame = encodeFrame({
            type: "body-chunk",
            streamId: stream.id,
            data,
          });

          // INVARIANT: Allow one frame to progress even when larger than the pipeline window.
          while (
            !isStreamClosed(stream) &&
            pending > 0 &&
            (pending >= HTTP_UPLOAD_WINDOW_FRAMES ||
              pendingBytes + size > HTTP_UPLOAD_WINDOW_BYTES ||
              getBacklogBytes(stream.entry) + frame.byteLength >
                Math.min(streamLimit, tunnelBacklogLimit) ||
              ownerLoad(stream.ownerUserId) + frame.byteLength >
                userBufferLimit ||
              bufferedTotal + backlogTotal + frame.byteLength >
                maxBufferedBytes)
          )
            await waitForWrite();

          if (isStreamClosed(stream)) return;

          pending++;
          pendingBytes += size;

          const sent = sendUpload(stream, frame, (written) => {
            pending--;
            pendingBytes -= size;

            if (!written) fail(new Error("tunnel write failed"));
            wake?.();
          });

          if (!sent) return fail(new Error("tunnel closed"));
        }
      }

      while (pending > 0 && !isStreamClosed(stream)) await waitForWrite();

      if (isStreamClosed(stream)) return;

      const sent = sendUpload(
        stream,
        encodeFrame({ type: "body-end", streamId: stream.id }),
        (written) => {
          if (!written) fail(new Error("tunnel write failed"));
        },
      );

      if (!sent) return fail(new Error("tunnel closed"));
      armHeadTimer(stream);
    } catch (error) {
      fail(error);
    } finally {
      delete stream.cancelUpload;
      reader?.releaseLock();
    }
  }

  function noSignal(): void {}

  function armHeadTimer(stream: HttpStream): void {
    if (stream.phase.kind !== "awaiting-head") return;

    if (stream.phase.headTimer !== null) {
      clearTimeout(stream.phase.headTimer);
    }

    stream.phase.headTimer = setTimeout(
      () =>
        endStream(stream, {
          message: "timed out waiting for the tunnel client",
          status: 504,
          wsCode: INTERNAL_ERROR_CLOSE_CODE,
          tellTunnel: true,
        }),
      stream.headTimeoutMs,
    );
  }

  function encodeOpenFrame(frame: Frame): Uint8Array | null {
    try {
      return encodeFrame(frame);
    } catch (error) {
      if (error instanceof ControlFrameTooLargeError) return null;
      throw error;
    }
  }

  function headersTooLargeResponse(): Response {
    return relayTextResponse(
      REQUEST_HEADERS_TOO_LARGE_MESSAGE,
      REQUEST_HEADERS_TOO_LARGE_STATUS,
    );
  }

  async function openHttpStream(request: TunnelHttpRequest): Promise<Response> {
    const admission = await admit(request);

    if (admission.kind === "refused") return admission.response;
    const { entry } = admission;
    const headers = withoutHopHeaders(request.headers);

    const headTimeoutMs = responseHeadTimeoutMs(
      request.method,
      request.path,
      request.target,
    );

    const id = allocateStreamId(entry);

    const openFrame = encodeOpenFrame({
      type: "open-http",
      streamId: id,
      method: request.method,
      path: request.path,
      headers,
      hasBody: request.body !== null,
      ...(request.target !== null ? { target: request.target } : {}),
    });

    if (openFrame === null) return headersTooLargeResponse();

    let resolveResponse!: (response: Response) => void;

    const response = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });

    const stream: HttpStream = {
      kind: "http",
      id,
      entry,
      ownerUserId: request.ownerUserId,
      grant: request.grant,
      requestHeaders: headers,
      bufferedBytes: 0,
      detachSignal: noSignal,
      headTimeoutMs,
      phase: {
        kind: "awaiting-head",
        resolve: resolveResponse,
        headTimer: null,
      },
    };

    entry.streams.set(stream.id, stream);
    armHeadTimer(stream);
    bindSignal(stream, request.signal);

    const opened = sendControl(stream, openFrame);

    if (!opened) {
      endStream(stream, {
        message: "tunnel disconnected",
        status: 503,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: false,
        offline: true,
      });
    } else if (request.body !== null) {
      void pumpRequestBody(stream, request.body);
    }

    return response;
  }

  async function openWsStream(
    request: TunnelWsRequest,
  ): Promise<TunnelWsOpenResult> {
    const admission = await admit(request);

    if (admission.kind === "refused") return admission;
    const { entry } = admission;
    const headers = withoutHopHeaders(request.headers);

    const id = allocateStreamId(entry);

    const openFrame = encodeOpenFrame({
      type: "open-ws",
      streamId: id,
      path: request.path,
      headers,
      protocols: request.protocols,
      ...(request.target !== null ? { target: request.target } : {}),
    });

    if (openFrame === null) {
      return { kind: "refused", response: headersTooLargeResponse() };
    }

    let settleResult!: (result: TunnelWsOpenResult) => void;

    const result = new Promise<TunnelWsOpenResult>((resolve) => {
      settleResult = resolve;
    });

    const awaitingPhase: Extract<WsStreamPhase, { kind: "awaiting-ack" }> = {
      kind: "awaiting-ack",
      settle: settleResult,
      ackTimer: null,
    };

    const stream: WsStream = {
      kind: "ws",
      id,
      entry,
      ownerUserId: request.ownerUserId,
      grant: request.grant,
      requestHeaders: headers,
      bufferedBytes: 0,
      detachSignal: noSignal,
      phase: awaitingPhase,
      uploadPendingBytes: 0,
      visitorPendingBytes: 0,
    };

    entry.streams.set(stream.id, stream);
    awaitingPhase.ackTimer = setTimeout(
      () =>
        endStream(stream, {
          message: "timed out waiting for the tunnel client",
          status: 504,
          wsCode: INTERNAL_ERROR_CLOSE_CODE,
          tellTunnel: true,
        }),
      RESP_HEAD_TIMEOUT_MS,
    );
    bindSignal(stream, request.signal);

    const opened = sendControl(stream, openFrame);

    if (!opened) {
      endStream(stream, {
        message: "tunnel disconnected",
        status: 503,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: false,
        offline: true,
      });
    }

    return result;
  }

  function onTunnelClosed(entry: TunnelEntry, code: number): void {
    const clean = code === CLEAN_CLOSE_CODE;

    closeTunnelEntry(entry, {
      clean,
      abandonReason: "tunnel disconnected mid-request",
      wsCode: GOING_AWAY_CLOSE_CODE,
      offline: false,
      logClosedCode: code,
    });
  }

  function rejectFrame(entry: TunnelEntry, error: InvalidFrameError): void {
    const stream =
      error.streamId === null ? undefined : entry.streams.get(error.streamId);

    entry.invalidFrames += 1;

    log.warn("tunnel.bad_frame", {
      routingKey: entry.routingKey,
      stream: stream !== undefined,
    });

    if (stream !== undefined) {
      endStream(stream, {
        message: INVALID_FRAME_MESSAGE,
        status: 502,
        wsCode: INTERNAL_ERROR_CLOSE_CODE,
        tellTunnel: true,
        tunnelCode: INTERNAL_ERROR_CLOSE_CODE,
      });
    }

    if (entry.invalidFrames >= MAX_INVALID_FRAMES_PER_TUNNEL) {
      log.warn("tunnel.bad_frame_limit", { routingKey: entry.routingKey });
      closeTunnelEntry(entry, {
        clean: false,
        abandonReason: "tunnel disconnected mid-request",
        wsCode: GOING_AWAY_CLOSE_CODE,
        offline: false,
        terminateSocket: true,
        logClosedCode: ABNORMAL_CLOSE_CODE,
      });
    }
  }

  function failTunnel(entry: TunnelEntry, error: unknown): void {
    log.error("tunnel.frame_failed", {
      routingKey: entry.routingKey,
      error: error instanceof Error ? error.name : "unknown",
    });
    closeTunnelEntry(entry, {
      clean: false,
      abandonReason: "tunnel disconnected mid-request",
      wsCode: GOING_AWAY_CLOSE_CODE,
      offline: false,
      terminateSocket: true,
      logClosedCode: ABNORMAL_CLOSE_CODE,
    });
  }

  function retireTunnelEntry(
    entry: TunnelEntry,
    options: {
      code: number;
      reason: string;
      abandonReason: string;
      offline: boolean;
      recordPresence?: boolean;
      stopSweep?: boolean;
    },
  ): void {
    if (entry.lifecycle.kind === "active") {
      stopPresence(entry);
      entry.lifecycle = {
        kind: "retiring",
        backlogBytes: entry.lifecycle.backlogBytes,
        backlogByUser: entry.lifecycle.backlogByUser,
      };
    }

    if (getBacklogBytes(entry) > GRACEFUL_RETIRE_BACKLOG_BYTES) {
      log.warn("tunnel.write_backlog", {
        routingKey: entry.routingKey,
        cause: "retired",
        backlogBytes: getBacklogBytes(entry),
      });
      closeTunnelEntry(entry, {
        clean: true,
        abandonReason: options.abandonReason,
        wsCode: options.offline ? options.code : GOING_AWAY_CLOSE_CODE,
        offline: options.offline,
        terminateSocket: true,
        recordPresence: options.recordPresence,
        stopSweep: options.stopSweep,
      });

      return;
    }

    closeTunnelEntry(entry, {
      clean: true,
      abandonReason: options.abandonReason,
      wsCode: options.offline ? options.code : GOING_AWAY_CLOSE_CODE,
      offline: options.offline,
      closeSocketArgs: { code: options.code, reason: options.reason },
      recordPresence: options.recordPresence,
      stopSweep: options.stopSweep,
    });
  }

  function attach(attachment: TunnelAttachment): void {
    const { routingKey, owner, protocolVersion, socket } = attachment;

    if (!Number.isInteger(protocolVersion) || protocolVersion < 0) {
      throw new Error("A tunnel protocol version is a non-negative integer");
    }

    if (socket.readyState !== WebSocket.OPEN) {
      log.warn("tunnel.attach_not_open", { routingKey });

      return;
    }

    const existing = entries.get(routingKey);

    if (existing !== undefined) {
      retireTunnelEntry(existing, {
        code: CLEAN_CLOSE_CODE,
        reason: TUNNEL_REPLACED_CLOSE_REASON,
        abandonReason: "tunnel reconnected mid-request",
        offline: false,
        recordPresence: false,
        stopSweep: false,
      });
      log.info("tunnel.replaced", { routingKey });
    }

    const entry: TunnelEntry = {
      routingKey,
      owner,
      protocolVersion,
      socket,
      nextStreamId: 1,
      streams: new Map(),
      lastInboundAt: now(),
      lifecycle: {
        kind: "active",
        presenceTimer: null,
        backlogBytes: 0,
        backlogByUser: new Map(),
        pausedUploads: new Set(),
      },
      invalidFrames: 0,
      heartbeatPending: false,
    };

    entries.set(routingKey, entry);

    socket.on("message", (data, isBinary) => {
      entry.lastInboundAt = now();

      if (entries.get(routingKey) !== entry) return;

      if (!isBinary) {
        if (toBytes(data).toString() === HEARTBEAT_REQUEST) {
          sendHeartbeatResponse(entry);
        }

        return;
      }

      let frame: Frame;

      try {
        frame = decodeFrame(toBytes(data));
      } catch (error) {
        if (error instanceof InvalidFrameError) rejectFrame(entry, error);
        else failTunnel(entry, error);

        return;
      }

      try {
        onTunnelFrame(entry, frame);
      } catch (error) {
        failTunnel(entry, error);
      }
    });
    socket.on("pong", () => {
      entry.lastInboundAt = now();
    });
    socket.on("error", () => {
      log.warn("tunnel.socket_error", { routingKey });
    });
    socket.on("close", (code) => {
      onTunnelClosed(entry, code);
    });

    markPresence(owner);
    schedulePresence(entry);
    ensureSweep();
    wakeWaiters(routingKey);
    log.info("tunnel.attached", {
      routingKey,
      ownerKind: owner.kind,
      protocolVersion,
    });
  }

  function close(routingKey: string, reason: string): void {
    const entry = entries.get(routingKey);

    if (entry !== undefined) {
      retireTunnelEntry(entry, {
        code: CLEAN_CLOSE_CODE,
        reason,
        abandonReason: "tunnel closed by the relay",
        offline: false,
      });
      log.info("tunnel.closed_by_relay", { routingKey });
    }

    wakeWaiters(routingKey);
    stopSweepWhenIdle();
  }

  function closeAll(code: number, reason: string): void {
    for (const entry of [...entries.values()]) {
      retireTunnelEntry(entry, {
        code,
        reason,
        abandonReason: reason,
        offline: true,
        recordPresence: false,
        stopSweep: false,
      });
    }

    for (const routingKey of [...lost.keys()]) wakeWaiters(routingKey);
    stopSweepWhenIdle();
  }

  return {
    attach,
    has: (routingKey) => entries.has(routingKey),
    openHttpStream,
    openWsStream,
    close,
    visitorStreams: () => allStreams().map(makeHandle),
    closeAll,
    stats: () => ({
      tunnels: entries.size,
      visitorStreams: allStreams().length,
      bufferedBytes: bufferedTotal,
      tunnelBacklogBytes: backlogTotal,
    }),
  };
}
