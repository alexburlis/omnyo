import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import electron from "electron";
import { forkablePluginPaths } from "../../app/vite-forkable-plugin-paths.ts";
import { nativeTrace, rendererTrace } from "./overlay-trace.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const renderer = resolve(desktop, "../app");

const { createServer } = createRequire(join(renderer, "package.json"))("vite");

const stabilityOnly = process.argv.includes("--stability-only");

const cache = join(desktop, "node_modules/.cache");

await mkdir(cache, { recursive: true });

const out = await mkdtemp(join(cache, "overlay-smoke-"));

async function findFreePort() {
  return await new Promise((resolvePort, rejectPort) => {
    const probe = createNetServer();
    probe.unref();
    probe.on("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const info = probe.address();
      const port = typeof info === "object" && info ? info.port : 0;
      probe.close((error) => {
        if (error) rejectPort(error);
        else resolvePort(port);
      });
    });
  });
}

let server;

try {
  await build({
    absWorkingDir: desktop,
    entryPoints: {
      smoke: "test/overlay-native.mjs",
      preload: "src/preload.ts",
      find: "src/find-bar-preload.ts",
      toastOverlay: "src/toast-overlay-preload.ts",
    },
    outdir: out,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    plugins: [nativeTrace],
    conditions: ["source"],
    platform: "node",
    external: ["electron"],
    define: {
      "process.env.OMNYO_DESKTOP_VERSION": JSON.stringify("0.0.0-test"),
    },
  });

  process.chdir(renderer);
  process.env.OMNYO_REACT_COMPILER_CACHE ??= "1";
  const port = await findFreePort();
  server = await createServer({
    root: renderer,
    configFile: join(renderer, "vite.config.ts"),
    configLoader: "runner",
    // INVARIANT: Scan Electron’s late imports before rendering so optimization cannot reload React mid-test.
    cacheDir: "node_modules/.vite/overlay-smoke",
    optimizeDeps: {
      entries: [
        "index.html",
        "src/app-entry.tsx",
        "tests/overlay-smoke.jsx",
        "tests/stability.js",
      ],
    },
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      hmr: false,
      open: false,
    },
    plugins: [
      forkablePluginPaths(join(renderer, "src")),
      rendererTrace,
      {
        name: "overlay-inline-vis-registry",
        enforce: "pre",
        transform(source, id) {
          if (!id.endsWith("/plugins/inline-vis/preview-menu.tsx")) return;

          return source.replace(
            "@/components/ui/context-menu",
            "@omnyo/shared-ui/context-menu",
          );
        },
      },
      {
        name: "overlay-test-offline",
        configureServer(instance) {
          instance.middlewares.use("/api", (_request, response) => {
            response.writeHead(503, { "Content-Type": "application/json" });
            response.end("{}");
          });
        },
      },
    ],
  });
  await server.listen();

  const client = server.environments.client;
  await Promise.all(
    [
      "/tests/stability.css?direct",
      "/tests/stability.js",
      ...(stabilityOnly
        ? []
        : [
            "/src/main.tsx",
            "/src/app-entry.tsx",
            "/src/app-entry.css?direct",
            "/tests/overlay-smoke.jsx",
          ]),
    ].map((url) => client.transformRequest(url)),
  );
  await client.waitForRequestsIdle();
  console.log("Prepared overlay test modules");
  const address = server.httpServer.address();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  if (!env.ELECTRON_CACHE?.trim()) {
    try {
      const commonDir = execFileSync(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd: desktop, encoding: "utf8" },
      ).trim();

      if (commonDir) {
        const electronCacheDir = join(commonDir, "omnyo-cache", "electron");
        await mkdir(electronCacheDir, { recursive: true });
        env.ELECTRON_CACHE = electronCacheDir;
      }
    } catch {}
  }

  const child = spawn(
    electron,
    [
      "--user-data-dir=" + join(out, "profile"),
      "--disable-background-networking",
      "--no-first-run",
      join(out, "smoke.cjs"),
      ...(stabilityOnly ? ["--stability-only"] : []),
      "http://127.0.0.1:" + address.port,
    ],

    {
      cwd: out,
      env,
      stdio: "inherit",
      timeout: 480_000,
      killSignal: "SIGKILL",
    },
  );

  const [code, signal] = await once(child, "exit");

  if (code !== 0) throw new Error("Overlay smoke failed " + (signal ?? code));
} finally {
  server?.httpServer?.closeAllConnections?.();
  await Promise.race([
    server?.close(),
    new Promise((resolveTimeout) => setTimeout(resolveTimeout, 5_000).unref()),
  ]);
  await rm(out, { recursive: true, force: true });
}
