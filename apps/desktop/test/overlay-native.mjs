import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, ipcMain, session } from "electron";
import { createDesktopBrowserViewManager } from "../src/desktop-browser-view";
import * as nativeFixtures from "./overlay-native-fixtures.mjs";
import {
  nativeOverlayRuns,
  overlayRegistry,
  overlayRuns,
  requireSiteHits,
} from "../../app/tests/overlay-registry.mjs";
import { createTrustedIpcRegistrar } from "../src/desktop-ipc-sender";
import {
  createDesktopFindViewManager,
  registerDesktopWindowPaletteIpc,
} from "../src/desktop-find-view";
import { createDesktopToastOverlayManager } from "../src/desktop-toast-overlay-view";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL,
  toastOverlaySyncRequestSchema,
} from "../src/toast-overlay-ipc";
import {
  OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  WINDOW_FIND_BOUNDS_CHANNEL,
  WINDOW_FIND_OCCLUSION_CHANNEL,
} from "../src/desktop-window-command-ipc";
import { registerDesktopBrowserIpc } from "../src/desktop-browser-main-ipc";
import {
  OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
  OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL,
} from "../src/desktop-browser-ipc";
import { OMNYO_DESKTOP_GET_INFO_CHANNEL } from "../src/desktop-update-ipc";
import { observeFailures, nativeLayers } from "./overlay-failure.mjs";
import { geometrySource } from "./overlay-geometry.mjs";
import { rendererRunsByViewport } from "./overlay-viewport.mjs";

if (process.platform === "darwin") app.setActivationPolicy("prohibited");

const origin = process.argv.at(-1);

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/u);

app.on("browser-window-focus", () => app.exit(2));

async function until(test, description, ms = 5000) {
  const end = Date.now() + ms;

  while (!(await test())) {
    if (Date.now() > end)
      throw new Error("Timed out waiting for " + description);
    await delay(50);
  }
}

async function run() {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((request, done) => {
    const url = new URL(request.url);
    done({
      cancel:
        url.origin !== origin &&
        !["data:", "blob:", "about:"].includes(url.protocol),
    });
  });

  const host = new BrowserWindow({
    show: false,
    focusable: false,
    width: 920,
    height: 480,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // INVARIANT: Hidden Windows tests need frames even when Session 0 throttles the window to 1 Hz.
      offscreen: process.platform === "win32",
    },
  });

  ipcMain.handle(OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL, () => ({
    isFullScreen: host.isFullScreen(),
    isFocused: host.isFocused(),
    systemAccent: null,
  }));
  ipcMain.handle(OMNYO_DESKTOP_GET_INFO_CHANNEL, () => ({
    version: "0.0.0-test",
    platform:
      process.platform === "darwin"
        ? "macos"
        : process.platform === "win32"
          ? "windows"
          : "linux",
    lastCheckedAt: null,
    latestVersion: null,
    pendingVersion: null,
    updateDownloaded: false,
    updateAvailable: false,
  }));
  const wc = host.webContents;
  const failures = observeFailures(host, join(__dirname, ".."));
  const evaluate = (code) => wc.executeJavaScript(code);
  let booting = false;
  const fatalBootErrors = [];
  const consoleErrors = [];

  function isExpectedOfflineApiError(message, sourceId) {
    if (
      message.includes("503") &&
      (message.includes("/api") ||
        sourceId.includes("/api") ||
        message.includes("Failed to load resource"))
    ) {
      return true;
    }

    return (
      sourceId.includes("/@vite/client") &&
      (message.includes("failed to connect to websocket") ||
        message.includes("Failed to send error to Vite server"))
    );
  }

  function isFatalBootConsoleError(message) {
    return (
      message.includes("Uncaught ") ||
      message.includes("Failed to fetch dynamically imported module") ||
      message.includes("Failed to load module script") ||
      message.includes("SyntaxError") ||
      message.includes("ReferenceError")
    );
  }

  wc.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      const detail = `did-fail-load (${errorCode} ${errorDescription}) at ${validatedURL}`;
      fatalBootErrors.push(detail);
      console.error("[overlay-native]", detail);
    },
  );
  wc.on("render-process-gone", (_event, details) => {
    const detail = `render-process-gone (${details.reason}, exitCode=${details.exitCode})`;
    fatalBootErrors.push(detail);
    console.error("[overlay-native]", detail);
  });
  wc.on("console-message", (event) => {
    if (event.level !== "error") return;
    const message = String(event.message ?? "");
    const sourceId = String(event.sourceId ?? "");

    if (isExpectedOfflineApiError(message, sourceId)) return;

    const location = sourceId ? ` (${sourceId}:${event.lineNumber ?? 0})` : "";

    const detail = `${message}${location}`;
    consoleErrors.push(detail);
    console.error("[overlay-native console error]", detail);

    if (booting && isFatalBootConsoleError(message)) {
      fatalBootErrors.push(detail);
    }
  });

  const find = createDesktopFindViewManager({
    preloadPath: join(__dirname, "find.cjs"),
    onBounds: (_, bounds) => wc.send(WINDOW_FIND_BOUNDS_CHANNEL, bounds),
  });

  const toastOverlay = createDesktopToastOverlayManager({
    preloadPath: join(__dirname, "toastOverlay.cjs"),
    onRaised: (id) => find.raise(id),
  });

  const browser = createDesktopBrowserViewManager({
    pagePreloadPath: null,
    partition: "overlay-regression",
    dispatchAppCommand() {},
    focusHostWebContents() {},
    resolveAppCommand: () => null,
    onViewAttached: (id) => {
      toastOverlay.raise(id);
      find.raise(id);
    },
  });

  ipcMain.on(WINDOW_FIND_OCCLUSION_CHANNEL, (event, value) => {
    if (event.sender === wc && typeof value === "boolean")
      find.setOccluded(wc.id, value);
  });

  ipcMain.on(OMNYO_DESKTOP_TOAST_OVERLAY_SYNC_CHANNEL, (event, value) => {
    if (event.sender !== wc) return;
    const parsed = toastOverlaySyncRequestSchema.safeParse(value);

    if (parsed.success) toastOverlay.sync(host, parsed.data);
  });

  const senderOptions = {
    applicationWindowWebContentsIds: new Set([wc.id]),
    getAllowedAppOrigin: () => origin,
  };

  registerDesktopWindowPaletteIpc(
    createTrustedIpcRegistrar(ipcMain, senderOptions),
    [find, toastOverlay],
  );
  registerDesktopBrowserIpc(browser, senderOptions);
  ipcMain.handle(OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL, () => null);
  ipcMain.handle(OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL, () => null);

  function viewportBounds([width, height, zoom]) {
    return `[innerWidth, visualViewport.width].every(w => Math.abs(w - ${width / zoom}) <= 1)
              && [innerHeight, visualViewport.height].every(h => Math.abs(h - ${height / zoom}) <= 1)`;
  }

  function matchesViewport(viewport) {
    const [width, height] = host.getContentSize();

    return (
      width === viewport[0] &&
      height === viewport[1] &&
      Math.abs(wc.getZoomFactor() - viewport[2]) < 1e-6 &&
      evaluate(viewportBounds(viewport))
    );
  }

  async function setViewport(viewport) {
    const [width, height, zoom] = viewport;
    host.setContentSize(width, height);
    wc.setZoomFactor(zoom);
    await until(
      () =>
        evaluate(
          `(async () => {
            const matches = () => ${viewportBounds(viewport)};
            if (!matches()) return false;
            // Deliver resize and scroll events before mounting menus that dismiss on either.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return matches();
          })()`,
        ),
      "renderer viewport",
    );
  }

  async function loadApp() {
    booting = true;

    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        fatalBootErrors.length = 0;
        consoleErrors.length = 0;
        await host.loadURL(origin + "/auth/callback?status=error");
        let retryStartup = false;

        try {
          await until(
            async () => {
              if (fatalBootErrors.length > 0) {
                throw new Error(
                  "Omnyo App route failed during boot: " +
                    fatalBootErrors.join(" | "),
                );
              }

              const state = await evaluate(`(() => {
                const overlay = document.querySelector("vite-error-overlay");
                if (overlay) {
                  const text = overlay.shadowRoot?.textContent || overlay.textContent || "Vite error overlay shown";
                  return { viteError: text.trim().slice(0, 1200) };
                }
                const heading = document.querySelector("#root h1")?.textContent;
                if (heading === "Could not start the app") {
                  return { startupError: true };
                }
                return { ready: heading === "Authentication failed" };
              })()`);

              if (state?.viteError) {
                throw new Error(
                  "Omnyo App route failed with Vite error overlay: " +
                    state.viteError,
                );
              }

              if (state?.startupError) {
                if (attempt === 0) {
                  retryStartup = true;

                  return true;
                }

                const detail = await evaluate(
                  `import("/src/app-entry.tsx").then(() => "resolved on retry", (err) => String(err?.stack || err))`,
                ).catch((err) => String(err?.stack || err));

                throw new Error(
                  "Omnyo App route failed during app-entry import: " + detail,
                );
              }

              return state?.ready === true;
            },
            "Omnyo App route",
            90000,
          );
        } catch (error) {
          if (fatalBootErrors.length > 0) {
            const message =
              error instanceof Error ? error.message : String(error);

            if (message.startsWith("Omnyo App route failed")) throw error;
            throw new Error(
              "Omnyo App route failed during boot: " +
                fatalBootErrors.join(" | "),
              { cause: error },
            );
          }

          let snapshot = "unavailable";

          try {
            snapshot = await Promise.race([
              evaluate(`JSON.stringify({
                readyState: document.readyState,
                rootText: (document.querySelector("#root")?.textContent || "").trim().slice(0, 300)
              })`),
              delay(2000).then(() => "timed out"),
            ]);
          } catch {}

          const tail = consoleErrors.slice(-10).join(" | ") || "none";
          const base = error instanceof Error ? error.message : String(error);
          throw new Error(
            `${base} (url=${wc.getURL()}, snapshot=${snapshot}, consoleErrors=${tail})`,
            { cause: error },
          );
        }

        if (!retryStartup) break;
        console.error(
          "[overlay-native] Retrying app route once after initial startup error (cold Vite dep optimization)",
        );
      }
    } finally {
      booting = false;
    }

    await evaluate("document.fonts.ready.then(() => true)");
    await evaluate(
      "window.inspectGeometry = (" + geometrySource() + "); void 0",
    );
    await failures.reset();
    const page = await evaluate("inspectGeometry()");
    assert.ok(page.texts >= 2);
    console.log("App route", JSON.stringify(page));
    assert.deepEqual(page.issues, []);

    await evaluate(
      'import(location.origin + "/tests/overlay-smoke.jsx").then(m => m.start())',
    );
  }

  async function runNative(entry, viewport) {
    if (viewport) await setViewport(viewport);
    await failures.reset();
    globalThis.__overlayHits = new Set();
    await evaluate("globalThis.__overlayHits = new Set(); void 0");

    async function collectHits() {
      const rendererHits = await evaluate(
        "Array.from(globalThis.__overlayHits)",
      );

      for (const key of rendererHits) globalThis.__overlayHits.add(key);
    }

    try {
      await nativeFixtures[entry.id]({
        browser,
        find,
        toastOverlay,
        host,
        wc,
        evaluate,
        until,
        setViewport,
        async reload() {
          await collectHits();
          await loadApp();
          await evaluate("globalThis.__overlayHits = new Set(); void 0");
        },
      });
      await collectHits();
      requireSiteHits(entry, globalThis.__overlayHits);
      console.log(
        "Native fixture",
        entry.id,
        entry.sites.length,
        "sites",
        viewport ?? "",
      );
    } catch (error) {
      console.error(
        "Native fixture",
        entry.id,
        JSON.stringify(nativeLayers(host)),
      );
      throw error;
    } finally {
      delete globalThis.__overlayHits;
      await evaluate("delete globalThis.__overlayHits");
    }
  }

  async function checkPanelResize() {
    await setViewport([1000, 600, 1]);
    // INVARIANT: Exercise Chromium hit testing and pointer capture without focusing the hidden window.
    wc.debugger.attach("1.3");

    try {
      await evaluate("window.panelFlow = window.panelResize(); void 0");

      for (;;) {
        const { done, value } = await evaluate("window.panelFlow.next()");

        if (done) break;
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          ...value,
          button: "left",
          buttons: value.type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });
      }

      console.log("Thread panel snap, focus, saved width and collapse passed");
    } finally {
      wc.debugger.detach();
      await evaluate(
        "window.panelFlow.return().then(() => { delete window.panelFlow })",
      );
    }
  }

  async function checkStability() {
    // INVARIANT: Use a separate document. The plugin test SDK installs its own runtime.
    await host.loadURL(origin + "/tests/stability.html");
    await setViewport([1024, 600, 1]);

    await failures.reset();

    const defects = await evaluate(
      'import(location.origin + "/tests/stability.js").then(m => m.checkStability())',
    );

    assert.deepEqual(defects, [
      "card y moved",
      "lane scroll changed",
      "lost focus",
      "opacity dropped",
      "y moved",
      "label overflow",
      "clipped or covered",
    ]);
    assert.equal(host.isVisible(), false);
    console.log(
      "Tasks project refresh and both board moves stable. Detected deliberate defects:",
      defects,
    );
  }

  try {
    if (process.argv.includes("--stability-only")) {
      await checkStability();

      return;
    }

    await loadApp();
    await checkPanelResize();

    const nativeRuns = nativeOverlayRuns();

    for (const { entry, viewport } of nativeRuns)
      await runNative(entry, viewport);

    const runs = overlayRuns();
    const rendererStart = performance.now();
    const ordered = rendererRunsByViewport(runs, setViewport, matchesViewport);

    for await (const run of ordered) {
      const entry = overlayRegistry.find((item) => item.id === run.id);
      const [width, height, zoom] = run.viewport;
      console.log("Checking", run.id, width, height, zoom, run.placement);

      await failures.reset();

      const samples = await evaluate(
        "window.runOverlay(" + JSON.stringify(run) + ")",
      );

      console.log("Measured", JSON.stringify(samples));
      assert.ok(
        Array.isArray(samples) && samples.length > 0,
        run.id + " produced no geometry",
      );

      for (const sample of samples) {
        assert.deepEqual(sample.issues, []);
        assert.ok(
          sample.panels &&
            sample.texts &&
            sample.actions >= (entry.minActions ?? 0),
          run.id + " incomplete sample",
        );
      }
    }

    console.log(
      "Overlay registry",
      overlayRegistry.length,
      "fixtures",
      nativeRuns.length,
      "native runs",
      runs.length,
      "renderer runs",
      Math.round(performance.now() - rendererStart),
      "ms in renderer fixtures",
    );

    await failures.reset();
    const { negative, intercepted } = await evaluate("window.checkDefects()");
    const proof = await failures.picture(intercepted);
    assert.ok(
      proof && proof.getSize().width === intercepted.viewport.width,
      "Expected an annotated screenshot of the blocked fixture",
    );
    console.log("Detected defects", negative);

    for (const kind of [
      "clipped-panel",
      "clipped-text",
      "covered-text",
      "covered-control",
    ])
      assert.ok(negative.includes(kind));

    assert.equal(host.isVisible(), false);
    await checkStability();
  } catch (error) {
    console.error(
      "Native layers, back to front",
      JSON.stringify(nativeLayers(host)),
    );
    await failures
      .record()
      .catch((reason) => console.error("Could not save screenshot", reason));
    throw error;
  } finally {
    toastOverlay.destroyAll();
    find.destroyAll();
    browser.destroyAll();
    host.destroy();
  }
}

run().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
