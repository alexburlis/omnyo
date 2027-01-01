import { mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNodeEsmEntry } from "../../../scripts/build-utils.mjs";
import { buildHostDaemonBundles } from "./build-bundles.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const packageRoot = resolve(scriptsDir, "..");

const distDir = resolve(packageRoot, "dist");

const entries = [
  {
    entryPoint: resolve(packageRoot, "src", "index.ts"),
    external: ["./start-host-daemon.js"],
    outfile: resolve(distDir, "index.js"),
  },
  {
    entryPoint: resolve(packageRoot, "src", "start-host-daemon.ts"),
    outfile: resolve(distDir, "start-host-daemon.js"),
  },
  {
    entryPoint: resolve(packageRoot, "src", "plugin-host-worker.ts"),
    outfile: resolve(distDir, "plugin-host-worker.js"),
  },
  {
    entryPoint: resolve(
      packageRoot,
      "src",
      "command-handlers",
      "file-search-worker.ts",
    ),
    outfile: resolve(distDir, "file-search-worker.js"),
  },
  {
    entryPoint: resolve(
      packageRoot,
      "src",
      "previews",
      "preview-analysis-worker.ts",
    ),
    outfile: resolve(distDir, "preview-analysis-worker.js"),
  },
  {
    entryPoint: resolve(packageRoot, "src", "workspace-observer-child.ts"),
    outfile: resolve(distDir, "workspace-observer-child.js"),
  },
  {
    entryPoint: resolve(packageRoot, "src", "workspace-read-child.ts"),
    outfile: resolve(distDir, "workspace-read-child.js"),
  },
  {
    entryPoint: resolve(packageRoot, "src", "machine-monitor-child.ts"),
    outfile: resolve(distDir, "machine-monitor-child.js"),
  },
];

await rm(distDir, { force: true, recursive: true });

await mkdir(distDir, { recursive: true });

await Promise.all([
  ...entries.map((entry) =>
    buildNodeEsmEntry({
      cleanDist: false,
      entryPoint: entry.entryPoint,
      external: entry.external,
      outfile: entry.outfile,
      packageRoot,
    }),
  ),
  buildHostDaemonBundles(),
]);
