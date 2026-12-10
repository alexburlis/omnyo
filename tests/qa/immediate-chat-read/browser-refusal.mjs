import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { createHash } from "node:crypto";
import { readDesktopLocalAuthHeaders } from "../../../apps/desktop/src/local-server-auth.ts";

const [readyPath, distPath, outputPath] = process.argv.slice(2);

if (
  !readyPath ||
  !distPath ||
  !outputPath ||
  !process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE
)
  throw new Error(
    "Explicit fixture, immutable dist, output and Playwright module required",
  );

const ready = JSON.parse(await readFile(readyPath, "utf8"));

const headers = readDesktopLocalAuthHeaders({
  dataDir: ready.dataDir,
  serverUrl: ready.origin,
});

if (!Object.keys(headers).length)
  throw new Error("Fixture authentication unavailable");

const { chromium } = await import(process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE);

const browser = await chromium.launch({
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  chromiumSandbox: true,
});

const result = {
  indexSha256: createHash("sha256")
    .update(await readFile(join(distPath, "index.html")))
    .digest("hex"),
  surface: "ordinary Chrome; no native bridge injection",
  timelineRequests: 0,
};

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/timeline"))
      result.timelineRequests++;
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.origin !== ready.origin) return route.abort();

    if (url.pathname.startsWith("/api/"))
      return request.method() === "GET"
        ? route.continue({ headers: { ...request.headers(), ...headers } })
        : route.fulfill({ status: 405 });

    const file = resolve(
      distPath,
      extname(url.pathname) ? url.pathname.slice(1) : "index.html",
    );

    if (!file.startsWith(resolve(distPath) + "/")) return route.abort();

    try {
      await route.fulfill({
        body: await readFile(file),
        contentType:
          {
            ".html": "text/html",
            ".js": "application/javascript",
            ".css": "text/css",
            ".woff2": "font/woff2",
          }[extname(file)] ?? "application/octet-stream",
      });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(ready.origin + "/", { waitUntil: "commit" });
  await page
    .locator("a[data-sidebar-thread-id]")
    .first()
    .waitFor({ state: "visible", timeout: 60000 });
  await page.waitForTimeout(3000);
  Object.assign(
    result,
    await page.evaluate(async () => {
      const found = (await indexedDB.databases()).some(
        (db) => db.name === "omnyo-thread-open-snapshots",
      );

      let snapshotRecords = 0;

      if (found) {
        const db = await new Promise((ok, no) => {
          const r = indexedDB.open("omnyo-thread-open-snapshots");
          r.onsuccess = () => ok(r.result);
          r.onerror = no;
        });

        if (db.objectStoreNames.contains("snapshots"))
          snapshotRecords = await new Promise((ok, no) => {
            const r = db
              .transaction("snapshots", "readonly")
              .objectStore("snapshots")
              .count();

            r.onsuccess = () => ok(r.result);
            r.onerror = no;
          });
        db.close();
      }

      return {
        nativeBridgeAbsent: typeof window.omnyoDesktop === "undefined",
        sidebarRows: document.querySelectorAll("a[data-sidebar-thread-id]")
          .length,
        snapshotRecords,
      };
    }),
  );
  result.passed =
    result.nativeBridgeAbsent &&
    result.sidebarRows > 0 &&
    result.snapshotRecords === 0;
} catch (error) {
  result.error = error.name;
  result.passed = false;
} finally {
  await browser.close();
  await writeFile(outputPath, JSON.stringify(result, null, 2) + "\n");
}
