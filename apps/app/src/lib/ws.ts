import ReconnectingWebSocket from "partysocket/ws";
import { RealtimeTargetRetention } from "@omnyo/domain";
import {
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
} from "@omnyo/server-contract";
import type {
  ClientMessage,
  ChangedMessage,
  PluginSignal,
  RealtimeSubscriptionTarget,
  ThreadOpenFile,
  ThreadOpenSignal,
  ThreadPaneActionSignal,
} from "@omnyo/server-contract";
import { buildBrowserWebSocketUrl } from "./dev-websocket-url";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "./document-visibility";

type ChangeCallback = (message: ChangedMessage) => void;

type ThreadOpenCallback = (signal: ThreadOpenSignal) => void;

type ThreadPaneActionCallback = (signal: ThreadPaneActionSignal) => void;

type PluginSignalCallback = (signal: PluginSignal) => void;

export type WebSocketConnectedEvent =
  | { reconnected: false }
  | {
      reconnected: true;
      disconnectedAt: number;
    };

type ConnectedCallback = (event: WebSocketConnectedEvent) => void;

type ConnectionStateCallback = () => void;

type ResumedCallback = () => void;

export type WebSocketConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting";

export interface WebSocketConnectionStatus {
  state: WebSocketConnectionState;
  host: string | null;
  since: number | null;
  failedAttempts: number;
}

export const REALTIME_PING_INTERVAL_MS = 25_000;

export const REALTIME_PONG_TIMEOUT_MS = 5_000;

export const REALTIME_RESUME_PONG_TIMEOUT_MS = 1_500;

export const REALTIME_RESUME_RETRY_PONG_TIMEOUT_MS = 2_500;

export const REALTIME_RESUME_HIDDEN_THRESHOLD_MS = 5_000;

export const REALTIME_MIN_RECONNECTION_DELAY_MS = 250;

export const REALTIME_RECONNECTION_DELAY_JITTER_MS = 250;

export interface WebSocketManagerBrowserEvents {
  subscribeToVisibility: (listener: () => void) => () => void;
  isDocumentVisible: () => boolean;
  subscribeToOnline: (listener: () => void) => () => void;
}

function createDefaultBrowserEvents(): WebSocketManagerBrowserEvents {
  return {
    subscribeToVisibility: subscribeToDocumentVisibility,
    isDocumentVisible,
    subscribeToOnline: (listener) => {
      if (typeof window === "undefined") {
        return () => {};
      }

      window.addEventListener("online", listener);

      return () => {
        window.removeEventListener("online", listener);
      };
    },
  };
}

type RealtimeConnectionLifecycle =
  | { kind: "idle" }
  | {
      kind: "connecting";
      socket: ReconnectingWebSocket;
      host: string;
      since: number;
      failedAttempts: number;
    }
  | {
      kind: "reconnecting";
      socket: ReconnectingWebSocket;
      host: string;
      since: number;
      disconnectedAt: number;
      failedAttempts: number;
    }
  | {
      kind: "open";
      socket: ReconnectingWebSocket;
      host: string;
      pingTimer: ReturnType<typeof setInterval> | null;
      pongTimer: ReturnType<typeof setTimeout> | null;
      pongDeadline: number;
      resumeProbeInFlight: boolean;
      resumeProbeFailures: number;
    };

function parseRealtimeMessage(parsed: unknown) {
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
    return null;
  }

  switch (parsed.type) {
    case "pong":
      return pongMessageLenientSchema.safeParse(parsed);
    case "thread-open":
      return threadOpenSignalLenientSchema.safeParse(parsed);
    case "thread-pane-action":
      return threadPaneActionSignalLenientSchema.safeParse(parsed);
    case "plugin-signal":
      return pluginSignalLenientSchema.safeParse(parsed);
    case "changed":
      return changedMessageLenientSchema.safeParse(parsed);
    default:
      return null;
  }
}

export class WebSocketManager {
  private lifecycle: RealtimeConnectionLifecycle = { kind: "idle" };
  private subscriptions = new RealtimeTargetRetention();
  private callbacks = new Set<ChangeCallback>();
  private threadOpenCallbacks = new Set<ThreadOpenCallback>();
  private threadPaneActionCallbacks = new Set<ThreadPaneActionCallback>();
  private pluginSignalCallbacks = new Set<PluginSignalCallback>();
  private pendingOpenFileByThreadId = new Map<string, ThreadOpenFile>();
  private connectedCallbacks = new Set<ConnectedCallback>();
  private connectionStateCallbacks = new Set<ConnectionStateCallback>();
  private resumedCallbacks = new Set<ResumedCallback>();
  private hasConnected = false;
  private connectionStatus: WebSocketConnectionStatus = {
    state: "connecting",
    host: null,
    since: null,
    failedAttempts: 0,
  };
  private initialConnectStartedAt: number | null = null;
  private disconnectedAt: number | null = null;
  private readonly browserEvents: WebSocketManagerBrowserEvents;
  private unsubscribeBrowserEvents: (() => void) | null = null;
  private lastServerActivityAt = 0;
  private hiddenAt: number | null = null;
  private serverRealtimeSeq: number | null = null;
  private initialRealtimeSeqWaiters = new Set<(seq: number | null) => void>();
  private readonly minReconnectionDelay =
    REALTIME_MIN_RECONNECTION_DELAY_MS +
    Math.random() * REALTIME_RECONNECTION_DELAY_JITTER_MS;

  constructor(browserEvents?: WebSocketManagerBrowserEvents) {
    this.browserEvents = browserEvents ?? createDefaultBrowserEvents();
  }

  private currentSocket(): ReconnectingWebSocket | null {
    return this.lifecycle.kind === "idle" ? null : this.lifecycle.socket;
  }

  connect(): void {
    if (this.lifecycle.kind !== "idle") return;

    const url = buildBrowserWebSocketUrl("/ws");
    const host = new URL(url).host;
    const now = Date.now();

    if (!this.hasConnected) {
      this.initialConnectStartedAt ??= now;
    }

    const socket = new ReconnectingWebSocket(url, undefined, {
      minReconnectionDelay: this.minReconnectionDelay,
      maxReconnectionDelay: 30000,
      reconnectionDelayGrowFactor: 2,
      connectionTimeout: 10000,
      maxRetries: Infinity,
    });

    this.lifecycle = this.hasConnected
      ? {
          kind: "reconnecting",
          socket,
          host,
          since: now,
          disconnectedAt: this.disconnectedAt ?? now,
          failedAttempts: 0,
        }
      : {
          kind: "connecting",
          socket,
          host,
          since: this.initialConnectStartedAt ?? now,
          failedAttempts: 0,
        };

    socket.onopen = () => {
      if (this.lifecycle.kind === "idle" || this.lifecycle.socket !== socket) {
        return;
      }

      const disconnectedAt =
        this.lifecycle.kind === "reconnecting"
          ? this.lifecycle.disconnectedAt
          : this.disconnectedAt;

      this.disconnectedAt = null;
      this.initialConnectStartedAt = null;
      this.lastServerActivityAt = Date.now();
      const reconnected = this.hasConnected;
      this.hasConnected = true;

      if (reconnected) {
        this.serverRealtimeSeq = null;
        this.resolveInitialRealtimeSeqWaiters(null);
      }

      this.lifecycle = {
        kind: "open",
        socket,
        host: this.lifecycle.host,
        pingTimer: null,
        pongTimer: null,
        pongDeadline: 0,
        resumeProbeInFlight: false,
        resumeProbeFailures: 0,
      };
      this.publishConnectionStatus();
      this.startPingLoop();

      for (const target of this.subscriptions.values()) {
        this.sendMessage({ type: "subscribe", target });
      }

      const event: WebSocketConnectedEvent = reconnected
        ? { reconnected, disconnectedAt: disconnectedAt ?? Date.now() }
        : { reconnected };

      for (const callback of this.connectedCallbacks) {
        callback(event);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (
        this.lifecycle.kind === "idle" ||
        this.lifecycle.socket !== socket ||
        typeof event.data !== "string"
      ) {
        return;
      }

      this.noteServerActivity();
      this.handleIncomingMessage(event.data);
    };

    socket.onclose = () => {
      if (this.lifecycle.kind === "idle" || this.lifecycle.socket !== socket) {
        return;
      }

      this.resolveInitialRealtimeSeqWaiters(null);

      if (this.lifecycle.kind === "open" && this.lifecycle.pongTimer !== null) {
        this.replaceSocket(this.lastServerActivityAt);

        return;
      }

      if (
        this.lifecycle.kind === "connecting" ||
        this.lifecycle.kind === "reconnecting"
      ) {
        this.lifecycle.failedAttempts += 1;
      }

      this.markSocketLost(Date.now());
    };

    this.installBrowserEvents();
    this.publishConnectionStatus();
  }

  reconnectNow(): void {
    const socket = this.currentSocket();

    if (!socket) {
      return;
    }

    this.replaceSocket(
      socket.readyState === WebSocket.OPEN
        ? this.lastServerActivityAt
        : Date.now(),
    );
  }

  private replaceSocket(disconnectedAt: number): void {
    if (this.lifecycle.kind === "idle") {
      return;
    }

    this.resolveInitialRealtimeSeqWaiters(null);
    const socket = this.lifecycle.socket;
    this.markSocketLost(disconnectedAt);
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
    this.lifecycle = { kind: "idle" };
    this.connect();
  }

  private installBrowserEvents(): void {
    if (this.unsubscribeBrowserEvents) {
      return;
    }

    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
    }

    const unsubscribeVisibility = this.browserEvents.subscribeToVisibility(
      () => {
        this.handleVisibilityChange();
      },
    );

    const unsubscribeOnline = this.browserEvents.subscribeToOnline(() => {
      this.handleOnline();
    });

    this.unsubscribeBrowserEvents = () => {
      unsubscribeVisibility();
      unsubscribeOnline();
    };
  }

  private handleVisibilityChange(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
      this.stopPingLoop();

      return;
    }

    const hiddenAt = this.hiddenAt;
    this.hiddenAt = null;

    if (
      hiddenAt !== null &&
      Date.now() - hiddenAt >= REALTIME_RESUME_HIDDEN_THRESHOLD_MS
    ) {
      this.notifyResumed();
    }

    this.probeOrReconnect();
    this.startPingLoop();
  }

  private handleOnline(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      return;
    }

    this.notifyResumed();
    this.probeOrReconnect();
  }

  private notifyResumed(): void {
    if (this.lifecycle.kind === "idle") {
      return;
    }

    for (const callback of this.resumedCallbacks) {
      callback();
    }
  }

  private probeOrReconnect(): void {
    const socket = this.currentSocket();

    if (!socket || !this.browserEvents.isDocumentVisible()) {
      return;
    }

    switch (socket.readyState) {
      case WebSocket.OPEN:
        if (
          this.lifecycle.kind === "open" &&
          this.lifecycle.resumeProbeInFlight
        ) {
          return;
        }

        this.sendPing({
          ignoreRecentActivity: true,
          timeoutMs: REALTIME_RESUME_PONG_TIMEOUT_MS,
          mode: "resume",
        });

        return;
      case WebSocket.CONNECTING:
        return;
      default:
        this.reconnectNow();
    }
  }

  private startPingLoop(): void {
    if (
      this.lifecycle.kind !== "open" ||
      this.lifecycle.pingTimer !== null ||
      !this.browserEvents.isDocumentVisible()
    ) {
      return;
    }

    if (this.lifecycle.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const openState = this.lifecycle;

    openState.pingTimer = setInterval(() => {
      this.sendPing({
        ignoreRecentActivity: false,
        timeoutMs: REALTIME_PONG_TIMEOUT_MS,
        mode: "periodic",
      });
    }, REALTIME_PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.lifecycle.kind !== "open") {
      return;
    }

    if (this.lifecycle.pingTimer !== null) {
      clearInterval(this.lifecycle.pingTimer);
      this.lifecycle.pingTimer = null;
    }

    this.clearPongTimer();
  }

  private sendPing({
    ignoreRecentActivity,
    timeoutMs,
    mode,
  }: {
    ignoreRecentActivity: boolean;
    timeoutMs: number;
    mode: "periodic" | "resume";
  }): void {
    if (
      this.lifecycle.kind !== "open" ||
      this.lifecycle.socket.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const openState = this.lifecycle;

    if (mode === "periodic" && openState.resumeProbeInFlight) {
      return;
    }

    const now = Date.now();

    if (
      !ignoreRecentActivity &&
      now - this.lastServerActivityAt < REALTIME_PONG_TIMEOUT_MS
    ) {
      return;
    }

    if (mode === "resume") {
      openState.resumeProbeInFlight = true;
    }

    this.sendMessage({ type: "ping" });
    const deadline = now + timeoutMs;

    if (openState.pongTimer !== null) {
      if (openState.pongDeadline <= deadline) {
        return;
      }

      clearTimeout(openState.pongTimer);
    }

    const armPongTimer = (waitMs: number) => {
      openState.pongDeadline = Date.now() + waitMs;
      openState.pongTimer = setTimeout(() => {
        if (this.lifecycle !== openState) {
          return;
        }

        if (mode === "resume" && openState.resumeProbeFailures === 0) {
          openState.resumeProbeFailures = 1;
          this.sendMessage({ type: "ping" });
          armPongTimer(REALTIME_RESUME_RETRY_PONG_TIMEOUT_MS);

          return;
        }

        openState.resumeProbeInFlight = false;
        openState.resumeProbeFailures = 0;
        openState.pongTimer = null;
        this.reconnectNow();
      }, waitMs);
    };

    armPongTimer(timeoutMs);
  }

  private clearPongTimer(): void {
    if (this.lifecycle.kind === "open") {
      this.lifecycle.resumeProbeInFlight = false;
      this.lifecycle.resumeProbeFailures = 0;

      if (this.lifecycle.pongTimer !== null) {
        clearTimeout(this.lifecycle.pongTimer);
        this.lifecycle.pongTimer = null;
      }
    }
  }

  private noteServerActivity(): void {
    this.lastServerActivityAt = Date.now();
  }

  private markSocketLost(at: number): void {
    this.stopPingLoop();

    if (this.lifecycle.kind === "open") {
      const now = Date.now();
      this.disconnectedAt ??= at;

      this.lifecycle = {
        kind: "reconnecting",
        socket: this.lifecycle.socket,
        host: this.lifecycle.host,
        disconnectedAt: this.disconnectedAt,
        since: now,
        failedAttempts: 0,
      };
    }

    this.publishConnectionStatus();
  }

  handleIncomingMessage(data: string): void {
    let parsed: unknown;

    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    const result = parseRealtimeMessage(parsed);

    if (result === null) {
      console.error("Ignored invalid realtime message", parsed);

      return;
    }

    if (!result.success) {
      console.error("Ignored invalid realtime message", result.error);

      return;
    }

    const message = result.data;

    switch (message.type) {
      case "pong": {
        this.clearPongTimer();

        if (typeof parsed === "object" && parsed !== null) {
          const seq: unknown = Reflect.get(parsed, "realtimeSeq");

          if (typeof seq === "number" && Number.isFinite(seq)) {
            this.serverRealtimeSeq = seq;
            this.resolveInitialRealtimeSeqWaiters(seq);
          }
        }

        return;
      }

      case "thread-open":
        if (message.file !== null) {
          this.pendingOpenFileByThreadId.set(message.threadId, message.file);
        }

        for (const cb of this.threadOpenCallbacks) {
          cb(message);
        }

        return;
      case "thread-pane-action":
        for (const cb of this.threadPaneActionCallbacks) {
          cb(message);
        }

        return;
      case "plugin-signal":
        for (const cb of this.pluginSignalCallbacks) {
          cb(message);
        }

        return;
      case "changed":
        if (this.initialRealtimeSeqWaiters.size > 0) {
          this.resolveInitialRealtimeSeqWaiters(null);
        }

        for (const cb of this.callbacks) {
          cb(message);
        }
    }
  }

  private resolveInitialRealtimeSeqWaiters(seq: number | null): void {
    if (this.initialRealtimeSeqWaiters.size === 0) return;

    const waiters = [...this.initialRealtimeSeqWaiters];
    this.initialRealtimeSeqWaiters.clear();

    for (const resolve of waiters) resolve(seq);
  }

  waitForInitialRealtimeSeq(timeoutMs = 250): Promise<number | null> {
    if (this.serverRealtimeSeq !== null) {
      return Promise.resolve(this.serverRealtimeSeq);
    }

    const socket = this.currentSocket();

    if (socket === null || socket.readyState === WebSocket.CLOSED) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (seq: number | null) => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }

        this.initialRealtimeSeqWaiters.delete(finish);
        resolve(seq);
      };

      this.initialRealtimeSeqWaiters.add(finish);
      timer = setTimeout(() => finish(this.serverRealtimeSeq), timeoutMs);
    });
  }

  disconnect(): void {
    this.stopPingLoop();
    this.serverRealtimeSeq = null;
    this.resolveInitialRealtimeSeqWaiters(null);

    if (this.hasConnected && this.disconnectedAt === null) {
      this.disconnectedAt = Date.now();
    }

    if (this.unsubscribeBrowserEvents) {
      this.unsubscribeBrowserEvents();
      this.unsubscribeBrowserEvents = null;
    }

    this.hiddenAt = null;
    const socket = this.currentSocket();
    this.lifecycle = { kind: "idle" };

    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
    }

    this.publishConnectionStatus();
  }

  subscribe(target: RealtimeSubscriptionTarget): void {
    if (!this.subscriptions.retain(target)) return;

    const socket = this.currentSocket();

    if (socket?.readyState === WebSocket.OPEN) {
      this.sendMessage({ type: "subscribe", target });
    }
  }

  unsubscribe(target: RealtimeSubscriptionTarget): void {
    if (!this.subscriptions.release(target)) return;

    const socket = this.currentSocket();

    if (socket?.readyState === WebSocket.OPEN) {
      this.sendMessage({ type: "unsubscribe", target });
    }
  }

  onChanged(callback: ChangeCallback): () => void {
    this.callbacks.add(callback);

    return () => {
      this.callbacks.delete(callback);
    };
  }

  onThreadOpen(callback: ThreadOpenCallback): () => void {
    this.threadOpenCallbacks.add(callback);

    return () => {
      this.threadOpenCallbacks.delete(callback);
    };
  }

  onThreadPaneAction(callback: ThreadPaneActionCallback): () => void {
    this.threadPaneActionCallbacks.add(callback);

    return () => {
      this.threadPaneActionCallbacks.delete(callback);
    };
  }

  onPluginSignal(callback: PluginSignalCallback): () => void {
    this.pluginSignalCallbacks.add(callback);

    return () => {
      this.pluginSignalCallbacks.delete(callback);
    };
  }

  consumePendingOpenFile(threadId: string): ThreadOpenFile | null {
    const pending = this.pendingOpenFileByThreadId.get(threadId);

    if (!pending) {
      return null;
    }

    this.pendingOpenFileByThreadId.delete(threadId);

    return pending;
  }

  onConnected(callback: ConnectedCallback): () => void {
    this.connectedCallbacks.add(callback);

    return () => {
      this.connectedCallbacks.delete(callback);
    };
  }

  onResumed(callback: ResumedCallback): () => void {
    this.resumedCallbacks.add(callback);

    return () => {
      this.resumedCallbacks.delete(callback);
    };
  }

  onConnectionStateChange(callback: ConnectionStateCallback): () => void {
    this.connectionStateCallbacks.add(callback);

    return () => {
      this.connectionStateCallbacks.delete(callback);
    };
  }

  getConnectionState(): WebSocketConnectionState {
    switch (this.lifecycle.kind) {
      case "idle":
      case "connecting":
        return "connecting";
      case "reconnecting":
        return "reconnecting";
      case "open":
        return "connected";
    }
  }

  getConnectionStatus(): WebSocketConnectionStatus {
    return this.connectionStatus;
  }

  private sendMessage(msg: ClientMessage): void {
    const socket = this.currentSocket();

    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
  }

  private publishConnectionStatus(): void {
    let state: WebSocketConnectionState;
    let host: string | null;
    let since: number | null;
    let failedAttempts: number;

    switch (this.lifecycle.kind) {
      case "idle":
        state = this.hasConnected ? "reconnecting" : "connecting";
        host = this.connectionStatus.host;
        since = this.initialConnectStartedAt;
        failedAttempts = 0;
        break;
      case "connecting":
        state = "connecting";
        host = this.lifecycle.host;
        since = this.lifecycle.since;
        failedAttempts = this.lifecycle.failedAttempts;
        break;
      case "reconnecting":
        state = "reconnecting";
        host = this.lifecycle.host;
        since = this.lifecycle.since;
        failedAttempts = this.lifecycle.failedAttempts;
        break;
      case "open":
        state = "connected";
        host = this.lifecycle.host;
        since = null;
        failedAttempts = 0;
        break;
    }

    const current = this.connectionStatus;

    if (
      current.state === state &&
      current.host === host &&
      current.since === since &&
      current.failedAttempts === failedAttempts
    ) {
      return;
    }

    this.connectionStatus = {
      state,
      host,
      since,
      failedAttempts,
    };

    for (const callback of this.connectionStateCallbacks) {
      callback();
    }
  }
}

function createOrReuse(): WebSocketManager {
  if (import.meta.hot?.data) {
    const existing = import.meta.hot.data.wsManager as
      | WebSocketManager
      | undefined;

    if (existing) return existing;
    const instance = new WebSocketManager();
    import.meta.hot.data.wsManager = instance;

    return instance;
  }

  return new WebSocketManager();
}

export const wsManager = createOrReuse();
