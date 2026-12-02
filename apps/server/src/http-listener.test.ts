import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createConnection } from "node:net";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { startHttpListener } from "./http-listener.js";

describe("startHttpListener", () => {
  it("destroys upgrade sockets cleanly instead of crashing on ECONNRESET before upgrade completes", async () => {
    const app = new Hono();

    const server = startHttpListener({
      fetch: app.fetch,
      logger: { info: vi.fn() },
      serverConfig: {
        OMNYO_SERVER_BIND_HOST: "127.0.0.1",
        OMNYO_SERVER_PORT: 0,
      },
    });

    let capturedReset = false;

    const onUncaught = () => {
      capturedReset = true;
    };

    process.prependListener("uncaughtException", onUncaught);

    try {
      await once(server, "listening");
      const address = server.address() as AddressInfo;

      let upgradeSocketDestroyed = false;

      server.on("upgrade", async (_request, socket) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        socket.emit(
          "error",
          Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
        );
        upgradeSocketDestroyed = socket.destroyed;
      });

      const client = createConnection({
        host: "127.0.0.1",
        port: address.port,
      });

      client.on("error", () => {});

      await once(client, "connect");
      client.write(
        "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );

      await new Promise((resolve) => setTimeout(resolve, 60));
      client.destroy();

      expect(capturedReset).toBe(false);
      expect(upgradeSocketDestroyed).toBe(true);
    } finally {
      process.off("uncaughtException", onUncaught);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});
