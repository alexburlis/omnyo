import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import host from "../.bundled-runtime/dist/host.js";
import server from "../.bundled-runtime/dist/server.js";

const runtime = new URL("../.bundled-runtime/dist/", import.meta.url);

const dir = await mkdtemp(join(tmpdir(), "omnyo-voice-test-"));

const lifetime = new AbortController();

const owner = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_callerUser: { userId: "test-owner", role: "owner" },
  experimental_signal: lifetime.signal,
};

let leases = 0;

const context = {
  signal: lifetime.signal,
  lifecycle: { signal: lifetime.signal },
  experimental_paths: { tempDir: dir, dataDir: dir },
  experimental_retainWorker() {
    leases++;

    return {
      async dispose() {
        leases--;
      },
    };
  },
};

let methods;

server({
  onDispose() {},
  hosts: {
    experimental_client: () => ({
      call: (method, input) => host.handlers[method](input, context),
    }),
  },
  sdk: {
    plugins: { list: async () => ({ plugins: [] }) },
    system: { config: async () => ({ primaryHostId: "test-host" }) },
  },
  rpc: {
    register: (_contract, handlers) => {
      methods = handlers;
    },
  },
});

let browser;

try {
  const renderer = await build({
    stdin: {
      contents: `import * as react from "react"; import * as jsxRuntime from "react/jsx-runtime"; import { createRoot } from "react-dom/client";
    window.__omnyoPluginRuntime = { react, jsxRuntime, pluginSdkApp: { definePluginApp: setup => ({ setup }), useRpc: () => ({ call: window.invokeVoice }) } };
    window.renderVoice = component => createRoot(document.querySelector("main")).render(react.createElement(component));`,
      resolveDir: new URL("../", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });

  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  await page.exposeFunction("invokeVoice", (method, input) =>
    methods[method](input, owner),
  );
  await page.route("https://voice-mode.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;

    if (path === "/app.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(new URL("app.js", runtime)),
      });

    return route.fulfill({
      contentType: "text/html",
      body: '<textarea aria-label="Message"></textarea><main></main>',
    });
  });
  await page.goto("https://voice-mode.test/");
  await page.addScriptTag({ content: renderer.outputFiles[0].text });
  await page.evaluate(async () => {
    const audio = new AudioContext();
    const sink = audio.createMediaStreamDestination();
    const silence = audio.createConstantSource();
    silence.offset.value = 0;
    silence.connect(sink);
    silence.start();
    window.testTrack = sink.stream.getAudioTracks()[0];
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => sink.stream,
    });
    const module = await import("/app.js");
    module.default.setup({
      slots: {
        experimental_appOverlay: ({ component }) =>
          window.renderVoice(component),
        commandPaletteAction() {},
      },
      experimental_sidebarFooter: { register() {} },
    });
  });
  const composer = page.getByRole("textbox");
  await composer.focus();

  const shortcut = await page.evaluate(() =>
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
      ? "Meta+Shift+h"
      : "Control+Shift+h",
  );

  await composer.press(shortcut);
  await page
    .getByRole("status")
    .filter({ hasText: "Microphone on" })
    .waitFor({ timeout: 55_000 });
  assert.equal(leases, 1);
  await composer.press(shortcut);
  await page.getByRole("status").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
  const until = Date.now() + 8_000;

  while (leases && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(leases, 0);
  console.log(
    "Passed: focused shortcut, live subscription audio connection, visible status, ended track and released host worker.",
  );
} finally {
  await browser?.close();
  await host.dispose();
  lifetime.abort();
  await rm(dir, { recursive: true, force: true });
}
