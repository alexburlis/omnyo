import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";
import {
  decodeFrame,
  encodeFrame,
  type Frame,
} from "@omnyo/tunnel-client/contract";
import {
  TunnelSession,
  WS_SEND_BUFFER_HIGH_WATER_BYTES,
  httpBodyLimit,
  sanitizeWsCloseCode,
  truncateWsCloseReason,
} from "../src/session.js";

class FakeTunnel extends EventEmitter {
  readonly readyState = NodeWebSocket.OPEN;
  readonly frames: Frame[] = [];
  readonly terminate = vi.fn();
  bufferedAmount = 0;

  send(data: Uint8Array): void {
    this.frames.push(decodeFrame(data));
  }

  emitFrame(frame: Frame): void {
    this.emit("message", Buffer.from(encodeFrame(frame)), true);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    await cleanup?.();
  }
});

async function startHttpServer(): Promise<{
  port: number;
  requests: number[];
}> {
  const requests: number[] = [];

  const server: Server = createServer((request, response) => {
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
    });
    request.on("end", () => {
      requests.push(bytes);
      response.writeHead(200);
      response.end("ok");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { port: (server.address() as AddressInfo).port, requests };
}

async function startWsServer(options?: {
  delayUpgradeMs?: number;
  onConnection?: (socket: NodeWebSocket) => void;
}): Promise<{ port: number; server: WebSocketServer }> {
  const httpServer = createServer();
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (request, socket, head) => {
    const finish = () => {
      if (socket.destroyed) return;
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    };

    if (options?.delayUpgradeMs !== undefined && options.delayUpgradeMs > 0) {
      setTimeout(finish, options.delayUpgradeMs);
    } else {
      finish();
    }
  });

  if (options?.onConnection !== undefined) {
    wss.on("connection", options.onConnection);
  }

  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve),
  );
  cleanups.push(async () => {
    wss.clients.forEach((client) => client.terminate());
    wss.close();
    httpServer.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  return { port: (httpServer.address() as AddressInfo).port, server: wss };
}

describe("ws close sanitization", () => {
  it("normalizes disallowed WebSocket close codes to 1000", () => {
    expect(sanitizeWsCloseCode(1000)).toBe(1000);
    expect(sanitizeWsCloseCode(3000)).toBe(3000);
    expect(sanitizeWsCloseCode(4999)).toBe(4999);
    expect(sanitizeWsCloseCode(1005)).toBe(1000);
    expect(sanitizeWsCloseCode(1006)).toBe(1000);
    expect(sanitizeWsCloseCode(1015)).toBe(1000);
    expect(sanitizeWsCloseCode(1011)).toBe(1000);
    expect(sanitizeWsCloseCode(2999)).toBe(1000);
    expect(sanitizeWsCloseCode(5000)).toBe(1000);
  });

  it("truncates multi-byte UTF-8 close reasons to at most 123 bytes without splitting code points", () => {
    const ascii = "a".repeat(200);
    const truncatedAscii = truncateWsCloseReason(ascii);
    expect(Buffer.byteLength(truncatedAscii, "utf8")).toBe(123);

    const emoji = "😀".repeat(40);
    const truncatedEmoji = truncateWsCloseReason(emoji);
    expect(Buffer.byteLength(truncatedEmoji, "utf8")).toBe(120);
    expect(truncatedEmoji).toBe("😀".repeat(30));
  });
});

describe("TunnelSession resource and protocol hardening", () => {
  const responses = "/api/v1/plugins/account-pool/http/v1/responses";

  it.each([
    [responses, "POST", undefined, 256],
    [responses + "/compact", "POST", undefined, 256],
    [responses + "/history", "POST", undefined, 32],
    [responses + "/other", "POST", undefined, 16],
    [responses, "PUT", undefined, 16],
    [responses, "POST", "8080", 16],
    ["/upload", "POST", undefined, 16],
  ] as const)(
    "limits %s %s (target %s) to %i MiB",
    (path, method, target, mib) => {
      expect(
        httpBodyLimit({
          type: "open-http",
          path,
          method,
          ...(target ? { target } : {}),
          headers: [],
          hasBody: true,
          streamId: 1,
        }),
      ).toBe(mib * 1024 * 1024);
    },
  );

  it("forwards image-heavy compaction on the regular Responses route", async () => {
    const origin = await startHttpServer();
    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${origin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    cleanups.push(() => session.dispose());
    session.start();

    const chunk = new Uint8Array(1024 * 1024);

    for (const [streamId, path, size] of [
      [1, responses, 128 * chunk.length + 1],
      [2, responses + "/history", 17 * chunk.length],
      [3, responses + "/compact?model=test", 36 * chunk.length + 1],
    ] as const) {
      tunnel.emitFrame({
        type: "open-http",
        streamId,
        method: "POST",
        path,
        headers: [],
        hasBody: true,
      });

      for (let offset = 0; offset < size; offset += chunk.length) {
        tunnel.emitFrame({
          type: "body-chunk",
          streamId,
          data: chunk.subarray(0, size - offset),
        });
      }

      tunnel.emitFrame({ type: "body-end", streamId });
      await vi.waitFor(() => expect(origin.requests.at(-1)).toBe(size), {
        timeout: 3_000,
      });
      expect(session.snapshot(Date.now()).bufferedBytes).toBe(0);
    }
  });

  it("rejects HTTP request bodies exceeding maxHttpStreamBodyBytes", async () => {
    const origin = await startHttpServer();
    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${origin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
      limits: { maxHttpStreamBodyBytes: 128 },
    });

    cleanups.push(() => session.dispose());
    session.start();

    tunnel.emitFrame({
      type: "open-http",
      streamId: 1,
      method: "POST",
      path: responses,
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "body-chunk",
      streamId: 1,
      data: new Uint8Array(100),
    });
    tunnel.emitFrame({
      type: "body-chunk",
      streamId: 1,
      data: new Uint8Array(100),
    });

    expect(tunnel.frames).toContainEqual({
      type: "close-stream",
      streamId: 1,
      code: 1009,
      reason: "request body size limit exceeded",
    });
    expect(session.snapshot(Date.now()).openHttpStreams).toBe(0);
    expect(origin.requests).toEqual([]);
  });

  it("enforces maxTotalBufferedBytes across concurrent HTTP streams", async () => {
    const origin = await startHttpServer();
    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${origin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
      limits: {
        maxHttpStreamBodyBytes: 200,
        maxTotalBufferedBytes: 150,
      },
    });

    cleanups.push(() => session.dispose());
    session.start();

    tunnel.emitFrame({
      type: "open-http",
      streamId: 10,
      method: "POST",
      path: "/a",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "body-chunk",
      streamId: 10,
      data: new Uint8Array(100),
    });
    tunnel.emitFrame({
      type: "open-http",
      streamId: 11,
      method: "POST",
      path: "/b",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "body-chunk",
      streamId: 11,
      data: new Uint8Array(60),
    });

    expect(tunnel.frames).toContainEqual({
      type: "close-stream",
      streamId: 11,
      code: 1009,
      reason: "tunnel buffer limit exceeded",
    });
    expect(session.snapshot(Date.now()).openHttpStreams).toBe(1);

    tunnel.emitFrame({ type: "body-end", streamId: 10 });
    await vi.waitFor(() => {
      expect(origin.requests).toEqual([100]);
    });

    tunnel.emitFrame({
      type: "open-http",
      streamId: 12,
      method: "POST",
      path: "/c",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "body-chunk",
      streamId: 12,
      data: new Uint8Array(120),
    });
    tunnel.emitFrame({ type: "body-end", streamId: 12 });
    await vi.waitFor(() => {
      expect(origin.requests).toEqual([100, 120]);
    });
  });

  it("rejects duplicate active streamId and concurrent streams past maxConcurrentStreams", async () => {
    const origin = await startHttpServer();
    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${origin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
      limits: { maxConcurrentStreams: 2 },
    });

    cleanups.push(() => session.dispose());
    session.start();

    tunnel.emitFrame({
      type: "open-http",
      streamId: 1,
      method: "POST",
      path: "/one",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "open-http",
      streamId: 1,
      method: "POST",
      path: "/dup",
      headers: [],
      hasBody: true,
    });

    expect(tunnel.frames).toContainEqual({
      type: "close-stream",
      streamId: 1,
      code: 1008,
      reason: "duplicate stream id",
    });
    expect(session.snapshot(Date.now()).openHttpStreams).toBe(0);

    tunnel.emitFrame({
      type: "open-http",
      streamId: 2,
      method: "POST",
      path: "/two",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "open-http",
      streamId: 3,
      method: "POST",
      path: "/three",
      headers: [],
      hasBody: true,
    });
    tunnel.emitFrame({
      type: "open-http",
      streamId: 4,
      method: "POST",
      path: "/four",
      headers: [],
      hasBody: true,
    });

    expect(tunnel.frames).toContainEqual({
      type: "close-stream",
      streamId: 4,
      code: 1008,
      reason: "too many concurrent streams",
    });
    expect(session.snapshot(Date.now()).openHttpStreams).toBe(2);
  });

  it("caps pre-open WebSocket buffers and safely closes on invalid close codes", async () => {
    const wsOrigin = await startWsServer({ delayUpgradeMs: 120 });
    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${wsOrigin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
      limits: { maxWsStreamBufferedBytes: 64 },
    });

    cleanups.push(() => session.dispose());
    session.start();

    tunnel.emitFrame({
      type: "open-ws",
      streamId: 20,
      path: "/ws",
      headers: [],
      protocols: [],
    });
    tunnel.emitFrame({
      type: "ws-data",
      streamId: 20,
      isBinary: true,
      data: new Uint8Array(80),
    });

    expect(tunnel.frames).toContainEqual({
      type: "close-stream",
      streamId: 20,
      code: 1009,
      reason: "websocket buffer limit exceeded",
    });
    expect(session.snapshot(Date.now()).openWsStreams).toBe(0);

    const openWsOrigin = await startWsServer();
    const closedCodes: number[] = [];

    openWsOrigin.server.on("connection", (ws) => {
      ws.on("close", (code) => {
        closedCodes.push(code);
      });
    });

    const tunnel2 = new FakeTunnel();

    const session2 = new TunnelSession({
      tunnel: tunnel2 as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${openWsOrigin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    cleanups.push(() => session2.dispose());
    session2.start();

    tunnel2.emitFrame({
      type: "open-ws",
      streamId: 21,
      path: "/ws",
      headers: [],
      protocols: [],
    });

    await vi.waitFor(() => {
      expect(tunnel2.frames).toContainEqual({
        type: "ws-open-ack",
        streamId: 21,
        protocol: null,
      });
    });

    expect(() => {
      tunnel2.emitFrame({
        type: "close-stream",
        streamId: 21,
        code: 1006,
        reason: "x".repeat(200),
      });
    }).not.toThrow();

    await vi.waitFor(() => {
      expect(closedCodes).toEqual([1000]);
    });
  });

  it("applies outbound WebSocket backpressure while tunnel bufferedAmount is high and resumes once drained", async () => {
    let originSocket: NodeWebSocket | undefined;

    const wsOrigin = await startWsServer({
      onConnection: (ws) => {
        originSocket = ws;
      },
    });

    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${wsOrigin.port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    cleanups.push(() => session.dispose());
    session.start();

    tunnel.emitFrame({
      type: "open-ws",
      streamId: 30,
      path: "/ws",
      headers: [],
      protocols: [],
    });

    await vi.waitFor(() => {
      expect(originSocket).toBeDefined();
      expect(tunnel.frames).toContainEqual({
        type: "ws-open-ack",
        streamId: 30,
        protocol: null,
      });
    });

    const send = tunnel.send.bind(tunnel);
    vi.spyOn(tunnel, "send").mockImplementationOnce((data) => {
      send(data);
      tunnel.bufferedAmount = WS_SEND_BUFFER_HIGH_WATER_BYTES;
    });

    for (let index = 0; index < 8; index += 1) {
      originSocket?.send(Buffer.alloc(16 * 1024, index));
    }

    await vi.waitFor(() => {
      expect(
        tunnel.frames.filter((frame) => frame.type === "ws-data").length,
      ).toBeGreaterThan(0);
    });

    await new Promise((resolve) => setTimeout(resolve, 60));

    const heldCount = tunnel.frames.filter(
      (frame) => frame.type === "ws-data",
    ).length;

    expect(heldCount).toBe(1);

    tunnel.bufferedAmount = 0;

    await vi.waitFor(() => {
      expect(
        tunnel.frames.filter((frame) => frame.type === "ws-data").length,
      ).toBe(8);
    });
  });
});
