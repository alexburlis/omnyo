import assert from "node:assert/strict";
import { join } from "node:path";
import { createDesktopDialogWindow } from "../src/desktop-dialog-window";

export async function NativeViews({
  browser,
  find,
  host,
  wc,
  evaluate,
  until,
}) {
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
        (el) => el.querySelector('[role="tooltip"]') && getComputedStyle(el).visibility === "hidden"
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
