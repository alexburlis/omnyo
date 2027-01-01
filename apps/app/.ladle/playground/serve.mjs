import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { preview } from "vite";

const app = resolve(import.meta.dirname, "../..");

const root = resolve(app, "../..");

const outDir = resolve(app, "dist/playground-live");

const run = promisify(execFile);

let revision;

let status = "Updating";

let timer;

let building = false;

let pending = false;

async function rebuild() {
  if (building) {
    pending = true;

    return;
  }

  building = true;
  status = "Updating";
  const next = randomUUID();

  try {
    await run(
      process.execPath,
      [
        "scripts/build-queue.mjs",
        "--dev-wait",
        "--build",
        "--label",
        "design-playground",
        "--execution-timeout-ms",
        "120000",
        "--",
        "pnpm",
        "--filter",
        "@omnyo/app",
        "exec",
        "vite",
        "build",
        "--config",
        ".ladle/playground/vite.config.ts",
        "--logLevel",
        "error",
        "--outDir",
        outDir,
      ],
      { cwd: root, env: { ...process.env, VITE_PLAYGROUND_REVISION: next } },
    );
    revision = next;
    status = "Live";
  } catch (error) {
    status = "Build failed";

    if (!revision) throw error;
    console.error(error.message);
  } finally {
    building = false;
  }

  if (pending) {
    pending = false;
    await rebuild();
  }
}

for (const directory of [
  "apps/app/.ladle",
  "apps/app/src",
  "apps/app/public",
  "packages",
  "plugins",
  "standalone-plugins",
]) {
  watch(resolve(root, directory), { recursive: true }, (_, path) => {
    if (
      path &&
      (/(^|[/\\])(node_modules|dist|coverage|\.turbo|\.git)([/\\]|$)/.test(
        path,
      ) ||
        !/\.(?:[cm]?[jt]sx?|css|svg|html|json|woff2?|png|webp)$/i.test(path))
    )
      return;
    clearTimeout(timer);
    timer = setTimeout(() => void rebuild(), 300);
  });
}

await rebuild();

const server = await preview({
  root: app,
  configFile: false,
  publicDir: false,
  appType: "mpa",
  build: { outDir },
  preview: { host: "127.0.0.1", port: 61019, strictPort: true, cors: false },
  plugins: [
    {
      name: "playground-revision",
      configurePreviewServer(server) {
        server.middlewares.use("/playground-revision", (_request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify({ revision, status }));
        });
      },
    },
  ],
});

server.printUrls();
