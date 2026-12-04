import { WebSocket as NodeWsWebSocket, type RawData } from "ws";
import {
  createRealtimeSocketAdapter,
  wrapStandardWebsocket,
} from "./realtime-client.js";
import type {
  OmnyoRealtimeSocket,
  OmnyoRealtimeSocketFactory,
} from "./transport.js";

function decodeWsMessageData(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }

  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }

  return Buffer.from(new Uint8Array(data)).toString("utf8");
}

export function wrapNodeWsWebsocket(
  url: string,
  options?: { headers?: Record<string, string> },
): OmnyoRealtimeSocket {
  const socket = new NodeWsWebSocket(
    url,
    options?.headers && Object.keys(options.headers).length > 0
      ? { headers: options.headers }
      : undefined,
  );

  const adapter = createRealtimeSocketAdapter(socket);
  socket.on("open", () => adapter.onopen?.());
  socket.on("message", (data) =>
    adapter.onmessage?.({ data: decodeWsMessageData(data) }),
  );
  socket.on("close", () => adapter.onclose?.());
  socket.on("error", () => adapter.onerror?.());

  return adapter;
}

export function createNodeWebsocketFactory(args?: {
  headers?: Record<string, string>;
}): OmnyoRealtimeSocketFactory {
  const headers = args?.headers;

  const hasHeaders =
    headers !== undefined && Object.keys(headers).length > 0;

  return (url) => {
    if (!hasHeaders && typeof WebSocket !== "undefined") {
      return wrapStandardWebsocket(new WebSocket(url));
    }

    return wrapNodeWsWebsocket(url, hasHeaders ? { headers } : undefined);
  };
}
