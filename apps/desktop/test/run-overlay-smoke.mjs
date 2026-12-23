import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import electron from "electron";
import { forkablePluginPaths } from "../../app/vite-forkable-plugin-paths.ts";
import { nativeTrace, rendererTrace } from "./overlay-trace.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const renderer = resolve(desktop, "../app");

const { createServer } = createRequire(join(renderer, "package.json"))("vite");

const cache = join(desktop, "node_modules/.cache");

await mkdir(cache, { recursive: true });

const out = await mkdtemp(join(cache, "overlay-smoke-"));

let server;

try {
  await build({
    absWorkingDir: desktop,
    entryPoints: {
      smoke: "test/overlay-native.mjs",
      preload: "src/preload.ts",
      find: "src/find-bar-preload.ts",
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
  server = await createServer({
    root: renderer,
    configFile: join(renderer, "vite.config.ts"),
    configLoader: "runner",
    server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
    plugins: [
      forkablePluginPaths(join(renderer, "src")),
      rendererTrace,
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
      "/src/main.tsx",
      "/src/app-entry.tsx",
      "/src/app-entry.css?direct",
      "/tests/overlay-smoke.jsx",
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
      "http://127.0.0.1:" + address.port,
    ],

    {
      cwd: out,
      env,
      stdio: "inherit",
      timeout: 210_000,
      killSignal: "SIGKILL",
    },
  );

  const [code, signal] = await once(child, "exit");

  if (code !== 0) throw new Error("Overlay smoke failed " + (signal ?? code));
} finally {
  await server?.close();
  await rm(out, { recursive: true, force: true });
}
