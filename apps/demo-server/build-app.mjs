import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import wt from "node:worker_threads";

const selfPath = fileURLToPath(import.meta.url);

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const appDir = resolve(repoRoot, "apps/app");

const distDir = resolve(appDir, "dist");

function installSingleIsolateWorkerShim() {
  os.availableParallelism = () => 1;
  const NativeWorker = wt.Worker;

  class InProcessCompilerWorker extends EventEmitter {
    #compilerPromise;

    constructor(workerUrl) {
      super();
      this.#compilerPromise = import(new URL(workerUrl).href);
    }

    unref() {
      return this;
    }

    postMessage(msg) {
      this.#compilerPromise
        .then(({ transformWithReactCompiler }) => {
          try {
            const outcome = transformWithReactCompiler(msg.code, msg.id);

            queueMicrotask(() =>
              this.emit("message", { reqId: msg.reqId, ok: true, outcome }),
            );
          } catch (err) {
            queueMicrotask(() =>
              this.emit("message", {
                reqId: msg.reqId,
                ok: false,
                error: {
                  message: err instanceof Error ? err.message : String(err),
                  loc: err && typeof err === "object" ? err.loc : undefined,
                  pos: err && typeof err === "object" ? err.pos : undefined,
                  code: err && typeof err === "object" ? err.code : undefined,
                  reasonCode:
                    err && typeof err === "object" ? err.reasonCode : undefined,
                },
              }),
            );
          }
        })
        .catch((err) => queueMicrotask(() => this.emit("error", err)));
    }

    async terminate() {
      this.removeAllListeners();

      return 0;
    }
  }

  wt.Worker = function DemoBuildWorker(filename, options) {
    if (String(filename).endsWith("/vite-react-compiler-worker.mjs")) {
      return new InProcessCompilerWorker(filename);
    }

    return new NativeWorker(filename, {
      ...options,
      execArgv: [],
      resourceLimits: {
        maxOldGenerationSizeMb: 192,
        maxYoungGenerationSizeMb: 16,
        ...options?.resourceLimits,
      },
    });
  };

  syncBuiltinESMExports();
}

const DROPPED_PLUGINS = new Set([
  "omnyo:worker-bundle-cache",
  "omnyo:tailwind-cache-scan",
  "omnyo:tailwind-cache-post",
  "omnyo:tailwind-cache",
  "omnyo:bundle-stats",
  "omnyo:web-sourcemaps",
]);

async function filterVitePlugins(list, tailwindcss) {
  const out = [];
  let insertedTailwind = false;

  for (const item of list) {
    const resolved = await item;

    if (!resolved) continue;

    if (Array.isArray(resolved)) {
      out.push(...(await filterVitePlugins(resolved, tailwindcss)));
      continue;
    }

    const name = typeof resolved.name === "string" ? resolved.name : "";

    if (
      DROPPED_PLUGINS.has(name) ||
      name.startsWith("omnyo:tailwind-cache") ||
      name.startsWith("@tailwindcss/vite")
    ) {
      if (!insertedTailwind && name.includes("tailwind")) {
        const tw = tailwindcss();
        out.push(...(Array.isArray(tw) ? tw : [tw]));
        insertedTailwind = true;
      }

      continue;
    }

    out.push(resolved);
  }

  return out;
}

async function runViteChild() {
  installSingleIsolateWorkerShim();

  const appRequire = createRequire(resolve(appDir, "package.json"));

  const [{ generatePwaIcons }, { build, loadConfigFromFile }, tailwindMod] =
    await Promise.all([
      import("../app/scripts/generate-pwa-icons.mjs"),
      import(pathToFileURL(appRequire.resolve("vite")).href),
      import(pathToFileURL(appRequire.resolve("@tailwindcss/vite")).href),
    ]);

  await generatePwaIcons({ checkOnly: false });

  const loaded = await loadConfigFromFile(
    { command: "build", mode: "production" },
    resolve(appDir, "vite.config.ts"),
    appDir,
  );

  if (!loaded) {
    throw new Error("Failed to load apps/app/vite.config.ts");
  }

  const plugins = await filterVitePlugins(
    loaded.config.plugins ?? [],
    tailwindMod.default,
  );

  await build({
    ...loaded.config,
    configFile: false,
    root: appDir,
    logLevel: "warn",
    plugins,
    build: {
      ...loaded.config.build,
      sourcemap: false,
    },
  });
}

async function runPrecompressChild() {
  installSingleIsolateWorkerShim();

  const { precompressDirectory } =
    await import("../../scripts/precompress-app-dist.mjs");

  const compressed = await precompressDirectory({
    distDir,
    concurrency: 1,
  });

  console.log(
    `precompressed ${compressed.sourceFiles} files (${compressed.brotliFiles} br, ${compressed.gzipFiles} gzip) in ${distDir}`,
  );
}

function runNodeStep(args, extraEnv) {
  return new Promise((resolvePromise, rejectPromise) => {
    const env = { ...process.env, ...extraEnv };
    delete env.NODE_OPTIONS;

    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env,
      stdio: "inherit",
    });

    child.on("error", rejectPromise);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(
          new Error(
            `Demo build child failed (code=${String(code)}, signal=${String(signal)})`,
          ),
        );
      }
    });
  });
}

const mode = process.argv[2];

if (mode === "--vite-child") {
  await runViteChild();
} else if (mode === "--precompress-child") {
  await runPrecompressChild();
} else if (mode === undefined) {
  await runNodeStep(["--max-old-space-size=576", selfPath, "--vite-child"], {
    ENABLE_REACT_COMPILER_TIMINGS: "1",
    RAYON_NUM_THREADS: "1",
    TOKIO_WORKER_THREADS: "1",
    UV_THREADPOOL_SIZE: "2",
  });
  await runNodeStep(
    ["--max-old-space-size=512", selfPath, "--precompress-child"],
    {
      OMNYO_PRECOMPRESS_CACHE: "0",
      UV_THREADPOOL_SIZE: "2",
    },
  );
} else {
  throw new Error(`Unsupported build-app argument: ${mode}`);
}
