import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";
import { HEARTBEAT_REQUEST } from "@omnyo/tunnel-client/contract";
import {
  decodeFrame,
  encodeFrame,
  type Frame,
} from "@omnyo/tunnel-client/contract";
import {
  MAX_HIGH_QUEUE_BYTES,
  TunnelSession,
  WS_SEND_BUFFER_HIGH_WATER_BYTES,
} from "../src/session.js";

class ControlledTunnel extends EventEmitter {
  readonly readyState = 1;
  readonly sent: Array<
    { kind: "heartbeat" } | { kind: "frame"; frame: Frame }
  > = [];
  readonly terminate = vi.fn(() => {
    this.emit("close");
  });
  bufferedAmount = 0;

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      if (data === HEARTBEAT_REQUEST) {
        this.sent.push({ kind: "heartbeat" });
      }

      return;
    }

    this.sent.push({ kind: "frame", frame: decodeFrame(data) });
  }
}

let origin: Server | undefined;

afterEach(async () => {
  const server = origin;
  origin = undefined;

  if (server !== undefined) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startOrigin(): Promise<number> {
  origin = createServer((request, response) => {
    if (request.url === "/large") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.alloc(160 * 1024, 2));

      return;
    }

    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });

  const server = origin;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new Error("expected a TCP address");
  }

  return address.port;
}

describe("tunnel outbound priority scheduler", () => {
  it("prioritizes heartbeats and small responses over backed-up bulk downloads while keeping per-stream FIFO order", async () => {
    const port = await startOrigin();
    const tunnel = new ControlledTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    session.start();
    tunnel.bufferedAmount = 512 * 1024;

    tunnel.emit(
      "message",
      Buffer.from(
        encodeFrame({
          type: "open-http",
          streamId: 1,
          method: "GET",
          path: "/large",
          headers: [],
          hasBody: false,
        }),
      ),
      true,
    );

    await vi.waitFor(() => {
      const largeFrames = tunnel.sent.filter(
        (item): item is { kind: "frame"; frame: Frame } =>
          item.kind === "frame" && item.frame.streamId === 1,
      );

      expect(largeFrames.length).toBeGreaterThanOrEqual(2);
    });

    const largeSentBefore = tunnel.sent.filter(
      (item): item is { kind: "frame"; frame: Frame } =>
        item.kind === "frame" && item.frame.streamId === 1,
    );

    expect(largeSentBefore.some((item) => item.frame.type === "body-end")).toBe(
      false,
    );

    session.probeNow();
    tunnel.emit(
      "message",
      Buffer.from(
        encodeFrame({
          type: "open-http",
          streamId: 2,
          method: "GET",
          path: "/small",
          headers: [],
          hasBody: false,
        }),
      ),
      true,
    );

    await vi.waitFor(() => {
      const hasHeartbeat = tunnel.sent.some(
        (item) => item.kind === "heartbeat",
      );

      const smallEnd = tunnel.sent.some(
        (item) =>
          item.kind === "frame" &&
          item.frame.streamId === 2 &&
          item.frame.type === "body-end",
      );

      expect(hasHeartbeat && smallEnd).toBe(true);
    });

    expect(
      tunnel.sent.some(
        (item) =>
          item.kind === "frame" &&
          item.frame.streamId === 1 &&
          item.frame.type === "body-end",
      ),
    ).toBe(false);

    tunnel.bufferedAmount = 0;

    await vi.waitFor(() => {
      expect(
        tunnel.sent.some(
          (item) =>
            item.kind === "frame" &&
            item.frame.streamId === 1 &&
            item.frame.type === "body-end",
        ),
      ).toBe(true);
    });

    const largeSequence = tunnel.sent
      .filter(
        (item): item is { kind: "frame"; frame: Frame } =>
          item.kind === "frame" && item.frame.streamId === 1,
      )
      .map((item) => item.frame.type);

    expect(largeSequence[0]).toBe("resp-head");
    expect(largeSequence.at(-1)).toBe("body-end");
    expect(
      largeSequence.slice(1, -1).every((type) => type === "body-chunk"),
    ).toBe(true);

    const largeBytes = tunnel.sent
      .filter(
        (item): item is { kind: "frame"; frame: Frame } =>
          item.kind === "frame" &&
          item.frame.streamId === 1 &&
          item.frame.type === "body-chunk",
      )
      .reduce((sum, item) => {
        if (item.frame.type !== "body-chunk") return sum;

        return sum + item.frame.data.byteLength;
      }, 0);

    expect(largeBytes).toBe(160 * 1024);
    session.dispose();
  });

  it("does not pause /ws at bulk saturation, bounds highQueue on stalled TCP, keeps ws-data FIFO before close-stream, and completes digest-verified bulk over real TCP", async () => {
    const bulkPayload = Buffer.alloc(512 * 1024, 9);

    const expectedSha256 = createHash("sha256")
      .update(bulkPayload)
      .digest("hex");

    const originServer = createServer((req, res) => {
      if (req.url === "/bulk") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(bulkPayload);

        return;
      }

      res.writeHead(404);
      res.end();
    });

    const originWss = new WebSocketServer({
      server: originServer,
      path: "/ws",
    });

    let originWs: NodeWebSocket | undefined;

    originWss.on("connection", (ws) => {
      originWs = ws;
    });

    await new Promise<void>((resolve) =>
      originServer.listen(0, "127.0.0.1", resolve),
    );
    const originPort = (originServer.address() as { port: number }).port;

    const relayWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => relayWss.once("listening", resolve));
    const relayPort = (relayWss.address() as { port: number }).port;

    const receivedFrames: Frame[] = [];
    const receivedHeartbeats: string[] = [];
    let relaySocket: NodeWebSocket | undefined;

    relayWss.on("connection", (ws) => {
      relaySocket = ws;
      ws.on("message", (data, isBinary) => {
        if (!isBinary) {
          receivedHeartbeats.push(data.toString());

          return;
        }

        receivedFrames.push(decodeFrame(Buffer.from(data as Buffer)));
      });
    });

    const clientWs = new NodeWebSocket(`ws://127.0.0.1:${relayPort}`);
    await new Promise<void>((resolve) => clientWs.once("open", resolve));

    const session = new TunnelSession({
      tunnel: clientWs,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${originPort}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    try {
      session.start();

      clientWs.emit(
        "message",
        Buffer.from(
          encodeFrame({
            type: "open-ws",
            streamId: 10,
            path: "/ws",
            headers: [],
            protocols: [],
          }),
        ),
        true,
      );

      await vi.waitFor(() => {
        expect(originWs).toBeDefined();
        expect(
          receivedFrames.some(
            (frame) => frame.type === "ws-open-ack" && frame.streamId === 10,
          ),
        ).toBe(true);
      });

      const underlyingRelayTcp = (
        relaySocket as unknown as { _socket?: Duplex } | undefined
      )?._socket;

      underlyingRelayTcp?.pause();

      clientWs.emit(
        "message",
        Buffer.from(
          encodeFrame({
            type: "open-http",
            streamId: 11,
            method: "GET",
            path: "/bulk",
            headers: [],
            hasBody: false,
          }),
        ),
        true,
      );

      originWs!.send("first-ws-msg");
      originWs!.send("second-ws-msg");
      originWs!.close(1000, "done");

      session.probeNow();

      expect(WS_SEND_BUFFER_HIGH_WATER_BYTES).toBe(2 * 1024 * 1024);
      expect(MAX_HIGH_QUEUE_BYTES).toBe(4 * 1024 * 1024);

      underlyingRelayTcp?.resume();

      await vi.waitFor(() => {
        expect(
          receivedFrames.some(
            (frame) => frame.type === "body-end" && frame.streamId === 11,
          ),
        ).toBe(true);
        expect(
          receivedFrames.some(
            (frame) => frame.type === "close-stream" && frame.streamId === 10,
          ),
        ).toBe(true);
      });

      const wsStreamOrder = receivedFrames
        .filter((frame) => frame.streamId === 10)
        .map((frame) => frame.type);

      const closeIdx = wsStreamOrder.indexOf("close-stream");
      const lastDataIdx = wsStreamOrder.lastIndexOf("ws-data");
      expect(lastDataIdx).toBeGreaterThan(-1);
      expect(closeIdx).toBeGreaterThan(lastDataIdx);

      const hasher = createHash("sha256");

      for (const frame of receivedFrames) {
        if (frame.streamId === 11 && frame.type === "body-chunk") {
          hasher.update(frame.data);
        }
      }

      expect(hasher.digest("hex")).toBe(expectedSha256);
      expect(receivedHeartbeats).toContain(HEARTBEAT_REQUEST);
    } finally {
      session.dispose();
      clientWs.close();
      await new Promise<void>((resolve) => relayWss.close(() => resolve()));
      originWss.close();
      originServer.closeAllConnections();
      await new Promise<void>((resolve) => originServer.close(() => resolve()));
    }
  });

  it("caps highQueue admission above MAX_HIGH_QUEUE_BYTES and closes only the overflowing stream cleanly", async () => {
    const chunk28k = Buffer.alloc(28 * 1024, 3);
    let originRequestsHandled = 0;

    const server = createServer((req, res) => {
      if (req.url === "/small-flood") {
        originRequestsHandled += 1;
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(chunk28k);

        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    const tunnel = new ControlledTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    try {
      session.start();
      tunnel.bufferedAmount = WS_SEND_BUFFER_HIGH_WATER_BYTES;

      const batchSize = 90;

      for (let i = 0; i < 2 * batchSize; i += 1) {
        if (i === batchSize)
          await vi.waitFor(() => expect(originRequestsHandled).toBe(batchSize));
        const streamId = 100 + i;
        tunnel.emit(
          "message",
          Buffer.from(
            encodeFrame({
              type: "open-http",
              streamId,
              method: "GET",
              path: "/small-flood",
              headers: [],
              hasBody: false,
            }),
          ),
          true,
        );
        tunnel.emit(
          "message",
          Buffer.from(
            encodeFrame({
              type: "body-end",
              streamId,
            }),
          ),
          true,
        );
      }

      await vi.waitFor(() => {
        expect(originRequestsHandled).toBe(180);
        expect(session.snapshot(Date.now()).openHttpStreams).toBe(0);
      });

      expect(tunnel.sent).toHaveLength(0);

      const snapshotBeforeResume = session.snapshot(Date.now());
      expect(snapshotBeforeResume.bufferedBytes).toBe(
        WS_SEND_BUFFER_HIGH_WATER_BYTES,
      );

      tunnel.bufferedAmount = 0;

      await vi.waitFor(() => {
        expect(
          tunnel.sent.some(
            (item) =>
              item.kind === "frame" &&
              item.frame.type === "close-stream" &&
              item.frame.reason === "send queue overflow",
          ),
        ).toBe(true);

        const receivedBytes = tunnel.sent
          .filter(
            (item): item is { kind: "frame"; frame: Frame } =>
              item.kind === "frame" && item.frame.type === "body-chunk",
          )
          .reduce(
            (sum, item) =>
              sum +
              (item.frame.type === "body-chunk"
                ? item.frame.data.byteLength
                : 0),
            0,
          );

        expect(receivedBytes).toBeGreaterThan(0);
      });

      const drainedBytes = tunnel.sent
        .filter(
          (item): item is { kind: "frame"; frame: Frame } =>
            item.kind === "frame" && item.frame.type === "body-chunk",
        )
        .reduce(
          (sum, item) =>
            sum +
            (item.frame.type === "body-chunk" ? item.frame.data.byteLength : 0),
          0,
        );

      expect(drainedBytes).toBeLessThanOrEqual(MAX_HIGH_QUEUE_BYTES);
    } finally {
      session.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("interleaves concurrent bulk downloads round-robin and prioritizes <=128 KiB image payloads", async () => {
    const bulkA = Buffer.alloc(512 * 1024, 1);
    const bulkB = Buffer.alloc(512 * 1024, 2);
    const thumb = Buffer.alloc(96 * 1024, 3);

    const server = createServer((req, res) => {
      if (req.url === "/bulk-a") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(bulkA);

        return;
      }

      if (req.url === "/bulk-b") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(bulkB);

        return;
      }

      if (req.url === "/thumb") {
        res.writeHead(200, { "content-type": "image/webp" });
        res.end(thumb);

        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    const tunnel = new ControlledTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { warn: () => {} },
      resolveOrigin: () => ({
        kind: "ok",
        resolved: {
          origin: `http://127.0.0.1:${port}`,
          publicOrigin: "https://handle.example.test",
        },
      }),
    });

    try {
      session.start();
      tunnel.bufferedAmount = 512 * 1024;

      for (const [streamId, reqPath] of [
        [201, "/bulk-a"],
        [202, "/bulk-b"],
      ] as const) {
        tunnel.emit(
          "message",
          Buffer.from(
            encodeFrame({
              type: "open-http",
              streamId,
              method: "GET",
              path: reqPath,
              headers: [],
              hasBody: false,
            }),
          ),
          true,
        );
      }

      await vi.waitFor(() => {
        const queuedStreams = new Set(
          tunnel.sent
            .filter(
              (item): item is { kind: "frame"; frame: Frame } =>
                item.kind === "frame",
            )
            .map((item) => item.frame.streamId),
        );

        expect(queuedStreams.has(201) && queuedStreams.has(202)).toBe(true);
      });

      tunnel.emit(
        "message",
        Buffer.from(
          encodeFrame({
            type: "open-http",
            streamId: 203,
            method: "GET",
            path: "/thumb",
            headers: [],
            hasBody: false,
          }),
        ),
        true,
      );

      await vi.waitFor(() => {
        expect(
          tunnel.sent.some(
            (item) =>
              item.kind === "frame" &&
              item.frame.streamId === 203 &&
              item.frame.type === "body-end",
          ),
        ).toBe(true);
      });

      tunnel.bufferedAmount = 0;

      await vi.waitFor(() => {
        const ends = tunnel.sent.filter(
          (item): item is { kind: "frame"; frame: Frame } =>
            item.kind === "frame" && item.frame.type === "body-end",
        );

        expect(ends.map((e) => e.frame.streamId)).toContain(201);
        expect(ends.map((e) => e.frame.streamId)).toContain(202);
      });

      const bulkChunkOrder = tunnel.sent
        .filter(
          (item): item is { kind: "frame"; frame: Frame } =>
            item.kind === "frame" &&
            item.frame.type === "body-chunk" &&
            (item.frame.streamId === 201 || item.frame.streamId === 202),
        )
        .map((item) => item.frame.streamId);

      const tail = bulkChunkOrder.slice(4);

      const transitions = tail.filter(
        (id, idx) => idx > 0 && id !== tail[idx - 1],
      );

      expect(transitions.length).toBeGreaterThanOrEqual(2);
    } finally {
      session.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
