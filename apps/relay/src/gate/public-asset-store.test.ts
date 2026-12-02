import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  brotliCompressSync,
  brotliDecompressSync,
  gzipSync,
} from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createPublicAssetStore } from "./public-asset-store.js";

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
});
