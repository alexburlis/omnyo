/** Compare local WebSocket write delays against an optional second registry. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpus, loadavg } from "node:os";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { decodeFrame, encodeFrame } from "@omnyo/tunnel-client/contract";
import { openRelayDatabase } from "../src/db.js";
import { sourceMigrationDirectories } from "../src/migrations.js";
import { createTunnelRegistry } from "../src/tunnel/registry.js";

const payload = createHash("shake256", { outputLength: 4 * 1024 * 1024 })
  .update("upload")
  .digest();

const expected = createHash("sha256").update(payload).digest("hex");

const chunkSize = 16 * 1024;

const database = openRelayDatabase(":memory:", sourceMigrationDirectories());

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });

const cleanup: (() => void)[] = [];

async function connect(label: string, create: typeof createTunnelRegistry) {
  const registry = create({
    database,
    log: { info() {}, warn: console.warn, error: console.error },
    maxBufferedBytes: 64 * 1024 * 1024,
  });

  const address = server.address();
  assert(address && typeof address !== "string");
  const connection = once(server, "connection");
  const peer = new WebSocket("ws://127.0.0.1:" + address.port);
  const [[socket]] = await Promise.all([connection, once(peer, "open")]);
  assert(socket instanceof WebSocket);
  cleanup.push(() => {
    registry.closeAll(1001, "done");
    peer.terminate();
    socket.terminate();
  });

  let delayMs = 0;
  let pending = 0;
  let peak = 0;
  const send = socket.send.bind(socket);
  socket.send = (data: unknown, done?: unknown) => {
    assert(data instanceof Uint8Array && typeof done === "function");

    if (decodeFrame(data).type !== "body-chunk")
      return send(data, (err) => done(err));
    peak = Math.max(peak, ++pending);
    send(data, (err) => {
      const notify = () => {
        pending--;
        done(err);
      };

      if (delayMs) setTimeout(notify, delayMs);
      else notify();
    });
  };

  let digest = createHash("sha256");
  peer.on("message", (value) => {
    assert(Buffer.isBuffer(value));
    const frame = decodeFrame(value);

    if (frame.type === "body-chunk") digest.update(frame.data);
    else if (frame.type === "body-end") {
      const checksum = digest.digest("hex");
      digest = createHash("sha256");
      peer.send(
        encodeFrame({
          type: "resp-head",
          streamId: frame.streamId,
          status: 204,
          headers: [["x-checksum", checksum]],
        }),
      );
    } else assert.equal(frame.type, "open-http");
  });
  registry.attach({
    routingKey: label,
    owner: { kind: "server", serverId: label },
    protocolVersion: 1,
    socket,
  });

  return async (delay: number) => {
    delayMs = delay;
    peak = 0;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < payload.length; i += chunkSize)
          controller.enqueue(payload.subarray(i, i + chunkSize));
        controller.close();
      },
    });

    const start = performance.now();

    const response = await registry.openHttpStream({
      routingKey: label,
      ownerUserId: label,
      expectedOwner: null,
      target: null,
      grant: { kind: "anonymous" },
      signal: AbortSignal.timeout(10000),
      method: "POST",
      path: "/upload",
      headers: [],
      body,
    });

    assert.equal(response.status, 204);
    assert.equal(response.headers.get("x-checksum"), expected);
    const ms = performance.now() - start;
    assert.equal(pending, 0);
    assert.equal(registry.stats().tunnelBacklogBytes, 0);
    assert.equal(registry.stats().visitorStreams, 0);

    return { label, delayMs, peak, ms };
  };
}

try {
  await once(server, "listening");
  const runs = [await connect("candidate", createTunnelRegistry)];

  if (process.argv[2]) {
    const baseline = await import(pathToFileURL(process.argv[2]).href);
    assert.notEqual(baseline.createTunnelRegistry, createTunnelRegistry);
    runs.push(await connect("baseline", baseline.createTunnelRegistry));
  }

  const rows = [];
  const before = loadavg()[0];

  for (const delay of [0, 1]) {
    for (let i = 0; i <= 5; i++) {
      for (const run of runs) {
        const row = await run(delay);

        if (i) rows.push({ round: i, ...row });
      }

      runs.reverse();
    }
  }

  console.log(
    JSON.stringify({
      node: process.version,
      cores: cpus().length,
      before,
      after: loadavg()[0],
      bytes: payload.length,
      chunkSize,
      rows,
    }),
  );
} finally {
  for (const close of cleanup) close();
  server.close();
  database.close();
}
