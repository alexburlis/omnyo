import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import {
  parseUploadArgs,
  uploadRelayPublicAssets,
} from "./upload-relay-public-assets.mjs";

const TOKEN = "c".repeat(64);

async function makeFixtureDist(baseDir) {
  const distDir = join(baseDir, "package", "app", "dist");
  const assetsDir = join(distDir, "assets");

  await mkdir(assetsDir, { recursive: true });
  await writeFile(
    join(distDir, "index.html"),
    '<!doctype html><html><head><script type="module" crossorigin src="/assets/app-Test123.js"></script></head></html>',
  );

  const appRaw = Buffer.from('console.log("app");', "utf8");
  const chunkRaw = Buffer.from('export const a = 1;', "utf8");
  const fontRaw = Buffer.from("woff2-bytes", "utf8");

  await writeFile(join(assetsDir, "app-Test123.js"), appRaw);
  await writeFile(
    join(assetsDir, "app-Test123.js.br"),
    brotliCompressSync(appRaw),
  );
  await writeFile(join(assetsDir, "app-Test123.js.map"), "{}");
  await writeFile(join(assetsDir, "existing-Chunk1.js"), chunkRaw);
  await writeFile(join(assetsDir, "font-Raw1.woff2"), fontRaw);

  return { distDir, appRaw, fontRaw };
}

test("parseUploadArgs validates required flags and excludes token flags", () => {
  assert.throws(() => parseUploadArgs([]), /Specify exactly one/u);
  assert.throws(
    () => parseUploadArgs(["--dist", "/a", "--tarball", "/b.tgz"]),
    /Specify exactly one/u,
  );
  assert.throws(
    () => parseUploadArgs(["--dist", "/a", "--concurrency", "99"]),
    /--concurrency/u,
  );

  const parsed = parseUploadArgs(
    ["--dist", "./dist", "--relay-url", "https://stg.omnyo.link/path"],
    {},
  );

  assert.equal(parsed.relayUrl, "https://stg.omnyo.link");
  assert.equal(parsed.concurrency, 8);
});

test("uploadRelayPublicAssets requires PUBLIC_ASSET_UPLOAD_TOKEN", async () => {
  await assert.rejects(
    uploadRelayPublicAssets({
      distDir: "/tmp/nonexistent",
      env: {},
    }),
    /PUBLIC_ASSET_UPLOAD_TOKEN is required/u,
  );
});

test("uploadRelayPublicAssets performs delta upload, sends br headers, retries 503, and supports tarball", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "upload-relay-assets-test-"));
  const received = new Map();
  let committedManifest = null;
  let transient503Count = 0;

  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));

      return;
    }

    const chunks = [];

    for await (const chunk of req) chunks.push(chunk);

    const body = Buffer.concat(chunks);

    if (req.method === "POST" && req.url === "/api/internal/public-assets/missing") {
      const parsed = JSON.parse(body.toString("utf8"));
      const missing = parsed.files.filter((f) => f !== "existing-Chunk1.js");

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          missing,
          present: parsed.files.length - missing.length,
          manifestCount: 1,
        }),
      );

      return;
    }

    if (
      req.method === "PUT" &&
      req.url?.startsWith("/api/internal/public-assets/files/")
    ) {
      const filename = decodeURIComponent(
        req.url.slice("/api/internal/public-assets/files/".length),
      );

      if (filename === "app-Test123.js" && transient503Count === 0) {
        transient503Count += 1;
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "busy" }));

        return;
      }

      received.set(filename, {
        precompressed: req.headers["x-omnyo-precompressed"] ?? null,
        body,
      });

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));

      return;
    }

    if (
      req.method === "POST" &&
      req.url === "/api/internal/public-assets/manifests"
    ) {
      committedManifest = JSON.parse(body.toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, manifestCount: 2 }));

      return;
    }

    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const relayUrl = `http://127.0.0.1:${address.port}`;

    const { distDir, appRaw, fontRaw } = await makeFixtureDist(scratch);

    const summary = await uploadRelayPublicAssets({
      distDir,
      relayUrl,
      concurrency: 2,
      env: { PUBLIC_ASSET_UPLOAD_TOKEN: TOKEN },
    });

    assert.deepEqual(summary, {
      relayUrl,
      entryAsset: "app-Test123.js",
      totalFiles: 3,
      uploadedFiles: 2,
      skippedFiles: 1,
      manifestCount: 2,
    });

    assert.equal(transient503Count, 1);
    assert.equal(received.has("existing-Chunk1.js"), false);
    assert.equal(received.has("app-Test123.js.map"), false);
    assert.equal(received.get("app-Test123.js").precompressed, "br");
    assert.deepEqual(
      brotliDecompressSync(received.get("app-Test123.js").body),
      appRaw,
    );
    assert.equal(received.get("font-Raw1.woff2").precompressed, null);
    assert.deepEqual(received.get("font-Raw1.woff2").body, fontRaw);
    assert.deepEqual(committedManifest, {
      entryAsset: "app-Test123.js",
      files: ["app-Test123.js", "existing-Chunk1.js", "font-Raw1.woff2"],
    });

    received.clear();
    const tarballPath = join(scratch, "omnyo-app-test.tgz");

    execFileSync("tar", ["-czf", tarballPath, "-C", scratch, "package"], {
      stdio: "pipe",
    });

    const tarballSummary = await uploadRelayPublicAssets({
      tarballPath,
      relayUrl,
      concurrency: 2,
      env: { PUBLIC_ASSET_UPLOAD_TOKEN: TOKEN },
    });

    assert.equal(tarballSummary.entryAsset, "app-Test123.js");
    assert.equal(tarballSummary.uploadedFiles, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  }
});
