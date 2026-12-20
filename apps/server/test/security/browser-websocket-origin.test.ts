import { createTerminalSession } from "@omnyo/db";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import { createNodeOmnyoSdk } from "@omnyo/sdk/node";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { seedThreadFixture } from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const sockets = new Set<WebSocket>();

let server: RunningTestServer | null = null;

function websocketUrl(baseUrl: string, path: string): string {
  const url = new URL(path, baseUrl);
  url.protocol = "ws:";

  return url.href;
}

function openWebSocket(
  url: string,
  origin?: string,
  headers?: Record<string, string>,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const authHeaders =
      server === null
        ? headers
        : { "x-omnyo-local-token": server.localAuthToken, ...headers };

    const socket = new WebSocket(url, { origin, headers: authHeaders });
    sockets.add(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function rejectedWebSocketStatus(
  url: string,
  origin?: string,
  headers?: Record<string, string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { origin, headers });
    sockets.add(socket);
    socket.once("open", () =>
      reject(new Error(`WebSocket unexpectedly opened for ${origin}`)),
    );
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode;
      response.resume();

      if (status === undefined) {
        reject(new Error("WebSocket rejection omitted an HTTP status"));

        return;
      }

      resolve(status);
    });
    socket.once("error", () => {});
  });
}

async function closeSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) {
    sockets.delete(socket);

    return;
  }

  await new Promise<void>((resolve) => {
    socket.once("close", resolve);
    socket.close();
  });
  sockets.delete(socket);
}

afterEach(async () => {
  for (const socket of sockets) {
    socket.terminate();
  }

  sockets.clear();

  if (server !== null) {
    await server.close();
    server = null;
  }
});

describe("browser WebSocket origin boundary", () => {
  it("keeps interactive attach outside a thread's remote command grant", async () => {
    server = await startTestServer();
    const source = seedThreadFixture(server, { session: { id: "host_local" } });

    const target = seedThreadFixture(server, {
      session: { id: "host_worker" },
    });

    server.config.crossHostTerminalGrants = [
      {
        threadId: source.thread.id,
        sourceHostId: source.host.id,
        targetHostId: target.host.id,
      },
    ];

    const command = createTerminalSession(server.db, {
      hostId: target.host.id,
      daemonSessionId: target.session.id,
      threadId: source.thread.id,
      environmentId: null,
      singleCommand: true,
      status: "running",
      initialCwd: "/home/worker",
      cols: 80,
      rows: 24,
      title: "Command",
    });

    const headers = {
      "x-omnyo-local-token": server.localAuthToken,
      [INBOX_CALLER_THREAD_HEADER]: source.thread.id,
    };

    const read = await fetch(
      `${server.baseUrl}/api/v1/terminals/${command.id}`,
      { headers },
    );

    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ id: command.id });
    await expect(
      rejectedWebSocketStatus(
        websocketUrl(server.baseUrl, `/ws/terminals/${command.id}`),
        undefined,
        headers,
      ),
    ).resolves.toBe(403);
  });

  it("rejects hostile browser origins on realtime and terminal sockets", async () => {
    server = await startTestServer();
    const realtimeUrl = websocketUrl(server.baseUrl, "/ws");

    const terminalUrl = websocketUrl(
      server.baseUrl,
      "/ws/terminals/known-to-attacker",
    );

    await expect(
      rejectedWebSocketStatus(realtimeUrl, "https://evil.example"),
    ).resolves.toBe(403);
    await expect(
      rejectedWebSocketStatus(terminalUrl, "https://evil.example"),
    ).resolves.toBe(403);
  });

  it("rejects rebinding upgrade hosts with and without Origin", async () => {
    server = await startTestServer();
    const host = `attacker.example:${new URL(server.baseUrl).port}`;

    for (const path of [
      "/ws",
      "/ws/terminals/missing-terminal",
      "/ws/daemon",
    ]) {
      for (const origin of [undefined, `http://${host}`]) {
        expect(
          await rejectedWebSocketStatus(
            websocketUrl(server.baseUrl, path),
            origin,
            { host },
          ),
        ).toBe(403);
      }
    }
  });

  it("accepts direct IP and configured proxy WebSocket hosts", async () => {
    server = await startTestServer({ appUrl: "https://box.ts.net" });
    const port = new URL(server.baseUrl).port;

    for (const origin of [
      `http://192.168.1.5:${port}`,
      `http://[::1]:${port}`,
      "https://box.ts.net",
    ]) {
      const socket = await openWebSocket(
        websocketUrl(server.baseUrl, "/ws"),
        origin,
        {
          host: new URL(origin).host,
          "x-forwarded-proto": new URL(origin).protocol.slice(0, -1),
        },
      );

      await closeSocket(socket);
    }

    const proxied = await openWebSocket(
      websocketUrl(server.baseUrl, "/ws"),
      "https://box.ts.net",
      {
        host: new URL(server.baseUrl).host,
        "x-forwarded-host": "box.ts.net",
        "x-forwarded-proto": "https",
      },
    );

    await closeSocket(proxied);
  });

  it("accepts trusted browser origins for both browser-facing sockets", async () => {
    server = await startTestServer({
      appUrl: "https://omnyo.example.test",
      devAppPort: 5173,
    });
    const realtimeUrl = websocketUrl(server.baseUrl, "/ws");

    const terminalUrl = websocketUrl(
      server.baseUrl,
      "/ws/terminals/missing-terminal",
    );

    const sameOrigin = await openWebSocket(realtimeUrl, server.baseUrl);
    await closeSocket(sameOrigin);

    const configuredApp = await openWebSocket(
      realtimeUrl,
      "https://omnyo.example.test",
    );

    await closeSocket(configuredApp);

    const devOrigin = new URL(server.baseUrl);
    devOrigin.port = "5173";
    const dev = await openWebSocket(realtimeUrl, devOrigin.origin);
    await closeSocket(dev);

    expect(
      await rejectedWebSocketStatus(terminalUrl, server.baseUrl, {
        "x-omnyo-local-token": server.localAuthToken,
      }),
    ).toBe(404);
  });

  it("rejects unauthenticated sockets and keeps authenticated Node SDK realtime and CLI terminal sockets working", async () => {
    server = await startTestServer();

    expect(
      await rejectedWebSocketStatus(websocketUrl(server.baseUrl, "/ws")),
    ).toBe(401);
    expect(
      await rejectedWebSocketStatus(
        websocketUrl(server.baseUrl, "/ws/terminals/missing-terminal"),
      ),
    ).toBe(401);

    const sdk = createNodeOmnyoSdk({
      baseUrl: server.baseUrl,
      localAuthToken: server.localAuthToken,
    });

    let stopTarget = (): void => {};

    let stopConnection = (): void => {};

    const connected = new Promise<void>((resolve) => {
      stopConnection = sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected") {
            resolve();
          }
        },
      });
      stopTarget = sdk.subscribe({
        event: "system:changed",
        callback: () => {},
      });
    });

    await connected;
    stopTarget();
    stopConnection();

    expect(
      await rejectedWebSocketStatus(
        websocketUrl(server.baseUrl, "/ws/terminals/missing-terminal"),
        undefined,
        { "x-omnyo-local-token": server.localAuthToken },
      ),
    ).toBe(404);
  });
});
