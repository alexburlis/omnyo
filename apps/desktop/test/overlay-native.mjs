import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, ipcMain, session } from "electron";
import { createDesktopBrowserViewManager } from "../src/desktop-browser-view";
import * as nativeFixtures from "./overlay-native-fixtures.mjs";
import {
  overlayRegistry,
  overlayRuns,
  requireSiteHits,
} from "../../app/tests/overlay-registry.mjs";
import { createDesktopFindViewManager } from "../src/desktop-find-view";
import {
  OMNYO_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  WINDOW_FIND_BOUNDS_CHANNEL,
  WINDOW_FIND_OCCLUSION_CHANNEL,
} from "../src/desktop-window-command-ipc";
import { OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL } from "../src/desktop-browser-ipc";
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
  ipcMain.on(
    OMNYO_DESKTOP_BROWSER_SET_VISIBLE_WITHOUT_FOCUS_CHANNEL,
    (event, request) => {
      if (event.sender === wc && request.tabId === "test") {
        browser.setVisibleWithoutFocus({ hostWindow: host, request });
      }
    },
  );

  try {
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

    for (const entry of overlayRegistry.filter(
      (item) => item.kind === "native",
    )) {
      globalThis.__overlayHits = new Set();
      await evaluate("globalThis.__overlayHits = new Set(); void 0");
      await nativeFixtures[entry.id]({
        browser,
        find,
        host,
        wc,
        evaluate,
        until,
      });

      const rendererHits = await evaluate(
        "Array.from(globalThis.__overlayHits)",
      );

      requireSiteHits(
        entry,
        new Set([...globalThis.__overlayHits, ...rendererHits]),
      );
      delete globalThis.__overlayHits;
      await evaluate("delete globalThis.__overlayHits");
      console.log("Native fixture", entry.id, entry.sites.length, "sites");
    }

    const runs = overlayRuns();

    for (const run of runs) {
      const entry = overlayRegistry.find((item) => item.id === run.id);
      const [width, height, zoom] = run.viewport;
      host.setContentSize(width, height);
      wc.setZoomFactor(zoom);
      await until(
        () =>
          evaluate(
            `Math.abs(innerWidth - ${width / zoom}) <= 1 && Math.abs(innerHeight - ${height / zoom}) <= 1`,
          ),
        "renderer viewport",
      );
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
