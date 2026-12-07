import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const PLUGIN_ID = "window-tabs-badge-proof";

const PANEL_ID = "tabs-badge";

const ASSET_PREFIX = "/api/v1/plugin-app-assets/proof-window-tabs-badge";

function badgePluginSource() {
  return `const { react: R, pluginSdkApp: S } = globalThis.__omnyoPluginRuntime;
const e = R.createElement;
function useTabsBadge() {
  globalThis.__windowTabsBadgeHookCalls = (globalThis.__windowTabsBadgeHookCalls ?? 0) + 1;
  const [routePath, setRoutePath] = R.useState(() => window.location.pathname);
  R.useEffect(() => {
    const sync = () => {
      const next = window.location.pathname;
      setRoutePath((current) => (current === next ? current : next));
    };
    const target = document.querySelector("title") ?? document.head;
    const observer = new MutationObserver(sync);
    observer.observe(target, { childList: true, subtree: true, characterData: true });
    window.addEventListener("popstate", sync);
    sync();
    return () => {
      observer.disconnect();
      window.removeEventListener("popstate", sync);
    };
  }, []);
  return { count: routePath === "/" ? 1 : 2, tone: "attention", label: routePath };
}
function TabsProofPage() {
  return e("div", { "data-window-tabs-proof": "1" }, e("h1", null, "Tabs proof"));
}
export default S.definePluginApp((app) => {
  app.slots.navPanel({
    id: ${JSON.stringify(PANEL_ID)},
    title: "Tabs proof",
    path: ${JSON.stringify(PANEL_ID)},
    icon: "ListTodo",
    component: TabsProofPage,
    experimental_useBadge: useTabsBadge,
  });
});`;
}

function pluginSummary(code) {
  return {
    id: PLUGIN_ID,
    name: "Window tabs badge proof",
    shortName: null,
    icon: "ListTodo",
    version: "0.0.0",
    source: `path:/fixture/${PLUGIN_ID}`,
    rootDir: `/fixture/${PLUGIN_ID}`,
    provenance: "direct",
    removable: false,
    official: false,
    publisherLabel: null,
    repositoryUrl: null,
    isOrphanedBuiltin: false,
    sourceDisplay: "Local browser fixture",
    updateState: { outcome: "pinned" },
    enabled: true,
    description: "Local browser fixture",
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
        jsUrl: `${ASSET_PREFIX}/app.js`,
        cssUrl: `${ASSET_PREFIX}/app.css`,
        jsBytes: Buffer.byteLength(code),
        hash: createHash("sha256").update(code).digest("hex").slice(0, 16),
        sdkMajor: 0,
        sdkVersion: "0.6.42",
        compatible: true,
      },
    },
  };
}

async function realMouseClick(page, selector, options) {
  const deadline = Date.now() + 15_000;
  let target = null;

  while (Date.now() < deadline) {
    target = await page.evaluate((sel) => {
      const element = document.querySelector(sel);

      if (!element) return null;

      const rect = element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(cx, cy);

      return {
        cx,
        cy,
        w: rect.width,
        h: rect.height,
        contained: Boolean(hit && (element === hit || element.contains(hit))),
      };
    }, selector);

    if (target && target.w > 0 && target.h > 0 && target.contained) break;
    await page.waitForTimeout(100);
  }

  assert.ok(target, `Missing selector for click: ${selector}`);
  assert.ok(
    target.w > 0 && target.h > 0 && target.contained,
    `Target obstructed for ${selector}: ${JSON.stringify(target)}`,
  );
  await page.mouse.click(target.cx, target.cy, options);
}

async function clickMenuItemByText(page, textSubstring) {
  const deadline = Date.now() + 8_000;
  let target = null;

  while (Date.now() < deadline) {
    target = await page.evaluate((substr) => {
      const items = Array.from(document.querySelectorAll('[role="menuitem"]'));

      const element = items.find((item) =>
        (item.textContent || "").includes(substr),
      );

      if (!element) {
        return {
          found: false,
          available: items.map((item) => (item.textContent || "").trim()),
        };
      }

      const rect = element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(cx, cy);

      return {
        found: true,
        cx,
        cy,
        w: rect.width,
        h: rect.height,
        contained: Boolean(hit && (element === hit || element.contains(hit))),
      };
    }, textSubstring);

    if (target?.found && target.w > 0 && target.h > 0 && target.contained) {
      break;
    }

    await page.waitForTimeout(100);
  }

  assert.ok(
    target?.found,
    `Menuitem "${textSubstring}" not found. Available: ${JSON.stringify(target?.available)}`,
  );
  assert.ok(
    target.w > 0 && target.h > 0 && target.contained,
    `Menuitem "${textSubstring}" not clickable: ${JSON.stringify(target)}`,
  );
  await page.mouse.click(target.cx, target.cy);
}

async function snap(page) {
  return page.evaluate(() => {
    const tabs = Array.from(
      document.querySelectorAll('[role="tab"][data-window-tab-id]'),
    ).map((element) => ({
      id: element.getAttribute("data-window-tab-id"),
      selected: element.getAttribute("aria-selected"),
      text: (element.textContent || "").trim(),
    }));

    const indicator = document.querySelector(
      '[data-testid="route-navigation-indicator"]',
    );

    const composer = document.querySelector(
      'textarea, [contenteditable="true"]',
    );

    const composerRect = composer ? composer.getBoundingClientRect() : null;

    const composerVisible = Boolean(
      composerRect && (composerRect.width > 0 || composerRect.height > 0),
    );

    return {
      pathname: window.location.pathname,
      historyLength: window.history.length,
      tabs,
      hasIndicator: Boolean(indicator),
      composerVisible,
      badgeHookCalls: Number(globalThis.__windowTabsBadgeHookCalls ?? 0),
    };
  });
}

async function startIndicatorWatch(page) {
  await page.evaluate(() => {
    if (window.__windowTabsIndicatorTimer) {
      clearInterval(window.__windowTabsIndicatorTimer);
    }

    window.__windowTabsIndicatorSeen = Boolean(
      document.querySelector('[data-testid="route-navigation-indicator"]'),
    );
    window.__windowTabsIndicatorTimer = setInterval(() => {
      if (
        document.querySelector('[data-testid="route-navigation-indicator"]')
      ) {
        window.__windowTabsIndicatorSeen = true;
      }
    }, 50);
  });
}

async function stopIndicatorWatch(page) {
  return page.evaluate(() => {
    if (window.__windowTabsIndicatorTimer) {
      clearInterval(window.__windowTabsIndicatorTimer);
      window.__windowTabsIndicatorTimer = null;
    }

    return Boolean(window.__windowTabsIndicatorSeen);
  });
}

async function waitForComposerVisible(page, timeoutMs = 5_000) {
  let state = await snap(page);
  const deadline = Date.now() + timeoutMs;

  while (!state.composerVisible && Date.now() < deadline) {
    await page.waitForTimeout(100);
    state = await snap(page);
  }

  return state;
}

export async function runWindowTabsProof({
  browser,
  origin,
  localAuthToken,
  threadPath,
  expectedThreadText,
  output,
  appBuild,
  validateRegistry,
}) {
  assert.ok(
    validateRegistry,
    "Pass pluginListResponseSchema.parse as validateRegistry",
  );

  const pluginCode = badgePluginSource();

  const report = {
    status: "running",
    appBuild,
    browserVersion: browser.version(),
    badgeHookCalls: 0,
    flows: {},
    pageErrors: [],
    consoleErrors: [],
    pluginCrashWarnings: [],
    unexpectedHttpErrors: [],
    fixtureHost502Paths: [],
    fixtureHeldPlugin503Paths: [],
    ignoredFixtureNetworkConsoleErrors: [],
  };

  const pendingHeld503ConsoleErrors = [];

  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });

  try {
    await context.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    );

    const page = await context.newPage();

    page.on("pageerror", (error) => {
      report.pageErrors.push(error.message.slice(0, 600));
    });
    page.on("response", (response) => {
      const url = new URL(response.url());

      if (url.origin !== origin) return;

      const status = response.status();

      if (status === 502 && !url.pathname.startsWith("/api/v1/plugin")) {
        report.fixtureHost502Paths.push(url.pathname);

        return;
      }

      if (
        status === 503 &&
        url.pathname ===
          "/api/v1/plugins/omnyo-account/rpc/omnyo-account.v1.status"
      ) {
        report.fixtureHeldPlugin503Paths.push(url.pathname);

        return;
      }

      if (
        status === 401 ||
        status === 403 ||
        status === 500 ||
        status === 503 ||
        (status >= 400 && url.pathname.startsWith("/api/v1/plugin"))
      ) {
        report.unexpectedHttpErrors.push(`${status} ${url.pathname}`);
      }
    });
    page.on("console", (message) => {
      const text = message.text();

      if (message.type() === "error") {
        if (
          /^Failed to load resource: the server responded with a status of 503\b/u.test(
            text,
          )
        ) {
          pendingHeld503ConsoleErrors.push(text.slice(0, 600));

          return;
        }

        if (
          /^Failed to load resource: (?:the server responded with a status of 502|net::ERR_FAILED)/u.test(
            text,
          )
        ) {
          report.ignoredFixtureNetworkConsoleErrors.push(text.slice(0, 600));

          return;
        }

        report.consoleErrors.push(text.slice(0, 600));

        return;
      }

      if (
        message.type() === "warning" &&
        /\[plugin:[^\]]+\].*(?:crashed:|frontend bundle failed to load)|BadgeObserver|areHookInputsEqual/u.test(
          text,
        )
      ) {
        report.pluginCrashWarnings.push(text.slice(0, 600));
      }
    });

    const augmentPluginRegistry = (body) => {
      assert.ok(Array.isArray(body?.plugins));

      return validateRegistry({
        ...body,
        plugins: [
          ...body.plugins.filter((item) => item.id !== PLUGIN_ID),
          pluginSummary(pluginCode),
        ],
      });
    };

    await page.route(/\/api\/v1\/boot(?:\?.*)?$/u, async (route) => {
      const response = await route.fetch();
      const body = await response.json();

      if (body?.parts?.plugins?.status === 200) {
        body.parts.plugins = {
          ...body.parts.plugins,
          body: augmentPluginRegistry(body.parts.plugins.body),
        };
      }

      await route.fulfill({ response, json: body });
    });

    await page.route(/\/api\/v1\/plugins(?:\?.*)?$/u, async (route) => {
      const response = await route.fetch();
      const body = await response.json();

      await route.fulfill({ response, json: augmentPluginRegistry(body) });
    });

    await page.route(
      new RegExp(`^.*${ASSET_PREFIX}/app\\.(js|css)(?:\\?.*)?$`, "u"),
      (route) => {
        const pathname = new URL(route.request().url()).pathname;

        if (pathname.endsWith(".css")) {
          return route.fulfill({
            status: 200,
            contentType: "text/css",
            body: "[data-window-tabs-proof]{min-height:1px}",
          });
        }

        return route.fulfill({
          status: 200,
          contentType: "text/javascript",
          body: pluginCode,
        });
      },
    );

    if (localAuthToken) {
      const authResponse = await context.request.get(
        `${origin}/_omnyo/auth/local?token=${encodeURIComponent(localAuthToken)}`,
        { maxRedirects: 0 },
      );

      assert.equal(authResponse.status(), 302);
      assert.ok((await context.cookies(origin)).length > 0);
    }

    await page.goto(`${origin}${threadPath}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector('[aria-label="New tab"]', { timeout: 20_000 });
    await page
      .getByText(expectedThreadText, { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 20_000 });
    await page.waitForFunction(
      () => Number(globalThis.__windowTabsBadgeHookCalls ?? 0) >= 1,
      undefined,
      { timeout: 10_000 },
    );

    const initial = await snap(page);
    assert.equal(initial.pathname, threadPath);
    assert.equal(initial.tabs.length, 0, "Single tab must hide tab strip");
    assert.equal(initial.hasIndicator, false);
    assert.ok(initial.badgeHookCalls >= 1);

    await startIndicatorWatch(page);
    await realMouseClick(page, '[aria-label="New tab"]');
    const f1At0 = await snap(page);
    await page.waitForTimeout(500);
    const f1At500 = await snap(page);
    await page.waitForTimeout(1_000);
    const f1At1500 = await snap(page);
    const f1Ready = await waitForComposerVisible(page);
    const f1Seen = await stopIndicatorWatch(page);

    report.flows.flow1 = {
      at0: f1At0,
      at500: f1At500,
      at1500: f1At1500,
      ready: f1Ready,
      seenIndicator: f1Seen,
    };

    assert.equal(f1Ready.tabs.length, 2, "Expected 2 tabs after clicking +");
    assert.equal(f1Ready.tabs[1].text, "New chat");
    assert.equal(f1Ready.tabs[1].selected, "true");
    assert.equal(f1Ready.tabs[0].selected, "false");
    assert.equal(f1Ready.pathname, "/");
    assert.equal(f1Ready.composerVisible, true, "New chat composer visible");
    assert.equal(f1At0.hasIndicator, false);
    assert.equal(f1At500.hasIndicator, false);
    assert.equal(f1At1500.hasIndicator, false);
    assert.equal(f1Ready.hasIndicator, false);
    assert.equal(f1Seen, false, "Loading bar must stay hidden in Flow 1");

    const tab1Id = f1Ready.tabs[0].id;
    const tab2Id = f1Ready.tabs[1].id;
    assert.ok(tab1Id && tab2Id);

    const badgeCallsBeforeFlow2 = f1Ready.badgeHookCalls;

    await startIndicatorWatch(page);
    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab1Id}"]`);
    const f2At0 = await snap(page);
    await page.waitForTimeout(500);
    const f2At500 = await snap(page);
    const f2Seen = await stopIndicatorWatch(page);

    report.flows.flow2 = {
      at0: f2At0,
      at500: f2At500,
      seenIndicator: f2Seen,
    };

    assert.equal(f2At500.pathname, threadPath);
    assert.equal(f2At500.tabs[0].selected, "true");
    assert.equal(f2At500.tabs[1].selected, "false");
    assert.equal(f2At0.hasIndicator, false);
    assert.equal(f2At500.hasIndicator, false);
    assert.equal(f2Seen, false, "Loading bar must stay hidden in Flow 2");
    assert.ok(
      f2At500.badgeHookCalls > badgeCallsBeforeFlow2,
      "Expected BadgeObserver to re-run without hook errors in Flow 2",
    );

    await startIndicatorWatch(page);
    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab2Id}"]`);
    const f3At0 = await snap(page);
    await page.waitForTimeout(500);
    const f3At500 = await waitForComposerVisible(page);
    const f3Seen = await stopIndicatorWatch(page);

    report.flows.flow3 = {
      at0: f3At0,
      at500: f3At500,
      seenIndicator: f3Seen,
    };

    assert.equal(f3At500.pathname, "/");
    assert.equal(f3At500.composerVisible, true);
    assert.equal(f3At500.tabs[1].selected, "true");
    assert.equal(f3At500.tabs[0].selected, "false");
    assert.equal(f3At0.hasIndicator, false);
    assert.equal(f3At500.hasIndicator, false);
    assert.equal(f3Seen, false, "Loading bar must stay hidden in Flow 3");

    const flow4HistoryLength = f3At500.historyLength;

    await startIndicatorWatch(page);
    await realMouseClick(page, '[aria-label="New tab"]');
    const f4AddAt0 = await snap(page);
    await page.waitForTimeout(500);
    const f4AddAt500 = await snap(page);
    const f4AddSeen = await stopIndicatorWatch(page);

    assert.equal(f4AddAt500.tabs.length, 3);
    assert.equal(f4AddAt500.tabs[2].text, "New chat");
    assert.equal(f4AddAt500.tabs[2].selected, "true");
    assert.equal(f4AddAt500.pathname, "/");
    assert.equal(f4AddAt500.historyLength, flow4HistoryLength);
    assert.equal(f4AddAt0.hasIndicator, false);
    assert.equal(f4AddAt500.hasIndicator, false);
    assert.equal(f4AddSeen, false);

    await startIndicatorWatch(page);
    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab2Id}"]`);
    const f4SelAt0 = await snap(page);
    await page.waitForTimeout(500);
    const f4SelAt500 = await snap(page);
    const f4SelSeen = await stopIndicatorWatch(page);

    report.flows.flow4 = {
      addAt0: f4AddAt0,
      addAt500: f4AddAt500,
      addSeenIndicator: f4AddSeen,
      selectAt0: f4SelAt0,
      selectAt500: f4SelAt500,
      selectSeenIndicator: f4SelSeen,
    };

    assert.equal(f4SelAt500.tabs[1].selected, "true");
    assert.equal(f4SelAt500.tabs[2].selected, "false");
    assert.equal(f4SelAt500.pathname, "/");
    assert.equal(f4SelAt500.historyLength, flow4HistoryLength);
    assert.equal(f4SelAt0.hasIndicator, false);
    assert.equal(f4SelAt500.hasIndicator, false);
    assert.equal(f4SelSeen, false);

    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab1Id}"]`);
    await page.waitForTimeout(300);
    const f5Before = await snap(page);
    assert.equal(f5Before.pathname, threadPath);
    assert.equal(
      f5Before.tabs.find((tab) => tab.id === tab1Id)?.selected,
      "true",
    );
    const flow5HistoryLength = f5Before.historyLength;

    await startIndicatorWatch(page);
    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab1Id}"]`, {
      button: "right",
    });
    await clickMenuItemByText(page, "Duplicate tab");

    const f5DupAt0 = await snap(page);
    await page.waitForTimeout(500);
    const f5DupAt500 = await snap(page);
    await page.waitForTimeout(1_000);
    const f5DupAt1500 = await snap(page);
    const f5DupSeen = await stopIndicatorWatch(page);

    assert.equal(f5DupAt1500.tabs.length, 4);

    const dupTab = f5DupAt1500.tabs.find(
      (tab) => tab.selected === "true" && tab.id !== tab1Id,
    );

    assert.ok(dupTab, "Expected duplicated tab to be active with distinct id");
    assert.notEqual(dupTab.text, "New chat");
    assert.equal(
      f5DupAt1500.tabs.find((tab) => tab.id === tab1Id)?.selected,
      "false",
    );
    assert.equal(f5DupAt1500.pathname, threadPath);
    assert.equal(f5DupAt1500.historyLength, flow5HistoryLength);
    assert.equal(f5DupAt0.hasIndicator, false);
    assert.equal(f5DupAt500.hasIndicator, false);
    assert.equal(f5DupAt1500.hasIndicator, false);
    assert.equal(f5DupSeen, false);

    await startIndicatorWatch(page);
    await realMouseClick(page, `[role="tab"][data-window-tab-id="${tab1Id}"]`);
    const f5BackAt0 = await snap(page);
    await page.waitForTimeout(500);
    const f5BackAt500 = await snap(page);
    const f5BackSeen = await stopIndicatorWatch(page);

    report.flows.flow5 = {
      dupAt0: f5DupAt0,
      dupAt500: f5DupAt500,
      dupAt1500: f5DupAt1500,
      dupSeenIndicator: f5DupSeen,
      backAt0: f5BackAt0,
      backAt500: f5BackAt500,
      backSeenIndicator: f5BackSeen,
    };

    assert.equal(
      f5BackAt500.tabs.find((tab) => tab.id === tab1Id)?.selected,
      "true",
    );
    assert.equal(
      f5BackAt500.tabs.find((tab) => tab.id === dupTab.id)?.selected,
      "false",
    );
    assert.equal(f5BackAt500.pathname, threadPath);
    assert.equal(f5BackAt500.historyLength, flow5HistoryLength);
    assert.equal(f5BackAt0.hasIndicator, false);
    assert.equal(f5BackAt500.hasIndicator, false);
    assert.equal(f5BackSeen, false);

    report.badgeHookCalls = f5BackAt500.badgeHookCalls;

    for (const [index, text] of pendingHeld503ConsoleErrors.entries()) {
      if (index < report.fixtureHeldPlugin503Paths.length) {
        report.ignoredFixtureNetworkConsoleErrors.push(text);
      } else {
        report.consoleErrors.push(text);
      }
    }

    assert.deepEqual(
      report.pageErrors,
      [],
      `Unexpected pageErrors: ${report.pageErrors.join("; ")}`,
    );
    assert.deepEqual(
      report.consoleErrors,
      [],
      `Unexpected consoleErrors: ${report.consoleErrors.join("; ")}`,
    );
    assert.deepEqual(
      report.pluginCrashWarnings,
      [],
      `Unexpected pluginCrashWarnings: ${report.pluginCrashWarnings.join("; ")}`,
    );
    assert.deepEqual(
      report.unexpectedHttpErrors,
      [],
      `Unexpected unexpectedHttpErrors: ${report.unexpectedHttpErrors.join("; ")}`,
    );

    report.status = "passed";

    return report;
  } catch (error) {
    report.status = "failed";
    report.failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    await context.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  }
}
