import assert from "node:assert/strict";
import { join } from "node:path";
import { createDesktopDialogWindow } from "../src/desktop-dialog-window";
import { geometrySource } from "./overlay-geometry.mjs";

const desktopBounds = { x: 400, y: 0, width: 520, height: 350 };

async function observeBrowser({ host, evaluate }, bounds) {
  await evaluate(
    "window.observeBrowser(" +
      JSON.stringify(bounds) +
      "," +
      host.getContentSize()[0] +
      ")",
  );
}

async function openViews(context, bounds = desktopBounds) {
  const { find, browser, host } = context;
  find.open(host, { topOffset: 48 });
  const findView = host.contentView.children.at(-1);
  browser.attach({
    hostWindow: host,
    request: {
      tabId: "test",
      threadId: "fixture",
      visible: false,
      url: "",
      bounds,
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
  await observeBrowser(context, bounds);

  async function expectViews({ label, browser: visible, find: findVisible }) {
    await context.until(
      () =>
        webView.getVisible() === visible &&
        findView.getVisible() === findVisible,
      label + " (Browser=" + visible + ", Find=" + findVisible + ")",
    );
    assert.equal(host.contentView.children.at(-1), findView, label);
  }

  return { webView, findView, expectViews };
}

async function runNativeFlow(context, id, bounds) {
  const { evaluate, browser, find, host } = context;
  const { expectViews } = await openViews(context, bounds);
  await evaluate(
    "window.activeFlow = window.nativeFlows[" +
      JSON.stringify(id) +
      "](); void 0",
  );

  try {
    let count = 0;

    for (;;) {
      const { done, value } = await evaluate("window.activeFlow.next()");

      if (done) break;
      await expectViews(value);
      count++;
    }

    assert.ok(count, id + " produced no native checkpoints");
    await expectViews({ label: id + " cleanup", browser: true, find: true });
    console.log(id, count, "native checkpoints passed");
  } finally {
    await evaluate(
      "window.activeFlow.return().then(() => { delete window.activeFlow; window.prepareSurfaces() })",
    );
    find.close(host);
    browser.detach({ hostWindow: host, tabId: "test" });
  }
}

export async function Shortcuts(context) {
  await runNativeFlow(context, "Shortcuts", desktopBounds);
}

export async function ImagePreview(context) {
  await runNativeFlow(context, "ImagePreview", {
    ...desktopBounds,
    width: 260,
  });
}

export async function LocalUnlock(context) {
  const { setViewport, evaluate, browser, find, host, reload } = context;
  await setViewport([920, 280, 1]);

  const { expectViews } = await openViews(context, {
    ...desktopBounds,
    height: 280,
  });

  try {
    for (const compact of [false, true]) {
      if (compact) {
        await setViewport([390, 320, 1]);
        const bounds = { x: 0, y: 0, width: 390, height: 320 };
        browser.setBounds({
          hostWindow: host,
          request: { tabId: "test", bounds },
        });
        find.layout(host);
        await observeBrowser(context, bounds);
      }

      const label = compact ? "unlock drawer" : "unlock dialog";
      const result = await evaluate("window.checkUnlock(" + compact + ")");
      await expectViews({ label, browser: false, find: false });
      console.log(label, JSON.stringify(result));
    }

    await setViewport([920, 480, 1]);
    await reload();
    browser.setBounds({
      hostWindow: host,
      request: { tabId: "test", bounds: desktopBounds },
    });
    find.layout(host);
    await observeBrowser(context, desktopBounds);
    await expectViews({ label: "unlock release", browser: true, find: true });
    assert.equal(
      await evaluate('document.querySelector("input[type=password]") === null'),
      true,
    );
  } finally {
    await evaluate("window.prepareSurfaces()");
    find.close(host);
    browser.detach({ hostWindow: host, tabId: "test" });
  }
}

async function checkFindTheme({ evaluate, until }, view) {
  const read = (expression) => view.webContents.executeJavaScript(expression);
  await until(
    () => read('!!document.querySelector("#omnyo-find-input")'),
    "Find loaded",
  );

  const initialDark = await evaluate(
    'document.documentElement.classList.contains("dark")',
  );

  try {
    await evaluate(`(async () => {
      const themes = await import("/src/lib/themes/index.ts");
      document.documentElement.classList.add("dark");
      themes.previewAppThemeCss(themes.resolveAppThemeCss({ themeId: "default" }));
    })()`);

    const background =
      'getComputedStyle(document.querySelector(".bar")).backgroundColor';

    await until(
      () => read(background + ' === "rgb(37, 37, 41)"'),
      "Find Onyx surface",
    );
    assert.deepEqual(
      await read(`(() => {
      const input = document.querySelector("input");
      const count = document.querySelector(".count");
      const normalCount = getComputedStyle(count).color;
      count.dataset.empty = "true";
      const emptyCount = getComputedStyle(count).color;
      delete count.dataset.empty;
      return [
        getComputedStyle(input).color,
        getComputedStyle(input, "::placeholder").color,
        normalCount, emptyCount,
        getComputedStyle(document.querySelector('button[data-action="close"] svg')).stroke,
        getComputedStyle(document.querySelector(".bar")).boxShadow,
      ];
    })()`),
      [
        "rgb(234, 234, 237)",
        "rgb(171, 171, 179)",
        "rgb(171, 171, 179)",
        "rgb(255, 128, 132)",
        "rgb(171, 171, 179)",
        "none",
      ],
    );

    await evaluate(`import("/src/lib/themes/index.ts").then(themes =>
      themes.previewAppThemeCss(":root.dark { --popover: color-mix(in srgb, red 20%, blue); }"))`);
    await until(
      () => read(background + ' === "rgb(51, 0, 204)"'),
      "Find mixed custom color",
    );
    assert.equal(view.getVisible(), true);
  } finally {
    await evaluate(`import("/src/lib/themes/index.ts").then(themes => {
      document.documentElement.classList.toggle("dark", ${initialDark});
      themes.clearAppThemePreview();
    })`);
  }
}

export async function NativeViews(context) {
  const { browser, find, host, wc, evaluate, until } = context;
  const { webView, findView } = await openViews(context);
  await checkFindTheme(context, findView);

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
      () => evaluate('!!document.querySelector("[data-omnyo-native-overlap]")'),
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
        (el) => el.matches('[role="tooltip"]') && el.textContent.includes("Passive progress") &&
          getComputedStyle(el).visibility === "hidden"
      )`),
      "suppressed tooltip",
    );
    assert.ok(webView.getVisible() && findView.getVisible());
    await evaluate("window.showHint(false)");
    await until(
      () => evaluate('!document.querySelector("[data-omnyo-native-overlap]")'),
      "hint cleanup",
    );
    await evaluate("window.openTestMenu()");
    await until(
      () => !webView.getVisible() && !findView.getVisible(),
      "context menu over native views",
    );

    const menuPosition = await evaluate(`(() => {
      const menu = document.querySelector("#test-item")?.closest("[data-omnyo-portaled-overlay]");
      if (!menu) return null;
      const rect = menu.getBoundingClientRect();
      const targetX = innerWidth - 60;
      const targetY = 52;
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        targetX,
        targetY,
      };
    })()`);

    assert.ok(menuPosition, "test menu bounds available");
    assert.ok(
      Math.min(
        Math.abs(menuPosition.left - menuPosition.targetX),
        Math.abs(menuPosition.right - menuPosition.targetX),
      ) <= 24,
      `test menu X drifted at zoom ${zoom}: ${JSON.stringify(menuPosition)}`,
    );
    assert.ok(
      Math.min(
        Math.abs(menuPosition.top - menuPosition.targetY),
        Math.abs(menuPosition.bottom - menuPosition.targetY),
      ) <= 24,
      `test menu Y drifted at zoom ${zoom}: ${JSON.stringify(menuPosition)}`,
    );
    assert.equal(await evaluate("window.selectTestItem()"), true);
    await until(
      () => webView.getVisible() && findView.getVisible(),
      "menu dismissal",
    );
    assert.equal(host.contentView.children.at(-1), findView);
    await evaluate("window.showTestMenu(false)");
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
  await until(() => evaluate("innerWidth === 600"), "compact browser viewport");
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
}

/** Collect defects together so a duplicated label cannot mask a clipped second card. */
async function inspectStack(inspect, viewport) {
  await document.fonts.ready;
  const root = document.querySelector("#omnyo-toast-overlay-root");
  const isCard = (el) => el.classList.contains("toast-card");
  const { panels, actions, issues } = inspect(root, isCard, viewport);
  const archive = root.querySelector('[data-variant="app"]');
  const plugin = root.querySelector('[data-variant="sonner"]');
  const label = archive.querySelector(".app-description").innerText;
  const preview = plugin.querySelector(".sonner-description, .app-description");
  const lines = document.createRange();
  lines.selectNodeContents(preview);

  if (new Set(Array.from(lines.getClientRects(), (r) => r.top)).size < 2)
    issues.push({ kind: "preview did not wrap" });

  if (panels !== 2) issues.push({ kind: "missing cards", panels });

  if (actions !== 4) issues.push({ kind: "missing controls", actions });
  const link = archive.querySelector(".app-description button");

  if (!link?.getAttribute("aria-label")?.endsWith(" and 1 child thread"))
    issues.push({ kind: "missing spoken child count" });

  if (
    (label.match(/\+1\b/gu) ?? []).length !== 1 ||
    label.includes("and 1 child thread")
  )
    issues.push({ kind: "incorrect visible count", label });

  if (
    plugin.getBoundingClientRect().bottom >
    archive.getBoundingClientRect().top + 1
  )
    issues.push({ kind: "overlapping cards" });

  return issues;
}

export async function DecisionBrowser({
  browser,
  host,
  wc,
  evaluate,
  until,
  setViewport,
  toastOverlay,
}) {
  const tabs = () =>
    browser.getAutomationTabs({
      hostWebContentsId: wc.id,
      threadId: "decision-fixture",
    });

  await evaluate(
    'import("/tests/overlay-decision.jsx").then(m => { window.decision = m.decisionBrowser() })',
  );

  const step = () =>
    evaluate("window.decision.next().then(result => result.value)");

  try {
    assert.equal(await step(), "open");
    await until(() => tabs().length === 1, "attached side browser", 15000);
    const [{ tabId, webContents }] = tabs();
    assert.equal(tabId, "decision-tab");

    const view = host.contentView.children.find(
      (child) => child.webContents === webContents,
    );

    await until(
      () =>
        view.getVisible() &&
        webContents.getURL().endsWith("/favicon-32x32.png") &&
        !webContents.isLoading(),
      "visible browser page",
      15000,
    );
    await webContents.executeJavaScript("window.pageState = 'preserved'");

    const original = view.getBounds();
    const toast = await step();
    const zoom = wc.getZoomFactor();
    assert.ok(
      toast.right * zoom > original.x &&
        toast.left * zoom < original.x + original.width &&
        toast.bottom * zoom > original.y &&
        toast.top * zoom < original.y + original.height,
      "The update must overlap the original native page",
    );

    const findToastView = () =>
      host.contentView.children.find(
        (child) =>
          child !== view &&
          child.webContents?.getURL?.().includes("Notifications"),
      );

    await until(
      () => findToastView() !== undefined,
      "attached notification view",
      15000,
    );

    await until(() => {
      const toastView = findToastView();
      const children = host.contentView.children;

      return (
        toastView !== undefined &&
        toastView.getVisible() &&
        children.indexOf(toastView) > children.indexOf(view)
      );
    }, "toast overlay layered above live browser view");

    const toastView = findToastView();
    assert.ok(toastView);
    assert.equal(view.getVisible(), true);
    assert.deepEqual(view.getBounds(), original);

    const toastBounds = toastView.getBounds();
    assert.ok(
      toastBounds.x <= Math.floor(toast.left * zoom) &&
        toastBounds.y <= Math.floor(toast.top * zoom) &&
        toastBounds.x + toastBounds.width >= Math.ceil(toast.right * zoom) &&
        toastBounds.y + toastBounds.height >= Math.ceil(toast.bottom * zoom),
      "Toast overlay must cover the overlapping update notification",
    );

    await until(
      () =>
        toastView.webContents.executeJavaScript(
          'document.body.textContent?.includes("Desktop 1.2.3 ready") === true',
        ),
      "rendered update notification inside native toast overlay",
    );

    // INVARIANT: Hidden macOS windows stall Viz viewport acks on reused child WebContentsViews after one resize, so measure against the live View bounds.
    const sampleWidth = Number(toastBounds.width / zoom);
    const sampleHeight = Number(toastBounds.height / zoom);
    assert.ok(Number.isFinite(sampleWidth) && Number.isFinite(sampleHeight));

    const appSample = await toastView.webContents.executeJavaScript(
      `(${geometrySource()})(document.querySelector(".toast-card"), (el) => el.classList.contains("toast-card"), { width: ${sampleWidth}, height: ${sampleHeight} })`,
    );

    assert.deepEqual(appSample.issues, []);
    assert.equal(appSample.actions, 3);
    assert.equal(view.getVisible(), true);
    assert.deepEqual(view.getBounds(), original);

    await toastView.webContents.executeJavaScript(
      "document.querySelector('[data-toast-action=\"ghost\"]')?.click()",
    );
    assert.equal(await step(), "dismissed");
    await until(
      () => !findToastView() && view.getVisible(),
      "toast overlay removed after Later",
    );
    assert.deepEqual(view.getBounds(), original);
    console.log(
      "Update notification layered above live browser without moving it",
    );

    // INVARIANT: Start the stacked case with a fresh view. Hidden macOS windows stall viewport acks on reused children.
    toastOverlay.releaseWindow(wc.id);
    const pluginRect = await step();
    assert.ok(
      pluginRect.right * zoom > original.x &&
        pluginRect.left * zoom < original.x + original.width &&
        pluginRect.bottom * zoom > original.y &&
        pluginRect.top * zoom < original.y + original.height,
      "Plugin toast must overlap the original native page",
    );

    await until(
      () => findToastView() !== undefined,
      "attached plugin notification view",
      15000,
    );

    await until(() => {
      const overlay = findToastView();
      const children = host.contentView.children;

      return (
        overlay !== undefined &&
        overlay.getVisible() &&
        children.indexOf(overlay) > children.indexOf(view)
      );
    }, "plugin toast overlay layered above live browser view");

    const pluginView = findToastView();
    assert.ok(pluginView);
    assert.equal(view.getVisible(), true);
    assert.deepEqual(view.getBounds(), original);

    const native = (script) => pluginView.webContents.executeJavaScript(script);

    for (const scale of [zoom, 1.25]) {
      if (scale !== zoom) await setViewport([...host.getContentSize(), scale]);

      await until(
        () =>
          Math.abs(pluginView.webContents.getZoomFactor() - scale) < 0.001 &&
          native(
            'document.querySelectorAll(".toast-card").length === 2 && document.querySelector("[data-toast-action=card]") && !document.body.innerText.includes("Open chat") && document.body.innerText.includes("Undo")',
          ),
        "both notifications in the zoomed native overlay",
      );
      await evaluate(
        'import("/tests/overlay-interactions.mjs").then(m => m.settle())',
      );
      // INVARIANT: Hidden macOS windows can stall child viewport acks. Use live View bounds.
      const bounds = pluginView.getBounds();

      const viewport = {
        width: bounds.width / scale,
        height: bounds.height / scale,
      };

      if (scale === zoom) {
        assert.ok(
          bounds.x <= Math.floor(pluginRect.left * zoom) &&
            bounds.y <= Math.floor(pluginRect.top * zoom) &&
            bounds.x + bounds.width >= Math.ceil(pluginRect.right * zoom) &&
            bounds.y + bounds.height >= Math.ceil(pluginRect.bottom * zoom),
          "Toast overlay must cover the overlapping plugin toast",
        );
      }

      const issues = await native(
        "(" +
          inspectStack.toString() +
          ")(" +
          geometrySource() +
          ", " +
          JSON.stringify(viewport) +
          ")",
      );

      assert.deepEqual(
        issues,
        [],
        "Stacked native notifications at zoom " +
          scale +
          ": " +
          JSON.stringify(issues),
      );
      console.log("Stacked native notifications passed at zoom", scale);
    }

    await setViewport([...host.getContentSize(), zoom]);
    await native('document.querySelector(".app-description button").click()');
    assert.equal(await step(), "archive-opened");
    assert.equal(
      await native(`(() => {
        const card = document.querySelector("[data-toast-action=card]");
        let activated = false;
        const observe = () => { activated = true; };
        card.addEventListener("click", observe, true);
        for (const [type, y] of [["pointerdown", 10], ["pointermove", 32], ["pointerup", 32]]) {
          card.dispatchEvent(new PointerEvent(type, {
            pointerId: 1, pointerType: "mouse", clientY: y, bubbles: true,
          }));
        }
        card.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        card.removeEventListener("click", observe, true);
        return activated;
      })()`),
      false,
      "A downward drag must not open the chat",
    );
    await native(
      "document.querySelector('[data-variant=sonner] .app-description').click()",
    );
    assert.equal(await step(), "plugin-dismissed");
    await until(
      () =>
        native(
          'document.querySelectorAll(".toast-card").length === 1 && document.body.innerText.includes("Undo")',
        ),
      "archive remains after Open chat",
    );
    await native(
      "document.querySelector('[data-variant=app] [data-toast-action]').click()",
    );
    assert.equal(await step(), "archive-dismissed");
    await until(
      () => !findToastView() && view.getVisible(),
      "toast overlay removed after Undo",
    );
    assert.deepEqual(view.getBounds(), original);
    assert.equal(
      await webContents.executeJavaScript("window.pageState"),
      "preserved",
    );
    console.log(
      "Plugin toast layered above live browser and forwarded Open chat",
    );

    assert.equal(await step(), "question");
    assert.equal(
      view.getVisible(),
      true,
      "Inline decisions must keep the native page visible",
    );
    assert.deepEqual(view.getBounds(), original);
    assert.equal(await step(), "escape");
    await until(() => view.getVisible(), "browser after Escape");
    assert.deepEqual(
      tabs().map((tab) => tab.tabId),
      [tabId],
    );
    assert.equal(tabs()[0].webContents, webContents);
    assert.equal(
      await webContents.executeJavaScript("window.pageState"),
      "preserved",
    );
    console.log("Needs you and Escape preserved the visible tab and document");
  } finally {
    await evaluate(
      "window.decision.return().then(() => { delete window.decision })",
    );
    browser.detach({ hostWindow: host, tabId: "decision-tab" });
  }
}
