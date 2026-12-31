import type {
  ChangedMessage,
  ClientMessage,
  RealtimeSubscriptionTarget,
} from "@omnyo/domain";
import { RealtimeTargetRetention } from "@omnyo/domain";
import { serverMessageLenientSchema } from "@omnyo/server-contract";
import { resolveRealtimeUrl } from "./realtime-url.js";
import type {
  OmnyoRealtime,
  OmnyoRealtimeCallback,
  OmnyoRealtimeConnectionEvent,
  OmnyoRealtimeEventMap,
  OmnyoRealtimeEventName,
  OmnyoRealtimeSubscribeArgs,
  OmnyoRealtimeSubscribeArgsUnion,
  OmnyoRealtimeUnsubscribe,
  SystemRealtimeEvent,
} from "./realtime-types.js";
import type {
  OmnyoRealtimeSocket,
  OmnyoRealtimeSocketFactory,
  OmnyoRealtimeSocketMessageEvent,
  OmnyoSdkTransport,
} from "./transport.js";

const SOCKET_CONNECTING = 0;

const SOCKET_OPEN = 1;

const INITIAL_RECONNECT_DELAY_MS = 1000;

const MAX_RECONNECT_DELAY_MS = 30_000;

const RECONNECT_DELAY_MULTIPLIER = 1.5;

interface CreateOmnyoRealtimeClientArgs {
  transport: OmnyoSdkTransport;
}

interface OptionalTargetIdMatchesArgs {
  messageId: string | undefined;
  selectorId: string | undefined;
}

type IdScopedChangedEventName =
  | "thread:changed"
  | "project:changed"
  | "environment:changed"
  | "host:changed";

type UnscopedChangedEventName = "system:changed" | "system:config-changed";

interface IdScopedChangedListenerRecord<
  TEventName extends IdScopedChangedEventName,
> {
  active: boolean;
  callback: OmnyoRealtimeCallback<TEventName>;
  event: TEventName;
  selectorId?: string;
  target: RealtimeSubscriptionTarget;
}

interface UnscopedChangedListenerRecord<
  TEventName extends UnscopedChangedEventName,
> {
  active: boolean;
  callback: OmnyoRealtimeCallback<TEventName>;
  event: TEventName;
  target: RealtimeSubscriptionTarget;
}

type ChangedListenerRecord =
  | {
      [
        TEventName in IdScopedChangedEventName
      ]: IdScopedChangedListenerRecord<TEventName>;
    }[IdScopedChangedEventName]
  | {
      [
        TEventName in UnscopedChangedEventName
      ]: UnscopedChangedListenerRecord<TEventName>;
    }[UnscopedChangedEventName];

interface ConnectionListenerRecord {
  active: boolean;
  callback: OmnyoRealtimeCallback<"realtime:connection">;
  event: "realtime:connection";
}

type RealtimeListenerRecord = ChangedListenerRecord | ConnectionListenerRecord;

function threadRealtimeTarget(
  threadId: string | undefined,
): RealtimeSubscriptionTarget {
  return threadId
    ? { kind: "thread-detail", threadId }
    : { kind: "thread-list" };
}

function projectRealtimeTarget(
  projectId: string | undefined,
): RealtimeSubscriptionTarget {
  return projectId
    ? { kind: "project-detail", projectId }
    : { kind: "project-list" };
}

function environmentRealtimeTarget(
  environmentId: string | undefined,
): RealtimeSubscriptionTarget {
  return environmentId
    ? { kind: "environment-detail", environmentId }
    : { kind: "environment-list" };
}

function hostRealtimeTarget(
  hostId: string | undefined,
): RealtimeSubscriptionTarget {
  return hostId ? { kind: "host-detail", hostId } : { kind: "host-list" };
}

function optionalTargetIdMatches(args: OptionalTargetIdMatchesArgs): boolean {
  return args.selectorId === undefined || args.messageId === args.selectorId;
}

export function createRealtimeSocketAdapter(socket: {
  close(): void;
  readonly readyState: number;
  send(data: string): void;
}): OmnyoRealtimeSocket {
  return {
    close: () => socket.close(),
    onclose: null,
    onerror: null,
    onmessage: null,
    onopen: null,
    get readyState() {
      return socket.readyState;
    },
    send: (data) => socket.send(data),
  };
}

export function wrapStandardWebsocket(socket: WebSocket): OmnyoRealtimeSocket {
  const adapter = createRealtimeSocketAdapter(socket);
  socket.onopen = () => adapter.onopen?.();
  socket.onmessage = (event) => adapter.onmessage?.({ data: event.data });
  socket.onclose = () => adapter.onclose?.();
  socket.onerror = () => adapter.onerror?.();

  return adapter;
}

function resolveDefaultWebsocketFactory(): OmnyoRealtimeSocketFactory | null {
  if (typeof WebSocket === "undefined") {
    return null;
  }

  return (url) => wrapStandardWebsocket(new WebSocket(url));
}

function isTargetedListener(
  listener: RealtimeListenerRecord,
): listener is Exclude<RealtimeListenerRecord, ConnectionListenerRecord> {
  return listener.event !== "realtime:connection";
}

function isIdScopedChangedListenerFor<
  TEventName extends IdScopedChangedEventName,
>(
  listener: RealtimeListenerRecord | IdScopedChangedListenerRecord<TEventName>,
  event: TEventName,
): listener is IdScopedChangedListenerRecord<TEventName> {
  return listener.event === event;
}

type SocketReadyDeferred = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
};

type RealtimeConnectionState =
  | {
      kind: "idle";
      reconnectDelayMs: number;
      reconnectingAfterUnexpectedClose: boolean;
    }
  | {
      kind: "connecting";
      socket: OmnyoRealtimeSocket;
      ready: SocketReadyDeferred;
      reconnectDelayMs: number;
      reconnectingAfterUnexpectedClose: boolean;
    }
  | {
      kind: "connected";
      socket: OmnyoRealtimeSocket;
    }
  | {
      kind: "backoff";
      timer: ReturnType<typeof setTimeout>;
      reconnectDelayMs: number;
    };

function createSocketReadyDeferred(): SocketReadyDeferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

export class OmnyoRealtimeClient implements OmnyoRealtime {
  private readonly listeners = new Set<RealtimeListenerRecord>();
  private readonly targetSubscriptions = new RealtimeTargetRetention();
  private readonly transport: OmnyoSdkTransport;
  private lastConnectionEvent: OmnyoRealtimeConnectionEvent | null = null;
  private connection: RealtimeConnectionState = {
    kind: "idle",
    reconnectDelayMs: INITIAL_RECONNECT_DELAY_MS,
    reconnectingAfterUnexpectedClose: false,
  };

  constructor(args: CreateOmnyoRealtimeClientArgs) {
    this.transport = args.transport;
  }

  subscribe<TEventName extends OmnyoRealtimeEventName>(
    args: OmnyoRealtimeSubscribeArgs<TEventName>,
  ): OmnyoRealtimeUnsubscribe {
    return this.addListener(args);
  }

  private addListener(
    args: OmnyoRealtimeSubscribeArgsUnion,
  ): OmnyoRealtimeUnsubscribe {
    switch (args.event) {
      case "thread:changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.threadId,
          target: threadRealtimeTarget(args.threadId),
        });
      case "project:changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.projectId,
          target: projectRealtimeTarget(args.projectId),
        });
      case "environment:changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.environmentId,
          target: environmentRealtimeTarget(args.environmentId),
        });
      case "host:changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          selectorId: args.hostId,
          target: hostRealtimeTarget(args.hostId),
        });
      case "system:changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          target: { kind: "system" },
        });
      case "system:config-changed":
        return this.activateListener({
          active: true,
          callback: args.callback,
          event: args.event,
          target: { kind: "system" },
        });
      case "realtime:connection":
        return this.addConnectionListener({
          active: true,
          callback: args.callback,
          event: args.event,
        });
    }
  }

  private addConnectionListener(
    listener: ConnectionListenerRecord,
  ): OmnyoRealtimeUnsubscribe {
    const unsubscribe = this.activateListener(listener);
    const snapshot = this.lastConnectionEvent;

    if (snapshot) {
      queueMicrotask(() => {
        if (listener.active && this.lastConnectionEvent === snapshot) {
          this.callListener(listener.callback, snapshot);
        }
      });
    }

    return unsubscribe;
  }

  private activateListener(
    listener: RealtimeListenerRecord,
  ): OmnyoRealtimeUnsubscribe {
    this.listeners.add(listener);

    if (isTargetedListener(listener)) {
      this.addTarget(listener.target);

      try {
        void this.connectSocket().catch((error) => {
          if (listener.active) {
            console.error("Omnyo realtime connection failed", error);
          }
        });
      } catch (error) {
        this.removeListener(listener);
        throw error;
      }
    }

    return () => this.removeListener(listener);
  }

  private removeListener(listener: RealtimeListenerRecord): void {
    if (!listener.active) {
      return;
    }

    listener.active = false;
    this.listeners.delete(listener);

    if (isTargetedListener(listener)) {
      this.removeTarget(listener.target);
    }

    this.closeSocketIfIdle();
  }

  private activeSocket(): OmnyoRealtimeSocket | null {
    return this.connection.kind === "connecting" ||
      this.connection.kind === "connected"
      ? this.connection.socket
      : null;
  }

  private addTarget(target: RealtimeSubscriptionTarget): void {
    if (!this.targetSubscriptions.retain(target)) return;

    const socket = this.activeSocket();

    if (socket?.readyState === SOCKET_OPEN) {
      this.sendTargetMessage("subscribe", target);
    }
  }

  private removeTarget(target: RealtimeSubscriptionTarget): void {
    if (!this.targetSubscriptions.release(target)) return;

    const socket = this.activeSocket();

    if (socket?.readyState === SOCKET_OPEN) {
      this.sendTargetMessage("unsubscribe", target);
    }
  }

  private connectSocket(): Promise<void> {
    if (this.targetSubscriptions.size === 0) {
      return Promise.resolve();
    }

    if (
      this.connection.kind === "connecting" &&
      (this.connection.socket.readyState === SOCKET_OPEN ||
        this.connection.socket.readyState === SOCKET_CONNECTING)
    ) {
      return this.connection.ready.promise;
    }

    if (
      this.connection.kind === "connected" &&
      (this.connection.socket.readyState === SOCKET_OPEN ||
        this.connection.socket.readyState === SOCKET_CONNECTING)
    ) {
      return Promise.resolve();
    }

    const websocketFactory =
      this.transport.websocket ?? resolveDefaultWebsocketFactory();

    if (!websocketFactory) {
      throw new Error(
        "Omnyo SDK realtime requires a WebSocket implementation. Pass websocket when creating the transport.",
      );
    }

    const socket = websocketFactory(
      resolveRealtimeUrl({ transport: this.transport }),
    );

    let reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
    let reconnected = false;

    if (this.connection.kind === "backoff") {
      clearTimeout(this.connection.timer);
      reconnectDelayMs = this.connection.reconnectDelayMs;
      reconnected = true;
    } else if (this.connection.kind === "idle") {
      reconnectDelayMs = this.connection.reconnectDelayMs;
      reconnected = this.connection.reconnectingAfterUnexpectedClose;
    } else if (this.connection.kind === "connecting") {
      this.connection.ready.reject(
        new Error("Omnyo realtime socket closed before it became ready."),
      );
      reconnectDelayMs = this.connection.reconnectDelayMs;
      reconnected = this.connection.reconnectingAfterUnexpectedClose;
    }

    const ready = createSocketReadyDeferred();
    this.connection = {
      kind: "connecting",
      socket,
      ready,
      reconnectDelayMs,
      reconnectingAfterUnexpectedClose: reconnected,
    };
    this.emitConnection({
      state: "connecting",
      reconnected,
      reconnectDelayMs: null,
    });

    socket.onopen = () => {
      if (this.activeSocket() !== socket) {
        return;
      }

      const openedAfterReconnect =
        this.connection.kind === "connecting"
          ? this.connection.reconnectingAfterUnexpectedClose
          : false;

      const connectingReady =
        this.connection.kind === "connecting" ? this.connection.ready : null;

      this.connection = { kind: "connected", socket };

      for (const target of this.targetSubscriptions.values()) {
        this.sendTargetMessage("subscribe", target);
      }

      connectingReady?.resolve();
      this.closeSocketIfIdle();

      if (this.activeSocket() !== socket) {
        return;
      }

      this.emitConnection({
        state: "connected",
        reconnected: openedAfterReconnect,
        reconnectDelayMs: null,
      });
    };

    socket.onmessage = (event) => {
      if (this.activeSocket() !== socket) return;
      this.handleSocketMessage(event);
    };

    const handleClosed = () => {
      if (this.activeSocket() !== socket) {
        return;
      }

      const previousDelay =
        this.connection.kind === "connecting"
          ? this.connection.reconnectDelayMs
          : INITIAL_RECONNECT_DELAY_MS;

      if (this.connection.kind === "connecting") {
        this.connection.ready.reject(
          new Error("Omnyo realtime socket closed before it became ready."),
        );
      }

      if (this.targetSubscriptions.size === 0) {
        this.connection = {
          kind: "idle",
          reconnectDelayMs: INITIAL_RECONNECT_DELAY_MS,
          reconnectingAfterUnexpectedClose: false,
        };

        if (this.lastConnectionEvent?.state !== "disconnected") {
          this.emitConnection({
            state: "disconnected",
            reconnected: false,
            reconnectDelayMs: null,
          });
        }

        return;
      }

      const reconnectDelayMs = previousDelay;

      const timer = setTimeout(() => {
        if (
          this.connection.kind !== "backoff" ||
          this.connection.timer !== timer
        ) {
          return;
        }

        const nextDelay = Math.min(
          reconnectDelayMs * RECONNECT_DELAY_MULTIPLIER,
          MAX_RECONNECT_DELAY_MS,
        );

        this.connection = {
          kind: "idle",
          reconnectDelayMs: nextDelay,
          reconnectingAfterUnexpectedClose: true,
        };

        try {
          void this.connectSocket().catch((error) => {
            console.error("Omnyo realtime reconnect failed", error);
          });
        } catch (error) {
          console.error("Omnyo realtime reconnect failed", error);
        }
      }, reconnectDelayMs);

      this.connection = {
        kind: "backoff",
        timer,
        reconnectDelayMs,
      };
      this.emitConnection({
        state: "disconnected",
        reconnected: false,
        reconnectDelayMs,
      });
    };

    socket.onclose = handleClosed;

    let closeRequested = false;
    socket.onerror = () => {
      if (closeRequested) return;
      closeRequested = true;
      socket.close();
      handleClosed();
    };

    return ready.promise;
  }

  private closeSocketIfIdle(): void {
    if (this.targetSubscriptions.size > 0) {
      return;
    }

    const current = this.connection;

    if (current.kind === "backoff") {
      clearTimeout(current.timer);
      this.connection = {
        kind: "idle",
        reconnectDelayMs: INITIAL_RECONNECT_DELAY_MS,
        reconnectingAfterUnexpectedClose: false,
      };
      this.emitConnection({
        state: "disconnected",
        reconnected: false,
        reconnectDelayMs: null,
      });

      return;
    }

    if (current.kind === "connecting") {
      current.ready.reject(
        new Error(
          "Omnyo realtime socket closed because there are no active targets.",
        ),
      );
    }

    if (
      (current.kind === "connecting" || current.kind === "connected") &&
      (current.socket.readyState === SOCKET_OPEN ||
        current.socket.readyState === SOCKET_CONNECTING)
    ) {
      const socket = current.socket;
      this.connection = {
        kind: "idle",
        reconnectDelayMs: INITIAL_RECONNECT_DELAY_MS,
        reconnectingAfterUnexpectedClose: false,
      };
      this.emitConnection({
        state: "disconnected",
        reconnected: false,
        reconnectDelayMs: null,
      });
      socket.close();

      return;
    }

    this.connection = {
      kind: "idle",
      reconnectDelayMs: INITIAL_RECONNECT_DELAY_MS,
      reconnectingAfterUnexpectedClose: false,
    };
  }

  private handleSocketMessage(event: OmnyoRealtimeSocketMessageEvent): void {
    if (typeof event.data !== "string") {
      return;
    }

    let parsedMessage: unknown;

    try {
      parsedMessage = JSON.parse(event.data);
    } catch (error) {
      console.error(
        "Omnyo realtime ignored malformed websocket message",
        error,
      );

      return;
    }

    if (
      typeof parsedMessage === "object" &&
      parsedMessage !== null &&
      "type" in parsedMessage &&
      typeof (parsedMessage as { type: unknown }).type === "string" &&
      (parsedMessage as { type: string }).type !== "changed"
    ) {
      return;
    }

    const parseResult = serverMessageLenientSchema.safeParse(parsedMessage);

    if (!parseResult.success) {
      console.error(
        "Omnyo realtime ignored invalid websocket message",
        parseResult.error,
      );

      return;
    }

    this.dispatchChangedMessage(parseResult.data);
  }

  private dispatchChangedMessage(message: ChangedMessage): void {
    switch (message.entity) {
      case "thread":
        this.dispatchIdScopedChangedMessage("thread:changed", message);
        break;
      case "project":
        this.dispatchIdScopedChangedMessage("project:changed", message);
        break;
      case "environment":
        this.dispatchIdScopedChangedMessage("environment:changed", message);
        break;
      case "host":
        this.dispatchIdScopedChangedMessage("host:changed", message);
        break;
      case "system":
        this.dispatchSystemChangedMessage(message);
        break;
    }
  }

  private dispatchIdScopedChangedMessage<
    TEventName extends IdScopedChangedEventName,
  >(event: TEventName, message: OmnyoRealtimeEventMap[TEventName]): void {
    for (const listener of this.listenerSnapshot()) {
      if (
        !isIdScopedChangedListenerFor(listener, event) ||
        !listener.active ||
        !optionalTargetIdMatches({
          messageId: message.id,
          selectorId: listener.selectorId,
        })
      ) {
        continue;
      }

      this.callListener(listener.callback, message);
    }
  }

  private dispatchSystemChangedMessage(message: SystemRealtimeEvent): void {
    for (const listener of this.listenerSnapshot()) {
      if (!listener.active) {
        continue;
      }

      if (listener.event === "system:changed") {
        this.callListener(listener.callback, message);
      }

      if (
        listener.event === "system:config-changed" &&
        message.changes.includes("config-changed")
      ) {
        this.callListener(listener.callback, message);
      }
    }
  }

  private sendTargetMessage(
    type: "subscribe" | "unsubscribe",
    target: RealtimeSubscriptionTarget,
  ): void {
    const socket = this.activeSocket();

    if (!socket || socket.readyState !== SOCKET_OPEN) {
      return;
    }

    const message: ClientMessage = { type, target };
    socket.send(JSON.stringify(message));
  }

  private emitConnection(event: OmnyoRealtimeConnectionEvent): void {
    this.lastConnectionEvent = event;

    for (const listener of this.listenerSnapshot()) {
      if (listener.event !== "realtime:connection" || !listener.active) {
        continue;
      }

      this.callListener(listener.callback, event);
    }
  }

  private listenerSnapshot(): RealtimeListenerRecord[] {
    return [...this.listeners];
  }

  private callListener<TEventName extends OmnyoRealtimeEventName>(
    callback: OmnyoRealtimeCallback<TEventName>,
    event: Parameters<OmnyoRealtimeCallback<TEventName>>[0],
  ): void {
    try {
      callback(event);
    } catch (error) {
      console.error("Omnyo realtime listener failed", error);
    }
  }
}

export function createOmnyoRealtimeClient(
  args: CreateOmnyoRealtimeClientArgs,
): OmnyoRealtimeClient {
  return new OmnyoRealtimeClient(args);
}
