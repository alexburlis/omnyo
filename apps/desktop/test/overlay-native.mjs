import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, ipcMain, session } from "electron";
import { createDesktopBrowserViewManager } from "../src/desktop-browser-view";
import { createDesktopDialogWindow } from "../src/desktop-dialog-window";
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

    find.open(host, { topOffset: 48 });
    const findView = host.contentView.children.at(-1);
    browser.attach({
      hostWindow: host,
      request: {
        tabId: "test",
        threadId: "fixture",
        visible: false,
        url: "",
        bounds: { x: 400, y: 0, width: 520, height: 350 },
      },
    });
    browser.setVisibleWithoutFocus({
      hostWindow: host,
      request: { tabId: "test", visible: true },
    });
    const webView = host.contentView.children.at(-2);
    assert.equal(host.contentView.children.at(-1), findView);
    assert.ok(
      webView &&
        webView !== findView &&
        webView.getVisible() &&
        findView.getVisible(),
    );
    assert.ok(findView.getBounds().x >= webView.getBounds().x);
    await evaluate(
      'import(location.origin + "/tests/overlay-smoke.jsx").then(m => m.start())',
    );

    for (const zoom of [1, 1.25]) {
      wc.setZoomFactor(zoom);
      await until(
        () => evaluate(`innerWidth === ${920 / zoom}`),
        "zoom viewport",
      );
      // INVARIANT: This strip touches Find only after its native bounds are converted at 125%.
      await evaluate("window.positionOverlay('zoom-edge')");
      await until(
        () => !webView.getVisible() && findView.getVisible() === (zoom === 1),
        "zoom-only Find update",
      );
      await evaluate("window.positionOverlay('away')");
      await until(
        () => webView.getVisible() && findView.getVisible(),
        "uncovered views",
      );
      await evaluate("window.positionOverlay('browser')");
      await until(
        () => !webView.getVisible() && findView.getVisible(),
        "browser-only overlap",
      );
      await evaluate("window.positionOverlay('both')");
      await until(
        () => !webView.getVisible() && !findView.getVisible(),
        "Find overlap",
      );
      await evaluate("window.positionOverlay('away')");
      await until(
        () => webView.getVisible() && findView.getVisible(),
        "restored views",
      );
      await evaluate("window.positionOverlay('passive')");
      await until(
        () =>
          evaluate('!!document.querySelector("[data-omnyo-native-overlap]")'),
        "suppressed attachment preview",
      );
      assert.ok(webView.getVisible() && findView.getVisible());
      await evaluate("window.positionOverlay('both')");
      await until(
        () => !webView.getVisible() && !findView.getVisible(),
        "pinned preview",
      );
      await evaluate("window.positionOverlay('away')");
      await until(
        () => webView.getVisible() && findView.getVisible(),
        "unpinned preview",
      );
      await evaluate("window.positionOverlay('modal')");
      await until(
        () => !webView.getVisible() && !findView.getVisible(),
        "disjoint shortcut modal",
      );
      await evaluate("window.positionOverlay('away')");
      await until(
        () => webView.getVisible() && findView.getVisible(),
        "dismissed shortcut modal",
      );
      await evaluate("window.showHint(true)");
      await until(
        () =>
          evaluate(`Array.from(document.querySelectorAll("[data-omnyo-native-overlap]")).some(
        (el) => el.querySelector('[role="tooltip"]') && getComputedStyle(el).visibility === "hidden"
      )`),
        "suppressed tooltip",
      );
      assert.ok(webView.getVisible() && findView.getVisible());
      await evaluate("window.showHint(false)");
      await until(
        () =>
          evaluate('!document.querySelector("[data-omnyo-native-overlap]")'),
        "hint cleanup",
      );
      await evaluate("window.openTestMenu()");
      await until(
        () => !webView.getVisible() && !findView.getVisible(),
        "context menu over native views",
      );
      assert.equal(await evaluate("window.selectTestItem()"), true);
      await until(
        () => webView.getVisible() && findView.getVisible(),
        "menu dismissal",
      );
      assert.equal(host.contentView.children.at(-1), findView);
      console.log("Native visibility and child order passed", zoom);
    }

    await evaluate("window.showBlocker(true)");
    await until(
      () => !webView.getVisible() && !findView.getVisible(),
      "nested application blocker",
    );
    await until(
      () => evaluate('document.activeElement?.matches("[data-test-blocker]")'),
      "modal focus",
    );
    await evaluate("window.showBlocker(false)");
    await until(
      () => webView.getVisible() && findView.getVisible(),
      "dismissed blocker",
    );

    await evaluate("window.showDrawer(true)");
    await until(
      () =>
        !webView.getVisible() &&
        !findView.getVisible() &&
        evaluate('!!document.querySelector("#drawer-close")'),
      "open drawer",
    );
    await evaluate('document.querySelector("#drawer-close").click()');
    await until(
      () =>
        webView.getVisible() &&
        findView.getVisible() &&
        evaluate(
          '!!document.querySelector("[data-persistent-drawer-backdrop][data-state=closed]")',
        ),
      "native views after retained drawer dismissal",
    );
    await evaluate("window.showDrawer(null)");
    console.log("Closed retained drawer released native views");

    const modal = createDesktopDialogWindow({
      parentWindow: host,
      preloadPath: join(__dirname, "find.cjs"),
      title: "Test",
      width: 320,
    });

    try {
      assert.equal(modal.getParentWindow(), host);
      assert.ok(host.getChildWindows().includes(modal));
      assert.ok(modal.isModal());
      assert.equal(modal.isVisible(), false);
    } finally {
      modal.destroy();
    }

    assert.equal(host.getChildWindows().length, 0);
    console.log("Native modal parentage and cleanup passed");
    find.close(host);
    wc.setZoomFactor(1);
    host.setContentSize(600, 480);
    await until(
      () => evaluate("innerWidth === 600"),
      "compact browser viewport",
    );
    browser.setBounds({
      hostWindow: host,
      request: {
        tabId: "test",
        bounds: { x: 0, y: 48, width: 600, height: 432 },
      },
    });
    await evaluate("window.showShelf(true)");
    await until(() => !webView.getVisible(), "shelf above unrelated browser");
    await evaluate("window.observeShelf()");
    await until(() => webView.getVisible(), "shelf's own browser");
    await evaluate("window.positionOverlay('browser')");
    await until(() => !webView.getVisible(), "overlay above shelf browser");
    await evaluate("window.showShelf(false)");
    console.log("Compact browser owner and peer passed");
    browser.detach({ hostWindow: host, tabId: "test" });
    await evaluate("window.prepareSurfaces()");

    for (const [width, height, zoom] of [
      [780, 280, 1],
      [390, 380, 1],
      [920, 480, 1.25],
    ]) {
      host.setContentSize(width, height);
      wc.setZoomFactor(zoom);
      await until(
        () =>
          evaluate(
            `Math.abs(innerWidth - ${width / zoom}) <= 1 && Math.abs(innerHeight - ${height / zoom}) <= 1`,
          ),
        "renderer viewport",
      );

      for (const name of [
        "header",
        "hover",
        "rename",
        "selection",
        "top",
        "bottom",
      ]) {
        const sample = await evaluate(`window.measureSurface("${name}")`);
        console.log(
          "Surface",
          width,
          height,
          zoom,
          name,
          JSON.stringify(sample),
        );
        assert.deepEqual(sample.issues, []);
        assert.ok(sample.panels && sample.texts);

        if (["selection", "top", "bottom"].includes(name))
          assert.ok(sample.actions >= 10);
      }
    }

    wc.setZoomFactor(1);

    for (const [width, height] of [
      [780, 280],
      [920, 480],
    ]) {
      host.setContentSize(width, height);
      await until(
        () => evaluate(`innerWidth === ${width} && innerHeight === ${height}`),
        "header viewport",
      );

      const { glance, error } = await evaluate(
        "window.checkHeaderInteraction()",
      );

      for (const sample of [glance, error]) {
        assert.ok(sample.texts && sample.panels && sample.actions);
        assert.deepEqual(sample.issues, []);
      }

      console.log("Glance and late Project Actions failure passed", width);
    }

    const negative = await evaluate("window.checkDefects()");
    console.log("Detected defects", negative);

    for (const kind of [
      "clipped-panel",
      "clipped-text",
      "covered-text",
      "covered-control",
    ])
      assert.ok(negative.includes(kind));

    wc.setZoomFactor(1);

    for (const width of [920, 390]) {
      host.setContentSize(width, 480);
      await until(() => evaluate(`innerWidth === ${width}`), "Canvas viewport");
      const results = await evaluate("window.checkCanvas()");
      console.log("Canvas", width, JSON.stringify(results));
      assert.deepEqual(results.parent.issues, []);
      assert.deepEqual(results.fixed.issues, []);
      assert.ok(
        results.fixed.panels && results.fixed.texts && results.fixed.actions,
      );
    }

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
