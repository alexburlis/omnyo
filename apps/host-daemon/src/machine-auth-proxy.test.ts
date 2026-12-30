import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net, { type AddressInfo } from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { SHARED_PROVIDER_BASE_PATH } from "@omnyo/host-daemon-contract";
import { spawnPortableOutputProcess } from "@omnyo/process-utils";
import {
  decodeHistory,
  HistoryChunks,
  HISTORY_CHUNKS,
  HISTORY_CHUNKS_HEADER,
  HISTORY_CHUNKS_PACKED,
  HISTORY_IMAGES,
  HISTORY_IMAGES_PACKED,
  HISTORY_PACKED,
  historyAck,
  historyEntry,
  HISTORY_ENCODING_HEADER,
  HISTORY_HEADER,
  HISTORY_MISS,
  HISTORY_OFFER,
  HISTORY_ROUTE,
  RESPONSES_ROUTE,
  unpackHistory,
  type HistoryEntry,
} from "omnyo-plugin-account-pool/history";
import { MachineRoutes } from "./machine-routes.js";
import { createDarwinAgentSandbox } from "./agent-process-containment.js";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  startMachineAuthProxy,
  OMNYO_RUN_TOKEN_HEADER,
  type MachineAuthProxy,
  type MachineAuthRunScope,
} from "./machine-auth-proxy.js";

const proxies: MachineAuthProxy[] = [];

const servers: Array<http.Server | net.Server> = [];

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);

  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server | net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

const TLS_PSK = Buffer.from("00112233445566778899aabbccddeeff", "hex");

const TLS_PSK_OPTIONS = {
  ciphers: "PSK-AES128-GCM-SHA256",
  maxVersion: "TLSv1.2",
} as const;

const originalHttpsAgentOptions = { ...https.globalAgent.options };

function trustTlsPskUpstream(): void {
  Object.assign(https.globalAgent.options, {
    ...TLS_PSK_OPTIONS,
    pskCallback: () => ({ psk: TLS_PSK, identity: "test" }),
    checkServerIdentity: () => undefined,
  });
}

async function listenWithStalledTlsHandshakes(stalled: number): Promise<{
  port: number;
  connections: () => number;
  connected: (count: number) => Promise<void>;
  bodies: string[];
  destroy: () => void;
}> {
  const sockets = new Set<net.Socket>();
  const bodies: string[] = [];

  const app = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      bodies.push(body);
      response.end(`answered ${body}`);
    });
  });

  const tlsServer = tls.createServer({
    ...TLS_PSK_OPTIONS,
    pskCallback: () => TLS_PSK,
  });

  tlsServer.on("secureConnection", (socket) => app.emit("connection", socket));
  let connections = 0;

  const front = net.createServer((socket) => {
    connections += 1;
    front.emit("counted");
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);

    if (connections <= stalled) socket.resume();
    else tlsServer.emit("connection", socket);
  });

  const port = await listen(front);

  return {
    port,
    connections: () => connections,
    connected: async (count) => {
      while (connections < count) await once(front, "counted");
    },
    bodies,
    destroy: () => {
      for (const socket of sockets) socket.destroy();
    },
  };
}

function postThroughProxy(
  proxy: MachineAuthProxy,
  body: string,
): Promise<{ status: number | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${proxy.serverUrl}/api/v1/threads`,
      { method: "POST", agent: false },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, text }),
        );
        response.on("error", reject);
      },
    );

    request.on("error", reject);
    request.end(body);
  });
}

const responsesPath = SHARED_PROVIDER_BASE_PATH + RESPONSES_ROUTE;

const historyPath = SHARED_PROVIDER_BASE_PATH + HISTORY_ROUTE;

function codexHistory(turn: string): HistoryEntry {
  return historyEntry(
    Buffer.from(
      JSON.stringify({
        model: "codex",
        input: [
          { type: "message", content: "previous history ".repeat(5_000) },
          { type: "message", content: turn },
        ],
        stream: true,
      }),
    ),
  );
}

interface PoolUpload {
  socket: net.Socket;
  path: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

async function historyProxyFixture(
  respond: (upload: PoolUpload, response: http.ServerResponse) => void,
  onHandoffTiming?: Parameters<
    typeof startMachineAuthProxy
  >[0]["onHandoffTiming"],
) {
  const uploads: PoolUpload[] = [];

  const port = await listen(
    http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const upload = {
          socket: request.socket,
          path: request.url,
          headers: request.headers,
          body: Buffer.concat(chunks),
        };

        uploads.push(upload);
        respond(upload, response);
      });
    }),
  );

  const proxy = await startMachineAuthProxy({
    onHandoffTiming,
    serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
    serverUrl: `http://127.0.0.1:${port}`,
  });

  proxies.push(proxy);

  return {
    uploads,
    images: proxy.images!,
    stream(entry: HistoryEntry, extraHeaders?: Record<string, string>) {
      return fetch(proxy.serverUrl + responsesPath, {
        method: "POST",
        body: Buffer.from(entry.bytes),
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-encoding": "identity",
          "x-omnyo-account-pool-token": "fixture-token",
          ...extraHeaders,
          [HISTORY_HEADER]: "caller-marker",
          [HISTORY_ENCODING_HEADER]: "caller-encoding",
        },
      });
    },
    async send(entry: HistoryEntry) {
      const response = await this.stream(entry);

      return {
        status: response.status,
        marker: response.headers.get(HISTORY_HEADER),
        text: await response.text(),
      };
    },
  };
}

it("reports relay preparation and upload without request contents", async () => {
  const report = vi.fn();

  const fixture = await historyProxyFixture(
    (_, response) => response.end("ok"),
    report,
  );

  const before = Date.now();

  const response = await fixture.stream(codexHistory("private command"), {
    "session-id": "root",
  });

  expect(await response.text()).toBe("ok");
  expect(report).toHaveBeenCalledTimes(1);

  const timing = report.mock.calls[0]![0];

  expect(timing).toEqual({
    ingressAtMs: expect.any(Number),
    thread: null,
    phase: "full",
    preparedMs: expect.any(Number),
    sentMs: expect.any(Number),
  });
  expect(timing.ingressAtMs).toBeGreaterThanOrEqual(before);
  expect(timing.sentMs).toBeGreaterThanOrEqual(timing.preparedMs);
});

afterEach(async () => {
  vi.useRealTimers();

  for (const key of Object.keys(https.globalAgent.options)) {
    if (!(key in originalHttpsAgentOptions))
      delete (https.globalAgent.options as Record<string, unknown>)[key];
  }

  Object.assign(https.globalAgent.options, originalHttpsAgentOptions);
  https.globalAgent.destroy();
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
  await Promise.all(servers.splice(0).map(closeServer));
});

describe("startMachineAuthProxy", () => {
  it("sends a first-request image reference only for the matching credential and falls back once on a pre-dispatch miss", async () => {
    const fixture = await historyProxyFixture((upload, response) => {
      if (upload.path === historyPath)
        response.writeHead(409, { [HISTORY_HEADER]: HISTORY_MISS }).end();
      else response.writeHead(200).end("done");
    });

    const bytes = Buffer.alloc(70_000, 9);

    const entry = historyEntry(
      Buffer.from(
        JSON.stringify({
          image_url: "data:image/png;base64," + bytes.toString("base64"),
        }),
      ),
    );

    const image = {
      bytes,
      readyAtMs: Date.now(),
      ticket: "a".repeat(32),
      path: "photo.png",
    };

    fixture.images.staged("other-token", image);
    await fixture.send(entry);
    fixture.images.staged("fixture-token", image);
    expect((await fixture.send(entry)).text).toBe("done");
    await fixture.send(entry);
    expect(fixture.uploads.map((u) => u.path)).toEqual([
      responsesPath,
      historyPath,
      responsesPath,
      responsesPath,
    ]);
    expect([HISTORY_IMAGES, HISTORY_IMAGES_PACKED]).toContain(
      fixture.uploads[1]!.headers[HISTORY_HEADER],
    );
    expect(fixture.uploads[1]!.body.length).toBeLessThan(512);
    expect(fixture.uploads[2]!.body.equals(entry.bytes)).toBe(true);
  });
  it("strips reserved run authority from unscoped requests", async () => {
    let received: http.IncomingHttpHeaders | undefined;

    const upstream = http.createServer((request, response) => {
      received = request.headers;
      response.end();
    });

    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: { authorization: "Bearer synthetic-machine" },
    });

    proxies.push(proxy);
    expect(
      (
        await fetch(proxy.serverUrl, {
          headers: {
            "x-omnyo-run-id": "forged",
            "x-omnyo-run-principal-id": "forged",
            "x-omnyo-run-session-id": "forged",
            [OMNYO_RUN_TOKEN_HEADER]: "forged",
          },
        })
      ).status,
    ).toBe(200);
    expect(received?.authorization).toBe("Bearer synthetic-machine");

    for (const name of [
      "x-omnyo-run-id",
      "x-omnyo-run-principal-id",
      "x-omnyo-run-session-id",
      OMNYO_RUN_TOKEN_HEADER,
    ])
      expect(received?.[name]).toBeUndefined();
  });

  it("reuses exact model bytes after revalidation without crossing tokens or client versions", async () => {
    const body = JSON.stringify({ models: [{ slug: "test-model" }] });
    const digest = createHash("sha256").update(body).digest("hex");
    const seen: unknown[] = [];

    const upstream = http.createServer((request, response) => {
      const validator = request.headers["x-omnyo-models-digest"];
      seen.push(validator);
      response.setHeader("x-omnyo-models-digest", digest);
      response.setHeader("etag", '"test"');

      if (validator === digest) response.writeHead(204).end();
      else
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(body);
    });

    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://127.0.0.1:${port}`,
      serverHeaders: { authorization: "Bearer synthetic-machine" },
    });

    proxies.push(proxy);

    for (const [token, version] of [
      ["one", "1"],
      ["one", "1"],
      ["two", "1"],
      ["two", "2"],
    ] as const) {
      const response = await fetch(
        `${proxy.serverUrl}${SHARED_PROVIDER_BASE_PATH}/v1/models?client_version=${version}`,
        {
          headers: {
            "x-omnyo-account-pool-token": token,
            "x-omnyo-models-digest": "forged",
          },
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("x-omnyo-models-digest")).toBeNull();
      expect(response.headers.get("etag")).toBe('"test"');
      expect(await response.text()).toBe(body);
    }

    expect(seen).toEqual(["offer", digest, "offer", "offer"]);
  });

  it("normalizes provider bearer and API-key headers independently of machine authentication", async () => {
    const poolCredential = `run1.${randomUUID()}`;
    const received: http.IncomingHttpHeaders[] = [];

    const upstream = http.createServer((request, response) => {
      received.push(request.headers);
      response.end();
    });

    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: { authorization: "Bearer synthetic-machine" },
      runScope: {
        runId: "run-fixture",
        principalId: "actor-fixture",
        threadId: "thread-fixture",
        expiresAt: Date.now() + 60_000,
        authorizeRequest: ({ headers, target, method }) =>
          method === "GET" &&
          target === "/api/v1/plugins/account-pool/http/v1/models" &&
          headers["x-omnyo-account-pool-token"] === poolCredential,
      },
    });

    proxies.push(proxy);

    const variants: Array<Record<string, string>> = [
      { authorization: `Bearer ${poolCredential}` },
      { "x-api-key": poolCredential },
      { "x-omnyo-account-pool-token": poolCredential },
    ];

    for (const headers of variants) {
      expect(
        (
          await fetch(
            `${proxy.serverUrl}/api/v1/plugins/account-pool/http/v1/models`,
            {
              headers: {
                ...headers,
                [OMNYO_RUN_TOKEN_HEADER]: proxy.runToken ?? "",
              },
            },
          )
        ).status,
      ).toBe(200);
    }

    expect(received).toHaveLength(3);

    for (const headers of received) {
      expect(headers.authorization).toBe("Bearer synthetic-machine");
      expect(headers["x-omnyo-account-pool-token"]).toBe(poolCredential);
      expect(headers["x-api-key"]).toBeUndefined();
    }
  });
  it.runIf(process.platform === "darwin")(
    "accepts only the signed request from a Seatbelt child",
    async () => {
      const seen: string[] = [];

      const upstream = http.createServer((request, response) => {
        seen.push(request.url ?? "");
        response.writeHead(204).end();
      });

      const port = await listen(upstream);
      const target = "/api/v1/threads/fixture";

      const proxy = await startMachineAuthProxy({
        serverUrl: `http://localhost:${port}`,
        serverHeaders: {},
        runScope: {
          runId: "test-run",
          principalId: "test-member",
          threadId: "fixture",
          expiresAt: Date.now() + 60_000,
          authorizeRequest: (request) =>
            request.method === "GET" && request.target === target,
        },
      });

      proxies.push(proxy);
      const root = await mkdtemp(join(tmpdir(), "seatbelt-proxy-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const workspacePath = join(root, "workspace");
      await mkdir(workspacePath);

      const run = await createDarwinAgentSandbox({
        runId: "test-run",
        runRoot: root,
        workspacePath,
        proxyUrl: proxy.serverUrl,
        env: { OMNYO_RUN_TOKEN: proxy.runToken },
      });

      try {
        const child = spawnPortableOutputProcess({
          command: "/bin/sh",
          args: [
            "-c",
            [
              `request() { /usr/bin/curl --noproxy '*' -sS --max-time 5 -o /dev/null -w '%{http_code} ' "$@" "$OMNYO_SERVER_URL${target}"; }`,
              "request || exit 1",
              `printf 'X-Omnyo-Run-Token: %s\\n' "$OMNYO_RUN_TOKEN" | request -H @-`,
            ].join("\n"),
          ],
          env: run.env,
          sandbox: run.sandbox,
        });

        let output = "";
        child.stdout.on("data", (data: Buffer) => {
          output += data.toString();
        });
        child.stderr.resume();
        const [code] = await once(child, "close");
        expect(code).toBe(0);
        expect(output.trim()).toBe("403 204");
        expect(seen).toEqual([target]);
      } finally {
        await run.dispose();
      }
    },
  );

  it("requires a run token and authorizes method, exact target and body before using machine authority", async () => {
    const seen: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];

    const upstream = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        seen.push({ headers: request.headers, body });
        response.end("scoped");
      });
    });

    const port = await listen(upstream);

    const authorizeRequest = vi.fn<MachineAuthRunScope["authorizeRequest"]>(
      ({ method, target, body, upgrade }) =>
        method === "POST" &&
        target === "/api/v1/threads/thread-scoped/input" &&
        body.toString() === '{"text":"hello"}' &&
        !upgrade,
    );

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: { "x-omnyo-connect-machine": "synthetic-machine" },
      runScope: {
        runId: "run-scoped",
        principalId: "member-scoped",
        threadId: "thread-scoped",
        expiresAt: Date.now() + 60_000,
        authorizeRequest,
      },
    });

    proxies.push(proxy);

    if (!proxy.runToken) throw new Error("Missing run token");
    const target = `${proxy.serverUrl}/api/v1/threads/thread-scoped/input`;
    const headers = { [OMNYO_RUN_TOKEN_HEADER]: proxy.runToken };
    expect(
      (await fetch(target, { method: "POST", body: '{"text":"hello"}' }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(target, {
          method: "POST",
          headers: { [OMNYO_RUN_TOKEN_HEADER]: `${proxy.runToken}tampered` },
          body: '{"text":"hello"}',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${target}?actor=owner`, {
          method: "POST",
          headers,
          body: '{"text":"hello"}',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(target, {
          method: "POST",
          headers,
          body: '{"threadId":"another"}',
        })
      ).status,
    ).toBe(403);
    expect((await fetch(target, { headers })).status).toBe(403);
    expect(seen).toEqual([]);

    const response = await fetch(target, {
      method: "POST",
      headers: {
        ...headers,
        authorization: "synthetic-caller",
        cookie: "synthetic-cookie",
        "x-omnyo-gate-user-id": "local-owner",
        "x-omnyo-run-id": "foreign-run",
        "x-omnyo-caller-thread-id": "foreign-thread",
        "x-http-method-override": "DELETE",
      },
      body: '{"text":"hello"}',
    });

    expect(await response.text()).toBe("scoped");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers).toMatchObject({
      "x-omnyo-connect-machine": "synthetic-machine",
      "x-omnyo-run-id": "run-scoped",
      "x-omnyo-run-principal-id": "member-scoped",
      "x-omnyo-caller-thread-id": "thread-scoped",
    });

    for (const name of [
      OMNYO_RUN_TOKEN_HEADER,
      "authorization",
      "cookie",
      "x-omnyo-gate-user-id",
      "x-http-method-override",
    ])
      expect(seen[0]?.headers[name]).toBeUndefined();
  });

  it("rejects tokens from another listener and expired runs", async () => {
    const upstream = http.createServer((_request, response) => response.end());
    const port = await listen(upstream);

    const runScope = {
      runId: "run-scoped",
      principalId: "member-scoped",
      threadId: "thread-scoped",
      expiresAt: Date.now() + 60_000,
      authorizeRequest: () => true,
    };

    const first = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: {},
      runScope,
    });

    const second = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: {},
      runScope,
    });

    proxies.push(first, second);
    expect(
      (
        await fetch(second.serverUrl, {
          headers: { [OMNYO_RUN_TOKEN_HEADER]: first.runToken ?? "" },
        })
      ).status,
    ).toBe(403);
    vi.spyOn(Date, "now").mockReturnValue(runScope.expiresAt + 1);

    try {
      expect(
        (
          await fetch(first.serverUrl, {
            headers: { [OMNYO_RUN_TOKEN_HEADER]: first.runToken ?? "" },
          })
        ).status,
      ).toBe(403);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("revokes pending authorization before closing the listener", async () => {
    let upstreamRequests = 0;

    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });

    const port = await listen(upstream);
    let releaseAuthorization: (allowed: boolean) => void = () => undefined;
    let enteredAuthorization: () => void = () => undefined;

    const authorization = new Promise<boolean>((resolve) => {
      releaseAuthorization = resolve;
    });

    const entered = new Promise<void>((resolve) => {
      enteredAuthorization = resolve;
    });

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: {},
      runScope: {
        runId: "run-scoped",
        principalId: "member-scoped",
        threadId: "thread-scoped",
        expiresAt: Date.now() + 60_000,
        authorizeRequest: () => {
          enteredAuthorization();

          return authorization;
        },
      },
    });

    proxies.push(proxy);

    const response = fetch(proxy.serverUrl, {
      headers: { [OMNYO_RUN_TOKEN_HEADER]: proxy.runToken ?? "" },
    }).catch(() => undefined);

    await entered;
    await proxy.close();
    releaseAuthorization(true);
    await response;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(upstreamRequests).toBe(0);
    await proxy.close();
  });

  it("closes an active run connection at expiry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const upstream = http.createServer((_request, response) => {
      response.writeHead(200);
      response.write("waiting");
    });

    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: {},
      runScope: {
        runId: "run-scoped",
        principalId: "member-scoped",
        threadId: "thread-scoped",
        expiresAt: Date.now() + 1_000,
        authorizeRequest: () => true,
      },
    });

    proxies.push(proxy);

    const request = http.get(proxy.serverUrl, {
      headers: { [OMNYO_RUN_TOKEN_HEADER]: proxy.runToken ?? "" },
    });

    request.on("error", () => undefined);
    const [response] = await once(request, "response");
    response.on("error", () => undefined);
    response.resume();
    const closed = once(response, "close").catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
    expect(response.complete).toBe(false);
  });

  it("denies scoped upgrades even when a policy would allow an HTTP operation", async () => {
    let upgrades = 0;
    const upstream = http.createServer();
    upstream.on("upgrade", (_request, socket) => {
      upgrades += 1;
      socket.destroy();
    });
    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://localhost:${port}`,
      serverHeaders: {},
      runScope: {
        runId: "run-scoped",
        principalId: "member-scoped",
        threadId: "thread-scoped",
        expiresAt: Date.now() + 60_000,
        authorizeRequest: () => true,
      },
    });

    proxies.push(proxy);

    const status = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(proxy.serverUrl.replace("http:", "ws:"), {
        headers: { [OMNYO_RUN_TOKEN_HEADER]: proxy.runToken ?? "" },
      });

      socket.on("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      socket.on("error", reject);
    });

    expect(status).toBe(403);
    expect(upgrades).toBe(0);
  });
  it.each(["before headers", "during response", "during upload"])(
    "closes upstream when the client disconnects %s",
    async (phase) => {
      let upstreamResponse: http.ServerResponse | undefined;
      let upstreamSocket: net.Socket | undefined;
      let resolveReady: () => void = () => undefined;

      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });

      const upstream = http.createServer((request, response) => {
        upstreamResponse = response;
        upstreamSocket = request.socket;

        if (phase === "during response") {
          response.writeHead(200, { "content-length": 4 * 1024 * 1024 });
          response.write(Buffer.alloc(128 * 1024));
        } else if (phase === "during upload") {
          request.once("data", resolveReady);
        } else resolveReady();
      });

      const port = await listen(upstream);

      const proxy = await startMachineAuthProxy({
        serverUrl: `http://localhost:${port}`,
        serverHeaders: { "x-omnyo-connect-machine": "test-machine" },
      });

      proxies.push(proxy);

      const client = http.request(`${proxy.serverUrl}/models`, {
        method: phase === "during upload" ? "POST" : "GET",
        headers: phase === "during upload" ? { "content-length": 100_000 } : {},
      });

      client.on("error", () => undefined);
      client.on("response", (response) => response.once("data", resolveReady));

      if (phase === "during upload") client.write(Buffer.alloc(1024));
      else client.end();

      try {
        await ready;
        client.destroy();
        await expect
          .poll(() => upstreamSocket?.destroyed, { timeout: 1000 })
          .toBe(true);
        expect(() => upstreamResponse?.end("late response")).not.toThrow();
      } finally {
        client.destroy();
        upstreamResponse?.destroy();
        upstream.closeAllConnections();
      }
    },
  );

  it("preserves completed HTTP keepalive connections", async () => {
    let connections = 0;

    const upstream = http.createServer((_request, response) =>
      response.end("complete"),
    );

    upstream.on("connection", () => {
      connections += 1;
    });
    const port = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverUrl: `http://127.0.0.1:${port}`,
      serverHeaders: { "x-omnyo-connect-machine": "test-machine" },
    });

    proxies.push(proxy);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    try {
      for (let index = 0; index < 2; index += 1) {
        const body = await new Promise<string>((resolve, reject) => {
          http
            .get(`${proxy.serverUrl}/models`, { agent }, (response) => {
              let text = "";
              response.setEncoding("utf8");
              response.on("data", (chunk) => {
                text += chunk;
              });
              response.on("end", () => resolve(text));
              response.on("error", reject);
            })
            .on("error", reject);
        });

        expect(body).toBe("complete");
      }

      expect(connections).toBe(1);
    } finally {
      agent.destroy();
      upstream.closeAllConnections();
    }
  });

  it.each(["upstream", "client"])(
    "contains a %s connection reset after a WebSocket upgrade",
    async (resetSide) => {
      const upstream = net.createServer((socket) => {
        socket.once("data", () => {
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
          );
          socket.once("data", () => socket.resetAndDestroy());
        });
      });

      const upstreamConnected = once(upstream, "connection");
      const upstreamPort = await listen(upstream);

      const proxy = await startMachineAuthProxy({
        serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
        serverUrl: `http://127.0.0.1:${upstreamPort}`,
      });

      proxies.push(proxy);
      const proxyUrl = new URL(proxy.serverUrl);
      const client = net.connect(Number(proxyUrl.port), proxyUrl.hostname);

      try {
        await once(client, "connect");
        client.write(
          `GET /ws HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
        );
        await once(client, "data");
        const [upstreamSocket] = await upstreamConnected;
        const upstreamClosed = once(upstreamSocket, "close");
        const closed = once(client, "close");

        if (resetSide === "upstream") {
          client.write("trigger reset");
        } else {
          client.resetAndDestroy();
        }

        await Promise.all([closed, upstreamClosed]);
        expect(client.destroyed).toBe(true);
      } finally {
        client.destroy();
      }
    },
  );

  it.each(["resets", "closes"])(
    "fails the caller's response when the upstream connection %s mid-body",
    async (drop) => {
      let dropUpstream = () => {};

      const upstream = http.createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("data: first\n\n");
        dropUpstream = () => {
          if (drop === "resets") response.socket?.resetAndDestroy();
          else response.socket?.destroy();
        };
      });

      const upstreamPort = await listen(upstream);

      const proxy = await startMachineAuthProxy({
        serverHeaders: {},
        serverUrl: `http://127.0.0.1:${upstreamPort}`,
      });

      proxies.push(proxy);

      const response = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          http.get(`${proxy.serverUrl}/stream`, resolve).on("error", reject);
        },
      );

      const closed = new Promise<void>((resolve) =>
        response.on("close", resolve),
      );

      response.on("error", () => {});
      response.once("data", () => dropUpstream());
      response.resume();
      await closed;

      expect(response.complete).toBe(false);
    },
  );

  it("forwards HTTP requests to the configured origin with authentication and caller headers", async () => {
    const upstream = http.createServer((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/api/v1/threads?state=open");
      expect(request.headers["x-omnyo-connect-machine"]).toBe("bbcm_machine");
      expect(request.headers["x-request-id"]).toBe("request-1");
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        expect(body).toBe("payload");
        response.writeHead(201, { "x-upstream": "yes" }).end("created");
      });
    });

    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);

    const response = await fetch(
      `${proxy.serverUrl}/api/v1/threads?state=open`,
      {
        method: "POST",
        headers: {
          "x-omnyo-connect-machine": "caller-must-not-override",
          "x-request-id": "request-1",
        },
        body: "payload",
      },
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("x-upstream")).toBe("yes");
    await expect(response.text()).resolves.toBe("created");
  });

  it("forwards the first cold chunk before the caller finishes uploading", async () => {
    const first = codexHistory("session");
    const body = Buffer.from(first.bytes);
    let start!: () => void;

    const started = new Promise<void>((resolve) => {
      start = resolve;
    });

    const port = await listen(
      http.createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          start();
        });
        request.on("end", () => {
          response
            .writeHead(Buffer.concat(chunks).equals(body) ? 200 : 400, {
              [HISTORY_HEADER]: historyAck(first),
            })
            .end();
        });
      }),
    );

    const proxy = await startMachineAuthProxy({
      serverHeaders: {},
      serverUrl: "http://127.0.0.1:" + port,
    });

    proxies.push(proxy);

    const req = http.request(proxy.serverUrl + responsesPath, {
      method: "POST",
      headers: {
        "x-omnyo-account-pool-token": "test-session",
        "content-type": "application/json",
        "content-length": body.length,
      },
    });

    const completed = once(req, "response");
    req.write(body.subarray(0, 4096));

    const timer = setTimeout(
      () => req.destroy(new Error("first chunk stalled")),
      1500,
    );

    try {
      const [[response]] = await Promise.all([
        completed,
        started.then(() => req.end(body.subarray(4096))),
      ]);

      response.resume();
      expect(response.statusCode).toBe(200);
    } finally {
      clearTimeout(timer);
    }
  });

  it("reuses acknowledged Codex history and sends the original body once after a cache miss", async () => {
    let cached: HistoryEntry | undefined;
    const received: HistoryEntry[] = [];

    const proxy = await historyProxyFixture((upload, response) => {
      const entry =
        upload.path === historyPath
          ? decodeHistory(cached, upload.body)
          : historyEntry(upload.body);

      if (entry === null) {
        response.writeHead(409, { [HISTORY_HEADER]: HISTORY_MISS }).end();

        return;
      }

      cached = entry;
      received.push(entry);
      response
        .writeHead(200, {
          "content-type": "text/event-stream",
          [HISTORY_HEADER]: historyAck(entry),
        })
        .end("data: accepted\n\n");
    });

    const first = codexHistory("first");
    const second = codexHistory("different current turn");
    const third = codexHistory("after restart");

    for (const entry of [first, second])
      await expect(proxy.send(entry)).resolves.toEqual({
        status: 200,
        marker: null,
        text: "data: accepted\n\n",
      });

    cached = undefined;
    expect((await proxy.send(third)).status).toBe(200);
    expect(proxy.uploads.map(({ path }) => path)).toEqual([
      responsesPath,
      historyPath,
      historyPath,
      responsesPath,
    ]);
    expect(received.map(({ bytes }) => Buffer.from(bytes))).toEqual(
      [first, second, third].map(({ bytes }) => Buffer.from(bytes)),
    );

    const [full, delta, miss, retry] = proxy.uploads;
    expect(retry?.socket === miss?.socket).toBe(true);
    expect(full?.headers[HISTORY_HEADER]).toBe(HISTORY_OFFER);
    expect(full?.headers[HISTORY_ENCODING_HEADER]).toBeUndefined();
    expect(full?.headers["content-encoding"]).toBe("identity");
    expect(delta?.headers).toMatchObject({
      [HISTORY_HEADER]: HISTORY_OFFER,
      [HISTORY_ENCODING_HEADER]: "identity",
      "content-length": String(delta?.body.length),
      "content-type": "application/json; charset=utf-8",
      "x-omnyo-connect-machine": "bbcm_machine",
    });
    expect(delta?.headers["content-encoding"]).toBeUndefined();
    expect(delta?.body.length).toBeLessThan(256);
    expect(retry?.headers["content-encoding"]).toBe("identity");
    expect(retry?.body).toEqual(Buffer.from(third.bytes));
  });

  it("negotiates chunk reuse, sends one original on a cold miss, and respects a hub downgrade", async () => {
    const receiver = new HistoryChunks("receiver");
    onTestFinished(() => receiver.clear());

    const images = Array.from(
      { length: 4 },
      () =>
        "data:image/jpeg;base64," + randomBytes(128 * 1024).toString("base64"),
    );

    const turn = (label: string) =>
      historyEntry(
        Buffer.from(
          JSON.stringify({
            input: images.map((image_url) => ({ label, image_url })),
          }),
        ),
      );

    const accepted: string[] = [];
    let last: HistoryEntry | undefined;

    const fixture = await historyProxyFixture(async (upload, response) => {
      const marker = upload.headers[HISTORY_HEADER];

      const entry =
        upload.path === responsesPath
          ? historyEntry(upload.body)
          : marker === HISTORY_CHUNKS || marker === HISTORY_CHUNKS_PACKED
            ? await receiver.unpack(
                "thread",
                upload.body,
                marker === HISTORY_CHUNKS_PACKED,
              )
            : await unpackHistory(last, upload.body, marker === HISTORY_PACKED);

      if (!entry) {
        response.writeHead(409, { [HISTORY_HEADER]: HISTORY_MISS }).end();

        return;
      }

      accepted.push(entry.digest);
      last = entry;
      const supported = accepted.length <= 2;

      if (supported) receiver.remember("thread", entry);
      response
        .writeHead(200, {
          [HISTORY_HEADER]: historyAck(entry, supported),
        })
        .end();
    });

    const turns = ["a", "metadata changed", "after restart", "old hub"].map(
      turn,
    );

    for (const [i, entry] of turns.entries()) {
      if (i === 2) receiver.clear();
      expect((await fixture.send(entry)).status).toBe(200);
    }

    expect(accepted).toEqual(turns.map((entry) => entry.digest));
    expect(fixture.uploads).toHaveLength(5);
    const [seed, delta, miss, fallback, downgraded] = fixture.uploads;
    expect(seed?.headers[HISTORY_CHUNKS_HEADER]).toBe(HISTORY_CHUNKS);

    for (const upload of [delta, miss]) {
      expect(upload?.path).toBe(historyPath);
      expect([HISTORY_CHUNKS, HISTORY_CHUNKS_PACKED]).toContain(
        upload?.headers[HISTORY_HEADER],
      );
      expect(upload?.body.length).toBeLessThan(turns[0]!.bytes.length / 2);
    }

    expect(fallback?.body.equals(turns[2]!.bytes)).toBe(true);
    expect([HISTORY_CHUNKS, HISTORY_CHUNKS_PACKED]).not.toContain(
      downgraded?.headers[HISTORY_HEADER],
    );
  });

  it("keeps negotiating delta patches across interleaved requests and evicts only the missed base", async () => {
    const cached = new Map<string, HistoryEntry>();

    const proxy = await historyProxyFixture((upload, response) => {
      if (upload.path === historyPath) {
        const compressed = upload.headers[HISTORY_HEADER] === HISTORY_PACKED;

        void unpackHistory(
          (digest) => cached.get(digest),
          upload.body,
          compressed,
        ).then((entry) => {
          if (entry === null) {
            response.writeHead(409, { [HISTORY_HEADER]: HISTORY_MISS }).end();

            return;
          }

          cached.set(entry.digest, entry);
          response
            .writeHead(200, {
              "content-type": "text/event-stream",
              [HISTORY_HEADER]: historyAck(entry),
            })
            .end("data: accepted\n\n");
        });

        return;
      }

      const entry = historyEntry(upload.body);
      cached.set(entry.digest, entry);
      response
        .writeHead(200, {
          "content-type": "text/event-stream",
          [HISTORY_HEADER]: historyAck(entry),
        })
        .end("data: accepted\n\n");
    });

    const auxEntry = (turn: string) =>
      historyEntry(
        Buffer.from(
          JSON.stringify({
            model: "codex",
            input: [
              { type: "message", content: "auxiliary context ".repeat(5_000) },
              { type: "message", content: turn },
            ],
            stream: true,
          }),
        ),
      );

    const main1 = codexHistory("main-1");
    const aux1 = auxEntry("aux-1");
    const main2 = codexHistory("main-2");
    const main3 = codexHistory("main-3");
    const aux2 = auxEntry("aux-2");

    expect((await proxy.send(main1)).status).toBe(200);
    expect((await proxy.send(aux1)).status).toBe(200);
    expect((await proxy.send(main2)).status).toBe(200);

    cached.delete(main2.digest);
    expect((await proxy.send(main3)).status).toBe(200);
    expect((await proxy.send(aux2)).status).toBe(200);

    expect(proxy.uploads.map(({ path }) => path)).toEqual([
      responsesPath,
      responsesPath,
      historyPath,
      historyPath,
      responsesPath,
      historyPath,
    ]);
  });

  it("keeps negotiating after four acknowledged uploads with open response streams", async () => {
    const streams: http.ServerResponse[] = [];
    const responses: Response[] = [];
    const entry = codexHistory("stream");

    const proxy = await historyProxyFixture((_, response) => {
      streams.push(response);
      response.writeHead(200, {
        "content-type": "text/event-stream",
        [HISTORY_HEADER]: historyAck(entry),
      });
      response.write(": ready\n\n");
    });

    try {
      for (let i = 0; i < 5; i++) responses.push(await proxy.stream(entry));
      expect(proxy.uploads.map(({ path }) => path)).toEqual([
        responsesPath,
        ...Array<string>(4).fill(historyPath),
      ]);
    } finally {
      for (const stream of streams) stream.end();
      await Promise.all(responses.map((response) => response.text()));
    }
  });

  it("stops after one fallback even when the full request also returns a miss", async () => {
    let count = 0;

    const proxy = await historyProxyFixture((upload, response) => {
      if (++count === 1)
        response
          .writeHead(200, {
            [HISTORY_HEADER]: historyAck(historyEntry(upload.body)),
          })
          .end();
      else response.writeHead(409, { [HISTORY_HEADER]: HISTORY_MISS }).end();
    });

    await proxy.send(codexHistory("seed"));
    expect((await proxy.send(codexHistory("next"))).status).toBe(409);
    expect(proxy.uploads.map(({ path }) => path)).toEqual([
      responsesPath,
      historyPath,
      responsesPath,
    ]);
  });

  it("keeps full Codex bodies for an old hub without a history acknowledgment", async () => {
    const proxy = await historyProxyFixture((_upload, response) => {
      response.writeHead(200).end("accepted");
    });

    const first = codexHistory("first");
    const second = codexHistory("second");
    await proxy.send(first);
    await proxy.send(second);
    expect(proxy.uploads.map(({ path, body }) => [path, body])).toEqual([
      [responsesPath, Buffer.from(first.bytes)],
      [responsesPath, Buffer.from(second.bytes)],
    ]);
  });

  it.each([
    { status: 401, marker: HISTORY_MISS, expected: 401 },
    { status: 404, marker: HISTORY_MISS, expected: 404 },
    { status: 429, marker: HISTORY_MISS, expected: 429 },
    { status: 409, marker: "conflict", expected: 409 },
    { status: 503, marker: HISTORY_MISS, expected: 503 },
    { status: 0, marker: "", expected: 502 },
  ])(
    "does not resend a delta receiving status $status and marker $marker",
    async ({ status, marker, expected }) => {
      const proxy = await historyProxyFixture((upload, response) => {
        if (upload.path === historyPath) {
          if (status === 0) response.destroy();
          else response.writeHead(status, { [HISTORY_HEADER]: marker }).end();

          return;
        }

        response
          .writeHead(200, {
            [HISTORY_HEADER]: historyAck(historyEntry(upload.body)),
          })
          .end();
      });

      await proxy.send(codexHistory("establish baseline"));
      await expect(
        proxy.send(codexHistory("ambiguous request")),
      ).resolves.toEqual({
        status: expected,
        marker: null,
        text: "",
      });
      expect(proxy.uploads.map(({ path }) => path)).toEqual([
        responsesPath,
        historyPath,
      ]);

      await proxy.send(codexHistory("next independent request"));
      expect(proxy.uploads.map(({ path }) => path)).toEqual([
        responsesPath,
        historyPath,
        responsesPath,
      ]);
    },
  );

  it("streams multipart attachment bytes while adding the machine credential", async () => {
    const binary = new Uint8Array([0, 255, 1, 128, 42]);
    let resolveReceived: (() => void) | undefined;
    let rejectReceived: ((error: unknown) => void) | undefined;

    const received = new Promise<void>((resolve, reject) => {
      resolveReceived = resolve;
      rejectReceived = reject;
    });

    const upstream = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        void (async () => {
          expect(request.headers["x-omnyo-connect-machine"]).toBe(
            "bbcm_attachment_machine",
          );
          const contentType = request.headers["content-type"];
          expect(contentType).toMatch(/^multipart\/form-data; boundary=/u);

          const form = await new Response(Buffer.concat(chunks), {
            headers: { "content-type": contentType ?? "" },
          }).formData();

          const file = form.get("file");
          expect(file).toBeInstanceOf(File);

          if (!(file instanceof File)) {
            throw new Error("Expected proxied multipart file");
          }

          expect(file.name).toBe("payload.bin");
          expect(file.type).toBe("application/x-omnyo-test");
          expect(new Uint8Array(await file.arrayBuffer())).toEqual(binary);
          response.writeHead(201).end();
          resolveReceived?.();
        })().catch((error: unknown) => {
          response.writeHead(500).end();
          rejectReceived?.(error);
        });
      });
    });

    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_attachment_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);
    const form = new FormData();
    form.set(
      "file",
      new Blob([binary], { type: "application/x-omnyo-test" }),
      "payload.bin",
    );

    const response = await fetch(
      `${proxy.serverUrl}/api/v1/projects/proj_remote/attachments`,
      { body: form, method: "POST" },
    );

    await received;
    expect(response.status).toBe(201);
  });

  it("passes WebSocket upgrades through with machine authentication", async () => {
    const upstream = http.createServer();
    const websocketServer = new WebSocketServer({ noServer: true });
    upstream.on("upgrade", (request, socket, head) => {
      expect(request.headers["x-omnyo-connect-machine"]).toBe("bbcm_machine");
      websocketServer.handleUpgrade(request, socket, head, (websocket) => {
        websocketServer.emit("connection", websocket, request);
      });
    });
    websocketServer.on("connection", (socket) => {
      socket.on("message", (message: RawData) =>
        socket.send(message, () => socket.terminate()),
      );
    });
    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);

    const response = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(
        `${proxy.serverUrl.replace("http:", "ws:")}/ws/threads/thread-1/terminals/terminal-1`,
      );

      socket.once("open", () => socket.send("ping"));
      socket.once("message", (message: RawData) => {
        resolve(String(message));
        socket.terminate();
      });
      socket.once("error", reject);
    });

    expect(response).toBe("ping");
    websocketServer.close();
  });

  it("rejects absolute request targets and CONNECT without reaching upstream", async () => {
    let upstreamRequests = 0;

    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });

    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    const absoluteStatus = await new Promise<number | undefined>(
      (resolve, reject) => {
        const request = http.request(
          {
            host: proxyUrl.hostname,
            port: proxyUrl.port,
            path: "http://attacker.test/api/v1",
          },
          (response) => resolve(response.statusCode),
        );

        request.once("error", reject);
        request.end();
      },
    );

    const connectResponse = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(
        Number(proxyUrl.port),
        proxyUrl.hostname,
        () => {
          socket.write(
            "CONNECT attacker.test:443 HTTP/1.1\r\nHost: attacker.test:443\r\n\r\n",
          );
        },
      );

      socket.setEncoding("utf8");
      socket.once("data", (chunk) => resolve(String(chunk)));
      socket.once("error", reject);
    });

    expect(absoluteStatus).toBe(400);
    expect(connectResponse).toContain("405 Method Not Allowed");
    expect(upstreamRequests).toBe(0);
  });

  it("rejects browser-originated requests without reaching upstream", async () => {
    let upstreamRequests = 0;

    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });

    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);

    const browserHeaders: Array<Record<string, string>> = [
      { origin: "http://127.0.0.1:3009", "content-type": "text/plain" },
      { "sec-fetch-site": "cross-site" },
    ];

    for (const headers of browserHeaders) {
      const response = await fetch(`${proxy.serverUrl}/api/v1/threads`, {
        method: "POST",
        headers,
        body: "{}",
      });

      expect(response.status).toBe(403);
    }

    expect(upstreamRequests).toBe(0);

    const allowed = await fetch(`${proxy.serverUrl}/api/v1/threads`, {
      method: "POST",
      body: "{}",
    });

    expect(allowed.status).toBe(200);
    expect(upstreamRequests).toBe(1);
  });

  it("rejects a browser WebSocket handshake without reaching upstream", async () => {
    let upstreamUpgrades = 0;
    const upstream = http.createServer((_request, response) => response.end());
    upstream.on("upgrade", (_request, socket) => {
      upstreamUpgrades += 1;
      socket.destroy();
    });
    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    const handshake = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(
        Number(proxyUrl.port),
        proxyUrl.hostname,
        () => {
          socket.write(
            `GET /ws HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}\r\nSec-WebSocket-Version: 13\r\nOrigin: http://127.0.0.1:3009\r\n\r\n`,
          );
        },
      );

      socket.setEncoding("utf8");
      socket.once("data", (chunk) => resolve(String(chunk)));
      socket.once("error", reject);
    });

    expect(handshake).toContain("403 Forbidden");
    expect(upstreamUpgrades).toBe(0);
  });

  it.each([
    {
      name: "WebSocket upgrade",
      request: (host: string) =>
        `GET /ws HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://127.0.0.1:3009\r\n\r\n`,
      status: "403",
    },
    {
      name: "CONNECT",
      request: (host: string) =>
        `CONNECT example.com:443 HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
      status: "405",
    },
  ])(
    "contains a reset from a client whose $name it rejects",
    async ({ request, status }) => {
      const upstream = http.createServer((_request, response) =>
        response.end(),
      );

      const upstreamPort = await listen(upstream);

      const proxy = await startMachineAuthProxy({
        serverHeaders: {},
        serverUrl: `http://127.0.0.1:${upstreamPort}`,
      });

      proxies.push(proxy);
      const proxyUrl = new URL(proxy.serverUrl);
      const client = net.connect(Number(proxyUrl.port), proxyUrl.hostname);

      try {
        await once(client, "connect");
        const closed = once(client, "close");
        client.write(request(proxyUrl.host));
        const [response] = await once(client, "data");
        expect(String(response)).toContain(status);
        client.resetAndDestroy();
        await closed;
      } finally {
        client.destroy();
      }

      const after = await new Promise<number>((resolve, reject) => {
        http
          .get(`${proxy.serverUrl}/health`, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          })
          .on("error", reject);
      });

      expect(after).toBe(200);
    },
  );

  it("rejects a rebound public Host without reaching upstream", async () => {
    let upstreamRequests = 0;

    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });

    const upstreamPort = await listen(upstream);

    const proxy = await startMachineAuthProxy({
      serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
      serverUrl: `http://127.0.0.1:${upstreamPort}`,
    });

    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    async function statusForHost(host: string): Promise<number | undefined> {
      return await new Promise<number | undefined>((resolve, reject) => {
        const request = http.request(
          {
            host: proxyUrl.hostname,
            port: proxyUrl.port,
            path: "/api/v1/threads",
            headers: { host },
          },
          (response) => resolve(response.statusCode),
        );

        request.once("error", reject);
        request.end();
      });
    }

    expect(await statusForHost(`rebind.example:${proxyUrl.port}`)).toBe(403);
    expect(await statusForHost("127.0.0.1:1")).toBe(403);
    expect(upstreamRequests).toBe(0);

    for (const host of [
      `127.0.0.1:${proxyUrl.port}`,
      `localhost:${proxyUrl.port}`,
      `[::1]:${proxyUrl.port}`,
    ]) {
      expect(await statusForHost(host)).toBe(200);
    }

    expect(upstreamRequests).toBe(3);
  });

  it.each([
    ["/v1/messages", 16],
    ["/v1/responses", 256],
    ["/v1/responses/history", 32],
    ["/v1/responses/compact", 256],
  ] as const)(
    "refuses a known oversized Connect fallback for %s before writing",
    async (path, mib) => {
      const upstream = vi.fn(
        (_req: http.IncomingMessage, res: http.ServerResponse) =>
          res.end("unexpected"),
      );

      const port = await listen(http.createServer(upstream));

      const proxy = await startMachineAuthProxy({
        serverHeaders: { "x-omnyo-connect-machine": "synthetic" },
        routes: new MachineRoutes(),
        serverUrl: "http://127.0.0.1:" + port,
      });

      proxies.push(proxy);

      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          proxy.serverUrl + SHARED_PROVIDER_BASE_PATH + path,
          {
            method: "POST",
            headers: {
              connection: "close",
              "content-length": mib * 1024 * 1024 + 1,
              "x-omnyo-account-pool-token": "fixture",
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );

        req.on("error", reject);
        req.end();
      });

      expect(status).toBe(413);
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it("keeps Connect credentials off direct pool requests and only falls back before writing", async () => {
    trustTlsPskUpstream();
    const routes = new MachineRoutes();
    const directBodies: string[] = [];
    const directHeaders: http.IncomingHttpHeaders[] = [];
    const relayBodies: string[] = [];

    const relay = http.createServer((request, response) => {
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => relayBodies.push(chunk));
      request.on("end", () => response.end("relay"));
    });

    const direct = https.createServer(
      { ...TLS_PSK_OPTIONS, pskCallback: () => TLS_PSK },
      (request, response) => {
        directHeaders.push(request.headers);
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => directBodies.push(chunk));
        request.on("end", () => {
          if (directBodies.length > 1) response.destroy();
          else response.end("direct");
        });
      },
    );

    const [port, relayPort] = await Promise.all([
      listen(direct),
      listen(relay),
    ]);

    const serverHeaders = { "x-omnyo-connect-machine": "relay-fixture" };

    const select = async () => {
      const offer = routes.beginSession(
        {
          serverUrl: "https://relay.example.test",
          serverHeaders,
          hostKey: "fixture",
          logger: {
            debug: vi.fn(),
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
          },
        },
        async () =>
          new Response(null, {
            headers: { "x-omnyo-route-receipt": "receipt" },
          }),
      );

      await offer?.(
        new Headers({
          "x-omnyo-direct-origin": `https://127.0.0.1:${port}`,
          "x-omnyo-route-probe": "nonce",
          "x-omnyo-route-receipt": "receipt",
        }),
      );
    };

    const proxy = await startMachineAuthProxy({
      serverHeaders,
      routes,
      serverUrl: `http://127.0.0.1:${relayPort}`,
    });

    proxies.push(proxy);

    const post = (body: string) =>
      fetch(proxy.serverUrl + responsesPath, {
        method: "POST",
        body,
        headers: {
          "x-omnyo-account-pool-token": "pool-fixture",
          "x-omnyo-connect-machine": "forged",
        },
      });

    await select();
    expect(await (await post("first")).text()).toBe("direct");
    expect(directHeaders[0]?.authorization).toBe("Bearer fixture");
    expect(directHeaders[0]?.["x-omnyo-connect-machine"]).toBeUndefined();
    expect(directHeaders[0]?.["x-omnyo-account-pool-token"]).toBe(
      "pool-fixture",
    );
    expect((await post("uncertain")).status).toBe(502);
    expect(directBodies).toEqual(["first", "uncertain"]);
    expect(relayBodies).toEqual([]);
    expect(await (await post("after")).text()).toBe("relay");
    await select();
    expect(routes.direct?.target.port).toBe(String(port));
    await closeServer(direct);
    servers.splice(servers.indexOf(direct), 1);
    expect(await (await post("offline")).text()).toBe("relay");
    expect(relayBodies).toEqual(["after", "offline"]);
  });

  it("retries on a new connection when the upstream TLS handshake never finishes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    trustTlsPskUpstream();
    const upstream = await listenWithStalledTlsHandshakes(1);

    const proxy = await startMachineAuthProxy({
      serverHeaders: {},
      serverUrl: `https://127.0.0.1:${upstream.port}`,
    });

    proxies.push(proxy);

    try {
      const response = postThroughProxy(proxy, "payload");
      await upstream.connected(1);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(upstream.connections()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(response).resolves.toEqual({
        status: 200,
        text: "answered payload",
      });
      expect(upstream.connections()).toBe(2);
      expect(upstream.bodies).toEqual(["payload"]);
    } finally {
      upstream.destroy();
    }
  });

  it("answers 504 after three upstream TLS handshakes never finish", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    trustTlsPskUpstream();
    const upstream = await listenWithStalledTlsHandshakes(Infinity);

    const proxy = await startMachineAuthProxy({
      serverHeaders: {},
      serverUrl: `https://127.0.0.1:${upstream.port}`,
    });

    proxies.push(proxy);

    try {
      const response = postThroughProxy(proxy, "payload");

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await upstream.connected(attempt);
        await vi.advanceTimersByTimeAsync(10_000);
      }

      await expect(response).resolves.toEqual({ status: 504, text: "" });
      expect(upstream.connections()).toBe(3);
      expect(upstream.bodies).toEqual([]);
    } finally {
      upstream.destroy();
    }
  });

  it("rejects loudly when its loopback port cannot be bound", async () => {
    const occupied = net.createServer();
    const port = await listen(occupied);

    await expect(
      startMachineAuthProxy({
        serverHeaders: { "x-omnyo-connect-machine": "bbcm_machine" },
        port,
        serverUrl: "http://server.test",
      }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("lifts caller Authorization Bearer and x-api-key into x-omnyo-account-pool-token when run is undefined without clobbering hostKey", async () => {
    const seen: Array<{
      path: string | undefined;
      authorization: string | undefined;
      poolToken: string | string[] | undefined;
    }> = [];

    const port = await listen(
      http.createServer((request, response) => {
        seen.push({
          path: request.url,
          authorization: request.headers.authorization,
          poolToken: request.headers["x-omnyo-account-pool-token"],
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      }),
    );

    const proxy = await startMachineAuthProxy({
      serverHeaders: { authorization: "Bearer omnyodh_host_key" },
      serverUrl: `http://127.0.0.1:${port}`,
    });

    proxies.push(proxy);

    const claudeRes = await fetch(
      `${proxy.serverUrl}${SHARED_PROVIDER_BASE_PATH}/v1/messages`,
      {
        method: "POST",
        headers: {
          authorization: "bearer pool_token_from_bearer",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );

    expect(claudeRes.status).toBe(200);

    const apiKeyRes = await fetch(
      `${proxy.serverUrl}${SHARED_PROVIDER_BASE_PATH}/v1/models`,
      {
        headers: { "x-api-key": "pool_token_from_apikey" },
      },
    );

    expect(apiKeyRes.status).toBe(200);

    const explicitRes = await fetch(
      `${proxy.serverUrl}${SHARED_PROVIDER_BASE_PATH}/v1/models`,
      {
        headers: {
          authorization: "Bearer ignored_bearer",
          "x-omnyo-account-pool-token": "explicit_pool_token",
        },
      },
    );

    expect(explicitRes.status).toBe(200);

    const brokerRes = await fetch(
      `${proxy.serverUrl}/api/v1/broker/github-token`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer broker_caller_bearer",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );

    expect(brokerRes.status).toBe(200);

    const unrelatedRes = await fetch(`${proxy.serverUrl}/api/v1/threads`, {
      headers: { authorization: "Bearer unrelated_bearer" },
    });

    expect(unrelatedRes.status).toBe(200);

    expect(seen).toEqual([
      {
        path: `${SHARED_PROVIDER_BASE_PATH}/v1/messages`,
        authorization: "Bearer omnyodh_host_key",
        poolToken: "pool_token_from_bearer",
      },
      {
        path: `${SHARED_PROVIDER_BASE_PATH}/v1/models`,
        authorization: "Bearer omnyodh_host_key",
        poolToken: "pool_token_from_apikey",
      },
      {
        path: `${SHARED_PROVIDER_BASE_PATH}/v1/models`,
        authorization: "Bearer omnyodh_host_key",
        poolToken: "explicit_pool_token",
      },
      {
        path: "/api/v1/broker/github-token",
        authorization: "Bearer omnyodh_host_key",
        poolToken: undefined,
      },
      {
        path: "/api/v1/threads",
        authorization: "Bearer omnyodh_host_key",
        poolToken: undefined,
      },
    ]);
  });
});
