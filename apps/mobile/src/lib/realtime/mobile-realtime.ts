import { RealtimeTargetRetention } from "@omnyo/domain/realtime-target-retention";
import {
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
  type ChangedMessage,
  type ClientMessage,
  type PluginSignal,
  type RealtimeSubscriptionTarget,
  type ThreadOpenSignal,
} from "@omnyo/server-contract/mobile-realtime";
import {
  SOCKET_OPEN,
  defaultRealtimeSocketFactory,
  type RealtimeSocketFactory,
  type RealtimeSocketLike,
} from "./socket";

export type MobileRealtimeConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting";

export interface MobileRealtimeConnectFailedEvent {
  message: string | null;
  authRejected: boolean;
}

const AUTH_REJECTION_PATTERN = /\b40[13]\b|unauthorized|forbidden/iu;

function isAuthRejectionMessage(message: string | null): boolean {
  return message !== null && AUTH_REJECTION_PATTERN.test(message);
}

export type MobileRealtimeConnectedEvent =
  | { reconnected: false }
  | {
      reconnected: true;
      disconnectedAt: number;
    };

export interface MobileRealtime {
  connect(): void;
  disconnect(): void;
  suspend(): void;
  resume(): void;
  probeOrReconnect(): void;
  subscribe(target: RealtimeSubscriptionTarget): void;
  unsubscribe(target: RealtimeSubscriptionTarget): void;
  onChanged(callback: (message: ChangedMessage) => void): () => void;
  onPluginSignal(callback: (signal: PluginSignal) => void): () => void;
  onThreadOpen(callback: (signal: ThreadOpenSignal) => void): () => void;
  onConnected(
    callback: (event: MobileRealtimeConnectedEvent) => void,
  ): () => void;
  onConnectFailed(
    callback: (event: MobileRealtimeConnectFailedEvent) => void,
  ): () => void;
  onConnectionStateChange(callback: () => void): () => void;
  getConnectionState(): MobileRealtimeConnectionState;
  isSuspended(): boolean;
  dispose(): void;
}

export interface CreateMobileRealtimeOptions {
  url: string;
  socketFactory?: RealtimeSocketFactory;
  connectionTimeoutMs?: number;
  onInvalidMessage?: (error: unknown) => void;
}

const REALTIME_CONNECTION_TIMEOUT_MS = 10_000;

export const REALTIME_PING_INTERVAL_MS = 25_000;

export const REALTIME_PONG_TIMEOUT_MS = 5_000;

const RECONNECT_BACKOFF = {
  minDelayMs: 1000,
  maxDelayMs: 30_000,
  growFactor: 1.5,
} as const;

export function reconnectDelayMs(
  attempt: number,
  options: {
    minDelayMs: number;
    maxDelayMs: number;
    growFactor: number;
  },
): number {
  return Math.min(
    options.maxDelayMs,
    Math.round(options.minDelayMs * options.growFactor ** attempt),
  );
}

export function createMobileRealtime(
  options: CreateMobileRealtimeOptions,
): MobileRealtime {
  const socketFactory = options.socketFactory ?? defaultRealtimeSocketFactory;

  const connectionTimeoutMs =
    options.connectionTimeoutMs ?? REALTIME_CONNECTION_TIMEOUT_MS;

  const onInvalidMessage =
    options.onInvalidMessage ??
    ((error: unknown) => {
      console.warn("Ignored invalid realtime message", error);
    });

  const subscriptions = new RealtimeTargetRetention();
  const changedCallbacks = new Set<(message: ChangedMessage) => void>();
  const pluginSignalCallbacks = new Set<(signal: PluginSignal) => void>();
  const threadOpenCallbacks = new Set<(signal: ThreadOpenSignal) => void>();

  const connectedCallbacks = new Set<
    (event: MobileRealtimeConnectedEvent) => void
  >();

  const connectFailedCallbacks = new Set<
    (event: MobileRealtimeConnectFailedEvent) => void
  >();

  const connectionStateCallbacks = new Set<() => void>();

  type RealtimeLifecycle =
    | { kind: "disposed" }
    | {
        kind: "active";
        desired: "disconnected" | "connected";
        suspended: boolean;
      };

  type HeartbeatState =
    | { kind: "stopped" }
    | { kind: "idle"; pingTimer: ReturnType<typeof setInterval> }
    | {
        kind: "awaiting-pong";
        pingTimer: ReturnType<typeof setInterval>;
        pongTimer: ReturnType<typeof setTimeout>;
      };

  type RawSocketPhase =
    | {
        kind: "opening";
        timer: ReturnType<typeof setTimeout>;
        errorMessage: string | null;
      }
    | { kind: "open" }
    | { kind: "closed" };

  interface ActiveConnection {
    raw: RealtimeSocketLike;
    close: () => void;
  }

  let activeConnection: ActiveConnection | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  let lifecycle: RealtimeLifecycle = {
    kind: "active",
    desired: "disconnected",
    suspended: false,
  };

  let hasConnected = false;
  let heartbeat: HeartbeatState = { kind: "stopped" };
  let lastServerActivityAt = 0;
  let disconnectedAt: number | null = null;
  let connectionState: MobileRealtimeConnectionState = "connecting";

  function isDisposed(): boolean {
    return lifecycle.kind === "disposed";
  }

  function isSuspended(): boolean {
    return lifecycle.kind === "active" && lifecycle.suspended;
  }

  function isRunnable(): boolean {
    return (
      lifecycle.kind === "active" &&
      lifecycle.desired === "connected" &&
      !lifecycle.suspended
    );
  }

  function setConnectionState(next: MobileRealtimeConnectionState): void {
    if (connectionState === next) return;
    connectionState = next;

    for (const callback of connectionStateCallbacks) callback();
  }

  function sendRaw(message: ClientMessage): void {
    const raw = activeConnection?.raw;

    if (raw && raw.readyState === SOCKET_OPEN) {
      raw.send(JSON.stringify(message));
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer === null) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function clearPongTimer(): void {
    if (heartbeat.kind !== "awaiting-pong") return;
    clearTimeout(heartbeat.pongTimer);
    heartbeat = { kind: "idle", pingTimer: heartbeat.pingTimer };
  }

  function stopPingLoop(): void {
    if (heartbeat.kind === "stopped") return;
    clearInterval(heartbeat.pingTimer);

    if (heartbeat.kind === "awaiting-pong") {
      clearTimeout(heartbeat.pongTimer);
    }

    heartbeat = { kind: "stopped" };
  }

  function sendPing(): void {
    const raw = activeConnection?.raw;

    if (!raw || raw.readyState !== SOCKET_OPEN) return;

    if (Date.now() - lastServerActivityAt < REALTIME_PONG_TIMEOUT_MS) return;
    sendRaw({ type: "ping" });

    if (heartbeat.kind !== "idle") return;
    const pingTimer = heartbeat.pingTimer;

    const pongTimer = setTimeout(() => {
      if (heartbeat.kind !== "awaiting-pong") return;
      heartbeat = { kind: "idle", pingTimer };
      reconnectNow();
    }, REALTIME_PONG_TIMEOUT_MS);

    heartbeat = { kind: "awaiting-pong", pingTimer, pongTimer };
  }

  function startPingLoop(): void {
    if (heartbeat.kind !== "stopped") return;

    const raw = activeConnection?.raw;

    if (!raw || raw.readyState !== SOCKET_OPEN) return;
    const pingTimer = setInterval(sendPing, REALTIME_PING_INTERVAL_MS);
    heartbeat = { kind: "idle", pingTimer };
  }

  function noteServerActivity(): void {
    lastServerActivityAt = Date.now();
    clearPongTimer();
  }

  function markSocketLost(at: number): void {
    stopPingLoop();

    if (hasConnected && disconnectedAt === null) {
      disconnectedAt = at;
    }

    setConnectionState(hasConnected ? "reconnecting" : "connecting");
  }

  function emitConnectFailed(message: string | null): void {
    const event: MobileRealtimeConnectFailedEvent = {
      message,
      authRejected: isAuthRejectionMessage(message),
    };

    for (const callback of connectFailedCallbacks) callback(event);
  }

  function emitChanged(message: ChangedMessage): void {
    if (isDisposed()) return;

    for (const callback of changedCallbacks) callback(message);
  }

  function teardownRawSocket(raw: RealtimeSocketLike): void {
    raw.onopen = null;
    raw.onmessage = null;
    raw.onclose = null;
    raw.onerror = null;

    try {
      raw.close(1000, "client closing");
    } catch {}
  }

  function closeActiveConnection(): void {
    const current = activeConnection;

    if (current === null) return;
    activeConnection = null;
    current.close();
  }

  function scheduleReconnect(): void {
    if (!isRunnable() || reconnectTimer !== null || activeConnection !== null) {
      return;
    }

    const delayMs = reconnectDelayMs(reconnectAttempt, RECONNECT_BACKOFF);
    reconnectAttempt += 1;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delayMs);
  }

  function openSocket(): void {
    if (!isRunnable() || activeConnection !== null) return;
    clearReconnectTimer();

    const raw = socketFactory(options.url);

    let rawPhase: RawSocketPhase = {
      kind: "opening",
      timer: setTimeout(() => {
        if (rawPhase.kind !== "opening" || activeConnection?.raw !== raw) {
          return;
        }

        rawPhase = { kind: "closed" };
        activeConnection = null;
        teardownRawSocket(raw);
        setConnectionState(hasConnected ? "reconnecting" : "connecting");
        emitConnectFailed("handshake timeout");
        scheduleReconnect();
      }, connectionTimeoutMs),
      errorMessage: null,
    };

    activeConnection = {
      raw,
      close() {
        if (rawPhase.kind === "closed") return;

        if (rawPhase.kind === "opening") {
          clearTimeout(rawPhase.timer);
        }

        rawPhase = { kind: "closed" };

        if (activeConnection?.raw === raw) {
          activeConnection = null;
        }

        teardownRawSocket(raw);
      },
    };

    raw.onopen = () => {
      if (rawPhase.kind !== "opening" || activeConnection?.raw !== raw) return;
      clearTimeout(rawPhase.timer);
      rawPhase = { kind: "open" };
      reconnectAttempt = 0;
      const previousDisconnectedAt = disconnectedAt;
      disconnectedAt = null;
      lastServerActivityAt = Date.now();
      const reconnected = hasConnected;
      hasConnected = true;
      setConnectionState("connected");
      startPingLoop();

      for (const target of subscriptions.values()) {
        sendRaw({ type: "subscribe", target });
      }

      const event: MobileRealtimeConnectedEvent = reconnected
        ? {
            reconnected,
            disconnectedAt: previousDisconnectedAt ?? Date.now(),
          }
        : { reconnected };

      for (const callback of connectedCallbacks) callback(event);
    };

    raw.onmessage = (event) => {
      if (rawPhase.kind === "closed" || activeConnection?.raw !== raw) return;

      if (typeof event.data !== "string") return;
      noteServerActivity();

      let parsed: unknown;

      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }

      if (pongMessageLenientSchema.safeParse(parsed).success) return;

      const threadOpen = threadOpenSignalLenientSchema.safeParse(parsed);

      if (threadOpen.success) {
        for (const callback of threadOpenCallbacks) callback(threadOpen.data);

        return;
      }

      if (threadPaneActionSignalLenientSchema.safeParse(parsed).success) return;

      const pluginSignal = pluginSignalLenientSchema.safeParse(parsed);

      if (pluginSignal.success) {
        for (const callback of pluginSignalCallbacks) {
          callback(pluginSignal.data);
        }

        return;
      }

      const changed = changedMessageLenientSchema.safeParse(parsed);

      if (!changed.success) {
        onInvalidMessage(changed.error);

        return;
      }

      emitChanged(changed.data);
    };

    raw.onclose = (event) => {
      if (rawPhase.kind === "closed" || activeConnection?.raw !== raw) return;
      const previousPhase = rawPhase;

      if (previousPhase.kind === "opening") {
        clearTimeout(previousPhase.timer);
      }

      rawPhase = { kind: "closed" };
      activeConnection = null;

      if (isDisposed()) return;

      if (previousPhase.kind === "opening") {
        const message =
          previousPhase.errorMessage ??
          (event.reason.length > 0 ? event.reason : null);

        markSocketLost(Date.now());
        emitConnectFailed(message);
        scheduleReconnect();

        return;
      }

      if (heartbeat.kind === "awaiting-pong") {
        markSocketLost(lastServerActivityAt);
        reconnectAttempt = 0;
        openSocket();

        return;
      }

      markSocketLost(Date.now());
      scheduleReconnect();
    };

    raw.onerror = (event) => {
      if (rawPhase.kind !== "opening" || activeConnection?.raw !== raw) return;

      if (event.message !== null) {
        rawPhase = { ...rawPhase, errorMessage: event.message };
      }
    };
  }

  function reconnectNow(): void {
    if (!isRunnable()) return;
    clearReconnectTimer();
    reconnectAttempt = 0;

    if (activeConnection !== null) {
      const watermark =
        activeConnection.raw.readyState === SOCKET_OPEN
          ? lastServerActivityAt
          : Date.now();

      closeActiveConnection();
      markSocketLost(watermark);
    }

    openSocket();
  }

  function probeOrReconnect(): void {
    if (!isRunnable()) return;

    if (activeConnection === null) {
      if (reconnectTimer !== null) reconnectNow();

      return;
    }

    if (activeConnection.raw.readyState === SOCKET_OPEN) sendPing();
  }

  function listen<T>(set: Set<T>, callback: T): () => void {
    set.add(callback);

    return () => {
      set.delete(callback);
    };
  }

  return {
    connect() {
      if (lifecycle.kind !== "active") return;
      lifecycle = { ...lifecycle, desired: "connected" };

      if (lifecycle.suspended) return;
      openSocket();
    },
    disconnect() {
      if (lifecycle.kind === "active") {
        lifecycle = { ...lifecycle, desired: "disconnected" };
      }

      clearReconnectTimer();
      reconnectAttempt = 0;
      stopPingLoop();
      const hadSocket = activeConnection !== null;
      closeActiveConnection();

      if (hadSocket && hasConnected && disconnectedAt === null) {
        disconnectedAt = Date.now();
      }

      setConnectionState("connecting");
    },
    suspend() {
      if (lifecycle.kind !== "active" || lifecycle.suspended) return;
      const wasConnected = lifecycle.desired === "connected";
      lifecycle = { ...lifecycle, suspended: true };
      clearReconnectTimer();
      reconnectAttempt = 0;
      closeActiveConnection();

      if (wasConnected) {
        markSocketLost(Date.now());
      } else {
        stopPingLoop();
      }
    },
    resume() {
      if (lifecycle.kind !== "active") return;

      if (!lifecycle.suspended) {
        probeOrReconnect();

        return;
      }

      lifecycle = { ...lifecycle, suspended: false };

      if (lifecycle.desired !== "connected") return;
      reconnectAttempt = 0;
      openSocket();
    },
    probeOrReconnect,
    subscribe(target) {
      if (!subscriptions.retain(target)) return;
      sendRaw({ type: "subscribe", target });
    },
    unsubscribe(target) {
      if (!subscriptions.release(target)) return;
      sendRaw({ type: "unsubscribe", target });
    },
    onChanged: (callback) => listen(changedCallbacks, callback),
    onPluginSignal: (callback) => listen(pluginSignalCallbacks, callback),
    onThreadOpen: (callback) => listen(threadOpenCallbacks, callback),
    onConnected: (callback) => listen(connectedCallbacks, callback),
    onConnectFailed: (callback) => listen(connectFailedCallbacks, callback),
    onConnectionStateChange: (callback) =>
      listen(connectionStateCallbacks, callback),
    getConnectionState: () => connectionState,
    isSuspended,
    dispose() {
      if (lifecycle.kind === "disposed") return;
      lifecycle = { kind: "disposed" };
      clearReconnectTimer();
      reconnectAttempt = 0;
      stopPingLoop();
      closeActiveConnection();
      changedCallbacks.clear();
      pluginSignalCallbacks.clear();
      threadOpenCallbacks.clear();
      connectFailedCallbacks.clear();
      connectedCallbacks.clear();
      connectionStateCallbacks.clear();
      subscriptions.clear();
    },
  };
}
