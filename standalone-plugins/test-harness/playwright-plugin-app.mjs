import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export async function withChromiumPage(
  {
    chromium,
    launchOptions = { channel: "chrome", headless: true },
    viewport = { width: 1440, height: 1000 },
    timeoutMs,
    evidenceDir,
    checkErrors = true,
  },
  run,
) {
  if (evidenceDir !== undefined) {
    await mkdir(evidenceDir, { recursive: true });
  }

  const wsEndpoint = process.env.OMNYO_E2E_BROWSER_WS_ENDPOINT;
  const connectedExternally = Boolean(wsEndpoint);

  const browser = wsEndpoint
    ? await chromium.connect(wsEndpoint)
    : await chromium.launch(launchOptions);

  const context = connectedExternally
    ? await browser.newContext({ viewport })
    : null;

  const errors = [];
  const checks = [];

  try {
    const page = context
      ? await context.newPage()
      : await browser.newPage({ viewport });

    if (timeoutMs !== undefined) page.setDefaultTimeout(timeoutMs);
    page.on("pageerror", (error) => errors.push(error.message));

    const writeEvidence = async (name, value) => {
      assert.ok(evidenceDir, "evidenceDir is required to write evidence files");
      await writeFile(
        join(evidenceDir, name),
        typeof value === "string"
          ? value
          : `${JSON.stringify(value, null, 2)}\n`,
      );
    };

    const result = await run({ browser, page, errors, checks, writeEvidence });

    if (checkErrors) assert.deepEqual(errors, []);

    return { result, errors, checks };
  } finally {
    if (context) {
      await context.close();
    } else {
      await browser.close();
    }
  }
}

export async function loadReactPluginRuntimeSources(
  fromUrl,
  { includeSonner = false } = {},
) {
  const require = createRequire(fromUrl);
  const reactPath = dirname(require.resolve("react/package.json"));
  const reactDomPath = dirname(require.resolve("react-dom/package.json"));
  const domRequire = createRequire(join(reactDomPath, "package.json"));
  const schedulerPath = dirname(domRequire.resolve("scheduler/package.json"));

  const entries = [
    ["react", join(reactPath, "cjs/react.production.js")],
    ["react-dom", join(reactDomPath, "cjs/react-dom.production.js")],
    [
      "react-dom/client",
      join(reactDomPath, "cjs/react-dom-client.production.js"),
    ],
    ["react/jsx-runtime", join(reactPath, "cjs/react-jsx-runtime.production.js")],
    ["scheduler", join(schedulerPath, "cjs/scheduler.production.js")],
  ];

  if (includeSonner) {
    entries.push(["sonner", require.resolve("sonner")]);
  }

  return Object.fromEntries(
    await Promise.all(
      entries.map(async ([name, filePath]) => [
        name,
        await readFile(filePath, "utf8"),
      ]),
    ),
  );
}

export function createBrowserPluginModuleLoader() {
  return (sources) => {
    const loaded = new Map();

    const load = (name) => {
      if (loaded.has(name)) return loaded.get(name).exports;

      const module = { exports: {} };
      loaded.set(name, module);
      new Function("module", "exports", "require", "process", sources[name])(
        module,
        module.exports,
        load,
        { env: { NODE_ENV: "production" } },
      );

      return module.exports;
    };

    return load;
  };
}

export function makeSidebarThreadFixture(template, id, changes = {}) {
  return {
    ...template,
    id,
    title: id,
    titleFallback: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    originKind: null,
    originPluginId: null,
    sectionId: null,
    visibility: "visible",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    pinSortKey: null,
    status: "idle",
    runtime: { displayStatus: "idle" },
    queuedWork: "none",
    activity: Object.fromEntries(
      Object.keys(template.activity ?? {}).map((key) => [key, 0]),
    ),
    hasPendingInteraction: false,
    ...changes,
  };
}

export async function routeSidebarProviderPreference(
  page,
  initialProvider,
  key = "sidebar.threadListProvider",
) {
  let provider = initialProvider;
  let preferenceEntry;

  await page.route("**/api/v1/preferences/ui", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    preferenceEntry = body.preferences[key];
    body.preferences[key].value = provider;
    await route.fulfill({ json: body });
  });

  await page.route(`**/api/v1/preferences/ui/${key}`, async (route) => {
    assert.equal(route.request().method(), "PUT");
    const body = route.request().postDataJSON();
    provider = body.value;
    await route.fulfill({
      json: {
        key,
        ...preferenceEntry,
        value: body.value,
        revision: body.expectedRevision + 1,
      },
    });
  });

  return {
    getProvider: () => provider,
    setProvider: (next) => {
      provider = next;
    },
  };
}

export async function routeInstalledPluginBundle(
  page,
  origin,
  pluginId,
  { jsBody, cssBody } = {},
) {
  const response = await (
    await page.request.get(`${origin}/api/v1/plugins`)
  ).json();

  const plugins = Array.isArray(response) ? response : response.plugins;
  const plugin = plugins.find((entry) => entry.id === pluginId);
  assert.ok(plugin?.app?.bundle?.jsUrl, `${pluginId} public bundle must exist`);

  if (jsBody !== undefined) {
    await page.route(`${origin}${plugin.app.bundle.jsUrl}`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: jsBody }),
    );
  }

  if (cssBody !== undefined && plugin.app.bundle.cssUrl) {
    await page.route(`${origin}${plugin.app.bundle.cssUrl}`, (route) =>
      route.fulfill({ contentType: "text/css", body: cssBody }),
    );
  }

  return plugin;
}

export async function nextAnimationFrames(page, count = 2) {
  await page.evaluate(
    (frames) =>
      new Promise((resolve) => {
        let remaining = frames;

        const step = () => {
          remaining -= 1;

          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        };

        requestAnimationFrame(step);
      }),
    count,
  );
}
