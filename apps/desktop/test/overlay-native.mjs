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
import { inspectGeometry } from "./overlay-geometry.mjs";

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
  const evaluate = (code) => wc.executeJavaScript(code);

  const find = createDesktopFindViewManager({
    preloadPath: join(__dirname, "find.cjs"),
    onBounds: (_, bounds) => wc.send(WINDOW_FIND_BOUNDS_CHANNEL, bounds),
  });

  const browser = createDesktopBrowserViewManager({
    pagePreloadPath: null,
    partition: "overlay-regression",
    dispatchAppCommand() {},
    focusHostWebContents() {},
    resolveAppCommand: () => null,
    onViewAttached: (id) => find.raise(id),
  });

  ipcMain.on(WINDOW_FIND_OCCLUSION_CHANNEL, (event, value) => {
    if (event.sender === wc && typeof value === "boolean")
      find.setOccluded(wc.id, value);
  });

  const senderOptions = {
    applicationWindowWebContentsIds: new Set([wc.id]),
    getAllowedAppOrigin: () => origin,
  };

  registerDesktopWindowPaletteIpc(
    createTrustedIpcRegistrar(ipcMain, senderOptions),
    find,
  );
  registerDesktopBrowserIpc(browser, senderOptions);
  ipcMain.handle(OMNYO_DESKTOP_BROWSER_TARGET_CHANNEL, () => null);
  ipcMain.handle(OMNYO_DESKTOP_BROWSER_GET_CONTROL_CHANNEL, () => null);

  async function setViewport([width, height, zoom]) {
    host.setContentSize(width, height);
    wc.setZoomFactor(zoom);
    await until(
      () =>
        evaluate(
          `(async () => {
            const matches = () => [innerWidth, visualViewport.width].every(w => Math.abs(w - ${width / zoom}) <= 1)
              && [innerHeight, visualViewport.height].every(h => Math.abs(h - ${height / zoom}) <= 1);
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
    await host.loadURL(origin + "/auth/callback?status=error");
    await until(
      () =>
        evaluate(
          'document.querySelector("#root h1")?.textContent === "Authentication failed"',
        ),
      "Omnyo App route",
      90000,
    );
    await evaluate("document.fonts.ready.then(() => true)");
    await evaluate(
      "window.inspectGeometry = (" + inspectGeometry.toString() + "); void 0",
    );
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
    } finally {
      delete globalThis.__overlayHits;
      await evaluate("delete globalThis.__overlayHits");
    }
  }

  try {
    await loadApp();

    const nativeRuns = nativeOverlayRuns();

    for (const { entry, viewport } of nativeRuns)
      await runNative(entry, viewport);

    const runs = overlayRuns();

    for (const run of runs) {
      const entry = overlayRegistry.find((item) => item.id === run.id);
      const [width, height, zoom] = run.viewport;
      await setViewport(run.viewport);
      console.log("Checking", run.id, width, height, zoom, run.placement);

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
    );

    const negative = await evaluate("window.checkDefects()");
    console.log("Detected defects", negative);

    for (const kind of [
      "clipped-panel",
      "clipped-text",
      "covered-text",
      "covered-control",
    ])
      assert.ok(negative.includes(kind));

    assert.equal(host.isVisible(), false);
  } finally {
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
