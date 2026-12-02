import { getTerminalBase64DecodedByteLength } from "@omnyo/domain";
import {
  terminalServerMessageSchema,
  type TerminalServerMessage,
} from "@omnyo/server-contract";

const SOCKET_OPEN = 1;

const DEFAULT_INPUT_QUEUE_MAX_BYTES = 1024 * 1024;

const DEFAULT_SOCKET_HIGH_WATER_BYTES = 1024 * 1024;

const DEFAULT_DRAIN_POLL_MS = 10;

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

const DEFAULT_HEARTBEAT_TIMEOUT_MS = 45_000;

const DEFAULT_RECONNECT_DELAYS_MS = [100, 250, 500, 1_000, 2_000] as const;

export type TerminalSocketConnectionState =
  | "connecting"
  | "attached"
  | "reconnecting"
  | "closed";

export interface TerminalBrowserSocket {
  bufferedAmount?: number;
  close(code?: number, reason?: string): void;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onopen: ((event: Event) => void) | null;
  readonly readyState: number;
  send(data: string): void;
}

export type CreateTerminalBrowserSocket = (
  url: string,
) => TerminalBrowserSocket;

function socketBufferedAmount(socket: TerminalBrowserSocket): number {
  return socket.bufferedAmount ?? 0;
}

function terminalSocketUrl(url: string, sinceSeq: number): string {
  const parsed = new URL(url);
  parsed.searchParams.set("sinceSeq", String(sinceSeq));
  parsed.searchParams.set("outputAcks", "1");

  return parsed.toString();
}

interface PendingTerminalInput {
  bytes: number;
  payload: string;
}

export interface TerminalWebSocketTransportOptions {
  createSocket?: CreateTerminalBrowserSocket;
  drainPollMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  inputQueueMaxBytes?: number;
  now?: () => number;
  onConnectionState?: (state: TerminalSocketConnectionState) => void;
  onInputOverflow?: (maxBytes: number) => void;
  onInvalidMessage?: () => void;
  onMessage: (message: TerminalServerMessage) => void;
  onSequenceGap?: (expectedSeq: number, receivedSeq: number) => void;
  reconnectDelaysMs?: readonly number[];
  shouldReconnect: () => boolean;
  socketHighWaterBytes?: number;
  url: string;
}

type TerminalTransportState =
  | { kind: "idle" }
  | {
      kind: "connecting";
      socket: TerminalBrowserSocket;
      attempt: number;
      mode: "connecting" | "reconnecting";
    }
  | {
      kind: "open";
      socket: TerminalBrowserSocket;
      attempt: number;
      attached: boolean;
      ended: boolean;
      heartbeatInterval: ReturnType<typeof setInterval>;
      lastPongAt: number;
      drainTimeout: ReturnType<typeof setTimeout> | null;
    }
  | {
      kind: "backoff";
      timer: ReturnType<typeof setTimeout>;
      attempt: number;
    }
  | { kind: "closed" }
  | { kind: "disposed" };

export class TerminalWebSocketTransport {
  private readonly createSocket: CreateTerminalBrowserSocket;
  private readonly drainPollMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly inputQueueMaxBytes: number;
  private readonly now: () => number;
  private readonly reconnectDelaysMs: readonly number[];
  private readonly socketHighWaterBytes: number;
  private lastEmittedState: TerminalSocketConnectionState | null = null;
  private lastResize: { cols: number; rows: number } | null = null;
  private nextOutputSeq = 0;
  private pendingOutputAckNextSeq: number | null = null;
  private pendingInputBytes = 0;
  private readonly pendingInputs: PendingTerminalInput[] = [];
  private state: TerminalTransportState = { kind: "idle" };
  private visible = true;

  constructor(private readonly options: TerminalWebSocketTransportOptions) {
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.drainPollMs = options.drainPollMs ?? DEFAULT_DRAIN_POLL_MS;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs =
      options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.inputQueueMaxBytes =
      options.inputQueueMaxBytes ?? DEFAULT_INPUT_QUEUE_MAX_BYTES;
    this.now = options.now ?? Date.now;
    this.reconnectDelaysMs =
      options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
    this.socketHighWaterBytes =
      options.socketHighWaterBytes ?? DEFAULT_SOCKET_HIGH_WATER_BYTES;
  }

  private emitState(next: TerminalSocketConnectionState): void {
    if (this.lastEmittedState === next) {
      return;
    }

    this.lastEmittedState = next;
    this.options.onConnectionState?.(next);
  }

  private activeSocket(): TerminalBrowserSocket | null {
    if (this.state.kind === "connecting" || this.state.kind === "open") {
      return this.state.socket;
    }

    return null;
  }

  start(): void {
    if (this.state.kind !== "idle") {
      return;
    }

    this.connect("connecting", 0);
  }

  private closeDetachedSocket(socket: TerminalBrowserSocket | null): void {
    if (socket !== null) {
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.onopen = null;
      socket.close();
    }

    this.emitState("closed");
  }

  suspend(): void {
    if (this.state.kind === "disposed" || this.state.kind === "closed") {
      return;
    }

    const socket = this.detachStateResources();
    this.state = { kind: "idle" };
    this.closeDetachedSocket(socket);
  }

  dispose(): void {
    if (this.state.kind === "disposed") {
      return;
    }

    const socket = this.detachStateResources();
    this.state = { kind: "disposed" };
    this.closeDetachedSocket(socket);
  }

  private detachStateResources(): TerminalBrowserSocket | null {
    switch (this.state.kind) {
      case "backoff":
        clearTimeout(this.state.timer);

        return null;
      case "connecting":
        return this.state.socket;
      case "open":
        clearInterval(this.state.heartbeatInterval);

        if (this.state.drainTimeout !== null) {
          clearTimeout(this.state.drainTimeout);
        }

        return this.state.socket;
      case "idle":
      case "closed":
      case "disposed":
        return null;
    }
  }

  sendInput(dataBase64: string): boolean {
    const pending = {
      bytes: getTerminalBase64DecodedByteLength(dataBase64),
      payload: JSON.stringify({
        type: "input",
        dataBase64,
      }),
    };

    const socket = this.activeSocket();

    if (
      socket !== null &&
      socket.readyState === SOCKET_OPEN &&
      socketBufferedAmount(socket) <= this.socketHighWaterBytes &&
      this.pendingInputs.length === 0
    ) {
      if (this.trySend(socket, pending.payload)) {
        return true;
      }
    }

    return this.enqueueInput(pending);
  }

  acknowledgeOutput(nextSeq: number): void {
    if (
      this.pendingOutputAckNextSeq !== null &&
      nextSeq <= this.pendingOutputAckNextSeq
    ) {
      return;
    }

    const scheduled = this.pendingOutputAckNextSeq !== null;
    this.pendingOutputAckNextSeq = nextSeq;

    if (scheduled) {
      return;
    }

    queueMicrotask(() => {
      const ackNextSeq = this.pendingOutputAckNextSeq;
      this.pendingOutputAckNextSeq = null;
      const socket = this.activeSocket();

      if (
        this.state.kind === "disposed" ||
        ackNextSeq === null ||
        socket === null ||
        socket.readyState !== SOCKET_OPEN
      ) {
        return;
      }

      this.trySend(
        socket,
        JSON.stringify({ type: "ack", nextSeq: ackNextSeq }),
      );
    });
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) {
      return;
    }

    this.visible = visible;
    const socket = this.activeSocket();

    if (socket !== null && socket.readyState === SOCKET_OPEN) {
      this.trySend(socket, JSON.stringify({ type: "visibility", visible }));
    }
  }

  sendResize(cols: number, rows: number): void {
    if (this.lastResize?.cols === cols && this.lastResize.rows === rows) {
      return;
    }

    this.lastResize = { cols, rows };
    const socket = this.activeSocket();

    if (socket === null || socket.readyState !== SOCKET_OPEN) {
      return;
    }

    this.trySend(
      socket,
      JSON.stringify({
        type: "resize",
        cols,
        rows,
      }),
    );
  }

  private connect(mode: "connecting" | "reconnecting", attempt: number): void {
    if (this.state.kind === "disposed" || this.state.kind === "closed") {
      return;
    }

    this.emitState(mode);
    let socket: TerminalBrowserSocket;

    try {
      socket = this.createSocket(
        terminalSocketUrl(this.options.url, this.nextOutputSeq),
      );
    } catch {
      this.scheduleReconnect(attempt);

      return;
    }

    this.state = { kind: "connecting", socket, attempt, mode };
    socket.onopen = () => this.handleOpen(socket);
    socket.onmessage = (event) => this.handleMessage(socket, event.data);
    socket.onerror = () => undefined;
    socket.onclose = () => this.handleClose(socket);
  }

  private handleOpen(socket: TerminalBrowserSocket): void {
    if (this.state.kind !== "connecting" || this.state.socket !== socket) {
      return;
    }

    const heartbeatInterval = setInterval(() => {
      if (
        this.state.kind !== "open" ||
        this.state.socket !== socket ||
        socket.readyState !== SOCKET_OPEN
      ) {
        return;
      }

      if (this.now() - this.state.lastPongAt > this.heartbeatTimeoutMs) {
        socket.close(4000, "heartbeat-timeout");

        return;
      }

      this.trySend(socket, JSON.stringify({ type: "ping" }));
    }, this.heartbeatIntervalMs);

    this.state = {
      kind: "open",
      socket,
      attempt: this.state.attempt,
      attached: false,
      ended: false,
      heartbeatInterval,
      lastPongAt: this.now(),
      drainTimeout: null,
    };

    if (this.lastResize !== null) {
      this.trySend(
        socket,
        JSON.stringify({ type: "resize", ...this.lastResize }),
      );
    }

    if (!this.visible) {
      this.trySend(
        socket,
        JSON.stringify({ type: "visibility", visible: false }),
      );
    }

    this.flushInputs();
  }

  private handleMessage(socket: TerminalBrowserSocket, raw: unknown): void {
    if (
      (this.state.kind !== "open" && this.state.kind !== "connecting") ||
      this.state.socket !== socket ||
      typeof raw !== "string"
    ) {
      return;
    }

    let decoded: unknown;

    try {
      decoded = JSON.parse(raw);
    } catch {
      this.options.onInvalidMessage?.();

      return;
    }

    const parsed = terminalServerMessageSchema.safeParse(decoded);

    if (!parsed.success) {
      this.options.onInvalidMessage?.();

      return;
    }

    const message = parsed.data;

    if (message.type === "pong" && this.state.kind === "open") {
      this.state.lastPongAt = this.now();
    }

    if (message.type === "attached") {
      if (this.state.kind === "open") {
        this.state.attached = true;
        this.state.attempt = 0;
      } else {
        this.state.attempt = 0;
      }

      this.emitState("attached");
    }

    if (
      message.type === "attached" &&
      message.replayStartSeq > this.nextOutputSeq
    ) {
      this.options.onSequenceGap?.(this.nextOutputSeq, message.replayStartSeq);
      this.nextOutputSeq = message.replayStartSeq;
    }

    if (message.type === "output") {
      if (message.chunk.seq < this.nextOutputSeq) {
        return;
      }

      if (message.chunk.seq > this.nextOutputSeq) {
        this.options.onSequenceGap?.(this.nextOutputSeq, message.chunk.seq);
      }

      this.nextOutputSeq = message.chunk.seq + 1;
    }

    if (message.type === "exited") {
      if (this.state.kind === "open") {
        this.state.ended = true;
      }
    }

    if (
      message.type === "error" &&
      [
        "terminal_exited",
        "terminal_not_found",
        "terminal_not_running",
      ].includes(message.code)
    ) {
      if (this.state.kind === "open") {
        this.state.ended = true;
      }
    }

    this.options.onMessage(message);
  }

  private handleClose(socket: TerminalBrowserSocket): void {
    if (
      (this.state.kind !== "connecting" && this.state.kind !== "open") ||
      this.state.socket !== socket
    ) {
      return;
    }

    const wasEnded = this.state.kind === "open" && this.state.ended;
    const nextAttempt = this.state.attempt;

    this.detachStateResources();

    if (wasEnded || !this.options.shouldReconnect()) {
      this.state = { kind: "closed" };
      this.emitState("closed");

      return;
    }

    this.state = { kind: "idle" };
    this.scheduleReconnect(nextAttempt);
  }

  private scheduleReconnect(attempt: number): void {
    if (
      this.state.kind === "disposed" ||
      this.state.kind === "closed" ||
      this.state.kind === "backoff" ||
      !this.options.shouldReconnect()
    ) {
      return;
    }

    this.emitState("reconnecting");

    const delayIndex = Math.min(attempt, this.reconnectDelaysMs.length - 1);
    const delay = this.reconnectDelaysMs[delayIndex] ?? 0;

    const timer = setTimeout(() => {
      if (this.state.kind !== "backoff" || this.state.timer !== timer) {
        return;
      }

      this.state = { kind: "idle" };
      this.connect("reconnecting", attempt + 1);
    }, delay);

    this.state = { kind: "backoff", timer, attempt: attempt + 1 };
  }

  private enqueueInput(pending: PendingTerminalInput): boolean {
    if (this.pendingInputBytes + pending.bytes > this.inputQueueMaxBytes) {
      this.options.onInputOverflow?.(this.inputQueueMaxBytes);

      return false;
    }

    this.pendingInputs.push(pending);
    this.pendingInputBytes += pending.bytes;
    this.scheduleDrain();

    return true;
  }

  private flushInputs(): void {
    if (this.state.kind === "open" && this.state.drainTimeout !== null) {
      clearTimeout(this.state.drainTimeout);
      this.state.drainTimeout = null;
    }

    const socket = this.activeSocket();

    if (socket === null || socket.readyState !== SOCKET_OPEN) {
      return;
    }

    while (
      this.pendingInputs.length > 0 &&
      socketBufferedAmount(socket) <= this.socketHighWaterBytes
    ) {
      const pending = this.pendingInputs[0];

      if (!pending || !this.trySend(socket, pending.payload)) {
        break;
      }

      this.pendingInputs.shift();
      this.pendingInputBytes -= pending.bytes;
    }

    if (this.pendingInputs.length > 0) {
      this.scheduleDrain();
    }
  }

  private trySend(socket: TerminalBrowserSocket, payload: string): boolean {
    if (socket.readyState !== SOCKET_OPEN) {
      return false;
    }

    try {
      socket.send(payload);

      return true;
    } catch {
      try {
        socket.close(1011, "send-failed");
      } catch {
        this.handleClose(socket);
      }

      return false;
    }
  }

  private scheduleDrain(): void {
    if (
      this.state.kind !== "open" ||
      this.state.drainTimeout !== null ||
      this.state.socket.readyState !== SOCKET_OPEN
    ) {
      return;
    }

    const openState = this.state;

    const timer = setTimeout(() => {
      if (this.state !== openState || openState.drainTimeout !== timer) {
        return;
      }

      openState.drainTimeout = null;
      this.flushInputs();
    }, this.drainPollMs);

    openState.drainTimeout = timer;
  }
}
