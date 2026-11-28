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
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  onHeartbeatTick?: () => void;
  onMessage?: (rawText: string) => void;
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

  const websocket: OmnyoRealtimeSocketFactory = (url) => {
    let rawSocket: WebSocket | null = null;
    let closed = false;
    let closeNotified = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let heartbeatDeadline: ReturnType<typeof setTimeout> | null = null;

    const notifyClose = (): void => {
      if (closeNotified) {
        return;
      }

      closeNotified = true;
      adapter.onclose?.();
    };

    const clearHeartbeat = (): void => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      if (heartbeatDeadline !== null) {
        clearTimeout(heartbeatDeadline);
        heartbeatDeadline = null;
      }
    };

    const adapter: OmnyoRealtimeSocket = {
      onclose: null,
      onerror: null,
      onmessage: null,
      onopen: null,
      get readyState() {
        if (closed) {
          return SOCKET_CLOSED;
        }

        if (rawSocket === null) {
          return SOCKET_CONNECTING;
        }

        return rawSocket.readyState;
      },
      send(data: string) {
        if (
          closed ||
          rawSocket === null ||
          rawSocket.readyState !== SOCKET_OPEN
        ) {
          return;
        }

        rawSocket.send(data);
      },
      close() {
        if (closed) {
          return;
        }

        closed = true;
        clearHeartbeat();

        if (activeSocket === adapter) {
          activeSocket = null;
        }

        if (rawSocket !== null) {
          if (
            rawSocket.readyState === SOCKET_CONNECTING ||
            rawSocket.readyState === SOCKET_OPEN ||
            rawSocket.readyState === SOCKET_CLOSING
          ) {
            rawSocket.close();

            return;
          }
        }

        queueMicrotask(notifyClose);
      },
    };

    activeSocket = adapter;

    const connect = async (): Promise<void> => {
      try {
        const cookie =
          args.getCookie === undefined ? "" : await args.getCookie();

        if (closed) {
          return;
        }

        const headers: Record<string, string> = {};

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

        rawSocket = next;

        next.on("open", () => {
          if (closed) {
            next.close();

            return;
          }

          if (
            args.heartbeatIntervalMs !== undefined &&
            args.heartbeatTimeoutMs !== undefined
          ) {
            const timeoutMs = args.heartbeatTimeoutMs;
            heartbeatTimer = setInterval(() => {
              args.onHeartbeatTick?.();

              if (
                heartbeatDeadline !== null ||
                next.readyState !== WebSocket.OPEN
              ) {
                return;
              }

              next.send(JSON.stringify({ type: "ping" }));
              heartbeatDeadline = setTimeout(() => {
                next.close();
              }, timeoutMs);
            }, args.heartbeatIntervalMs);
          }

          adapter.onopen?.();
        });

        next.on("message", (data) => {
          if (closed) {
            return;
          }

          if (heartbeatDeadline !== null) {
            clearTimeout(heartbeatDeadline);
            heartbeatDeadline = null;
          }

          const text = rawDataToString(data);
          args.onMessage?.(text);
          adapter.onmessage?.({ data: text });
        });

        next.on("close", () => {
          clearHeartbeat();

          if (activeSocket === adapter) {
            activeSocket = null;
          }

          closed = true;
          notifyClose();
        });

        next.on("error", (error) => {
          if (!closed) {
            args.onError?.(error);
            adapter.onerror?.();
          }
        });
      } catch (error) {
        if (!closed) {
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
