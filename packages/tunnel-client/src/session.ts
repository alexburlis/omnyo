import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { COMPRESSIBLE_CONTENT_TYPE_REGEX } from "hono/utils/compress";
import { WebSocket as NodeWebSocket } from "ws";
import {
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  HTTP_REQUEST_TOO_LARGE,
  InvalidFrameError,
  MAX_WS_DATA_BYTES,
  decodeFrame,
  encodeFrame,
  sanitizeWsCloseCode as sanitizeContractWsCloseCode,
  truncateWsCloseReason,
  type Frame,
  type HeaderPair,
  type OpenHttpFrame,
  type OpenWsFrame,
} from "./contract.js";

export function sanitizeWsCloseCode(code: number): number {
  return sanitizeContractWsCloseCode(code);
}

export { truncateWsCloseReason };

import { headersForLoopbackRequest } from "./headers.js";
import type { TunnelClientLogger } from "./logger.js";
import { getTunnelProof } from "./proof.js";

export const HEARTBEAT_INTERVAL_MS = 10_000;

export const HEARTBEAT_DEADLINE_MS = 25_000;

const HEARTBEAT_LATE_TICK_MS = HEARTBEAT_INTERVAL_MS + 5_000;

export const PROBE_ACK_TIMEOUT_MS = 5_000;

export const SEND_BUFFER_HIGH_WATER_BYTES = 128 * 1024;

export const WS_SEND_BUFFER_HIGH_WATER_BYTES = 2 * 1024 * 1024;

export const MAX_HIGH_QUEUE_BYTES = 4 * 1024 * 1024;

export const MAX_BODY_CHUNK_BYTES = 64 * 1024;

export const SMALL_RESPONSE_PRIORITY_BYTES = 128 * 1024;

const SEND_BUFFER_POLL_MS = 10;

export const MAX_HTTP_STREAM_BODY_BYTES = 16 * 1024 * 1024;

export const CODEX_RESPONSES_BODY_LIMIT_BYTES = 128 * 1024 * 1024;

export const CODEX_HISTORY_PATCH_BODY_LIMIT_BYTES = 32 * 1024 * 1024;

export const MAX_WS_STREAM_BUFFERED_BYTES = 8 * 1024 * 1024;

export const MAX_TOTAL_BUFFERED_BYTES = 256 * 1024 * 1024;

export const MAX_CONCURRENT_STREAMS = 256;

const UNREGISTERED_PORT_BODY = "this port is not shared";

const INTERNAL_ERROR_CODE = 1011;

const POLICY_VIOLATION_CODE = 1008;

const MESSAGE_TOO_BIG_CODE = 1009;

const INVALID_FRAME_REASON = "invalid frame";

function* sliceBodyChunks(
  streamId: number,
  data: Uint8Array,
): Generator<Extract<Frame, { type: "body-chunk" }>> {
  for (let offset = 0; offset < data.length; offset += MAX_BODY_CHUNK_BYTES) {
    yield {
      type: "body-chunk",
      streamId,
      data: data.subarray(
        offset,
        Math.min(offset + MAX_BODY_CHUNK_BYTES, data.length),
      ),
    };
  }
}

interface QueuedSend {
  streamId: number | null;
  data: string | Uint8Array;
  byteLength: number;
  compress: boolean;
}

const textEncoder = new TextEncoder();

function wireWsCloseCode(code: number): number {
  return (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999)
    ? code
    : 1000;
}

function safeCloseWs(
  socket: NodeWebSocket,
  code: number,
  reason: string,
): void {
  if (
    socket.readyState === NodeWebSocket.CLOSED ||
    socket.readyState === NodeWebSocket.CLOSING
  ) {
    return;
  }

  try {
    if (socket.readyState === NodeWebSocket.CONNECTING) {
      socket.terminate();

      return;
    }

    socket.close(sanitizeWsCloseCode(code), truncateWsCloseReason(reason));
  } catch {
    socket.terminate();
  }
}

const INITIAL_THREAD_LOAD_PATH =
  /^\/api\/v1\/threads\/[^/]+\/(?:timeline|conversation-outline)(?:\?|$)/u;

interface OriginHttpRequestArgs {
  body: Buffer | undefined;
  headers: Record<string, string>;
  method: string;
  signal: AbortSignal;
  url: URL;
}

function frameBodyHeaders(
  headers: Record<string, string>,
  body: Buffer | undefined,
): Record<string, string> {
  if (body === undefined) return headers;

  return { ...headers, "Content-Length": String(body.byteLength) };
}

export function requestOriginHttp(
  args: OriginHttpRequestArgs,
): Promise<IncomingMessage> {
  const request = args.url.protocol === "https:" ? httpsRequest : httpRequest;

  const options: RequestOptions = {
    headers: frameBodyHeaders(args.headers, args.body),
    method: args.method,
  };

  return new Promise<IncomingMessage>((resolve, reject) => {
    args.signal.throwIfAborted();
    let response: IncomingMessage | undefined;

    const originRequest = request(args.url, options, (message) => {
      response = message;
      resolve(message);
    });

    const cancel = () => {
      if (response) {
        if (!response.complete) response.destroy();

        return;
      }

      originRequest.destroy();
      reject(args.signal.reason);
    };

    args.signal.addEventListener("abort", cancel, { once: true });
    originRequest.once("close", () =>
      args.signal.removeEventListener("abort", cancel),
    );
    originRequest.once("error", reject);
    originRequest.end(args.body);
  });
}

function responseHeaderPairs(response: IncomingMessage): HeaderPair[] {
  const headers: HeaderPair[] = [];

  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index];
    const value = response.rawHeaders[index + 1];

    if (name !== undefined && value !== undefined) {
      headers.push([name, value]);
    }
  }

  return headers;
}

function isCompressibleBody(response: IncomingMessage): boolean {
  const encoding = response.headers["content-encoding"];

  if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
    return false;
  }

  const contentType = response.headers["content-type"];

  return (
    contentType !== undefined &&
    COMPRESSIBLE_CONTENT_TYPE_REGEX.test(contentType)
  );
}

const PATH_BASE = "http://origin.invalid";

function isInitialThreadLoad(path: string): boolean {
  if (!INITIAL_THREAD_LOAD_PATH.test(path) || !URL.canParse(path, PATH_BASE)) {
    return false;
  }

  return !new URL(path, PATH_BASE).searchParams.has("afterSequence");
}

function pathnameForLog(path: string): string {
  return URL.canParse(path, PATH_BASE)
    ? new URL(path, PATH_BASE).pathname
    : "(unparseable path)";
}

function roundDurationMs(durationMs: number): number {
  return Math.round(durationMs * 10) / 10;
}

export function isBareOmnyoRealtimeWs(
  path: string,
  target: string | undefined,
): boolean {
  if (target !== undefined) return false;

  return path === "/ws" || path.startsWith("/ws?") || path.startsWith("/ws/");
}

export function httpBodyLimit(
  frame: OpenHttpFrame | Pick<OpenHttpFrame, "method" | "path" | "target">,
): number {
  if (frame.target === undefined && frame.method === "POST") {
    switch (frame.path.split("?", 1)[0]) {
      case "/api/v1/plugins/account-pool/http/v1/responses":
        return CODEX_RESPONSES_BODY_LIMIT_BYTES;
      case "/api/v1/plugins/account-pool/http/v1/responses/history":
        return CODEX_HISTORY_PATCH_BODY_LIMIT_BYTES;
      case "/api/v1/plugins/account-pool/http/v1/responses/compact":
        return MAX_TOTAL_BUFFERED_BYTES;
    }
  }

  return MAX_HTTP_STREAM_BODY_BYTES;
}

type HttpStreamPhase =
  | {
      kind: "buffering-request";
      maxBytes: number;
      chunks: Buffer[];
      bufferedBytes: number;
    }
  | { kind: "executing" };

interface HttpStream {
  meta: OpenHttpFrame;
  phase: HttpStreamPhase;
  abort: AbortController;
}

type WsStreamPhase =
  | {
      kind: "connecting";
      buffered: Frame[];
      bufferedBytes: number;
    }
  | { kind: "open" }
  | {
      kind: "paused";
      backpressureTimer: ReturnType<typeof setTimeout> | undefined;
    };

interface WsStream {
  socket: NodeWebSocket;
  phase: WsStreamPhase;
  countsAsRemoteClient: boolean;
}

type TunnelSessionLifecycle =
  | { kind: "idle" }
  | { kind: "started"; heartbeat: ReturnType<typeof setInterval> }
  | { kind: "disposed" };

interface ResolvedStreamOrigin {
  origin: string;
  publicOrigin: string;
  host?: string;
}

export interface TunnelSessionSnapshot {
  openHttpStreams: number;
  openWsStreams: number;
  bytesReceived: number;
  bytesSent: number;
  lastReceivedAgeMs: number | null;
  lastSentAgeMs: number | null;
  bufferedBytes: number;
}

export type StreamOriginResult =
  | { kind: "ok"; resolved: ResolvedStreamOrigin }
  | { kind: "unregistered" };

export interface TunnelSessionLimits {
  maxHttpStreamBodyBytes?: number;
  maxWsStreamBufferedBytes?: number;
  maxTotalBufferedBytes?: number;
  maxConcurrentStreams?: number;
  sendBufferHighWaterBytes?: number;
}

interface TunnelSessionOptions {
  tunnel: NodeWebSocket;
  log: TunnelClientLogger;
  resolveOrigin: (target: string | undefined) => StreamOriginResult;
  onRemoteClientsChange?: (remoteClients: number) => void;
  onActivity?: (at: number) => void;
  monotonicNow?: () => number;
  limits?: TunnelSessionLimits;
  tunnelProofToken?: string | (() => string | undefined);
}

export class TunnelSession {
  private readonly httpStreams = new Map<number, HttpStream>();
  private readonly wsStreams = new Map<number, WsStream>();
  private readonly maxWsStreamBufferedBytes: number;
  private readonly maxTotalBufferedBytes: number;
  private readonly maxConcurrentStreams: number;
  private readonly sendBufferHighWaterBytes: number;
  private totalBufferedBytes = 0;
  private lastAck = Date.now();
  private lastReceivedAckAt: number | null = null;
  private lastHeartbeatTickAt = 0;
  private stallGraceSinceAck = false;
  private lifecycle: TunnelSessionLifecycle = { kind: "idle" };
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly controlQueue: QueuedSend[] = [];
  private readonly highQueue: QueuedSend[] = [];
  private highQueuedBytes = 0;
  private readonly bulkQueues = new Map<number, QueuedSend[]>();
  private bulkQueuedBytes = 0;
  private readonly bulkStreamIds = new Set<number>();
  private readonly responseBodyBytesSent = new Map<number, number>();
  private remoteClientCount = 0;
  private bytesReceived = 0;
  private bytesSent = 0;
  private lastReceivedAt: number | null = null;
  private lastSentAt: number | null = null;
  lastRemoteActivityAt: number | null = null;

  private readonly onMessage = (data: Buffer, isBinary: boolean): void => {
    if (this.lifecycle.kind === "disposed") return;

    this.bytesReceived += data.byteLength;
    this.lastReceivedAt = Date.now();

    if (!isBinary) {
      if (data.toString() === HEARTBEAT_RESPONSE) {
        this.lastAck = Date.now();
        this.lastReceivedAckAt = this.lastAck;
        this.stallGraceSinceAck = false;
        this.clearProbeTimer();
      }

      return;
    }

    try {
      this.onFrame(decodeFrame(data));
    } catch (e) {
      this.options.log.warn(`tunnel bad frame: ${String(e)}`);

      if (e instanceof InvalidFrameError && e.streamId !== null) {
        this.closeStream(e.streamId, INVALID_FRAME_REASON);
      }
    }
  };

  private readonly onClose = (): void => this.dispose();

  constructor(private readonly options: TunnelSessionOptions) {
    this.maxWsStreamBufferedBytes =
      options.limits?.maxWsStreamBufferedBytes ?? MAX_WS_STREAM_BUFFERED_BYTES;
    this.maxTotalBufferedBytes =
      options.limits?.maxTotalBufferedBytes ?? MAX_TOTAL_BUFFERED_BYTES;
    this.maxConcurrentStreams =
      options.limits?.maxConcurrentStreams ?? MAX_CONCURRENT_STREAMS;
    this.sendBufferHighWaterBytes =
      options.limits?.sendBufferHighWaterBytes ?? SEND_BUFFER_HIGH_WATER_BYTES;
  }

  get remoteClients(): number {
    return this.remoteClientCount;
  }

  get lastHeartbeatAckAt(): number | null {
    return this.lastReceivedAckAt;
  }

  snapshot(now: number): TunnelSessionSnapshot {
    return {
      openHttpStreams: this.httpStreams.size,
      openWsStreams: this.wsStreams.size,
      bytesReceived: this.bytesReceived,
      bytesSent: this.bytesSent,
      lastReceivedAgeMs:
        this.lastReceivedAt === null ? null : now - this.lastReceivedAt,
      lastSentAgeMs: this.lastSentAt === null ? null : now - this.lastSentAt,
      bufferedBytes: this.options.tunnel.bufferedAmount,
    };
  }

  start(): void {
    if (this.lifecycle.kind !== "idle") return;

    const { tunnel } = this.options;
    const monotonicNow = this.options.monotonicNow ?? (() => performance.now());
    this.lastAck = Date.now();
    this.lastReceivedAckAt = null;
    this.lastHeartbeatTickAt = monotonicNow();

    const heartbeat = setInterval(() => {
      if (this.lifecycle.kind !== "started") return;

      const tickAt = monotonicNow();
      const tickGapMs = tickAt - this.lastHeartbeatTickAt;
      this.lastHeartbeatTickAt = tickAt;
      const now = Date.now();

      if (tickGapMs > HEARTBEAT_LATE_TICK_MS && !this.stallGraceSinceAck) {
        this.options.log.warn(
          `event loop stalled for ${Math.round(tickGapMs / 1000)}s; restarting the tunnel heartbeat deadline`,
        );
        this.lastAck = now;
        this.stallGraceSinceAck = true;
      } else if (now - this.lastAck > HEARTBEAT_DEADLINE_MS) {
        this.options.log.warn("tunnel heartbeat missed; reconnecting");
        tunnel.terminate();

        return;
      }

      if (tunnel.readyState === NodeWebSocket.OPEN) {
        this.enqueueControl(
          null,
          HEARTBEAT_REQUEST,
          Buffer.byteLength(HEARTBEAT_REQUEST),
        );
      }
    }, HEARTBEAT_INTERVAL_MS);

    this.lifecycle = { kind: "started", heartbeat };
    tunnel.on("message", this.onMessage);
    tunnel.on("close", this.onClose);
  }

  probeNow(): void {
    if (this.lifecycle.kind === "disposed") return;
    const { tunnel } = this.options;

    if (tunnel.readyState !== NodeWebSocket.OPEN) return;

    this.enqueueControl(
      null,
      HEARTBEAT_REQUEST,
      Buffer.byteLength(HEARTBEAT_REQUEST),
    );

    if (this.probeTimer === undefined) {
      this.probeTimer = setTimeout(() => {
        this.probeTimer = undefined;

        if (this.lifecycle.kind !== "disposed") {
          this.options.log.warn("tunnel probe timed out; reconnecting");
          tunnel.terminate();
        }
      }, PROBE_ACK_TIMEOUT_MS);
    }
  }

  private clearProbeTimer(): void {
    if (this.probeTimer !== undefined) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
    }
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  dispose(): void {
    if (this.lifecycle.kind === "disposed") return;

    const previousLifecycle = this.lifecycle;
    this.lifecycle = { kind: "disposed" };
    this.options.tunnel.off("message", this.onMessage);
    this.options.tunnel.off("close", this.onClose);
    this.clearProbeTimer();
    this.clearFlushTimer();
    this.controlQueue.length = 0;
    this.highQueue.length = 0;
    this.highQueuedBytes = 0;
    this.bulkQueues.clear();
    this.bulkQueuedBytes = 0;
    this.bulkStreamIds.clear();
    this.responseBodyBytesSent.clear();

    if (previousLifecycle.kind === "started") {
      clearInterval(previousLifecycle.heartbeat);
    }

    for (const s of this.httpStreams.values()) {
      this.releaseHttpBuffered(s);
      s.abort.abort();
    }

    for (const s of this.wsStreams.values()) {
      this.clearWsBackpressure(s);
      this.releaseWsBuffered(s);
      safeCloseWs(s.socket, 1000, "tunnel closed");
    }

    this.httpStreams.clear();
    this.wsStreams.clear();
    this.totalBufferedBytes = 0;
    this.setRemoteClients(0);
  }

  private releaseHttpBuffered(stream: HttpStream): void {
    if (stream.phase.kind !== "buffering-request") return;

    if (stream.phase.bufferedBytes > 0) {
      this.totalBufferedBytes = Math.max(
        0,
        this.totalBufferedBytes - stream.phase.bufferedBytes,
      );
      stream.phase.bufferedBytes = 0;
    }

    stream.phase.chunks = [];
  }

  private releaseWsBuffered(stream: WsStream): void {
    if (stream.phase.kind !== "connecting") return;

    if (stream.phase.bufferedBytes > 0) {
      this.totalBufferedBytes = Math.max(
        0,
        this.totalBufferedBytes - stream.phase.bufferedBytes,
      );
      stream.phase.bufferedBytes = 0;
    }

    stream.phase.buffered = [];
  }

  private clearWsBackpressure(stream: WsStream): void {
    if (stream.phase.kind !== "paused") return;

    if (stream.phase.backpressureTimer !== undefined) {
      clearTimeout(stream.phase.backpressureTimer);
      stream.phase.backpressureTimer = undefined;
    }
  }

  private scheduleWsResume(streamId: number, stream: WsStream): void {
    if (
      this.lifecycle.kind === "disposed" ||
      stream.phase.kind !== "paused" ||
      stream.phase.backpressureTimer !== undefined
    ) {
      return;
    }

    const phase = stream.phase;

    const check = (): void => {
      phase.backpressureTimer = undefined;

      if (
        this.lifecycle.kind === "disposed" ||
        this.wsStreams.get(streamId) !== stream
      ) {
        return;
      }

      const { tunnel } = this.options;

      if (
        tunnel.readyState !== NodeWebSocket.OPEN ||
        (tunnel.bufferedAmount ?? 0) + this.highQueuedBytes <
          WS_SEND_BUFFER_HIGH_WATER_BYTES / 2
      ) {
        if (stream.phase.kind === "paused") {
          stream.phase = { kind: "open" };

          if (stream.socket.readyState === NodeWebSocket.OPEN) {
            stream.socket.resume();
          }
        }

        return;
      }

      phase.backpressureTimer = setTimeout(check, SEND_BUFFER_POLL_MS);
    };

    phase.backpressureTimer = setTimeout(check, SEND_BUFFER_POLL_MS);
  }

  private hasActiveStream(streamId: number): boolean {
    return this.httpStreams.has(streamId) || this.wsStreams.has(streamId);
  }

  private activeStreamCount(): number {
    return this.httpStreams.size + this.wsStreams.size;
  }

  private noteActivity(): void {
    const at = Date.now();
    this.lastRemoteActivityAt = at;
    this.options.onActivity?.(at);
  }

  private setRemoteClients(next: number): void {
    const prev = this.remoteClientCount;
    this.remoteClientCount = next;

    if ((prev === 0) !== (next === 0)) {
      this.options.onRemoteClientsChange?.(next);
    }
  }

  private adjustRemoteClients(delta: number): void {
    this.setRemoteClients(Math.max(0, this.remoteClientCount + delta));
  }

  private closeStream(
    streamId: number,
    reason: string,
    code: number = INTERNAL_ERROR_CODE,
  ): void {
    const close = {
      type: "close-stream",
      streamId,
      code,
      reason: truncateWsCloseReason(reason),
    } as const;

    this.onFrame(close);
    this.send(close);
  }

  private enqueueBulk(streamId: number, payload: QueuedSend): void {
    this.bulkQueuedBytes += payload.byteLength;
    const queue = this.bulkQueues.get(streamId);

    if (queue !== undefined) {
      queue.push(payload);

      return;
    }

    this.bulkQueues.set(streamId, [payload]);
  }

  private takeNextBulk(): QueuedSend | undefined {
    const next = this.bulkQueues.entries().next();

    if (next.done) return undefined;

    const [streamId, queue] = next.value;
    const entry = queue.shift();
    this.bulkQueues.delete(streamId);

    if (queue.length > 0) {
      this.bulkQueues.set(streamId, queue);
    }

    if (entry !== undefined) {
      this.bulkQueuedBytes = Math.max(
        0,
        this.bulkQueuedBytes - entry.byteLength,
      );
    }

    return entry;
  }

  private purgeBulkStream(streamId: number): void {
    this.bulkStreamIds.delete(streamId);
    this.responseBodyBytesSent.delete(streamId);

    const queue = this.bulkQueues.get(streamId);

    if (queue === undefined) return;

    this.bulkQueues.delete(streamId);
    let removedBytes = 0;

    for (const entry of queue) {
      removedBytes += entry.byteLength;
    }

    this.bulkQueuedBytes = Math.max(0, this.bulkQueuedBytes - removedBytes);
  }

  private enqueueControl(
    streamId: number | null,
    data: string | Uint8Array,
    byteLength: number,
    compress = true,
  ): void {
    if (this.lifecycle.kind === "disposed") return;

    if (this.options.tunnel.readyState !== NodeWebSocket.OPEN) return;
    this.controlQueue.push({ streamId, data, byteLength, compress });
    this.flushOutbound();
  }

  private abortOverflowStream(streamId: number, reason: string): void {
    const ws = this.wsStreams.get(streamId);

    if (ws !== undefined) {
      this.forgetWsStream(streamId, ws);
      safeCloseWs(ws.socket, INTERNAL_ERROR_CODE, reason);

      const closeFrame = encodeFrame({
        type: "close-stream",
        streamId,
        code: INTERNAL_ERROR_CODE,
        reason: truncateWsCloseReason(reason),
      });

      this.highQueue.push({
        streamId,
        data: closeFrame,
        byteLength: closeFrame.byteLength,
        compress: true,
      });
      this.highQueuedBytes += closeFrame.byteLength;
      this.flushOutbound();

      return;
    }

    const http = this.httpStreams.get(streamId);

    if (http !== undefined) {
      this.releaseHttpBuffered(http);
      http.abort.abort();
      this.httpStreams.delete(streamId);
      this.purgeBulkStream(streamId);

      const closeFrame = encodeFrame({
        type: "close-stream",
        streamId,
        code: INTERNAL_ERROR_CODE,
        reason: truncateWsCloseReason(reason),
      });

      this.highQueue.push({
        streamId,
        data: closeFrame,
        byteLength: closeFrame.byteLength,
        compress: true,
      });
      this.highQueuedBytes += closeFrame.byteLength;
      this.flushOutbound();
    }
  }

  private enqueueHigh(
    streamId: number | null,
    data: string | Uint8Array,
    byteLength: number,
    options?: { isCloseStream?: boolean; compress?: boolean },
  ): void {
    if (this.lifecycle.kind === "disposed") return;

    if (this.options.tunnel.readyState !== NodeWebSocket.OPEN) return;

    // INVARIANT: The waiting queue is smaller than one legal WebSocket frame.
    if (
      this.highQueue.length === 0 &&
      this.controlQueue.length === 0 &&
      (this.options.tunnel.bufferedAmount ?? 0) <
        WS_SEND_BUFFER_HIGH_WATER_BYTES
    ) {
      this.sendRaw(data, byteLength, options?.compress ?? true);

      if (this.bulkQueues.size > 0) this.flushOutbound();

      return;
    }

    if (
      streamId !== null &&
      options?.isCloseStream !== true &&
      this.highQueuedBytes + byteLength > MAX_HIGH_QUEUE_BYTES
    ) {
      this.abortOverflowStream(streamId, "send queue overflow");

      return;
    }

    this.highQueue.push({
      streamId,
      data,
      byteLength,
      compress: options?.compress ?? true,
    });
    this.highQueuedBytes += byteLength;
    this.flushOutbound();
  }

  private scheduleBulkFlush(): void {
    if (
      this.lifecycle.kind === "disposed" ||
      this.flushTimer !== undefined ||
      (this.highQueue.length === 0 && this.bulkQueues.size === 0)
    ) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushOutbound();
    }, SEND_BUFFER_POLL_MS);
  }

  private isDisposed(): boolean {
    return this.lifecycle.kind === "disposed";
  }

  private flushOutbound(): void {
    if (this.isDisposed()) return;
    const { tunnel } = this.options;

    if (tunnel.readyState !== NodeWebSocket.OPEN) return;

    while (
      this.controlQueue.length > 0 &&
      !this.isDisposed() &&
      tunnel.readyState === NodeWebSocket.OPEN
    ) {
      const next = this.controlQueue.shift();

      if (next !== undefined) {
        this.sendRaw(next.data, next.byteLength, next.compress);
      }
    }

    while (
      this.highQueue.length > 0 &&
      !this.isDisposed() &&
      tunnel.readyState === NodeWebSocket.OPEN &&
      (tunnel.bufferedAmount ?? 0) < WS_SEND_BUFFER_HIGH_WATER_BYTES
    ) {
      const next = this.highQueue.shift();

      if (next !== undefined) {
        this.highQueuedBytes = Math.max(
          0,
          this.highQueuedBytes - next.byteLength,
        );
        this.sendRaw(next.data, next.byteLength, next.compress);
      }
    }

    while (
      this.bulkQueues.size > 0 &&
      this.highQueue.length === 0 &&
      !this.isDisposed() &&
      tunnel.readyState === NodeWebSocket.OPEN &&
      (tunnel.bufferedAmount ?? 0) < this.sendBufferHighWaterBytes
    ) {
      const next = this.takeNextBulk();

      if (next !== undefined) {
        this.sendRaw(next.data, next.byteLength, next.compress);
      }
    }

    if (this.highQueue.length > 0 || this.bulkQueues.size > 0) {
      this.scheduleBulkFlush();
    }
  }

  private send(frame: Frame): void {
    this.sendFrame(frame, true);
  }

  private sendFrame(frame: Frame, compress: boolean): void {
    if (this.lifecycle.kind === "disposed") return;

    if (this.options.tunnel.readyState !== NodeWebSocket.OPEN) return;

    const encoded = encodeFrame(frame);

    if (frame.type === "ws-open-ack") {
      this.enqueueControl(
        frame.streamId,
        encoded,
        encoded.byteLength,
        compress,
      );

      return;
    }

    if (frame.type === "close-stream") {
      if (this.bulkStreamIds.has(frame.streamId)) {
        this.purgeBulkStream(frame.streamId);
      }

      this.enqueueHigh(frame.streamId, encoded, encoded.byteLength, {
        isCloseStream: true,
        compress,
      });

      return;
    }

    if (frame.type === "body-chunk") {
      const streamId = frame.streamId;
      const chunkBytes = frame.data.byteLength;
      const priorBytes = this.responseBodyBytesSent.get(streamId) ?? 0;

      const isBulk =
        this.bulkStreamIds.has(streamId) ||
        priorBytes >= SMALL_RESPONSE_PRIORITY_BYTES;

      if (isBulk) {
        this.bulkStreamIds.add(streamId);
        this.enqueueBulk(streamId, {
          streamId,
          data: encoded,
          byteLength: encoded.byteLength,
          compress,
        });
        this.flushOutbound();
      } else {
        const nextBytes = priorBytes + chunkBytes;
        this.responseBodyBytesSent.set(streamId, nextBytes);

        if (nextBytes >= SMALL_RESPONSE_PRIORITY_BYTES) {
          this.bulkStreamIds.add(streamId);
        }

        this.enqueueHigh(streamId, encoded, encoded.byteLength, { compress });
      }

      return;
    }

    if (frame.type === "body-end") {
      const streamId = frame.streamId;
      const isBulk = this.bulkStreamIds.has(streamId);
      this.bulkStreamIds.delete(streamId);
      this.responseBodyBytesSent.delete(streamId);

      if (isBulk) {
        this.enqueueBulk(streamId, {
          streamId,
          data: encoded,
          byteLength: encoded.byteLength,
          compress,
        });
        this.flushOutbound();
      } else {
        this.enqueueHigh(streamId, encoded, encoded.byteLength, { compress });
      }

      return;
    }

    this.enqueueHigh(frame.streamId, encoded, encoded.byteLength, { compress });
  }

  private async waitForSendBuffer(signal: AbortSignal): Promise<void> {
    const { tunnel } = this.options;

    while (
      this.lifecycle.kind !== "disposed" &&
      !signal.aborted &&
      tunnel.readyState === NodeWebSocket.OPEN &&
      ((tunnel.bufferedAmount ?? 0) >= this.sendBufferHighWaterBytes ||
        this.bulkQueuedBytes >= this.sendBufferHighWaterBytes ||
        this.highQueuedBytes >= WS_SEND_BUFFER_HIGH_WATER_BYTES)
    ) {
      this.flushOutbound();
      await new Promise((resolve) => setTimeout(resolve, SEND_BUFFER_POLL_MS));
    }
  }

  private sendRaw(
    data: string | Uint8Array,
    byteLength: number,
    compress: boolean,
  ): void {
    if (this.lifecycle.kind === "disposed") return;

    this.options.tunnel.send(data, { compress });
    this.bytesSent += byteLength;
    this.lastSentAt = Date.now();
  }

  private onFrame(frame: Frame): void {
    if (this.lifecycle.kind === "disposed") return;

    this.noteActivity();

    switch (frame.type) {
      case "open-http": {
        if (this.hasActiveStream(frame.streamId)) {
          this.closeStream(
            frame.streamId,
            "duplicate stream id",
            POLICY_VIOLATION_CODE,
          );

          return;
        }

        if (this.activeStreamCount() >= this.maxConcurrentStreams) {
          this.send({
            type: "close-stream",
            streamId: frame.streamId,
            code: POLICY_VIOLATION_CODE,
            reason: "too many concurrent streams",
          });

          return;
        }

        const stream: HttpStream = {
          meta: frame,
          phase: {
            kind: "buffering-request",
            maxBytes:
              this.options.limits?.maxHttpStreamBodyBytes ??
              httpBodyLimit(frame),
            chunks: [],
            bufferedBytes: 0,
          },
          abort: new AbortController(),
        };

        this.httpStreams.set(frame.streamId, stream);

        if (!frame.hasBody) this.startHttp(frame.streamId, stream);

        return;
      }

      case "body-chunk": {
        const s = this.httpStreams.get(frame.streamId);

        if (!s || s.phase.kind !== "buffering-request") return;

        const size = frame.data.byteLength;

        const oversized = s.phase.bufferedBytes + size > s.phase.maxBytes;

        if (
          oversized ||
          this.totalBufferedBytes + size > this.maxTotalBufferedBytes
        ) {
          this.closeStream(
            frame.streamId,
            oversized ? HTTP_REQUEST_TOO_LARGE : "tunnel buffer limit exceeded",
            MESSAGE_TOO_BIG_CODE,
          );

          return;
        }

        s.phase.chunks.push(Buffer.from(frame.data));
        s.phase.bufferedBytes += size;
        this.totalBufferedBytes += size;

        return;
      }

      case "body-end": {
        const s = this.httpStreams.get(frame.streamId);

        if (
          s &&
          s.phase.kind === "buffering-request" &&
          !s.abort.signal.aborted
        ) {
          this.startHttp(frame.streamId, s);
        }

        return;
      }

      case "open-ws":
        if (this.hasActiveStream(frame.streamId)) {
          this.closeStream(
            frame.streamId,
            "duplicate stream id",
            POLICY_VIOLATION_CODE,
          );

          return;
        }

        if (this.activeStreamCount() >= this.maxConcurrentStreams) {
          this.send({
            type: "close-stream",
            streamId: frame.streamId,
            code: POLICY_VIOLATION_CODE,
            reason: "too many concurrent streams",
          });

          return;
        }

        this.openOriginWs(frame);

        return;
      case "ws-data": {
        const s = this.wsStreams.get(frame.streamId);

        if (!s) return;

        if (s.phase.kind === "connecting") {
          const size = frame.data.byteLength;

          if (
            s.phase.bufferedBytes + size > this.maxWsStreamBufferedBytes ||
            this.totalBufferedBytes + size > this.maxTotalBufferedBytes
          ) {
            this.closeStream(
              frame.streamId,
              "websocket buffer limit exceeded",
              MESSAGE_TOO_BIG_CODE,
            );

            return;
          }

          s.phase.buffered.push(frame);
          s.phase.bufferedBytes += size;
          this.totalBufferedBytes += size;

          return;
        }

        if (s.socket.readyState === NodeWebSocket.OPEN) {
          s.socket.send(
            frame.isBinary ? frame.data : Buffer.from(frame.data).toString(),
          );
        }

        return;
      }

      case "close-stream": {
        const h = this.httpStreams.get(frame.streamId);

        if (h) {
          this.releaseHttpBuffered(h);
          h.abort.abort();
          this.httpStreams.delete(frame.streamId);
          this.purgeBulkStream(frame.streamId);

          return;
        }

        const w = this.wsStreams.get(frame.streamId);

        if (w) {
          this.forgetWsStream(frame.streamId, w);
          safeCloseWs(w.socket, frame.code, frame.reason);
        }

        return;
      }

      case "resp-head":
      case "ws-open-ack":
        return;
    }
  }

  private forgetWsStream(streamId: number, stream: WsStream): void {
    if (!this.wsStreams.delete(streamId)) return;
    this.clearWsBackpressure(stream);
    this.releaseWsBuffered(stream);

    if (stream.countsAsRemoteClient) this.adjustRemoteClients(-1);
  }

  private rejectUnregisteredHttp(streamId: number): void {
    const body = textEncoder.encode(UNREGISTERED_PORT_BODY);
    this.send({
      type: "resp-head",
      streamId,
      status: 404,
      headers: [["content-type", "text/plain; charset=utf-8"]],
    });

    for (const c of sliceBodyChunks(streamId, body)) this.send(c);
    this.send({ type: "body-end", streamId });
  }

  private startHttp(streamId: number, stream: HttpStream): void {
    if (
      this.lifecycle.kind === "disposed" ||
      stream.phase.kind !== "buffering-request"
    ) {
      return;
    }

    const requestChunks = stream.phase.chunks;
    this.releaseHttpBuffered(stream);
    stream.phase = { kind: "executing" };

    this.executeHttp(streamId, stream, requestChunks).catch((e: unknown) => {
      this.options.log.warn(
        `origin http stream ${streamId} failed: ${String(e)}`,
      );
    });
  }

  private async executeHttp(
    streamId: number,
    stream: HttpStream,
    requestChunks: Buffer[],
  ): Promise<void> {
    const { meta } = stream;

    try {
      const originResult = this.options.resolveOrigin(meta.target);

      if (originResult.kind === "unregistered") {
        this.rejectUnregisteredHttp(streamId);

        return;
      }

      const { resolved } = originResult;

      const headers = this.loopbackHeadersFor(
        meta.headers,
        resolved,
        meta.target,
      );

      const startedAt = performance.now();
      const body = meta.hasBody ? Buffer.concat(requestChunks) : undefined;
      requestChunks.length = 0;

      const res = await requestOriginHttp({
        url: new URL(`${resolved.origin.replace(/\/$/u, "")}${meta.path}`),
        method: meta.method,
        headers,
        body,
        signal: stream.abort.signal,
      });

      if (stream.abort.signal.aborted) {
        res.destroy();

        return;
      }

      const originTtfbMs = performance.now() - startedAt;
      const respHeaders = responseHeaderPairs(res);
      const initialThreadLoad = isInitialThreadLoad(meta.path);

      if (initialThreadLoad) {
        respHeaders.push([
          "server-timing",
          `omnyo_connect_origin;dur=${roundDurationMs(originTtfbMs)}`,
        ]);
      }

      this.send({
        type: "resp-head",
        streamId,
        status: res.statusCode ?? 502,
        headers: respHeaders,
      });
      const compressBody = isCompressibleBody(res);

      if (stream.abort.signal.aborted) {
        res.destroy();

        return;
      }

      let responseBytes = 0;

      for await (const chunk of res) {
        if (stream.abort.signal.aborted) {
          res.destroy();

          return;
        }

        const value =
          chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk));

        responseBytes += value.byteLength;

        for (const frame of sliceBodyChunks(streamId, value)) {
          if (stream.abort.signal.aborted) {
            res.destroy();

            return;
          }

          this.sendFrame(frame, compressBody);
        }

        if (this.bulkStreamIds.has(streamId)) {
          await this.waitForSendBuffer(stream.abort.signal);
        }
      }

      if (!stream.abort.signal.aborted) {
        this.send({ type: "body-end", streamId });
      }

      if (initialThreadLoad) {
        const totalMs = performance.now() - startedAt;
        this.options.log.info?.(
          [
            "Omnyo connect thread load",
            `path=${meta.path}`,
            `status=${res.statusCode ?? 502}`,
            `originTtfbMs=${roundDurationMs(originTtfbMs)}`,
            `originBodyMs=${roundDurationMs(totalMs - originTtfbMs)}`,
            `totalMs=${roundDurationMs(totalMs)}`,
            `responseBytes=${responseBytes}`,
            `contentEncoding=${res.headers["content-encoding"] ?? "identity"}`,
          ].join(" "),
        );
      }
    } catch (e) {
      if (!stream.abort.signal.aborted) {
        this.options.log.warn(
          `origin http error on ${meta.method} ${pathnameForLog(meta.path)}: ${String(e)}`,
        );
        this.send({
          type: "close-stream",
          streamId,
          code: 1011,
          reason: String(e),
        });
      }
    } finally {
      this.releaseHttpBuffered(stream);
      this.httpStreams.delete(streamId);
    }
  }

  private loopbackHeadersFor(
    rawHeaders: HeaderPair[],
    resolved: ResolvedStreamOrigin,
    target: string | undefined,
  ): Record<string, string> {
    const tunnelProof =
      target === undefined
        ? ((typeof this.options.tunnelProofToken === "function"
            ? this.options.tunnelProofToken()
            : this.options.tunnelProofToken) ?? getTunnelProof(resolved.origin))
        : undefined;

    return headersForLoopbackRequest(rawHeaders, {
      publicOrigin: resolved.publicOrigin,
      loopbackOrigin: new URL(resolved.origin).origin,
      ...(resolved.host !== undefined ? { host: resolved.host } : {}),
      ...(tunnelProof !== undefined ? { tunnelProof } : {}),
    });
  }

  private openOriginWs(frame: OpenWsFrame): void {
    const originResult = this.options.resolveOrigin(frame.target);

    if (originResult.kind === "unregistered") {
      this.send({
        type: "close-stream",
        streamId: frame.streamId,
        code: POLICY_VIOLATION_CODE,
        reason: UNREGISTERED_PORT_BODY,
      });

      return;
    }

    const { resolved } = originResult;
    const wsOrigin = resolved.origin.replace(/^http/, "ws");

    const headers = this.loopbackHeadersFor(
      frame.headers,
      resolved,
      frame.target,
    );

    const countsAsRemoteClient = isBareOmnyoRealtimeWs(
      frame.path,
      frame.target,
    );

    let socket: NodeWebSocket;

    try {
      socket = new NodeWebSocket(`${wsOrigin}${frame.path}`, frame.protocols, {
        headers,
        maxPayload: MAX_WS_DATA_BYTES,
      });
    } catch (e) {
      this.send({
        type: "close-stream",
        streamId: frame.streamId,
        code: INTERNAL_ERROR_CODE,
        reason: truncateWsCloseReason(String(e)),
      });

      return;
    }

    const stream: WsStream = {
      socket,
      phase: {
        kind: "connecting",
        buffered: [],
        bufferedBytes: 0,
      },
      countsAsRemoteClient,
    };

    this.wsStreams.set(frame.streamId, stream);

    if (countsAsRemoteClient) this.adjustRemoteClients(1);

    socket.on("open", () => {
      if (
        this.lifecycle.kind === "disposed" ||
        this.wsStreams.get(frame.streamId) !== stream ||
        stream.phase.kind !== "connecting"
      ) {
        safeCloseWs(socket, 1000, "stream closed");

        return;
      }

      const queued = stream.phase.buffered;
      this.releaseWsBuffered(stream);
      stream.phase = { kind: "open" };
      this.send({
        type: "ws-open-ack",
        streamId: frame.streamId,
        protocol: socket.protocol || null,
      });

      for (const b of queued) this.onFrame(b);
    });
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (
        this.lifecycle.kind === "disposed" ||
        this.wsStreams.get(frame.streamId) !== stream
      ) {
        return;
      }

      if (data.byteLength > MAX_WS_DATA_BYTES) {
        this.forgetWsStream(frame.streamId, stream);
        safeCloseWs(socket, MESSAGE_TOO_BIG_CODE, "message too big");
        this.send({
          type: "close-stream",
          streamId: frame.streamId,
          code: MESSAGE_TOO_BIG_CODE,
          reason: "message too big",
        });

        return;
      }

      this.send({
        type: "ws-data",
        streamId: frame.streamId,
        isBinary,
        data,
      });

      if (
        (this.options.tunnel.bufferedAmount ?? 0) + this.highQueuedBytes >=
          WS_SEND_BUFFER_HIGH_WATER_BYTES &&
        stream.phase.kind === "open" &&
        socket.readyState === NodeWebSocket.OPEN
      ) {
        stream.phase = { kind: "paused", backpressureTimer: undefined };
        socket.pause();
        this.scheduleWsResume(frame.streamId, stream);
      }
    });
    socket.on("close", (code: number, reason: Buffer) => {
      if (
        this.lifecycle.kind !== "disposed" &&
        this.wsStreams.get(frame.streamId) === stream
      ) {
        this.forgetWsStream(frame.streamId, stream);
        this.send({
          type: "close-stream",
          streamId: frame.streamId,
          code: wireWsCloseCode(code),
          reason: truncateWsCloseReason(reason.toString()),
        });
      }
    });
    socket.on("error", (e: Error) => {
      this.options.log.warn(
        `origin ws error on ${pathnameForLog(frame.path)}: ${e.message}`,
      );

      if (this.lifecycle.kind === "disposed") return;

      const errorCode =
        "code" in e && typeof e.code === "string" ? e.code : null;

      if (
        (errorCode === "WS_ERR_UNEXPECTED_DATA" ||
          e.message.includes("Max payload size exceeded")) &&
        this.wsStreams.get(frame.streamId) === stream
      ) {
        this.forgetWsStream(frame.streamId, stream);
        this.send({
          type: "close-stream",
          streamId: frame.streamId,
          code: MESSAGE_TOO_BIG_CODE,
          reason: "message too big",
        });
      }
    });
  }
}
