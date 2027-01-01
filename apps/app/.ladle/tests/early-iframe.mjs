import assert from "node:assert/strict";
import { brotliDecompressSync } from "node:zlib";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { build, preview } from "vite";
import { createPlaygroundAnalysis } from "../../../host-daemon/src/previews/playground-analysis.ts";
import { PreviewHostTransport } from "../../../host-daemon/src/previews/preview-transport.ts";
import { registerPreviewTransport } from "../../../server/src/services/previews/preview-transport.ts";

const { Hono } = createRequire(
  new URL("../../../server/package.json", import.meta.url),
)("hono");

const controls = new Set();

const diffViewers = new Set();

const sidebarPlugins = new Set();

const profile = process.argv.includes("--profile");

const downlinkMbps = Number(process.env.PREVIEW_TEST_DOWNLINK_MBPS ?? 0);

assert(Number.isFinite(downlinkMbps) && downlinkMbps >= 0);

const nativeHttp = profile && process.argv.includes("--http");

const prompt =
  "Can we split the sidebar work so the team can review it in parallel?";

const root = resolve(import.meta.dirname, "../playground");

const outDir = resolve(root, "../../dist/playground-check");

async function check(browser, server, analysis, mode) {
  const page = await browser.newPage({
    // SAFETY: Interception forces no-cache headers. Use a dead proxy for off-host traffic during real HTTP measurements.
    ...(nativeHttp && {
      proxy: { server: "http://127.0.0.1:0", bypass: "127.0.0.1" },
    }),
    viewport:
      mode === "phone"
        ? { width: 390, height: 844 }
        : { width: 1440, height: 910 },
    colorScheme: mode === "phone" ? "dark" : "light",
  });

  page.setDefaultTimeout(15000);
  const failures = [];
  const scripts = new Set();
  const full = new Map();
  const gate = Promise.withResolvers();
  const assets = [];
  let rpcBytes = 0;
  let totalRpcBytes = 0;
  let validated = 0;
  let availableAt = 0;
  let revisionChecks = 0;
  let diffLoaded = false;
  let requests = 0;
  let frames = 0;
  let blocked = false;

  const host = new PreviewHostTransport({
    getTarget: async () => ({
      protocol: "http:",
      hostname: "127.0.0.1",
      port: server.httpServer.address().port,
    }),
    validateRun: async () => {},
    preparedAsset: (_id, _run, bytes, kind) => analysis.lookup(bytes, kind),
  });

  const app = new Hono();

  const service = registerPreviewTransport(
    app,
    {
      browserProblem: () => null,
      resolveBinding: async (id) => ({
        id,
        hostId: "host",
        sessionId: "session",
        runId: "run",
        localUrl: "http://127.0.0.1:61019/",
      }),
      validateBinding: async (binding) => assert.equal(binding.runId, "run"),
      call: async (_binding, command) => {
        requests++;

        if (command.path.startsWith("/api/") || command.method !== "GET") {
          failures.push("Non-fixture request");
          throw new Error("Non-fixture request");
        }

        if (command.path === "/current.html") frames++;

        if (
          (mode === "controls" && controls.has(command.path)) ||
          (mode === "held" && /^\/index-[\w-]+\.js$/u.test(command.path)) ||
          ((mode === "heldApp" || mode === "phone") &&
            /^\/current-[\w-]+\.js$/u.test(command.path))
        ) {
          blocked = true;
          await gate.promise;
        }

        await delay(80);
        const result = await host.http(command);

        if (profile) {
          totalRpcBytes +=
            Buffer.byteLength(JSON.stringify(command)) +
            Buffer.byteLength(JSON.stringify(result));

          if (result.status === 304) validated++;
        }

        if (result.status === 200 && /\.(css|js)$/u.test(command.path)) {
          rpcBytes += Buffer.byteLength(JSON.stringify(result));

          if (diffViewers.has(command.path)) diffLoaded = true;
          full.set(command.path, (full.get(command.path) ?? 0) + 1);

          if (
            command.path.endsWith(".js") &&
            new Headers(result.headers).has("x-omnyo-preview-analysis-v1")
          )
            scripts.add(command.path);
        }

        return result;
      },
    },
    () => async (_c, next) => next(),
  );

  page.on("pageerror", (error) => failures.push(error.name));

  let origin = "http://127.0.0.1:38886";
  let http;

  async function receive(result, url) {
    const headers = Object.fromEntries(result.headers);

    if (
      !result.ok ||
      headers["cache-control"] !== "no-store" ||
      Object.keys(headers).some((key) =>
        key.startsWith("x-omnyo-preview-analysis"),
      )
    )
      failures.push("Unexpected response " + result.status);

    const payload = Buffer.from(await result.arrayBuffer());

    // INVARIANT: Both frames share the same simulated downlink. Charge response bytes before delivery.
    if (profile && downlinkMbps > 0) {
      const now = performance.now();
      availableAt =
        Math.max(now, availableAt) +
        (payload.length * 8) / (downlinkMbps * 1000);
      await delay(availableAt - now);
    }

    const body =
      nativeHttp || headers["content-encoding"] !== "br"
        ? payload
        : brotliDecompressSync(payload);

    if (/\.(css|js)$/u.test(url.pathname))
      assets.push({
        at: Date.now(),
        relay: payload.length,
        decoded: nativeHttp ? undefined : body.length,
      });

    if (!nativeHttp) delete headers["content-encoding"];

    return { status: result.status, headers, body };
  }

  async function intercept(route) {
    const request = route.request();
    const url = new URL(request.url());

    if (url.origin !== origin) {
      failures.push("External request");

      return route.abort();
    }

    if (
      (mode === "failedImport" &&
        /\/current-app-[\w-]+\.js$/u.test(url.pathname)) ||
      (mode === "failedSidebar" &&
        sidebarPlugins.has("/" + url.pathname.split("/").at(-1)))
    ) {
      return route.abort();
    }

    if (url.pathname.endsWith("/playground-revision")) {
      revisionChecks++;

      return route.fulfill({
        json: {
          revision: "fixture",
          status: revisionChecks === 1 ? "Updating" : "Live",
        },
      });
    }

    const result = await app.request(url.href, {
      method: request.method(),
      headers: { ...request.headers(), "accept-encoding": "br" },
      body: request.postData() ?? undefined,
    });

    const response = await receive(result, url);

    if (!page.isClosed()) await route.fulfill(response);
  }

  try {
    if (nativeHttp) {
      const { createAdaptorServer } = createRequire(
        new URL("../../../server/package.json", import.meta.url),
      )("@hono/node-server");

      http = createAdaptorServer({
        fetch: async (req) => {
          const url = new URL(req.url);

          if (url.origin !== origin) return new Response(null, { status: 403 });

          const { body, headers, status } = await receive(
            await app.fetch(req),
            url,
          );

          return new Response(body, { status, headers });
        },
      });
      await new Promise((resolve, reject) => {
        http.once("error", reject);
        http.listen(0, "127.0.0.1", resolve);
      });
      origin = "http://127.0.0.1:" + http.address().port;
      page.on("request", (request) => {
        if (new URL(request.url()).origin !== origin)
          failures.push("External request");
      });
    } else await page.route("**/*", intercept);

    await page.addInitScript(
      ({ fallback, text }) => {
        if (fallback)
          Object.defineProperty(Element.prototype, "moveBefore", {
            value: undefined,
          });

        if (window === window.top) {
          window.addEventListener("message", (event) => {
            if (
              event.data !== "test:first-message" &&
              event.data !== "test:transcript"
            )
              return;

            const key =
              event.data === "test:first-message"
                ? "firstMessageMs"
                : "transcriptMs";

            const visible = () => {
              if (document.getElementById("state")?.hidden)
                window[key] ??= performance.now();
              else requestAnimationFrame(visible);
            };

            requestAnimationFrame(visible);
          });
        } else if (location.pathname.endsWith("/current.html")) {
          function observeMessage(node, label) {
            const seen = new IntersectionObserver((entries) => {
              if (
                entries.some((entry) => entry.intersectionRatio > 0) &&
                node.checkVisibility({ visibilityProperty: true })
              ) {
                seen.disconnect();
                window.top.postMessage(label, "*");
              }
            });

            seen.observe(node);
          }

          let transcript;

          const observer = new MutationObserver(() => {
            if (!transcript) {
              const first = document.querySelector(
                "#sample-transcript article",
              );

              if (first?.textContent.includes(text)) {
                transcript = first;
                observeMessage(first, "test:transcript");
              }
            }

            const root = document.getElementById("root");

            if (
              root &&
              !root.querySelector(":scope > p[role=status]") &&
              document.readyState !== "loading"
            ) {
              window.rootChanged ??= performance.now();
            }

            const first = Array.from(
              document.querySelectorAll("[data-message-column]"),
            ).find((node) => node.textContent.includes(text));

            if (!first) return;
            window.promptMounted = performance.now();
            observer.disconnect();
            observeMessage(first, "test:first-message");
          });

          observer.observe(document, { subtree: true, childList: true });
        }
      },
      { fallback: mode === "serial", text: prompt },
    );
    const editor = page.frameLocator("#preview");
    const chat = editor.frameLocator('iframe[title="Omnyo preview"]');
    const open = origin + "/preview/fixture/";
    await page.goto(open + (mode === "prototype" ? "?view=prototype" : ""), {
      waitUntil: "commit",
    });

    if (mode === "prototype") {
      await chat.locator("[data-flow-list=Inbox]").waitFor();
      assert.equal(frames, 0);
      await chat
        .locator('[data-testid="sidebar-footer-bar"]')
        .getByRole("button", { name: "Settings" })
        .hover();
      await chat
        .getByRole("tooltip", { name: "Settings" })
        .first()
        .waitFor({ timeout: 3000 });
      await editor
        .getByRole("button", { name: "Current app", exact: true })
        .click();
    }

    const transcript = chat.locator("#sample-transcript");

    if (mode === "failedImport") {
      await transcript
        .getByText("Couldn’t load the sample app. Reload to try again.")
        .waitFor();
      assert(await transcript.getByText(prompt, { exact: true }).isVisible());
      assert.equal(frames, 1);
      assert(failures.every((f) => f === "TypeError" || f === "Error"));
      console.log(
        "Import failure leaves a readable transcript and reload guidance",
      );

      return;
    }

    if (mode === "phone") {
      await page.waitForFunction(() => window.transcriptMs > 0);
      assert(
        await transcript.evaluate(
          (node) => node.scrollWidth <= node.clientWidth,
        ),
      );
      await transcript.getByText(prompt, { exact: true }).waitFor();
      gate.resolve();
      await transcript.waitFor({ state: "detached" });
      await chat.locator("#root [data-message-column]").first().waitFor();
      assert.deepEqual(failures, []);
      assert.equal(frames, 1);
      console.log(
        "Narrow dark sample painted and handed off without horizontal overflow",
      );

      return;
    }

    if (mode === "heldApp") {
      await page.waitForFunction(() => window.transcriptMs > 0);
      assert(blocked);
      assert.equal(
        await chat.locator("#root [data-message-column]").count(),
        0,
      );
      assert.equal(await transcript.locator("article").count(), 4);
      assert.equal(await transcript.locator("li").count(), 3);
      assert(await transcript.getByText(prompt, { exact: true }).isVisible());
      await transcript.evaluate((node, text) => {
        window.transcriptText = Array.from(
          node.querySelectorAll("article"),
          (n) => n.textContent.replace(/\s/g, ""),
        );
        window.handoffFailures = [];

        const check = () => {
          const columns = [
            ...document.querySelectorAll(
              "#sample-transcript article, #root [data-message-column]",
            ),
          ];

          const visible = columns.filter(
            (c) =>
              c.textContent.includes(text) &&
              c.checkVisibility({ visibilityProperty: true }),
          );

          if (visible.length !== 1) window.handoffFailures.push(visible.length);

          if (node.isConnected) requestAnimationFrame(check);
        };

        check();
      }, prompt);
      gate.resolve();
    }

    await page
      .waitForFunction(() => window.firstMessageMs > 0)
      .catch(async (error) => {
        console.log({
          mode,
          requests,
          frames,
          blocked,
          failures,
          prepared: scripts.size,
        });

        for (const frame of page.frames()) {
          console.log(
            await frame.evaluate(
              (text) => ({
                prompt: document.body?.innerText.includes(text),
                columns: document.querySelectorAll("[data-message-column]")
                  .length,
                overlay: document.getElementById("state")?.hidden,
                ready: document.readyState,
              }),
              prompt,
            ),
          );
        }

        throw error;
      });

    const { elapsed, readable } = await page.evaluate(() => ({
      elapsed: Math.round(window.firstMessageMs),
      readable: Math.round(window.transcriptMs ?? window.firstMessageMs),
    }));

    assert.equal(await transcript.count(), 0);

    const message = chat.getByText(prompt, { exact: true }).first();
    assert(await message.isVisible());

    if (mode === "heldApp") {
      assert(readable < elapsed);
      await chat.locator("#root [data-message-column]").nth(3).waitFor();

      const { failures, contentMatches } = await message.evaluate(async () => {
        await new Promise(requestAnimationFrame);

        const live = Array.from(
          document.querySelectorAll("#root [data-message-column]"),
          (n) => n.textContent.replace(/\s/g, ""),
        );

        return {
          failures: window.handoffFailures,
          contentMatches: window.transcriptText.map((text, i) =>
            live[i]?.includes(text),
          ),
        };
      });

      assert.deepEqual(failures, []);
      assert.deepEqual(contentMatches, [true, true, true, true]);
    }

    if (mode === "failedSidebar") {
      await chat
        .getByText("Sidebar controls failed to load. Reload to try again.")
        .waitFor();
      await chat
        .locator(".ProseMirror[contenteditable=true]")
        .first()
        .waitFor();
      assert(await message.isVisible());
      assert.deepEqual(failures, []);
      console.log(
        "The live chat and reply editor survive sidebar load failure",
      );

      return;
    }

    if (mode === "controls") {
      const composer = chat
        .locator(".ProseMirror[contenteditable=true]")
        .first();

      const sidebar = chat.locator("[data-sidebar-thread-id]").first();
      assert.equal(
        await chat.locator("#root [data-message-column]").count(),
        4,
      );
      assert.equal(await composer.count(), 0);
      assert.equal(await sidebar.count(), 0);
      await message.evaluate((node) => {
        const { x, width } = node.getBoundingClientRect();
        window.unstable = false;

        const check = () => {
          const box = node.getBoundingClientRect();

          if (
            !node.isConnected ||
            !node.checkVisibility({ visibilityProperty: true }) ||
            Math.abs(x - box.x) > 1 ||
            Math.abs(width - box.width) > 1
          )
            window.unstable = true;
        };

        const observer = new MutationObserver(check);
        observer.observe(document.getElementById("root"), {
          childList: true,
          subtree: true,
          attributes: true,
        });

        const frame = () => {
          check();

          if (!window.finished) requestAnimationFrame(frame);
          else observer.disconnect();
        };

        frame();
      });
      gate.resolve();
      await composer.waitFor();
      await sidebar.waitFor();
      await chat.locator("[data-usage-ring]").first().waitFor();
      assert(blocked);
      assert(!diffLoaded);
      assert(
        await message.evaluate(async () => {
          const diff =
            window.__omnyoPluginRuntime.pluginSdkApp.experimental_Diff;

          if (diff.isLoaded()) return false;
          await diff.preload();

          return diff.isLoaded();
        }),
      );
      assert.equal(
        await message.evaluate(async () => {
          window.finished = true;
          await new Promise(requestAnimationFrame);

          return window.unstable;
        }),
        false,
      );

      const status = editor.locator(".lab-connection");
      await editor.locator('.lab-connection[data-state="Updating"]').waitFor();
      await status.evaluate(() => {
        Object.defineProperty(document, "hidden", {
          value: true,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const before = revisionChecks;
      await delay(4100);
      assert.equal(revisionChecks, before);
      await status.evaluate(() => {
        delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await editor
        .locator('.lab-connection[data-state="Live"]')
        .waitFor({ timeout: 1200 });
      assert.equal(revisionChecks, before + 1);

      const model = chat.getByRole("button", { name: /^All models/u }).first();

      const menuLoaded = () =>
        [...full.keys()].some((path) =>
          path.startsWith("/ModelReasoningMenu-"),
        );

      assert(!menuLoaded());
      await model.click({ timeout: 3000 });
      await chat.getByLabel("Search models").first().waitFor({ timeout: 3000 });
      await chat
        .locator("[data-model-matrix-row]")
        .first()
        .waitFor({ timeout: 3000 });
      assert(menuLoaded());
      await page.keyboard.press("Escape");
      await chat
        .getByLabel("Search models")
        .first()
        .waitFor({ state: "hidden" });
      await composer.fill("Draft after handoff");
      assert(
        await composer.evaluate((node) =>
          node.textContent.includes("Draft after handoff"),
        ),
      );
    }

    if (profile) {
      async function record(navigation, start, readable, elapsed) {
        const phases = await message.evaluate((_, origin) => {
          const [nav] = performance.getEntriesByType("navigation");
          const offset = performance.timeOrigin - origin;
          const ms = (time) => Math.round(offset + time);

          return {
            start: ms(0),
            html: ms(nav.responseEnd),
            entry: ms(nav.domContentLoadedEventEnd),
            root: ms(window.rootChanged),
            prompt: ms(window.promptMounted),
          };
        }, start);

        await chat
          .locator(".ProseMirror[contenteditable=true]")
          .first()
          .waitFor();
        await chat.locator("[data-sidebar-thread-id]").first().waitFor();
        await chat.locator("[data-usage-ring]").first().waitFor();
        const ready = Math.round(Date.now() - start);
        const initial = assets.filter((a) => a.at <= start + elapsed);
        const sum = (rows, key) => rows.reduce((n, a) => n + a[key], 0);
        const relayBytes = sum(assets, "relay");
        const decodedBytes = nativeHttp ? undefined : sum(assets, "decoded");
        const readyRpc = rpcBytes;

        // INVARIANT: Count speculative requests that finish just after the controls become usable.
        await delay(500);
        console.log(
          "profile",
          JSON.stringify({
            navigation,
            nativeHttp,
            downlinkMbps,
            requests,
            validated,
            totalRpcBytes,
            rpcBytes: readyRpc,
            relayBytes,
            decodedBytes,
            settledRelay: sum(assets, "relay"),
            initialRelay: sum(initial, "relay"),
            initialDecoded: nativeHttp ? undefined : sum(initial, "decoded"),
            ...phases,
            readable,
            elapsed,
            ready,
          }),
        );
      }

      await record(
        "cold",
        await page.evaluate(() => performance.timeOrigin),
        readable,
        elapsed,
      );

      for (const path of full.keys()) {
        if (path.endsWith(".js"))
          assert(scripts.has(path), "Unprepared script " + path);
      }

      assets.length = 0;
      requests = validated = totalRpcBytes = rpcBytes = 0;

      // INVARIANT: Reuse the iframe URL within its existing grant. Reloading the outer shell would mint a different grant.
      const offset = await page.evaluate(() => {
        const frame = document.getElementById("preview");
        window.firstMessageMs = window.transcriptMs = undefined;
        const now = performance.now();
        frame.setAttribute("src", frame.src);

        return now;
      });

      await page.waitForFunction(() => window.firstMessageMs > 0);

      const repeat = await page.evaluate(
        (offset) => ({
          start: performance.timeOrigin + offset,
          readable: Math.round(
            (window.transcriptMs ?? window.firstMessageMs) - offset,
          ),
          elapsed: Math.round(window.firstMessageMs - offset),
        }),
        offset,
      );

      assert(await message.isVisible());
      await record("repeat", repeat.start, repeat.readable, repeat.elapsed);
      assert(validated > 0);
      assert.equal(rpcBytes, 0, "unchanged repeat downloaded full assets");
    }

    if (mode === "held") {
      assert(blocked);
      assert.equal(await editor.locator(".lab").count(), 0);
      await message.evaluate((node) => {
        window.retainedMessage = node;

        const sample = () => {
          if (!node.isConnected || !node.getClientRects().length)
            window.lostMessage = true;
          else requestAnimationFrame(sample);
        };

        requestAnimationFrame(sample);
      });
      gate.resolve();
      await editor.locator(".lab-frame #playground-sample").waitFor();
      assert(
        await message.evaluate(
          (node) => window.retainedMessage === node && !window.lostMessage,
        ),
      );
      await editor.getByRole("button", { name: "Phone", exact: true }).click();
      await editor.locator('.lab-frame[data-device="phone"]').waitFor();
      await editor
        .getByRole("button", { name: "Desktop", exact: true })
        .click();
      await editor
        .getByRole("button", { name: "Prototype", exact: true })
        .click();
      await chat.locator("[data-flow-list=Inbox]").waitFor();
      await editor
        .getByRole("button", { name: "Current app", exact: true })
        .click();

      await message.waitFor({ state: "visible" });
      assert(
        await message.evaluate(
          (node) =>
            window.retainedMessage?.ownerDocument === node.ownerDocument,
        ),
      );
    }

    assert.equal(frames, profile ? 2 : 1);
    assert.deepEqual(failures, []);
    const duplicates = [...full.values()].filter((count) => count > 1).length;
    console.log(
      JSON.stringify({
        mode,
        readable,
        elapsed,
        requests,
        frames,
        prepared: scripts.size,
        duplicates,
      }),
    );

    if (mode !== "controls" && !profile)
      await chat
        .locator(".ProseMirror[contenteditable=true]")
        .first()
        .waitFor();

    if (mode === "controls") {
      const relay = assets.reduce((n, a) => n + a.relay, 0);
      const decoded = assets.reduce((n, a) => n + a.decoded, 0);
      assert(relay < decoded / 2);
    }

    assert.equal(
      duplicates,
      0,
      [...full]
        .filter(([, n]) => n > 1)
        .map(([asset]) => asset)
        .join(","),
    );

    return { readable, live: elapsed };
  } finally {
    gate.resolve();
    await page.close();

    if (http) {
      http.closeAllConnections?.();
      await new Promise((resolve) => http.close(resolve));
    }

    host.dispose();
    await service.dispose();
  }
}

async function run() {
  const analysis = await createPlaygroundAnalysis();
  let server, browser;

  try {
    process.env.OMNYO_PLAYGROUND_ANALYSIS_PIPE = analysis.pipe;

    const options = {
      root,
      configFile: resolve(root, "vite.config.ts"),
      ...(!profile && {
        define: {
          "import.meta.env.VITE_PLAYGROUND_REVISION": JSON.stringify("fixture"),
        },
      }),
      build: { outDir },
      logLevel: "error",
    };

    const { output } = await build(options);

    for (const html of output) {
      if (html.type !== "asset" || !html.fileName.endsWith(".html")) continue;

      for (const match of String(html.source).matchAll(
        /(?:src|href)="\.\/([^"]+\.(?:js|css))"/gu,
      )) {
        const name = match[1];
        const asset = output.find((f) => f.fileName === name);

        const bytes = Buffer.from(
          asset.type === "chunk" ? asset.code : asset.source,
        );

        const script = name.endsWith(".js");
        const prepared = analysis.lookup(bytes, script ? "js" : "css");

        if (script) assert(prepared?.plan, "Unprepared script " + name);

        if (bytes.length >= 1024)
          assert(prepared?.brotliBase64, "Uncompressed asset " + name);
      }
    }

    for (const chunk of output) {
      if (chunk.type !== "chunk") continue;

      if (chunk.facadeModuleId?.endsWith("/chat-topics/app.tsx"))
        sidebarPlugins.add("/" + chunk.fileName);

      if (
        chunk.moduleIds.some((id) =>
          /\/(?:thread-detail\/ThreadDetailPromptArea\.tsx|editor\/prompt-editor-pool\.ts|promptbox\/PromptBoxInternal\.tsx|chat-topics\/app\.tsx|account-usage\/app\.tsx)$/u.test(
            id,
          ),
        )
      )
        controls.add("/" + chunk.fileName);

      if (
        chunk.moduleIds.some(
          (id) =>
            id.endsWith("/components/CodeView.js") &&
            id.includes("@pierre/diffs"),
        )
      )
        diffViewers.add("/" + chunk.fileName);
    }

    assert(controls.size >= 3 && diffViewers.size > 0);
    server = await preview({
      ...options,
      configFile: false,
      publicDir: false,
      appType: "mpa",
      preview: { host: "127.0.0.1", port: 0, strictPort: true, cors: false },
    });
    browser = await chromium.launch({
      channel: "chrome",
      chromiumSandbox: true,
      headless: true,
    });
    console.log("Chromium", browser.version());

    if (profile) {
      for (let i = 0; i < 5; i++)
        await check(browser, server, analysis, "early");

      return;
    }

    await check(browser, server, analysis, "controls");
    await check(browser, server, analysis, "failedSidebar");
    await check(browser, server, analysis, "heldApp");
    await check(browser, server, analysis, "failedImport");
    await check(browser, server, analysis, "phone");
    await check(browser, server, analysis, "held");
    await check(browser, server, analysis, "prototype");
    const times = { serial: [], early: [] };

    for (let i = 0; i < 5; i++) {
      for (const mode of i % 2 === 0
        ? ["serial", "early"]
        : ["early", "serial"]) {
        times[mode].push(await check(browser, server, analysis, mode));
      }
    }

    for (const [mode, values] of Object.entries(times))
      for (const field of ["readable", "live"])
        console.log(
          mode,
          field,
          "median ms",
          values.map((v) => v[field]).sort((a, b) => a - b)[2],
        );
  } finally {
    await browser?.close();
    server?.httpServer?.closeAllConnections?.();
    await server?.close();
    analysis.close();
  }
}

run().then(
  () => process.exit(0),
  (error) => {
    console.error(
      error.name,
      String(error.message)
        .replace(/\/preview-content\/[^/\s]+\/[^/\s]+/gu, "[private]")
        .slice(0, 600),
      error.stack
        ?.split("\n")
        .filter((line) => line.includes("early-iframe.mjs:"))
        .slice(0, 3),
    );
    process.exit(1);
  },
);
