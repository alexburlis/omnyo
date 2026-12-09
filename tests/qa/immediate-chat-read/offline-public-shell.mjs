import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";

const [dist, output, modulePath] = process.argv.slice(2);

if (!dist || !output || !modulePath)
  throw new Error("Specify a production dist, receipt and Playwright module");

const { chromium } = await import(modulePath);

const index = await readFile(join(dist, "index.html"));

const worker = await readFile(join(dist, "enrolled-shell-worker.js"), "utf8");

const manifest = JSON.parse(
  worker.split("\n", 1)[0].slice("const shellManifest = ".length, -1),
);

const files = new Set([
  ...Object.keys(manifest.files),
  "/enrolled-shell-worker.js",
]);

const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;

  if (path === "/probe") {
    res.end("<!doctype html><title>Public shell probe</title>");

    return;
  }

  if (!files.has(path)) {
    res.writeHead(404);
    res.end();

    return;
  }

  res.writeHead(200, {
    "Content-Type": mime[extname(path)] ?? "application/octet-stream",
  });
  res.end(await readFile(join(dist, path)));
});

server.listen(0, "127.0.0.1");

await once(server, "listening");

const origin = "http://127.0.0.1:" + server.address().port;

const browser = await chromium.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  chromiumSandbox: true,
});

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin + "/probe");

  const cached = await page.evaluate(async () => {
    await navigator.serviceWorker.register("/enrolled-shell-worker.js");

    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, no) =>
        setTimeout(() => no(new Error("worker did not activate")), 45000),
      ),
    ]);

    const [name] = await caches.keys();
    const cache = await caches.open(name);

    return {
      state: ready.active?.state,
      paths: (await cache.keys())
        .map((req) => new URL(req.url).pathname)
        .sort(),
    };
  });

  assert.equal(cached.state, "activated");
  assert.deepEqual(cached.paths, [...manifest.required].sort());
  await page.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const reopened = await context.newPage();

  const navigation = await reopened.goto(
    origin + "/projects/demo/threads/thr_demo",
    { waitUntil: "domcontentloaded", timeout: 45000 },
  );

  assert(navigation?.fromServiceWorker());

  const htmlDigest = createHash("sha256")
    .update(await navigation.body())
    .digest("hex");

  assert.equal(htmlDigest, createHash("sha256").update(index).digest("hex"));

  const privateFetchFailed = await reopened.evaluate(async () => {
    try {
      await fetch("/api/v1/sidebar-bootstrap");

      return false;
    } catch {
      return true;
    }
  });

  assert(privateFetchFailed);
  await writeFile(
    output,
    JSON.stringify({
      surface: "Chrome on Mac, public shell only",
      originServerStopped: true,
      coldDocument: true,
      workerState: cached.state,
      indexSha256: htmlDigest,
      cacheEntries: cached.paths.length,
      apiEntries: cached.paths.filter((path) => path.startsWith("/api/"))
        .length,
      navigationFromServiceWorker: true,
      privateFetchFailed,
    }) + "\n",
  );
} finally {
  await browser.close();

  if (server.listening) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
