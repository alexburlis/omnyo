import { EventEmitter } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";
import {
  decodeFrame,
  encodeFrame,
  type Frame,
} from "@omnyo/tunnel-client/contract";
import {
  TUNNEL_PROOF_HEADER,
  TunnelSession,
  getTunnelProof,
  registerTunnelProof,
} from "../src/index.js";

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
    await cleanups.pop()?.();
  }
});

describe("tunnel proof headers across HTTP and WebSocket streams", () => {
  it("attaches the loopback-registered proof when target is undefined and strips it on port shares", async () => {
    const httpHeaders: IncomingHttpHeaders[] = [];
    const wsHeaders: IncomingHttpHeaders[] = [];

    const httpServer: Server = createServer((req, res) => {
      httpHeaders.push(req.headers);
      req.resume();
      req.on("end", () => {
        res.writeHead(200);
        res.end("ok");
      });
    });

    const wss = new WebSocketServer({ noServer: true });
    httpServer.on("upgrade", (req, socket, head) => {
      wsHeaders.push(req.headers);
      wss.handleUpgrade(req, socket, head, (ws) => ws.close(1000, "done"));
    });

    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", resolve),
    );
    const origin = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const unregister = registerTunnelProof(origin, "secret-proof-token");
    cleanups.push(async () => {
      unregister();
      wss.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    expect(getTunnelProof(`${origin}/some/path`)).toBe("secret-proof-token");

    const tunnel = new FakeTunnel();

    const session = new TunnelSession({
      tunnel: tunnel as unknown as NodeWebSocket,
      log: { info: () => undefined, warn: () => undefined },
      resolveOrigin: (target) => ({
        kind: "ok",
        resolved: {
          origin,
          publicOrigin:
            target === undefined
              ? "https://box.omnyo.link"
              : `https://box--${target}.omnyo.link`,
        },
      }),
    });

    session.start();
    cleanups.push(() => session.dispose());

    tunnel.emitFrame({
      type: "open-http",
      streamId: 1,
      method: "GET",
      path: "/api/v1/team/me",
      hasBody: false,
      headers: [[TUNNEL_PROOF_HEADER, "spoofed"]],
    });
    await vi.waitFor(() => expect(httpHeaders).toHaveLength(1));
    expect(httpHeaders[0]?.[TUNNEL_PROOF_HEADER]).toBe("secret-proof-token");

    tunnel.emitFrame({
      type: "open-http",
      streamId: 2,
      target: "3000",
      method: "GET",
      path: "/",
      hasBody: false,
      headers: [[TUNNEL_PROOF_HEADER, "spoofed"]],
    });
    await vi.waitFor(() => expect(httpHeaders).toHaveLength(2));
    expect(httpHeaders[1]?.[TUNNEL_PROOF_HEADER]).toBeUndefined();

    tunnel.emitFrame({
      type: "open-ws",
      streamId: 3,
      path: "/ws",
      headers: [[TUNNEL_PROOF_HEADER, "spoofed"]],
      protocols: [],
    });
    await vi.waitFor(() => expect(wsHeaders).toHaveLength(1));
    expect(wsHeaders[0]?.[TUNNEL_PROOF_HEADER]).toBe("secret-proof-token");

    tunnel.emitFrame({
      type: "open-ws",
      streamId: 4,
      target: "3000",
      path: "/ws",
      headers: [[TUNNEL_PROOF_HEADER, "spoofed"]],
      protocols: [],
    });
    await vi.waitFor(() => expect(wsHeaders).toHaveLength(2));
    expect(wsHeaders[1]?.[TUNNEL_PROOF_HEADER]).toBeUndefined();
  });

  it("shares the registered proof across separately bundled or imported module instances", async () => {
    const origin = "http://127.0.0.1:41234";
    const unregister = registerTunnelProof(origin, "cross-bundle-token");
    cleanups.push(unregister);

    const sharedRegistry = Reflect.get(
      globalThis,
      Symbol.for("omnyo.tunnelClient.proofsByOrigin.v1"),
    );

    expect(sharedRegistry).toBeInstanceOf(Map);
    expect((sharedRegistry as Map<string, string>).get(origin)).toBe(
      "cross-bundle-token",
    );

    const separateModuleUrl = new URL(
      "../src/proof.ts?separate-bundle=1",
      import.meta.url,
    ).href;

    const separateModule = (await import(
      separateModuleUrl
    )) as typeof import("../src/proof.js");

    expect(separateModule.getTunnelProof(`${origin}/ws`)).toBe(
      "cross-bundle-token",
    );

    unregister();
    expect((sharedRegistry as Map<string, string>).get(origin)).toBeUndefined();
    expect(separateModule.getTunnelProof(`${origin}/ws`)).toBeUndefined();
  });
});
