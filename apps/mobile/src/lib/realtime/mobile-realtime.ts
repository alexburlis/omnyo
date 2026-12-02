import { RealtimeTargetRetention } from "@omnyo/domain";
import {
  createBrowserOmnyoSdk,
  type CreateBrowserOmnyoSdkArgs,
  type OmnyoRealtimeUnsubscribe,
} from "@omnyo/sdk/browser";
import {
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
  type ChangedMessage,
  type ClientMessage,
  type RealtimeSubscriptionTarget,
  type ThreadOpenSignal,
} from "@omnyo/server-contract";
import {
  SOCKET_OPEN,
  defaultRealtimeSocketFactory,
  type RealtimeSocketFactory,
  type RealtimeSocketLike,
} from "./socket";

type MobileSdkRealtimeSocketFactory = NonNullable<
  CreateBrowserOmnyoSdkArgs["websocket"]
>;

type MobileSdkRealtimeSocket = ReturnType<MobileSdkRealtimeSocketFactory>;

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

  let activeRawSocket: RealtimeSocketLike | null = null;
  let sdkUnsubscribes: OmnyoRealtimeUnsubscribe[] = [];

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
    if (activeRawSocket && activeRawSocket.readyState === SOCKET_OPEN) {
      activeRawSocket.send(JSON.stringify(message));
    }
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
    if (!activeRawSocket || activeRawSocket.readyState !== SOCKET_OPEN) return;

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

    if (!activeRawSocket || activeRawSocket.readyState !== SOCKET_OPEN) return;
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
    if (activeRawSocket === raw) {
      activeRawSocket = null;
    }

    raw.onopen = null;
    raw.onmessage = null;
    raw.onclose = null;
    raw.onerror = null;

    try {
      raw.close(1000, "client closing");
    } catch {}
  }

  const websocketFactory: MobileSdkRealtimeSocketFactory = (url) => {
    const raw = socketFactory(url);
    activeRawSocket = raw;

    type RawSocketPhase =
      | {
          kind: "opening";
          timer: ReturnType<typeof setTimeout>;
          errorMessage: string | null;
        }
      | { kind: "open" }
      | { kind: "closed" };

    const clearConnectionTimer = (
      current: Extract<RawSocketPhase, { kind: "opening" }>,
    ) => {
      clearTimeout(current.timer);
    };

    const adapter: MobileSdkRealtimeSocket = {
      onclose: null,
      onerror: null,
      onmessage: null,
      onopen: null,
      get readyState() {
        return rawPhase.kind === "closed" ? 3 : raw.readyState;
      },
      send() {},
      close() {
        if (rawPhase.kind === "closed") return;

        if (rawPhase.kind === "opening") {
          clearConnectionTimer(rawPhase);
        }

        rawPhase = { kind: "closed" };
        teardownRawSocket(raw);
      },
    };

    let rawPhase: RawSocketPhase = {
      kind: "opening",
      timer: setTimeout(() => {
        if (rawPhase.kind !== "opening" || activeRawSocket !== raw) return;
        rawPhase = { kind: "closed" };
        teardownRawSocket(raw);
        setConnectionState(hasConnected ? "reconnecting" : "connecting");
        emitConnectFailed("handshake timeout");
        adapter.onclose?.();
      }, connectionTimeoutMs),
      errorMessage: null,
    };

    raw.onopen = () => {
      if (rawPhase.kind !== "opening" || activeRawSocket !== raw) return;
      clearConnectionTimer(rawPhase);
      rawPhase = { kind: "open" };
      const previousDisconnectedAt = disconnectedAt;
      disconnectedAt = null;
      lastServerActivityAt = Date.now();
      const reconnected = hasConnected;
      hasConnected = true;
      adapter.onopen?.();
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
      if (rawPhase.kind === "closed" || activeRawSocket !== raw) return;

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

      if (pluginSignalLenientSchema.safeParse(parsed).success) return;

      const changed = changedMessageLenientSchema.safeParse(parsed);

      if (!changed.success) {
        onInvalidMessage(changed.error);

        return;
      }

      adapter.onmessage?.({ data: event.data });
    };

    raw.onclose = (event) => {
      if (rawPhase.kind === "closed" || activeRawSocket !== raw) return;
      const previousPhase = rawPhase;

      if (previousPhase.kind === "opening") {
        clearConnectionTimer(previousPhase);
      }

      rawPhase = { kind: "closed" };
      activeRawSocket = null;

      if (isDisposed()) return;

      if (previousPhase.kind === "opening") {
        const message =
          previousPhase.errorMessage ??
          (event.reason.length > 0 ? event.reason : null);

        markSocketLost(Date.now());
        emitConnectFailed(message);
        adapter.onclose?.();

        return;
      }

      if (heartbeat.kind === "awaiting-pong") {
        markSocketLost(lastServerActivityAt);
        detachSdkListeners();
        attachSdkListeners();

        return;
      }

      markSocketLost(Date.now());
      adapter.onclose?.();
    };

    raw.onerror = (event) => {
      if (rawPhase.kind !== "opening" || activeRawSocket !== raw) return;

      if (event.message !== null) {
        rawPhase = { ...rawPhase, errorMessage: event.message };
      }
    };

    return adapter;
  };

  const sdk = createBrowserOmnyoSdk({
    baseUrl: "http://127.0.0.1",
    realtimeUrl: options.url,
    websocket: websocketFactory,
  });

  function attachSdkListeners(): void {
    if (sdkUnsubscribes.length > 0 || !isRunnable()) return;

    sdkUnsubscribes = [
      sdk.subscribe({ event: "thread:changed", callback: emitChanged }),
      sdk.subscribe({ event: "project:changed", callback: emitChanged }),
      sdk.subscribe({ event: "environment:changed", callback: emitChanged }),
      sdk.subscribe({ event: "host:changed", callback: emitChanged }),
      sdk.subscribe({ event: "system:changed", callback: emitChanged }),
    ];
  }

  function detachSdkListeners(): void {
    const active = sdkUnsubscribes;
    sdkUnsubscribes = [];

    for (const unsubscribe of active) {
      unsubscribe();
    }
  }

  function reconnectNow(): void {
    if (!isRunnable()) return;

    if (activeRawSocket !== null) {
      const watermark =
        activeRawSocket.readyState === SOCKET_OPEN
          ? lastServerActivityAt
          : Date.now();

      detachSdkListeners();
      markSocketLost(watermark);
    } else {
      detachSdkListeners();
    }

    attachSdkListeners();
  }

  function probeOrReconnect(): void {
    if (!isRunnable()) return;

    if (!activeRawSocket) {
      if (sdkUnsubscribes.length > 0) reconnectNow();

      return;
    }

    if (activeRawSocket.readyState === SOCKET_OPEN) sendPing();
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
      attachSdkListeners();
    },
    disconnect() {
      if (lifecycle.kind === "active") {
        lifecycle = { ...lifecycle, desired: "disconnected" };
      }

      stopPingLoop();
      const hadSocket = activeRawSocket !== null;
      detachSdkListeners();

      if (hadSocket && hasConnected && disconnectedAt === null) {
        disconnectedAt = Date.now();
      }

      setConnectionState("connecting");
    },
    suspend() {
      if (lifecycle.kind !== "active" || lifecycle.suspended) return;
      const wasConnected = lifecycle.desired === "connected";
      lifecycle = { ...lifecycle, suspended: true };
      detachSdkListeners();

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
      attachSdkListeners();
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
      stopPingLoop();
      detachSdkListeners();
      changedCallbacks.clear();
      threadOpenCallbacks.clear();
      connectFailedCallbacks.clear();
      connectedCallbacks.clear();
      connectionStateCallbacks.clear();
      subscriptions.clear();
    },
  };
}
