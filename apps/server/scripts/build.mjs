import { constants as fsConstants, existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNodeEsmEntry,
  copyDirectory,
} from "../../../scripts/build-utils.mjs";
import { buildStallResourceSampler } from "./build-stall-resource-sampler.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const packageRoot = resolve(scriptsDir, "..");

const workspaceRoot = resolve(packageRoot, "..", "..");

const distDir = resolve(packageRoot, "dist");

async function copyBuiltinSkillsToDist() {
  const skillsRootPath = resolve(
    workspaceRoot,
    "plugins",
    "omnyo-guide",
    "skills",
  );

  const sentinelPath = resolve(skillsRootPath, "omnyo-cli", "SKILL.md");

  if (!existsSync(sentinelPath)) {
    throw new Error(`Missing built-in skills at ${skillsRootPath}`);
  }

  const targetPath = resolve(distDir, "builtin-skills");

  await rm(targetPath, { force: true, recursive: true });
  await cp(skillsRootPath, targetPath, {
    force: false,
    mode: fsConstants.COPYFILE_FICLONE,
    recursive: true,
  });
}

await rm(distDir, { force: true, recursive: true });

await mkdir(distDir, { recursive: true });

await Promise.all([
  buildNodeEsmEntry({
    cleanDist: false,
    entryPoint: resolve(packageRoot, "src", "index.ts"),
    external: ["./start-server.js"],
    outfile: resolve(distDir, "index.js"),
    packageRoot,
  }),
  buildNodeEsmEntry({
    cleanDist: false,
    entryPoint: resolve(packageRoot, "src", "start-server.ts"),
    outfile: resolve(distDir, "start-server.js"),
    packageRoot,
  }),
  buildNodeEsmEntry({
    cleanDist: false,
    entryPoint: resolve(
      workspaceRoot,
      "packages",
      "plugin-sdk",
      "src",
      "index.ts",
    ),
    outfile: resolve(distDir, "plugin-sdk-runtime.js"),
    packageRoot,
  }),
  buildNodeEsmEntry({
    cleanDist: false,
    entryPoint: resolve(
      packageRoot,
      "src",
      "services",
      "plugins",
      "zod-runtime.ts",
    ),
    outfile: resolve(distDir, "zod-runtime.js"),
    packageRoot,
  }),
  buildNodeEsmEntry({
    cleanDist: false,
    entryPoint: resolve(
      packageRoot,
      "src",
      "services",
      "threads",
      "timeline-worker.ts",
    ),
    outfile: resolve(distDir, "timeline-worker.js"),
    packageRoot,
  }),
  copyDirectory({
    excludeSuffixes: ["_snapshot.json"],
    from: resolve(workspaceRoot, "packages", "db", "drizzle"),
    to: resolve(distDir, "drizzle"),
  }),
  copyDirectory({
    from: resolve(packageRoot, "src", "assets"),
    to: resolve(distDir, "assets"),
  }),
  copyBuiltinSkillsToDist(),
  buildStallResourceSampler({
    outputPath: resolve(distDir, "stall-resource-sampler"),
  }),
]);

process.stdout.write("@omnyo/server: built dist\n");
