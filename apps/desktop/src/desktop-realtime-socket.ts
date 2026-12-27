import WebSocket, { type RawData } from "ws";
import type {
  OmnyoRealtimeSocket,
  OmnyoRealtimeSocketFactory,
} from "@omnyo/sdk";

const SOCKET_CONNECTING = 0;

const SOCKET_OPEN = 1;

const SOCKET_CLOSING = 2;

const SOCKET_CLOSED = 3;

export interface CreateDesktopRealtimeSocketFactoryArgs {
  origin?: string;
  handshakeTimeoutMs?: number;
  getCookie?: () => Promise<string>;
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  onHeartbeatTick?: () => void;
  onMessage?: (rawText: string) => boolean | void;
  onError?: (error: unknown) => void;
}

export interface DesktopRealtimeSocketController {
  websocket: OmnyoRealtimeSocketFactory;
  closeActiveSocket(): void;
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }

  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }

  return Buffer.from(data).toString("utf8");
}

export function createDesktopRealtimeSocketFactory(
  args: CreateDesktopRealtimeSocketFactoryArgs = {},
): DesktopRealtimeSocketController {
  let activeSocket: OmnyoRealtimeSocket | null = null;

  type SocketState =
    | { kind: "connecting" }
    | {
        kind: "active";
        rawSocket: WebSocket;
        heartbeatTimer: ReturnType<typeof setInterval> | null;
        heartbeatDeadline: ReturnType<typeof setTimeout> | null;
      }
    | { kind: "closing" }
    | { kind: "closed" };

  const websocket: OmnyoRealtimeSocketFactory = (url) => {
    let socketState: SocketState = { kind: "connecting" };

    const currentState = (): SocketState => socketState;

    const notifyClose = (): void => {
      if (socketState.kind === "closed") {
        return;
      }

      socketState = { kind: "closed" };
      adapter.onclose?.();
    };

    const clearHeartbeat = (): void => {
      if (socketState.kind !== "active") {
        return;
      }

      if (socketState.heartbeatTimer !== null) {
        clearInterval(socketState.heartbeatTimer);
      }

      if (socketState.heartbeatDeadline !== null) {
        clearTimeout(socketState.heartbeatDeadline);
      }

      socketState = {
        ...socketState,
        heartbeatTimer: null,
        heartbeatDeadline: null,
      };
    };

    const isTerminated = (): boolean =>
      socketState.kind === "closing" || socketState.kind === "closed";

    const adapter: OmnyoRealtimeSocket = {
      onclose: null,
      onerror: null,
      onmessage: null,
      onopen: null,
      get readyState() {
        const current = currentState();

        if (current.kind === "closing" || current.kind === "closed") {
          return SOCKET_CLOSED;
        }

        if (current.kind === "connecting") {
          return SOCKET_CONNECTING;
        }

        return current.rawSocket.readyState;
      },
      send(data: string) {
        const current = currentState();

        if (
          current.kind !== "active" ||
          current.rawSocket.readyState !== SOCKET_OPEN
        ) {
          return;
        }

        current.rawSocket.send(data);
      },
      close() {
        const current = currentState();

        if (current.kind === "closing" || current.kind === "closed") {
          return;
        }

        clearHeartbeat();

        if (activeSocket === adapter) {
          activeSocket = null;
        }

        if (
          current.kind === "active" &&
          (current.rawSocket.readyState === SOCKET_CONNECTING ||
            current.rawSocket.readyState === SOCKET_OPEN ||
            current.rawSocket.readyState === SOCKET_CLOSING)
        ) {
          socketState = { kind: "closing" };
          current.rawSocket.close();

          return;
        }

        socketState = { kind: "closing" };
        queueMicrotask(notifyClose);
      },
    };

    activeSocket = adapter;

    const connect = async (): Promise<void> => {
      try {
        const cookie =
          args.getCookie === undefined ? "" : await args.getCookie();

        if (isTerminated()) {
          return;
        }

        const extraHeaders =
          args.getHeaders === undefined ? {} : await args.getHeaders();

        if (isTerminated()) {
          return;
        }

        const headers: Record<string, string> = { ...extraHeaders };

        if (args.origin !== undefined && args.origin.length > 0) {
          headers.origin = args.origin;
        }

        if (cookie.length > 0) {
          headers.cookie = cookie;
        }

        const next = new WebSocket(url, {
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(args.handshakeTimeoutMs === undefined
            ? {}
            : { handshakeTimeout: args.handshakeTimeoutMs }),
        });

        socketState = {
          kind: "active",
          rawSocket: next,
          heartbeatTimer: null,
          heartbeatDeadline: null,
        };

        next.on("open", () => {
          const current = currentState();

          if (current.kind !== "active") {
            next.close();

            return;
          }

          if (
            args.heartbeatIntervalMs !== undefined &&
            args.heartbeatTimeoutMs !== undefined
          ) {
            const timeoutMs = args.heartbeatTimeoutMs;

            const heartbeatTimer = setInterval(() => {
              args.onHeartbeatTick?.();
              const tickState = currentState();

              if (
                tickState.kind !== "active" ||
                tickState.heartbeatDeadline !== null ||
                next.readyState !== WebSocket.OPEN
              ) {
                return;
              }

              next.send(JSON.stringify({ type: "ping" }));

              const heartbeatDeadline = setTimeout(() => {
                next.close();
              }, timeoutMs);

              socketState = { ...tickState, heartbeatDeadline };
            }, args.heartbeatIntervalMs);

            socketState = { ...current, heartbeatTimer };
          }

          adapter.onopen?.();
        });

        next.on("message", (data) => {
          const current = currentState();

          if (current.kind !== "active") {
            return;
          }

          if (current.heartbeatDeadline !== null) {
            clearTimeout(current.heartbeatDeadline);
            socketState = { ...current, heartbeatDeadline: null };
          }

          const text = rawDataToString(data);

          if (args.onMessage?.(text) === true) {
            return;
          }

          adapter.onmessage?.({ data: text });
        });

        next.on("close", () => {
          clearHeartbeat();

          if (activeSocket === adapter) {
            activeSocket = null;
          }

          notifyClose();
        });

        next.on("error", (error) => {
          if (!isTerminated()) {
            args.onError?.(error);
            adapter.onerror?.();
          }
        });
      } catch (error) {
        if (!isTerminated()) {
          args.onError?.(error);
          adapter.onerror?.();
        }
      }
    };

    void connect();

    return adapter;
  };

  return {
    websocket,
    closeActiveSocket() {
      activeSocket?.close();
    },
  };
}
