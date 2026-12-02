import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSocket as NodeWebSocket } from "ws";
import { HEARTBEAT_REQUEST } from "@omnyo/tunnel-contract";
import { decodeFrame, encodeFrame, type Frame } from "@omnyo/tunnel-contract";
import { TunnelSession } from "../src/session.js";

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

    expect(
      largeSentBefore.some((item) => item.frame.type === "body-end"),
    ).toBe(false);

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
});
