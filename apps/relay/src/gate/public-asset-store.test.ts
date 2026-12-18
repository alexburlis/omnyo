import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  brotliCompressSync,
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
} from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_UPLOAD_ASSET_BYTES,
  PublicAssetUploadError,
  createPublicAssetStore,
} from "./public-asset-store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  tempDirs.push(dir);

  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function writeBundle(
  bundleDir: string,
  manifest: { entryAsset: string; files: string[] },
  extraFiles: Record<string, string> = {},
): void {
  const assetsDir = join(bundleDir, "assets");

  mkdirSync(assetsDir, { recursive: true });

  for (const file of manifest.files) {
    const body = extraFiles[file] ?? `console.log(${JSON.stringify(file)});`;
    const filePath = join(assetsDir, file);

    writeFileSync(filePath, body, "utf8");
    writeFileSync(`${filePath}.br`, brotliCompressSync(Buffer.from(body)));
    writeFileSync(`${filePath}.gz`, gzipSync(Buffer.from(body)));
  }

  writeFileSync(
    join(bundleDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

describe("public asset store", () => {
  it("serves verified assets with encoding negotiation, CORS, 304, traversal 404, and manifest pruning", () => {
    const dataDir = makeTempDir("omnyo-pub-data-");
    const firstBundle = makeTempDir("omnyo-pub-b1-");
    const secondBundle = makeTempDir("omnyo-pub-b2-");

    writeBundle(firstBundle, {
      entryAsset: "app-old111.js",
      files: ["app-old111.js", "old-chunk.js"],
    });
    writeBundle(secondBundle, {
      entryAsset: "app-new222.js",
      files: ["app-new222.js", "chunk-aaa.js", "style-bbb.css"],
    });

    createPublicAssetStore({
      bundleDir: firstBundle,
      dataDir,
      maxManifests: 1,
    });

    const store = createPublicAssetStore({
      bundleDir: secondBundle,
      dataDir,
      maxManifests: 1,
    });

    expect(store.manifestCount()).toBe(1);
    expect(store.hasManifest("app-new222.js")).toBe(true);
    expect(store.hasManifest("app-old111.js")).toBe(false);
    expect(existsSync(join(dataDir, "assets", "old-chunk.js"))).toBe(false);

    const brResponse = store.serve(
      new Request("https://assets.omnyo.link/assets/app-new222.js", {
        headers: { "accept-encoding": "br, gzip" },
      }),
      new URL("https://assets.omnyo.link/assets/app-new222.js"),
    );

    expect(brResponse.status).toBe(200);
    expect(brResponse.headers.get("content-encoding")).toBe("br");
    expect(brResponse.headers.get("access-control-allow-origin")).toBe("*");
    expect(brResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );

    const etag = brResponse.headers.get("etag");

    expect(etag).toBeTruthy();

    const notModified = store.serve(
      new Request("https://assets.omnyo.link/assets/app-new222.js", {
        headers: {
          "accept-encoding": "br",
          "if-none-match": etag ?? "",
        },
      }),
      new URL("https://assets.omnyo.link/assets/app-new222.js"),
    );

    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("access-control-allow-origin")).toBe("*");

    const preflight = store.serve(
      new Request("https://assets.omnyo.link/assets/app-new222.js", {
        method: "OPTIONS",
      }),
      new URL("https://assets.omnyo.link/assets/app-new222.js"),
    );

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");

    for (const badPath of [
      "/assets/../manifest.json",
      "/assets/app-new222.js.br",
      "/assets/app-new222.js.map",
      "/assets/missing.js",
      "/other/app-new222.js",
    ]) {
      const bad = store.serve(
        new Request(`https://assets.omnyo.link${badPath}`),
        new URL(`https://assets.omnyo.link${badPath}`),
      );

      expect(bad.status).toBe(404);
    }
  });

  it("rewrites br-compressed Vite importmap HTML when all asset references match manifest", async () => {
    const dataDir = makeTempDir("omnyo-pub-html-data-");
    const bundleDir = makeTempDir("omnyo-pub-html-bundle-");

    writeBundle(bundleDir, {
      entryAsset: "app-DnWw9ZkS.js",
      files: [
        "app-DnWw9ZkS.js",
        "SettingsModal-Ab12Cd34.js",
        "style-Ef56Gh78.css",
        "split-Ij90Kl12.js",
      ],
    });

    const store = createPublicAssetStore({ bundleDir, dataDir });

    const rawHtml = [
      "<!doctype html>",
      "<html><head>",
      '<meta name="omnyo-asset-cdn-compat" content="1">',
      '<link rel="stylesheet" crossorigin href="/assets/style-Ef56Gh78.css">',
      '<script type="importmap">{"imports":{"/assets/SettingsModal.js":"/assets/SettingsModal-Ab12Cd34.js"}}</script>',
      '<script type="application/json" id="omnyo-prefetch-manifest">{"files":["/assets/split-Ij90Kl12.js"],"splits":{"settings":[0]}}</script>',
      '<link rel="modulepreload" crossorigin href="/assets/SettingsModal-Ab12Cd34.js">',
      '<script type="module" crossorigin src="/assets/app-DnWw9ZkS.js"></script>',
      "</head><body><div id=\"root\"></div></body></html>",
    ].join("");

    const response = new Response(
      new Uint8Array(brotliCompressSync(Buffer.from(rawHtml, "utf8"))),
      {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-encoding": "br",
          etag: '"orig"',
        },
      },
    );

    const rewritten = await store.rewriteHtmlIfMatched(
      response,
      "https://assets.omnyo.link",
    );

    expect(rewritten.headers.get("x-omnyo-asset-cdn")).toBe("hit");
    expect(rewritten.headers.get("content-encoding")).toBe("br");
    expect(rewritten.headers.get("etag")).toBeNull();

    const body = brotliDecompressSync(
      Buffer.from(await rewritten.arrayBuffer()),
    ).toString("utf8");

    expect(body).toContain(
      '<head><link rel="preconnect" href="https://assets.omnyo.link" crossorigin>',
    );
    expect(body).toContain(
      'src="https://assets.omnyo.link/assets/app-DnWw9ZkS.js"',
    );
    expect(body).toContain(
      '"/assets/SettingsModal.js"'.replace(
        "/assets/",
        "https://assets.omnyo.link/assets/",
      ),
    );
    expect(body).toContain(
      '"https://assets.omnyo.link/assets/SettingsModal-Ab12Cd34.js"',
    );
    expect(body).toContain(
      '"https://assets.omnyo.link/assets/split-Ij90Kl12.js"',
    );
  });

  it("passes HTML through untouched when manifest mismatches or entry asset is unknown", async () => {
    const dataDir = makeTempDir("omnyo-pub-miss-data-");
    const bundleDir = makeTempDir("omnyo-pub-miss-bundle-");

    writeBundle(bundleDir, {
      entryAsset: "app-DnWw9ZkS.js",
      files: ["app-DnWw9ZkS.js"],
    });

    const store = createPublicAssetStore({ bundleDir, dataDir });

    const mismatchedHtml = [
      "<!doctype html><html><head>",
      '<meta name="omnyo-asset-cdn-compat" content="1">',
      '<script type="importmap">{"imports":{"/assets/Other.js":"/assets/Other-9999.js"}}</script>',
      '<script type="module" crossorigin src="/assets/app-DnWw9ZkS.js"></script>',
      "</head><body></body></html>",
    ].join("");

    const untouched = await store.rewriteHtmlIfMatched(
      new Response(mismatchedHtml, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          etag: '"keep-me"',
        },
      }),
      "https://assets.omnyo.link",
    );

    expect(untouched.headers.get("x-omnyo-asset-cdn")).toBeNull();
    expect(untouched.headers.get("etag")).toBe('"keep-me"');
    expect(await untouched.text()).toBe(mismatchedHtml);
  });

  it.each(['type="importmap"', 'id="omnyo-prefetch-manifest"'])(
    "leaves ambiguous shells with duplicate %s scripts untouched",
    async (attribute) => {
      const dataDir = makeTempDir("omnyo-pub-duplicate-data-");
      const bundleDir = makeTempDir("omnyo-pub-duplicate-bundle-");
      writeBundle(bundleDir, { entryAsset: "entry.js", files: ["entry.js"] });

      const store = createPublicAssetStore({ bundleDir, dataDir });

      const html = [
        '<head><meta name="omnyo-asset-cdn-compat" content="1">',
        `<script ${attribute}>{}</script>`,
        `<script ${attribute}>{}</script>`,
        '<script type="module" src="/assets/entry.js"></script></head>',
      ].join("");

      const result = await store.rewriteHtmlIfMatched(
        new Response(html, { headers: { "content-type": "text/html" } }),
        "https://assets.omnyo.link",
      );

      expect(result.headers.get("x-omnyo-asset-cdn")).toBeNull();
      expect(await result.text()).toBe(html);
    },
  );

  it("passes HTML through untouched when the shell lacks the asset CDN compatibility marker", async () => {
    const dataDir = makeTempDir("omnyo-pub-compat-data-");
    const bundleDir = makeTempDir("omnyo-pub-compat-bundle-");

    writeBundle(bundleDir, {
      entryAsset: "app-DnWw9ZkS.js",
      files: ["app-DnWw9ZkS.js"],
    });

    const store = createPublicAssetStore({ bundleDir, dataDir });

    const legacyHtml = [
      "<!doctype html><html><head>",
      '<script type="module" crossorigin src="/assets/app-DnWw9ZkS.js"></script>',
      "</head><body></body></html>",
    ].join("");

    const untouched = await store.rewriteHtmlIfMatched(
      new Response(legacyHtml, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          etag: '"legacy-etag"',
        },
      }),
      "https://assets.omnyo.link",
    );

    expect(untouched.headers.get("x-omnyo-asset-cdn")).toBeNull();
    expect(untouched.headers.get("etag")).toBe('"legacy-etag"');

    const body = await untouched.text();
    expect(body).toBe(legacyHtml);
    expect(body).toContain('src="/assets/app-DnWw9ZkS.js"');
  });

  it("verifies inline script /assets/ references before rewriting HTML", async () => {
    const dataDir = makeTempDir("omnyo-pub-inline-data-");
    const bundleDir = makeTempDir("omnyo-pub-inline-bundle-");

    writeBundle(bundleDir, {
      entryAsset: "app-Entry123.js",
      files: ["app-Entry123.js", "startup-workspace-Ab12.js"],
    });

    const store = createPublicAssetStore({ bundleDir, dataDir });

    const validInlineHtml = [
      "<!doctype html><html><head>",
      '<meta name="omnyo-asset-cdn-compat" content="1">',
      '<script type="module" crossorigin src="/assets/app-Entry123.js"></script>',
      '<script>(function(){const urls=["/assets/startup-workspace-Ab12.js"];})()</script>',
      "</head><body></body></html>",
    ].join("");

    const rewritten = await store.rewriteHtmlIfMatched(
      new Response(validInlineHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
      "https://assets.omnyo.link",
    );

    expect(rewritten.headers.get("x-omnyo-asset-cdn")).toBe("hit");
    expect(await rewritten.text()).toContain(
      '"https://assets.omnyo.link/assets/startup-workspace-Ab12.js"',
    );

    const missingInlineHtml = [
      "<!doctype html><html><head>",
      '<meta name="omnyo-asset-cdn-compat" content="1">',
      '<script type="module" crossorigin src="/assets/app-Entry123.js"></script>',
      '<script>(function(){const urls=["/assets/startup-thread-Missing99.js"];})()</script>',
      "</head><body></body></html>",
    ].join("");

    const untouched = await store.rewriteHtmlIfMatched(
      new Response(missingInlineHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
      "https://assets.omnyo.link",
    );

    expect(untouched.headers.get("x-omnyo-asset-cdn")).toBeNull();
    expect(await untouched.text()).toBe(missingInlineHtml);
  });

  it("supports delta upload staging, compressed variants, atomic commit, grace protection, and hot reload", async () => {
    let clockMs = Date.now();
    const dataDir = makeTempDir("omnyo-pub-upload-data-");

    const store = createPublicAssetStore({
      dataDir,
      maxManifests: 1,
      now: () => clockMs,
      pruneGraceMs: 60_000,
    });

    expect(store.missingFiles(["app-U1.js", "chunk-U1.js", "app-U1.js"])).toEqual([
      "app-U1.js",
      "chunk-U1.js",
    ]);

    expect(() => store.missingFiles(["../secret.json"])).toThrowError(
      PublicAssetUploadError,
    );

    const entryCode = Buffer.from('console.log("u1-entry");', "utf8");
    const brBytes = brotliCompressSync(entryCode);

    const stagedBr = store.stageFile({
      filename: "app-U1.js",
      bytes: new Uint8Array(brBytes),
      precompressed: "br",
    });

    expect(stagedBr).toEqual({
      filename: "app-U1.js",
      rawBytes: entryCode.byteLength,
      hasBr: true,
      hasGz: true,
    });
    expect(readFileSync(join(dataDir, "assets", "app-U1.js.br"))).toEqual(brBytes);
    expect(gunzipSync(readFileSync(join(dataDir, "assets", "app-U1.js.gz")))).toEqual(
      entryCode,
    );

    const fontBytes = Buffer.from("woff2-binary", "utf8");

    const stagedRaw = store.stageFile({
      filename: "font-U1.woff2",
      bytes: new Uint8Array(fontBytes),
      precompressed: null,
    });

    expect(stagedRaw).toEqual({
      filename: "font-U1.woff2",
      rawBytes: fontBytes.byteLength,
      hasBr: false,
      hasGz: false,
    });

    expect(() =>
      store.stageFile({
        filename: "bad.js",
        bytes: new Uint8Array([0xff, 0x00, 0x11]),
        precompressed: "br",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "invalid-compressed-body" }),
    );

    expect(() =>
      store.stageFile({
        filename: "too-big.js",
        bytes: new Uint8Array(MAX_UPLOAD_ASSET_BYTES + 1),
      }),
    ).toThrowError(expect.objectContaining({ code: "file-too-large" }));

    expect(() =>
      store.commitManifest({
        entryAsset: "app-U1.js",
        files: ["app-U1.js", "missing-chunk.js"],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "missing-assets",
        missing: ["missing-chunk.js"],
      }),
    );

    store.stageFile({
      filename: "inflight-U2.js",
      bytes: new Uint8Array(Buffer.from('console.log("u2");', "utf8")),
    });

    const committed = store.commitManifest({
      entryAsset: "app-U1.js",
      files: ["app-U1.js", "font-U1.woff2"],
    });

    expect(committed).toEqual({
      entryAsset: "app-U1.js",
      fileCount: 2,
      manifestCount: 1,
    });
    expect(existsSync(join(dataDir, "assets", "inflight-U2.js"))).toBe(true);
    expect(store.missingFiles(["app-U1.js", "new-U1.js"])).toEqual(["new-U1.js"]);

    const served = store.serve(
      new Request("https://assets.omnyo.link/assets/app-U1.js", {
        headers: { "accept-encoding": "br" },
      }),
      new URL("https://assets.omnyo.link/assets/app-U1.js"),
    );

    expect(served.status).toBe(200);
    expect(served.headers.get("content-encoding")).toBe("br");
    expect(Buffer.from(await served.arrayBuffer())).toEqual(brBytes);

    const htmlRes = await store.rewriteHtmlIfMatched(
      new Response(
        '<!doctype html><html><head><meta name="omnyo-asset-cdn-compat" content="1"><script type="module" crossorigin src="/assets/app-U1.js"></script></head></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      ),
      "https://assets.omnyo.link",
    );

    expect(htmlRes.headers.get("x-omnyo-asset-cdn")).toBe("hit");

    clockMs += 120_000;
    store.stageFile({
      filename: "app-U2.js",
      bytes: new Uint8Array(Buffer.from('console.log("app2");', "utf8")),
    });
    store.commitManifest({
      entryAsset: "app-U2.js",
      files: ["app-U2.js"],
    });

    expect(store.hasManifest("app-U2.js")).toBe(true);
    expect(store.hasManifest("app-U1.js")).toBe(false);
    expect(existsSync(join(dataDir, "assets", "app-U1.js"))).toBe(false);
  });
});
