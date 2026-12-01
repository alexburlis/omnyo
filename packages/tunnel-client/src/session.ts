import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { WebSocket as NodeWebSocket } from "ws";
import {
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  InvalidFrameError,
  MAX_WS_DATA_BYTES,
  chunkBody,
  decodeFrame,
  encodeFrame,
  type Frame,
  type HeaderPair,
  type OpenHttpFrame,
  type OpenWsFrame,
} from "@omnyo/tunnel-contract";
import { headersForLoopbackRequest } from "./headers.js";
import type { TunnelClientLogger } from "./logger.js";
import { getTunnelProof } from "./proof.js";

const HEARTBEAT_INTERVAL_MS = 20_000;

const HEARTBEAT_DEADLINE_MS = 60_000;

const HEARTBEAT_LATE_TICK_MS = HEARTBEAT_INTERVAL_MS + 5_000;

const SEND_BUFFER_HIGH_WATER_BYTES = 1024 * 1024;

const SEND_BUFFER_POLL_MS = 10;

export const MAX_HTTP_STREAM_BODY_BYTES = 16 * 1024 * 1024;

export const MAX_WS_STREAM_BUFFERED_BYTES = 8 * 1024 * 1024;

export const MAX_TOTAL_BUFFERED_BYTES = 64 * 1024 * 1024;

export const MAX_CONCURRENT_STREAMS = 256;

const MAX_WS_CLOSE_REASON_BYTES = 123;

const UNREGISTERED_PORT_BODY = "this port is not shared";

const INTERNAL_ERROR_CODE = 1011;

const POLICY_VIOLATION_CODE = 1008;

const MESSAGE_TOO_BIG_CODE = 1009;

const INVALID_FRAME_REASON = "invalid frame";

const textEncoder = new TextEncoder();

export function sanitizeWsCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
}

function wireWsCloseCode(code: number): number {
  return (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999)
    ? code
    : 1000;
}

export function truncateWsCloseReason(reason: string): string {
  if (Buffer.byteLength(reason, "utf8") <= MAX_WS_CLOSE_REASON_BYTES) {
    return reason;
  }

  let out = "";
  let bytes = 0;

  for (const char of reason) {
    const size = Buffer.byteLength(char, "utf8");

    if (bytes + size > MAX_WS_CLOSE_REASON_BYTES) break;
    out += char;
    bytes += size;
  }

  return out;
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
    signal: args.signal,
  };

  return new Promise<IncomingMessage>((resolve, reject) => {
    const originRequest = request(args.url, options, resolve);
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

interface HttpStream {
  meta: OpenHttpFrame;
  chunks: Buffer[];
  bufferedBytes: number;
  abort: AbortController;
  started: boolean;
}

interface WsStream {
  socket: NodeWebSocket;
  buffered: Frame[];
  bufferedBytes: number;
  open: boolean;
  paused: boolean;
  backpressureTimer: ReturnType<typeof setTimeout> | undefined;
  countsAsRemoteClient: boolean;
}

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
  private readonly maxHttpStreamBodyBytes: number;
  private readonly maxWsStreamBufferedBytes: number;
  private readonly maxTotalBufferedBytes: number;
  private readonly maxConcurrentStreams: number;
  private readonly sendBufferHighWaterBytes: number;
  private totalBufferedBytes = 0;
  private lastAck = Date.now();
  private lastReceivedAckAt: number | null = null;
  private lastHeartbeatTickAt = 0;
  private stallGraceSinceAck = false;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private remoteClientCount = 0;
  private bytesReceived = 0;
  private bytesSent = 0;
  private lastReceivedAt: number | null = null;
  private lastSentAt: number | null = null;
  lastRemoteActivityAt: number | null = null;

  private readonly onMessage = (data: Buffer, isBinary: boolean): void => {
    this.bytesReceived += data.byteLength;
    this.lastReceivedAt = Date.now();

    if (!isBinary) {
      if (data.toString() === HEARTBEAT_RESPONSE) {
        this.lastAck = Date.now();
        this.lastReceivedAckAt = this.lastAck;
        this.stallGraceSinceAck = false;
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
    this.maxHttpStreamBodyBytes =
      options.limits?.maxHttpStreamBodyBytes ?? MAX_HTTP_STREAM_BODY_BYTES;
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
    const { tunnel } = this.options;
    const monotonicNow = this.options.monotonicNow ?? (() => performance.now());
    this.lastAck = Date.now();
    this.lastReceivedAckAt = null;
    this.lastHeartbeatTickAt = monotonicNow();
    this.heartbeat = setInterval(() => {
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
        this.sendRaw(HEARTBEAT_REQUEST, Buffer.byteLength(HEARTBEAT_REQUEST));
      }
    }, HEARTBEAT_INTERVAL_MS);

    tunnel.on("message", this.onMessage);
    tunnel.on("close", this.onClose);
  }

  dispose(): void {
    this.options.tunnel.off("message", this.onMessage);
    this.options.tunnel.off("close", this.onClose);

    if (this.heartbeat) clearInterval(this.heartbeat);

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
    if (stream.bufferedBytes > 0) {
      this.totalBufferedBytes = Math.max(
        0,
        this.totalBufferedBytes - stream.bufferedBytes,
      );
      stream.bufferedBytes = 0;
    }

    stream.chunks = [];
  }

  private releaseWsBuffered(stream: WsStream): void {
    if (stream.bufferedBytes > 0) {
      this.totalBufferedBytes = Math.max(
        0,
        this.totalBufferedBytes - stream.bufferedBytes,
      );
      stream.bufferedBytes = 0;
    }

    stream.buffered = [];
  }

  private clearWsBackpressure(stream: WsStream): void {
    if (stream.backpressureTimer !== undefined) {
      clearTimeout(stream.backpressureTimer);
      stream.backpressureTimer = undefined;
    }
  }

  private scheduleWsResume(streamId: number, stream: WsStream): void {
    if (stream.backpressureTimer !== undefined) return;

    const check = (): void => {
      stream.backpressureTimer = undefined;

      if (!this.wsStreams.has(streamId)) return;

      const { tunnel } = this.options;

      if (
        tunnel.readyState !== NodeWebSocket.OPEN ||
        tunnel.bufferedAmount <= this.sendBufferHighWaterBytes
      ) {
        if (stream.paused) {
          stream.paused = false;

          if (stream.socket.readyState === NodeWebSocket.OPEN) {
            stream.socket.resume();
          }
        }

        return;
      }

      stream.backpressureTimer = setTimeout(check, SEND_BUFFER_POLL_MS);
    };

    stream.backpressureTimer = setTimeout(check, SEND_BUFFER_POLL_MS);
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

  private send(frame: Frame): void {
    if (this.options.tunnel.readyState === NodeWebSocket.OPEN) {
      const encoded = encodeFrame(frame);
      this.sendRaw(encoded, encoded.byteLength);
    }
  }

  private async waitForSendBuffer(signal: AbortSignal): Promise<void> {
    const { tunnel } = this.options;

    while (
      !signal.aborted &&
      tunnel.readyState === NodeWebSocket.OPEN &&
      tunnel.bufferedAmount > this.sendBufferHighWaterBytes
    ) {
      await new Promise((resolve) => setTimeout(resolve, SEND_BUFFER_POLL_MS));
    }
  }

  private sendRaw(data: string | Uint8Array, byteLength: number): void {
    this.options.tunnel.send(data);
    this.bytesSent += byteLength;
    this.lastSentAt = Date.now();
  }

  private onFrame(frame: Frame): void {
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
          chunks: [],
          bufferedBytes: 0,
          abort: new AbortController(),
          started: false,
        };

        this.httpStreams.set(frame.streamId, stream);

        if (!frame.hasBody) this.startHttp(frame.streamId, stream);

        return;
      }

      case "body-chunk": {
        const s = this.httpStreams.get(frame.streamId);

        if (!s || s.started) return;
        const size = frame.data.byteLength;

        if (
          s.bufferedBytes + size > this.maxHttpStreamBodyBytes ||
          this.totalBufferedBytes + size > this.maxTotalBufferedBytes
        ) {
          this.closeStream(
            frame.streamId,
            "request body buffer limit exceeded",
            MESSAGE_TOO_BIG_CODE,
          );

          return;
        }

        s.chunks.push(Buffer.from(frame.data));
        s.bufferedBytes += size;
        this.totalBufferedBytes += size;

        return;
      }

      case "body-end": {
        const s = this.httpStreams.get(frame.streamId);

        if (s && !s.abort.signal.aborted) this.startHttp(frame.streamId, s);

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

        if (!s.open) {
          const size = frame.data.byteLength;

          if (
            s.bufferedBytes + size > this.maxWsStreamBufferedBytes ||
            this.totalBufferedBytes + size > this.maxTotalBufferedBytes
          ) {
            this.closeStream(
              frame.streamId,
              "websocket buffer limit exceeded",
              MESSAGE_TOO_BIG_CODE,
            );

            return;
          }

          s.buffered.push(frame);
          s.bufferedBytes += size;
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

    for (const c of chunkBody(streamId, body)) this.send(c);
    this.send({ type: "body-end", streamId });
  }

  private startHttp(streamId: number, stream: HttpStream): void {
    if (stream.started) return;

    stream.started = true;
    this.executeHttp(streamId, stream).catch((e: unknown) => {
      this.options.log.warn(
        `origin http stream ${streamId} failed: ${String(e)}`,
      );
    });
  }

  private async executeHttp(
    streamId: number,
    stream: HttpStream,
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
      const body = meta.hasBody ? Buffer.concat(stream.chunks) : undefined;
      this.releaseHttpBuffered(stream);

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
      let responseBytes = 0;

      for await (const chunk of res) {
        if (stream.abort.signal.aborted) {
          res.destroy();

          return;
        }

        const value =
          chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk));

        responseBytes += value.byteLength;

        for (const frame of chunkBody(streamId, value)) this.send(frame);
        await this.waitForSendBuffer(stream.abort.signal);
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
      buffered: [],
      bufferedBytes: 0,
      open: false,
      paused: false,
      backpressureTimer: undefined,
      countsAsRemoteClient,
    };

    this.wsStreams.set(frame.streamId, stream);

    if (countsAsRemoteClient) this.adjustRemoteClients(1);

    socket.on("open", () => {
      if (this.wsStreams.get(frame.streamId) !== stream) {
        safeCloseWs(socket, 1000, "stream closed");

        return;
      }

      stream.open = true;
      this.send({
        type: "ws-open-ack",
        streamId: frame.streamId,
        protocol: socket.protocol || null,
      });

      const queued = stream.buffered;
      this.releaseWsBuffered(stream);

      for (const b of queued) this.onFrame(b);
    });
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (this.wsStreams.get(frame.streamId) !== stream) return;

      const payload = isBinary
        ? new Uint8Array(data)
        : new Uint8Array(Buffer.from(data.toString()));

      if (payload.byteLength > MAX_WS_DATA_BYTES) {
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
        data: payload,
      });

      if (
        this.options.tunnel.bufferedAmount > this.sendBufferHighWaterBytes &&
        !stream.paused &&
        socket.readyState === NodeWebSocket.OPEN
      ) {
        stream.paused = true;
        socket.pause();
        this.scheduleWsResume(frame.streamId, stream);
      }
    });
    socket.on("close", (code: number, reason: Buffer) => {
      if (this.wsStreams.get(frame.streamId) === stream) {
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
