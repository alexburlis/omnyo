import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { loadavg, hostname } from "node:os";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function installObserver() {
  const expected =
    "Performance answer 39. This synthetic completed message is readable.";

  const visible = (el) => {
    if (
      !el ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return false;
    const r = el.getBoundingClientRect();

    if (
      r.width <= 0 ||
      r.height <= 0 ||
      r.bottom <= 0 ||
      r.top >= innerHeight ||
      r.right <= 0 ||
      r.left >= innerWidth
    )
      return false;
    const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
    const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
    const top = document.elementFromPoint(x, y);

    return !!top && (el.contains(top) || top.contains(el));
  };

  const result = {
    serviceWorkerAvailable: "serviceWorker" in navigator,
    secureContext: globalThis.isSecureContext,
    origin: location.origin,
    textMs: null,
    thumbnailMs: null,
    sidebarMs: null,
    composerMs: null,
    completeMs: null,
  };

  Object.defineProperty(result, "sidebarTapToVisibleMs", {
    enumerable: true,
    get: () =>
      result.sidebarMs === null || globalThis.__phoneSidebarTapAt == null
        ? null
        : result.sidebarMs +
          (globalThis.__phoneSidebarProofEpoch ?? 0) -
          globalThis.__phoneSidebarTapAt,
  });
  document.addEventListener(
    "click",
    (event) => {
      const trigger =
        event.target instanceof Element
          ? event.target.closest('[data-sidebar="trigger"]')
          : null;

      if (trigger && trigger.getAttribute("aria-expanded") !== "true") {
        globalThis.__phoneSidebarTapAt = performance.now();
        globalThis.__phoneSidebarProofEpoch =
          globalThis.__chatReadProofEpoch ?? 0;
      }
    },
    true,
  );
  const connections = [];
  const NativeWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeWebSocket {
    constructor(...args) {
      super(...args);

      const entry = {
        path: new URL(String(args[0]), location.href).pathname,
        state: "connecting",
        messages: 0,
      };

      connections.push(entry);
      this.addEventListener("open", () => {
        entry.state = "open";
        entry.openedMs = performance.now();
      });
      this.addEventListener("message", () => {
        entry.messages++;
      });
      this.addEventListener("close", (event) => {
        entry.state = "closed";
        entry.closeCode = event.code;
      });
      this.addEventListener("error", () => {
        entry.error = true;
      });
    }
  };
  Object.defineProperty(result, "realtime", {
    enumerable: true,
    get: () => connections.map((value) => ({ ...value })),
  });
  globalThis.__chatReadProof = result;

  const tick = () => {
    const now = performance.now() - (globalThis.__chatReadProofEpoch ?? 0);

    const text = [...document.querySelectorAll("p")].find(
      (p) => p.textContent === expected,
    );

    const img = document.querySelector(
      'img[alt="Synthetic landscape thumbnail"]',
    );

    const sidebar = [
      ...document.querySelectorAll("[data-sidebar-thread-id]"),
    ].find(
      (el) =>
        visible(el) &&
        ["Performance fixture A", "Heavy render fixture"].some((title) =>
          el.textContent.includes(title),
        ),
    );

    if (result.sidebarMs === null && visible(sidebar)) {
      result.sidebarMs = now;
      result.sidebarRowTitle = [
        "Performance fixture A",
        "Heavy render fixture",
      ].find((title) => sidebar.textContent.includes(title));
    }

    const editor = document.querySelector('[contenteditable="true"]');

    if (result.textMs === null && visible(text)) result.textMs = now;

    if (
      result.thumbnailMs === null &&
      visible(img) &&
      img.complete &&
      img.naturalWidth > 0
    )
      result.thumbnailMs = now;

    if (result.composerMs === null && visible(editor)) result.composerMs = now;

    if (
      result.completeMs === null &&
      result.textMs !== null &&
      result.thumbnailMs !== null
    )
      result.completeMs = now;
    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);
}

export async function runChatReadProof({
  browser,
  origin,
  threadPath,
  output,
  appDist,
  scenarioNames = [
    "normal",
    "plugin-assets",
    "composer",
    "sidebar",
    "long-rtt",
  ],
  structural = true,
}) {
  const stats = JSON.parse(
    await readFile(join(appDist, "bundle-stats.json"), "utf8"),
  );

  const composerChunks = stats.chunks.filter((chunk) =>
    chunk.appModules.some((name) => name.endsWith("/FollowUpPromptBox.tsx")),
  );

  const composerAssets = composerChunks.map((chunk) => "/" + chunk.fileName);

  const report = {
    fixture: "real-app-synthetic-chat-with-decoded-thumbnail",
    runnerSha256: createHash("sha256")
      .update(runChatReadProof.toString() + installObserver.toString())
      .digest("hex"),
    fixtureRasterSha256: createHash("sha256")
      .update(rasterFixture())
      .digest("hex"),
    compilerConcurrency: {
      rayon: process.env.RAYON_NUM_THREADS ?? null,
      go: process.env.GOMAXPROCS ?? null,
    },
    composerAssets,
    composerChunks,
    appDist,
    indexSha256: createHash("sha256")
      .update(await readFile(join(appDist, "index.html")))
      .digest("hex"),
    browser: browser.version(),
    machine: hostname(),
    loadAverage: loadavg(),
    limits: [
      "Fresh browser contexts clear browser cache, not server or OS caches.",
      "Visibility checks include geometry and occlusion; screenshots are separate rendered evidence, not presentation timestamps.",
      "Long RTT uses CDP network emulation, 180ms latency and 100Mbps throughput.",
    ],
    scenarios: [],
    cleanup: false,
  };

  await mkdir(dirname(output), { recursive: true });

  const scenarios = scenarioNames;

  try {
    for (const kind of scenarios) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
      });

      const row = {
        kind,
        loadAverage: loadavg(),
        requests: [],
        errors: [],
        httpFailures: [],
        cold: null,
        revisit: null,
      };

      report.scenarios.push(row);
      let gateStart = null;
      const page = await context.newPage();

      page.on("response", (response) => {
        if (response.status() >= 400)
          row.httpFailures.push({
            path: new URL(response.url()).pathname,
            status: response.status(),
            classification:
              /\/api\/v1\/(?:files\/list|threads\/[^/]+\/tabs)$/.test(
                new URL(response.url()).pathname,
              ) && [403, 405].includes(response.status())
                ? "deliberately-denied-optional-io"
                : "unresolved",
          });
      });

      const matches = (path) =>
        kind === "plugin-assets"
          ? /\/plugin-app-assets\//.test(path)
          : kind === "composer"
            ? composerAssets.includes(path)
            : kind === "sidebar"
              ? path === "/api/v1/sidebar-bootstrap"
              : false;

      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());

        if (url.origin !== origin) return route.abort();

        const sidebarBoot =
          kind === "sidebar" &&
          url.pathname === "/api/v1/boot" &&
          (!url.searchParams.has("parts") ||
            url.searchParams
              .get("parts")
              .split(",")
              .includes("sidebarBootstrap"));

        if (matches(url.pathname) || sidebarBoot) {
          gateStart ??= performance.now();

          const entry = {
            path: url.pathname,
            query: url.search,
            startedMs: performance.now(),
            heldMs: null,
            releasedNavigationMs: null,
          };

          row.requests.push(entry);
          await delay(Math.max(0, 5000 - (performance.now() - gateStart)));
          entry.heldMs = performance.now() - entry.startedMs;
          entry.releasedNavigationMs = await page
            .evaluate(() => performance.now())
            .catch(() => null);
        }

        await route.continue();
      });
      await page.addInitScript(installObserver);
      page.on("pageerror", (error) =>
        row.errors.push(error.message.slice(0, 300)),
      );

      if (kind === "long-rtt") {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 180,
          downloadThroughput: 12_500_000,
          uploadThroughput: 12_500_000,
          connectionType: "ethernet",
        });
      }

      const snapshot = async (phase) => {
        const settled = await page
          .waitForFunction(
            () => {
              const value = globalThis.__chatReadProof;

              return (
                value &&
                ["textMs", "thumbnailMs", "composerMs", "sidebarMs"].every(
                  (key) => typeof value[key] === "number",
                ) &&
                value.realtime?.some(
                  (connection) =>
                    connection.path === "/ws" &&
                    connection.state === "open" &&
                    connection.messages > 0,
                )
              );
            },
            undefined,
            { timeout: 60000 },
          )
          .then(
            () => true,
            () => false,
          );

        const state = await page.evaluate(() => {
          const value = globalThis.__chatReadProof ?? {};

          const img = document.querySelector(
            'img[alt="Synthetic landscape thumbnail"]',
          );

          let thumbnail = null;

          if (img?.complete && img.naturalWidth > 0) {
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0);
            thumbnail = {
              width: img.naturalWidth,
              height: img.naturalHeight,
              src: img.getAttribute("src"),
              pixels: [
                Array.from(ctx.getImageData(0, 0, 1, 1).data),
                Array.from(
                  ctx.getImageData(0, img.naturalHeight - 1, 1, 1).data,
                ),
              ],
            };
          }

          return {
            ...value,
            ui: {
              opening: /Opening Omnyo/.test(document.body.textContent),
              disconnected: /Can[’']t connect to the server/i.test(
                document.body.textContent,
              ),
            },
            documentTimeOrigin: performance.timeOrigin,
            observedThroughMs:
              performance.now() - (globalThis.__chatReadProofEpoch ?? 0),
            thumbnail,
            documentNavigation: performance
              .getEntriesByType("navigation")
              .map((entry) => ({
                requestStart: entry.requestStart,
                responseStart: entry.responseStart,
                responseEnd: entry.responseEnd,
                ttfbMs: entry.responseStart - entry.startTime,
                domContentLoaded: entry.domContentLoadedEventEnd,
              })),
            resources: performance.getEntriesByType("resource").map((r) => ({
              path: new URL(r.name).pathname,
              duration: r.duration,
              startTime: r.startTime,
              responseEnd: r.responseEnd,
              bytes: r.transferSize,
            })),
          };
        });

        state.deadlineExceeded = !settled;
        state.unobserved = [
          "textMs",
          "thumbnailMs",
          "composerMs",
          "sidebarMs",
        ].filter((key) => typeof state[key] !== "number");
        row[phase] = state;

        if (state.thumbnail) row.thumbnail = state.thumbnail;

        if (!settled)
          row.errors.push(
            `${phase}: observations absent after60s readiness wait: ${state.unobserved.join(", ")}`,
          );
        await page
          .screenshot({
            path: join(dirname(output), `${kind}-${phase}-final.png`),
            timeout: 10000,
          })
          .catch((error) => {
            (row.captureErrors ??= []).push({ phase, message: String(error) });
          });
      };

      try {
        const started = performance.now();
        await page.goto(origin + threadPath, { waitUntil: "commit" });
        await delay(Math.max(0, 2500 - (performance.now() - started)));
        row.sampleElapsedMs = performance.now() - started;
        row.at2500ms = await page.evaluate(() => globalThis.__chatReadProof);
        row.requestedScreenshotMs = 2500;
        row.screenshotBeforeMs = await page.evaluate(() => performance.now());
        await page
          .screenshot({
            path: join(dirname(output), `${kind}-cold-requested2500.png`),
            timeout: 10000,
          })
          .catch((error) => {
            (row.captureErrors ??= []).push({
              phase: "requested2500",
              message: String(error),
            });
          });
        row.screenshotAfterMs = await page.evaluate(() => performance.now());
        await snapshot("cold");
        row.settingsClick = await page.evaluate(() => {
          const button = document.querySelector(
            '[data-testid="account-corner-button"]',
          );

          if (!(button instanceof HTMLElement) || !button.checkVisibility())
            throw new Error("Visible Settings control missing");
          button.click();

          return { method: "in-page DOM click", at: performance.now() };
        });
        await page.waitForURL((url) => url.pathname.startsWith("/settings"), {
          timeout: 20000,
        });
        await page.evaluate(() => {
          globalThis.__chatReadProofEpoch = performance.now();
          Object.assign(globalThis.__chatReadProof, {
            textMs: null,
            thumbnailMs: null,
            sidebarMs: null,
            composerMs: null,
            completeMs: null,
          });
          history.back();
        });
        await page.waitForURL((url) => url.pathname === threadPath, {
          timeout: 10000,
        });
        await snapshot("revisit");
        row.sameDocument =
          row.cold.documentTimeOrigin === row.revisit.documentTimeOrigin;

        if (!row.sameDocument) row.errors.push("Revisit changed the document");
        row.revisitKind = "same-document-settings-and-history-back";

        if (
          ["plugin-assets", "composer", "sidebar"].includes(kind) &&
          row.requests.length === 0
        )
          row.unexercisedHold = true;
      } catch (error) {
        row.errors.push(String(error));

        if (!row.cold)
          row.cold = await page
            .evaluate(() => ({
              ...globalThis.__chatReadProof,
              observedThroughMs: performance.now(),
              resources: performance.getEntriesByType("resource").map((r) => ({
                path: new URL(r.name).pathname,
                duration: r.duration,
                bytes: r.transferSize,
              })),
            }))
            .catch(() => null);
        await page
          .screenshot({
            path: join(dirname(output), `${kind}-last-observed.png`),
            timeout: 10000,
          })
          .catch(() => {});
      } finally {
        await context.unrouteAll({ behavior: "wait" });
        await context.close();
      }

      await writeFile(output, JSON.stringify(report, null, 2));
    }

    report.structural = structural
      ? await runStructuralProof({
          browser,
          origin,
          threadPath,
          output,
          composerAssets,
        })
      : [];
  } finally {
    report.cleanup = true;
    await writeFile(output, JSON.stringify(report, null, 2));
  }

  return report;
}

export const pluginSource =
  "const {pluginSdkApp:S}=globalThis.__omnyoPluginRuntime;export default S.definePluginApp(()=>{globalThis.__chatReadPluginReady=true});";

export const pluginSummary = {
  id: "chat-read-proof",
  name: "Chat Read Proof",
  icon: "ListTodo",
  version: "0.0.0",
  source: "/fixture/chat-read-proof",
  rootDir: "/fixture/chat-read-proof",
  provenance: "direct",
  isOrphanedBuiltin: false,
  publisherLabel: null,
  sourceDisplay: "Synthetic QA",
  updateState: { outcome: "pinned" },
  enabled: true,
  description: "Synthetic background plugin",
  screenshots: [],
  collections: [],
  iconUrl: null,
  status: "running",
  statusDetail: null,
  handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
  services: [],
  schedules: [],
  cliCommand: null,
  capabilities: [],
  hasSettings: false,
  logoUrl: null,
  logoDarkUrl: null,
  providerIds: [],
  icons: {},
  app: {
    hasApp: true,
    bundle: {
      jsUrl: "/api/v1/plugin-app-assets/chat-read-proof/app.js",
      cssUrl: null,
      jsBytes: pluginSource.length,
      hash: "chat-read-proof",
      sdkMajor: 0,
      sdkVersion: "0.6.42",
      compatible: true,
    },
  },
};

export const phoneScript = `(${installObserver.toString()})();
(async()=>{while(globalThis.__chatReadProof.completeMs===null)await new Promise(r=>setTimeout(r,50));
await fetch('/qa/phone-result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(globalThis.__chatReadProof)});})();`;

export function rasterFixture() {
  const width = 640,
    height = 360;

  const raw = Buffer.alloc((width * 4 + 1) * height);

  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * (width * 4 + 1) + 1 + x * 4;
      const color = y > height * 0.6 ? [42, 113, 79] : [55, 120, 168];
      raw.set([...color, 255], at);
    }

  function chunk(name, data) {
    const payload = Buffer.concat([Buffer.from(name), data]);
    let crc = 0xffffffff;

    for (const byte of payload) {
      crc ^= byte;

      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }

    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);

    return Buffer.concat([length, payload, checksum]);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function runStructuralProof({
  browser,
  origin,
  threadPath,
  output,
  composerAssets,
}) {
  const results = [];

  for (const kind of ["plugin-assets", "composer", "sidebar"]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });

    const page = await context.newPage();
    let release;
    let markReached;

    const reached = new Promise((resolve) => {
      markReached = resolve;
    });

    const gate = new Promise((resolve) => {
      release = resolve;
    });

    const result = {
      kind,
      timeoutMs: 45000,
      held: [],
      beforeRelease: null,
      afterRelease: null,
      error: null,
    };

    results.push(result);
    await page.addInitScript(installObserver);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());

      if (url.origin !== origin) return route.abort();

      const match =
        kind === "plugin-assets"
          ? url.pathname.includes("/plugin-app-assets/")
          : kind === "composer"
            ? composerAssets.includes(url.pathname)
            : url.pathname === "/api/v1/sidebar-bootstrap" ||
              (url.pathname === "/api/v1/boot" &&
                (!url.searchParams.has("parts") ||
                  url.searchParams
                    .get("parts")
                    .split(",")
                    .includes("sidebarBootstrap")));

      if (match) {
        result.held.push(url.pathname + url.search);
        markReached();
        await gate;
      }

      await route.continue();
    });

    try {
      await page.goto(origin + threadPath, { waitUntil: "commit" });
      result.gateReached = await Promise.race([
        reached.then(() => true),
        delay(15000).then(() => false),
      ]);
      await page
        .waitForFunction(
          (needsSidebar) =>
            globalThis.__chatReadProof?.completeMs != null &&
            (!needsSidebar || globalThis.__chatReadProof?.sidebarMs != null),
          kind !== "sidebar",
          { timeout: 45000 },
        )
        .catch(() => {});
      result.beforeRelease = await page.evaluate(
        () => globalThis.__chatReadProof,
      );
      result.releaseNavigationMs = await page.evaluate(() => performance.now());
      result.heldBeforeCapture = [...result.held];
      await page
        .screenshot({
          path: join(dirname(output), `structural-${kind}-pending.png`),
          timeout: 10000,
        })
        .catch((error) => {
          result.captureError = String(error);
        });
      result.heldBeforeRelease = [...result.held];
      result.gateReached = result.heldBeforeRelease.length > 0;
      result.beforeRelease = await page.evaluate(
        () => globalThis.__chatReadProof,
      );
      result.releaseNavigationMs = await page.evaluate(() => performance.now());
      release();
      await page.waitForFunction(
        () =>
          globalThis.__chatReadProof?.completeMs != null &&
          globalThis.__chatReadProof?.composerMs != null,
        undefined,
        { timeout: 45000 },
      );
      result.afterRelease = await page.evaluate(
        () => globalThis.__chatReadProof,
      );

      if (kind === "plugin-assets")
        await page.waitForFunction(
          () => globalThis.__chatReadPluginReady === true,
          undefined,
          { timeout: 20000 },
        );
      result.pluginActivated = await page.evaluate(
        () => globalThis.__chatReadPluginReady === true,
      );
      const editor = page.locator('[contenteditable="true"]').first();
      await editor.fill("Synthetic typing proof");
      result.composerTypingVerified = (await editor.innerText()).includes(
        "Synthetic typing proof",
      );

      if (result.held.length === 0)
        result.error = "Requested dependency was never held";
    } catch (error) {
      result.error = String(error);
    } finally {
      release();
      await context.unrouteAll({ behavior: "wait" });
      await context.close();
    }
  }

  return results;
}

export function replaceFixtureJson(response, body) {
  const headers = new Headers(response.headers);

  for (const name of [
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "content-range",
    "etag",
    "last-modified",
    "digest",
    "content-md5",
  ])
    headers.delete(name);

  return Response.json(body, { status: response.status, headers });
}

export function installLayoutRecorder() {
  if (!new URL(location.href).searchParams.has("qa_layout")) return;
  const samples = [];
  globalThis.__chatReadProof.layoutSamples = samples;
  const start = performance.now();

  const measure = () => {
    const img = document.querySelector(
      'img[alt="Synthetic landscape thumbnail"]',
    );

    const composer = document.querySelector("[data-app-composer]");
    let scroll = img?.parentElement;

    while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))
      scroll = scroll.parentElement;
    const rect = (el) => el?.getBoundingClientRect().toJSON() ?? null;
    samples.push({
      at: performance.now(),
      image: img
        ? {
            rect: rect(img),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
          }
        : null,
      composer: rect(composer),
      scroll: scroll
        ? {
            rect: rect(scroll),
            top: scroll.scrollTop,
            clientHeight: scroll.clientHeight,
            scrollHeight: scroll.scrollHeight,
          }
        : null,
      viewport: [innerWidth, innerHeight],
    });
  };

  measure();

  const timer = setInterval(() => {
    measure();

    if (performance.now() - start >= 30000 || samples.length >= 301)
      clearInterval(timer);
  }, 100);
}

export const diagnosticPhoneScript =
  phoneScript + `\n(${installLayoutRecorder.toString()})();`;
