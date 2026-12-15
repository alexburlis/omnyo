import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { cpus, loadavg } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { WebSocket } from "ws";
import { TunnelSession } from "@omnyo/tunnel-client";
import { PROTOCOL_VERSION } from "@omnyo/tunnel-client/contract";
import { createTunnelRegistry } from "../relay/src/tunnel/registry.js";
import { openRelayDatabase } from "../relay/src/db.js";
import { DEFAULT_MAX_BUFFERED_MB } from "../relay/src/config.js";
import { sourceMigrationDirectories } from "../relay/src/migrations.js";
import {
  startTunnelHarness,
  HARNESS_ROUTING_KEY_HEADER,
  HARNESS_OWNER_HEADER,
} from "../relay/test/tunnel-harness.js";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import {
  HISTORY_ROUTE,
  RESPONSES_ROUTE,
} from "../../plugins/account-pool/src/history.js";
import { startMachineAuthProxy } from "../host-daemon/src/machine-auth-proxy.js";
import {
  PoolTelemetry,
  TELEMETRY_MIGRATION,
} from "../../plugins/account-pool/src/telemetry.js";
import { accountPoolConfigSchema } from "../../plugins/account-pool/src/contracts.js";
import { createHub } from "../../plugins/account-pool/src/hub.js";
import { HUB_TOKEN_HEADER } from "../../plugins/account-pool/src/parent-pool.js";
import {
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QUOTA_MIGRATIONS,
  QuotaStore,
} from "../../plugins/account-pool/src/store.js";

const relay = process.argv.includes("--relay");

const submitted = process.argv.includes("--submitted");

const stagedImages = new Map<string, Buffer>();

const mbps = Number(process.argv[2] ?? 0);

assert(mbps === 0 || mbps >= 50);

const mount = "/api/v1/plugins/account-pool/http";

const { api, harness } = createFakePluginHost({ pluginId: "account-pool" });

const db = new Database(":memory:");

for (const migration of QUOTA_MIGRATIONS) db.exec(migration);

db.exec(TELEMETRY_MIGRATION);

const telemetry = new PoolTelemetry(db);

const accounts = new AccountStore(api.storage.kv, api.experimental_secrets);

const hubTokens = new HubTokenStore(api.experimental_secrets, Date.now);

await accounts.add(
  {
    ownerUserId: "local-owner",
    audience: "personal",
    allowedUserIds: [],
    provider: "codex",
    kind: "api-key",
    label: "bench",
    email: null,
    accountUuid: null,
    subscriptionType: null,
    rateLimitTier: null,
    enabled: true,
    priority: 1,
  },
  { kind: "api-key", apiKey: "synthetic" },
);

let expected: Buffer;

let original: Buffer;

let calls = 0;

let bytes = 0;

let uploads = 0;

let forceMiss = false;

function receiver() {
  return createHub({
    accounts,
    telemetry,
    hubTokens,
    quotas: new QuotaStore(db),
    affinity: new PoolAffinityStore(db),
    getSettings: () => accountPoolConfigSchema.parse({}),
    fetch: async (_url, init) => {
      calls++;
      assert(init?.body instanceof ArrayBuffer);
      const wire = Buffer.from(init.body);

      const decoded =
        new Headers(init.headers).get("content-encoding") === "zstd"
          ? zstdDecompressSync(wire)
          : wire;

      assert(decoded.equals(expected), "provider content mismatch");

      return Response.json({ ok: true });
    },
  });
}

const hub = receiver();

const coldHub = receiver();

const stop = new AbortController();

const running = [hub.start(stop.signal), coldHub.start(stop.signal)];

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];

  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  bytes += body.length;
  uploads++;

  if (mbps) await delay((body.length * 8) / (mbps * 1000));

  const route = req.url!.slice(mount.length);
  assert(route === RESPONSES_ROUTE || route === HISTORY_ROUTE);

  if (route === RESPONSES_ROUTE)
    assert(body.equals(original), "changed full upload");
  const headers = new Headers();

  for (let i = 0; i < req.rawHeaders.length; i += 2)
    headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  headers.delete("content-length");

  const request = new Request("http://localhost" + req.url, {
    method: "POST",
    headers,
    body,
  });

  const response = await (forceMiss ? coldHub : hub).handle(
    request,
    "codex",
    route,
    submitted
      ? async (identity, ticket) => {
          assert.equal(identity.hostId, "bench");
          assert.equal(identity.actorUserId, "local-owner");

          return forceMiss ? null : (stagedImages.get(ticket) ?? null);
        }
      : undefined,
  );

  res
    .writeHead(response.status, Object.fromEntries(response.headers))
    .end(Buffer.from(await response.arrayBuffer()));
});

server.listen(0, "127.0.0.1");

await once(server, "listening");

const address = server.address();

assert(address && typeof address !== "string");

async function loopbackRelay(origin: string) {
  const database = openRelayDatabase(":memory:", sourceMigrationDirectories());

  const registry = createTunnelRegistry({
    database,
    log: { info() {}, warn: console.warn, error: console.error },
    maxBufferedBytes: DEFAULT_MAX_BUFFERED_MB * 1024 * 1024,
  });

  const bridge = await startTunnelHarness(registry);
  const serverUrl = "http://127.0.0.1:" + bridge.port;
  const serverHeaders = { [HARNESS_ROUTING_KEY_HEADER]: "fixture" };

  const tunnel = new WebSocket(
    "ws://127.0.0.1:" + bridge.port + "/__tunnel?v=" + PROTOCOL_VERSION,
    {
      headers: { ...serverHeaders, [HARNESS_OWNER_HEADER]: "server:fixture" },
      perMessageDeflate: false,
    },
  );

  await once(tunnel, "open");

  const session = new TunnelSession({
    tunnel,
    log: { warn: console.warn },
    resolveOrigin: () => ({
      kind: "ok",
      resolved: { origin, publicOrigin: serverUrl },
    }),
  });

  session.start();

  return {
    serverUrl,
    serverHeaders,
    async close() {
      registry.closeAll(1001, "done");
      await bridge.close();
      database.close();
    },
  };
}

const origin = "http://127.0.0.1:" + address.port;

const bridge = relay ? await loopbackRelay(origin) : undefined;

const proxy = await startMachineAuthProxy(
  bridge ?? { serverHeaders: {}, serverUrl: origin },
);

function image(bytes: number) {
  return (
    "data:image/png;base64," +
    createHash("shake256", { outputLength: bytes })
      .update(String(bytes))
      .digest("base64")
  );
}

const retained = image(9 * 1024 * 1024);

const next = image(1152 * 1024);

const input = [{ type: "input_image", image_url: retained }];

if (submitted) {
  for (const [i, url] of [retained, next].entries())
    stagedImages.set(
      String(i + 1).padStart(32, "0"),
      Buffer.from(url.split(",")[1]!, "base64"),
    );
}

function offerImage(token: string, id: number) {
  const ticket = id.toString(16).padStart(32, "0");
  const bytes = stagedImages.get(ticket)!;
  assert(proxy.images);
  proxy.images.staged(token, {
    readyAtMs: Date.now(),
    ticket,
    path: "fixture.png",
    bytes,
  });
}

const cases = ["cold", "text", "image", "miss"].map((name) => {
  if (name === "image") input.push({ type: "input_image", image_url: next });

  const json = Buffer.from(
    JSON.stringify({
      model: "fixture",
      turn: name,
      input: [
        {
          role: "user",
          content: [...input, { type: "input_text", text: name.repeat(2048) }],
        },
      ],
    }),
  );

  return { name, json, zstd: zstdCompressSync(json) };
});

console.log(
  JSON.stringify({
    node: process.version,
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    load: loadavg(),
    mbps,
    relay,
    submitted,
  }),
);

try {
  for (let round = -1; round < 5; round++) {
    for (const encoding of ["identity", "zstd"]) {
      const token = await hubTokens.forRun({
        actorUserId: "local-owner",
        hostId: "bench",
        provider: "codex",
        sessionId: encoding + round,
      });

      const stagedToken = submitted
        ? await hubTokens.forRun({
            actorUserId: "local-owner",
            hostId: "bench",
            provider: "codex",
            sessionId: encoding + round + "-staged",
          })
        : token;

      for (const { name, json, zstd } of cases) {
        expected = json;
        forceMiss = name === "miss";
        const body = encoding === "zstd" ? zstd : json;
        original = body;

        for (const reuse of round % 2 ? [true, false] : [false, true]) {
          calls = bytes = uploads = 0;

          const headers = new Headers({
            "content-type": "application/json",
            "content-encoding": encoding,
          });

          if (submitted) {
            headers.set(HUB_TOKEN_HEADER, reuse ? stagedToken : token);
          } else if (reuse) headers.set(HUB_TOKEN_HEADER, token);
          else headers.set("authorization", "Bearer " + token);

          const cpu = process.cpuUsage();
          const start = performance.now();

          if (submitted && reuse && (name === "cold" || name === "image"))
            offerImage(stagedToken, name === "cold" ? 1 : 2);

          const response = await fetch(
            proxy.serverUrl + mount + RESPONSES_ROUTE,
            { method: "POST", headers, body },
          );

          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), { ok: true });
          const ms = performance.now() - start;
          const spent = process.cpuUsage(cpu);
          assert.equal(calls, 1);
          assert.equal(uploads, (reuse || submitted) && forceMiss ? 2 : 1);

          if (submitted && reuse && (name === "cold" || name === "image"))
            assert(bytes < 4096, "image bytes crossed the relay");
          else if (
            (reuse || submitted) &&
            (name === "text" || name === "image")
          )
            assert(bytes < body.length / 2);
          else assert(bytes >= body.length);

          if (round >= 0)
            console.log(
              JSON.stringify({
                round,
                encoding,
                name,
                reuse,
                bytes,
                uploads,
                calls,
                ms,
                cpuMs: (spent.user + spent.system) / 1000,
              }),
            );
        }
      }
    }
  }

  const measurements = db
    .prepare("SELECT count(*) as count FROM pool_measurements")
    .get();

  assert.deepEqual(measurements, { count: 96 });
  console.log(
    JSON.stringify({ load: loadavg(), completed: true, measurements }),
  );
} finally {
  await proxy.close();
  await bridge?.close();
  server.close();
  stop.abort();
  await Promise.all(running);
  db.close();
  await harness.lifecycle.dispose();
}
