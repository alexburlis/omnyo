import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { cpus, loadavg } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import {
  HISTORY_ROUTE,
  RESPONSES_ROUTE,
} from "../../plugins/account-pool/src/history.js";
import { startMachineAuthProxy } from "../host-daemon/src/machine-auth-proxy.js";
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

const mbps = Number(process.argv[2] ?? 0);

assert(mbps === 0 || mbps >= 50);

const mount = "/api/v1/plugins/account-pool/http";

const { api, harness } = createFakePluginHost({ pluginId: "account-pool" });

const db = new Database(":memory:");

for (const migration of QUOTA_MIGRATIONS) db.exec(migration);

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
  );

  res
    .writeHead(response.status, Object.fromEntries(response.headers))
    .end(Buffer.from(await response.arrayBuffer()));
});

server.listen(0, "127.0.0.1");

await once(server, "listening");

const address = server.address();

assert(address && typeof address !== "string");

const proxy = await startMachineAuthProxy({
  serverHeaders: {},
  serverUrl: "http://127.0.0.1:" + address.port,
});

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

          if (reuse) headers.set(HUB_TOKEN_HEADER, token);
          else headers.set("authorization", "Bearer " + token);

          const cpu = process.cpuUsage();
          const start = performance.now();

          const response = await fetch(
            proxy.serverUrl + mount + RESPONSES_ROUTE,
            { method: "POST", headers, body },
          );

          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), { ok: true });
          const ms = performance.now() - start;
          const spent = process.cpuUsage(cpu);
          assert.equal(calls, 1);
          assert.equal(uploads, reuse && forceMiss ? 2 : 1);

          if (reuse && (name === "text" || name === "image"))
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

  console.log(JSON.stringify({ load: loadavg(), completed: true }));
} finally {
  await proxy.close();
  server.close();
  stop.abort();
  await Promise.all(running);
  db.close();
  await harness.lifecycle.dispose();
}
