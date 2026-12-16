import { loadavg } from "node:os";
import { navigation } from "./navigation.mjs";
import { chat } from "./chat.mjs";
import { settings } from "./settings.mjs";
import { plugins, messages } from "./plugins.mjs";

export const groups = {
  navigation: 25,
  chat: 30,
  settings: 25,
  plugins: 15,
  messages: 5,
};

const budget = 300;

export function summarize(rows, samples) {
  const failed = [];

  if (!Number.isInteger(samples) || samples < 1)
    throw new Error("Expected positive sample count");
  const metrics = [];

  for (const [group, count] of Object.entries(groups)) {
    const section = rows.filter((r) => r.group === group);
    const names = [...new Set(section.map((r) => r.name))];

    if (names.length !== count) failed.push(group + " coverage");

    for (const name of names) {
      const list = section.filter((r) => r.name === name);
      const values = list.map((r) => r.ms).sort((a, b) => a - b);

      if (
        !name ||
        values.length !== samples ||
        list.some(
          (r, i) =>
            r.round !== i ||
            !Number.isFinite(r.ms) ||
            r.ms <= 0 ||
            r.ms >= budget,
        )
      )
        failed.push(group + "/" + name);
      metrics.push({
        group,
        name,
        min: values[0],
        median:
          (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2,
        p90: values[Math.ceil(0.9 * values.length) - 1],
        max: values.at(-1),
      });
    }
  }

  if (
    rows.length !== 100 * samples ||
    new Set(rows.map((r) => r.name)).size !== 100
  )
    failed.push("action count");

  return { metrics, failed };
}

export function trackFixtureResponses(page, origin, errors, background) {
  const checks = [];

  const inactiveReads = new Map([
    ["/api/v1/plugins/glance/rpc/cards.index", "glance"],
    [
      "/api/v1/plugins/omnyo-account/rpc/omnyo-account.v1.status",
      "omnyo-account",
    ],
  ]);

  const inactiveRead = (request, url) =>
    url.origin === origin && request.method() === "POST"
      ? inactiveReads.get(url.pathname)
      : undefined;

  const inspect = async (request, plugin, path) => {
    const response = await request.response();

    if (!response || response.status() < 400) return;

    if (response.status() === 503) {
      const { ok, error } = await response.json();

      if (
        ok === false &&
        typeof error === "string" &&
        error.startsWith('plugin "' + plugin + '" is not running (status: ')
      ) {
        background[path] = (background[path] ?? 0) + 1;

        return;
      }
    }

    errors.push(response.status() + " " + path);
  };

  page.on("request", (request) => {
    const url = new URL(request.url());
    const plugin = inactiveRead(request, url);

    if (plugin) {
      checks.push(
        inspect(request, plugin, url.pathname).catch(() =>
          errors.push("Unreadable response " + url.pathname),
        ),
      );
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());

    if (
      url.origin === origin &&
      response.status() >= 400 &&
      !inactiveRead(response.request(), url)
    )
      errors.push(response.status() + " " + url.pathname);
  });

  return async () => {
    while (checks.length) await Promise.all(checks.splice(0));
  };
}

/** Time browser input through the first frame confirming the new state. Driver setup is excluded. */
export async function runActions({ page, thread, inert, samples, host }) {
  const { origin, hostname } = new URL(thread);

  if (
    hostname !== "127.0.0.1" ||
    inert.length !== samples ||
    new Set(inert).size !== samples ||
    inert.some((url) => new URL(url).origin !== origin || url === thread)
  )
    throw new Error("Expected loopback fixture");
  const home = origin + "/";
  page.setDefaultTimeout(4500);
  page.setDefaultNavigationTimeout(10000);

  const rows = [],
    errors = [],
    loads = [],
    background = {};

  page.on("pageerror", () => errors.push("Browser page error"));

  const drain = trackFixtureResponses(page, origin, errors, background);

  const go = async (url) => {
    if (new URL(url).origin !== origin) throw new Error("Non-fixture URL");
    await drain();
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };

  page.on("requestfailed", (request) => {
    const url = new URL(request.url());

    if (
      url.origin === origin &&
      request.failure()?.errorText !== "net::ERR_ABORTED"
    )
      errors.push("Request failed " + url.pathname);
  });
  await page.addInitScript(() => {
    for (const type of [
      "pointerdown",
      "keydown",
      "wheel",
      "beforeinput",
      "input",
      "change",
    ]) {
      window.addEventListener(
        type,
        (event) => {
          if (window.actionStart === null) {
            window.actionStart = event.timeStamp;
            window.inputDelayMs = performance.now() - event.timeStamp;
          }
        },
        { capture: true, passive: true },
      );
    }
  });
  const hidden = (locator) => () => locator.isHidden();

  const confirmFrame = () =>
    page.evaluate(() => {
      if (!Number.isFinite(window.actionStart))
        throw new Error("Missing browser input");
      const readyMs = performance.now() - window.actionStart;

      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Confirmation frame timed out")),
          5000,
        );

        requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve({
            inputDelayMs: window.inputDelayMs,
            readyMs,
            ms: performance.now() - window.actionStart,
          });
        });
      });
    });

  for (let round = 0; round < samples; round++) {
    loads.push(loadavg()[0]);

    for (const [group, run] of Object.entries({
      navigation,
      chat,
      settings,
      plugins,
      messages,
    })) {
      let current = "setup";

      const measure = async (name, perform, expected) => {
        current = name;

        const matches =
          typeof expected === "function"
            ? expected
            : () => expected.isVisible();

        if (await matches()) throw new Error("Outcome was already present");
        await page.evaluate(() => {
          window.actionStart = null;
        });
        const dispatchCount = host.dispatches.length;
        const start = performance.now();
        await perform();

        while (performance.now() - start < 5000) {
          if (!(await matches())) {
            await new Promise((resolve) => setTimeout(resolve, 8));
            continue;
          }

          const timing = await confirmFrame();

          if (await matches()) {
            rows.push({
              round,
              group,
              name,
              ...timing,
              wallMs: performance.now() - start,
              ...(host.dispatches.length > dispatchCount
                ? {
                    hostDispatchWallMs:
                      host.dispatches[dispatchCount].at - start,
                  }
                : {}),
            });
            current = "after " + name;

            return;
          }
        }

        const state = await page.evaluate(() => ({
          path: location.pathname,
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          editors: document.querySelectorAll('[contenteditable="true"]').length,
          focus: document.activeElement?.tagName,
          visibility: document.visibilityState,
        }));

        throw new Error("Outcome missing " + JSON.stringify(state));
      };

      try {
        await run({
          page,
          thread,
          home,
          go,
          inert: inert[round],
          host,
          round,
          measure,
          hidden,
          click: (name, locator, outcome) =>
            measure(name, () => locator.click(), outcome),
          press: (name, locator, key, outcome) =>
            measure(name, () => locator.press(key), outcome),
          fill: (name, locator, value, outcome) =>
            measure(name, () => locator.fill(value), outcome),
        });
      } catch (error) {
        errors.push(
          [round, group, current, String(error).slice(0, 480)].join(" "),
        );
      }
    }

    if (errors.length) break;
  }

  await drain();

  return {
    diagnostic: "user-actions",
    samples,
    budget,
    loads,
    rows,
    errors,
    background,
    ...summarize(rows, samples),
  };
}
