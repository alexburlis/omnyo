import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRelayAuth } from "../auth/index.js";
import { parseRelayConfig } from "../config.js";
import { CLIENT_IP_HEADER, type RelayLogger } from "../contracts.js";
import { type RelayDatabase, openRelayDatabase } from "../db.js";
import {
  createPublicAssetStore,
  type PublicAssetStore,
} from "../gate/public-asset-store.js";
import { sourceMigrationDirectories } from "../migrations.js";
import { createRelayRateLimiters } from "../rate-limit.js";
import { createTunnelRegistry } from "../tunnel/registry.js";
import { createAccountApp } from "./routes.js";

const APP_URL = "https://relay.test";

const BASE_PATH = `${APP_URL}/api/internal/public-assets`;

const VALID_TOKEN = "b".repeat(64);

const silent: RelayLogger = { info() {}, warn() {}, error() {} };

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  tempDirs.push(dir);

  return dir;
}

function buildAccountHarness(options: { uploadToken?: string } = {}): {
  database: RelayDatabase;
  publicAssets: PublicAssetStore;
  account: ReturnType<typeof createAccountApp>;
} {
  const now = Date.now;
  const dataDir = makeTempDir("omnyo-acct-pub-");

  const config = parseRelayConfig({
    BASE_DOMAIN: "relay.test",
    APP_URL,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_CLIENT_ID: "test-client",
    GITHUB_CLIENT_SECRET: randomBytes(16).toString("hex"),
    DATABASE_PATH: ":memory:",
    PORT: "0",
    HEALTH_PORT: "0",
    RELAY_CLIENT_IP_SOURCE: "xff-rightmost",
    ...(options.uploadToken === undefined
      ? {}
      : { PUBLIC_ASSET_UPLOAD_TOKEN: options.uploadToken }),
  });

  const database = openRelayDatabase(":memory:", sourceMigrationDirectories(), now);
  const publicAssets = createPublicAssetStore({ dataDir });

  const account = createAccountApp({
    config,
    database,
    tunnels: createTunnelRegistry({
      database,
      log: silent,
      maxBufferedBytes: config.maxBufferedBytes,
      now,
    }),
    revocations: { record() {} },
    rateLimits: createRelayRateLimiters(now),
    auth: createRelayAuth(config, database).service,
    log: silent,
    now,
    publicAssets,
  });

  return { database, publicAssets, account };
}

let activeDb: RelayDatabase | null = null;

beforeEach(() => {
  activeDb = null;
});

afterEach(() => {
  if (activeDb !== null) {
    activeDb.close();
    activeDb = null;
  }

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("public asset upload routes", () => {
  it("returns 404 when PUBLIC_ASSET_UPLOAD_TOKEN is unset", async () => {
    const harness = buildAccountHarness();
    activeDb = harness.database;

    const response = await harness.account.fetch(
      new Request(`${BASE_PATH}/missing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${VALID_TOKEN}`,
        },
        body: JSON.stringify({ files: ["app-A1.js"] }),
      }),
    );

    expect(response.status).toBe(404);
  });

  it("rejects missing/wrong bearer tokens with 401 and rate-limits after 20 failures", async () => {
    const harness = buildAccountHarness({ uploadToken: VALID_TOKEN });
    activeDb = harness.database;

    const missingAuth = await harness.account.fetch(
      new Request(`${BASE_PATH}/missing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.10",
        },
        body: JSON.stringify({ files: ["app-A1.js"] }),
      }),
    );

    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers.get("www-authenticate")).toBe("Bearer");

    for (let attempt = 0; attempt < 19; attempt += 1) {
      const bad = await harness.account.fetch(
        new Request(`${BASE_PATH}/missing`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${"x".repeat(64)}`,
            [CLIENT_IP_HEADER]: "198.51.100.10",
          },
          body: JSON.stringify({ files: ["app-A1.js"] }),
        }),
      );

      expect(bad.status).toBe(401);
    }

    const limited = await harness.account.fetch(
      new Request(`${BASE_PATH}/missing`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${"x".repeat(64)}`,
          [CLIENT_IP_HEADER]: "198.51.100.10",
        },
        body: JSON.stringify({ files: ["app-A1.js"] }),
      }),
    );

    expect(limited.status).toBe(429);
  });

  it("bypasses global 64 KiB body limit for asset uploads without relaxing /api/account/* limits", async () => {
    const harness = buildAccountHarness({ uploadToken: VALID_TOKEN });
    activeDb = harness.database;

    const largeRaw = Buffer.from(`console.log("${"z".repeat(100 * 1024)}");`, "utf8");

    const uploadRes = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/big-chunk-Ab12.js`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${VALID_TOKEN}`,
          "content-length": String(largeRaw.byteLength),
        },
        body: new Uint8Array(largeRaw),
      }),
    );

    expect(uploadRes.status).toBe(200);
    expect(await uploadRes.json()).toEqual({
      ok: true,
      filename: "big-chunk-Ab12.js",
      rawBytes: largeRaw.byteLength,
      hasBr: false,
      hasGz: false,
    });

    const oversizedAccountBody = JSON.stringify({
      deviceCode: "unknown-device",
      pad: "a".repeat(100 * 1024),
    });

    const pollRes = await harness.account.fetch(
      new Request(`${APP_URL}/api/account/link/poll`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(oversizedAccountBody)),
        },
        body: oversizedAccountBody,
      }),
    );

    expect(pollRes.status).toBe(413);
  });

  it("executes full delta upload flow and validates filenames, brotli payloads, and missing assets", async () => {
    const harness = buildAccountHarness({ uploadToken: VALID_TOKEN });
    activeDb = harness.database;

    const authHeaders = {
      authorization: `Bearer ${VALID_TOKEN}`,
    };

    const missingRes = await harness.account.fetch(
      new Request(`${BASE_PATH}/missing`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          files: ["app-Live123.js", "chunk-Live123.js", "font-Live123.woff2"],
        }),
      }),
    );

    expect(missingRes.status).toBe(200);
    expect(await missingRes.json()).toEqual({
      missing: ["app-Live123.js", "chunk-Live123.js", "font-Live123.woff2"],
      present: 0,
      manifestCount: 0,
    });

    const entryRaw = Buffer.from('console.log("live-entry");', "utf8");
    const entryBr = brotliCompressSync(entryRaw);
    const chunkRaw = Buffer.from('export const x = "chunk";', "utf8");
    const chunkBr = brotliCompressSync(chunkRaw);
    const fontRaw = Buffer.from("woff2-data", "utf8");

    const putEntry = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/app-Live123.js`, {
        method: "PUT",
        headers: { ...authHeaders, "x-omnyo-precompressed": "br" },
        body: new Uint8Array(entryBr),
      }),
    );

    expect(putEntry.status).toBe(200);
    expect(await putEntry.json()).toEqual({
      ok: true,
      filename: "app-Live123.js",
      rawBytes: entryRaw.byteLength,
      hasBr: true,
      hasGz: true,
    });

    const putFont = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/font-Live123.woff2`, {
        method: "PUT",
        headers: authHeaders,
        body: new Uint8Array(fontRaw),
      }),
    );

    expect(putFont.status).toBe(200);

    const premManifest = await harness.account.fetch(
      new Request(`${BASE_PATH}/manifests`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          entryAsset: "app-Live123.js",
          files: ["app-Live123.js", "chunk-Live123.js", "font-Live123.woff2"],
        }),
      }),
    );

    expect(premManifest.status).toBe(400);
    expect(await premManifest.json()).toEqual({
      error: "missing-assets",
      missing: ["chunk-Live123.js"],
    });

    for (const badName of ["..%2Fsecret.js", "app-Live123.js.br", "app.js.map"]) {
      const badFile = await harness.account.fetch(
        new Request(`${BASE_PATH}/files/${badName}`, {
          method: "PUT",
          headers: authHeaders,
          body: new Uint8Array(entryRaw),
        }),
      );

      expect(badFile.status).toBe(400);
    }

    const badPrecompressed = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/chunk-Live123.js`, {
        method: "PUT",
        headers: { ...authHeaders, "x-omnyo-precompressed": "zstd" },
        body: new Uint8Array(chunkRaw),
      }),
    );

    expect(badPrecompressed.status).toBe(400);

    const badBrotli = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/chunk-Live123.js`, {
        method: "PUT",
        headers: { ...authHeaders, "x-omnyo-precompressed": "br" },
        body: new Uint8Array([0x00, 0xff, 0xaa]),
      }),
    );

    expect(badBrotli.status).toBe(400);

    const putChunk = await harness.account.fetch(
      new Request(`${BASE_PATH}/files/chunk-Live123.js`, {
        method: "PUT",
        headers: { ...authHeaders, "x-omnyo-precompressed": "br" },
        body: new Uint8Array(chunkBr),
      }),
    );

    expect(putChunk.status).toBe(200);

    const commitRes = await harness.account.fetch(
      new Request(`${BASE_PATH}/manifests`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          entryAsset: "app-Live123.js",
          files: ["app-Live123.js", "chunk-Live123.js", "font-Live123.woff2"],
        }),
      }),
    );

    expect(commitRes.status).toBe(200);
    expect(await commitRes.json()).toEqual({
      ok: true,
      entryAsset: "app-Live123.js",
      fileCount: 3,
      manifestCount: 1,
    });

    const missingAfter = await harness.account.fetch(
      new Request(`${BASE_PATH}/missing`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          files: ["app-Live123.js", "chunk-Live123.js", "new-chunk.js"],
        }),
      }),
    );

    expect(missingAfter.status).toBe(200);
    expect(await missingAfter.json()).toEqual({
      missing: ["new-chunk.js"],
      present: 2,
      manifestCount: 1,
    });

    const servedBr = harness.publicAssets.serve(
      new Request("https://assets.relay.test/assets/app-Live123.js", {
        headers: { "accept-encoding": "br" },
      }),
      new URL("https://assets.relay.test/assets/app-Live123.js"),
    );

    expect(servedBr.status).toBe(200);
    expect(servedBr.headers.get("content-encoding")).toBe("br");
    expect(
      brotliDecompressSync(Buffer.from(await servedBr.arrayBuffer())),
    ).toEqual(entryRaw);

    const servedGzip = harness.publicAssets.serve(
      new Request("https://assets.relay.test/assets/app-Live123.js", {
        headers: { "accept-encoding": "gzip" },
      }),
      new URL("https://assets.relay.test/assets/app-Live123.js"),
    );

    expect(servedGzip.status).toBe(200);
    expect(servedGzip.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await servedGzip.arrayBuffer()))).toEqual(
      entryRaw,
    );

    const servedFont = harness.publicAssets.serve(
      new Request("https://assets.relay.test/assets/font-Live123.woff2", {
        headers: { "accept-encoding": "br, gzip" },
      }),
      new URL("https://assets.relay.test/assets/font-Live123.woff2"),
    );

    expect(servedFont.status).toBe(200);
    expect(servedFont.headers.get("content-encoding")).toBeNull();
    expect(Buffer.from(await servedFont.arrayBuffer())).toEqual(fontRaw);

    const htmlRes = await harness.publicAssets.rewriteHtmlIfMatched(
      new Response(
        '<!doctype html><html><head><meta name="omnyo-asset-cdn-compat" content="1"><script type="module" crossorigin src="/assets/app-Live123.js"></script><script>var u=["/assets/chunk-Live123.js"];</script></head></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      ),
      "https://assets.relay.test",
    );

    expect(htmlRes.headers.get("x-omnyo-asset-cdn")).toBe("hit");
    const rewrittenHtml = await htmlRes.text();

    expect(rewrittenHtml).toContain(
      "https://assets.relay.test/assets/app-Live123.js",
    );
    expect(rewrittenHtml).toContain(
      "https://assets.relay.test/assets/chunk-Live123.js",
    );
  });
});
